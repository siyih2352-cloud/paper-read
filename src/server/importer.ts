import fs from 'node:fs';
import path from 'node:path';
import {
  detectIdFromFilename,
  extractPdfFromBuffer,
} from './pdf-extract.js';
import type { JournalMetrics, NoteKind, ReadingState } from '../shared/types.js';
import { normalizeNoteKind } from '../shared/skills.js';

export interface ImportedPaperMeta {
  slug: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string;
  arxivId: string;
  doi: string;
  abstract: string;
  pdfUrl?: string;
}

const FETCH_TIMEOUT_MS = 22_000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      headers: {
        'User-Agent': 'PaperRead-MCP/1.1 (Academic Research Workspace)',
        ...(init.headers || {}),
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeArxivId(input: string): string {
  const s = input.trim();
  const urlMatch = s.match(/arxiv\.org\/(?:abs|pdf|html)\/([^\s?#]+)/i);
  let id = urlMatch ? urlMatch[1] : s;
  id = id.replace(/^arXiv:/i, '').replace(/\.pdf$/i, '').trim();
  return id;
}

export function normalizeDoi(input: string): string {
  const s = input.trim();
  return s
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.,;]+$/, '')
    .trim();
}

export function slugifyPaperId(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\/\\:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return (cleaned || `paper-${Date.now()}`).slice(0, 80);
}

export function sanitizeTopicPath(topic?: string): string {
  if (!topic) return '';
  return topic
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.trim().replace(/[<>:"|?*]/g, ''))
    .filter((seg) => seg && seg !== '.' && seg !== '..' && seg !== 'papers')
    .join('/');
}

/**
 * Normalized token Dice similarity for comparing paper titles across metadata sources
 * and detecting duplicate papers.
 */
export function titleSimilarity(a: string, b: string): number {
  const tokenize = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 2)
    );
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let overlap = 0;
  for (const w of ta) {
    if (tb.has(w)) overlap++;
  }
  return (2 * overlap) / (ta.size + tb.size);
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export async function fetchArxivMetadata(rawArxivId: string): Promise<ImportedPaperMeta> {
  const arxivId = normalizeArxivId(rawArxivId);
  const baseId = arxivId.replace(/v\d+$/i, '');
  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) {
    throw new Error(`arXiv API request failed (${res.status}) for ${arxivId}`);
  }
  const xml = await res.text();
  const entryMatch = xml.match(/<entry>([\s\S]*?)<\/entry>/);
  if (!entryMatch) {
    throw new Error(`arXiv paper not found: ${arxivId}`);
  }
  const entry = entryMatch[1];
  if (/arxiv\.org\/api\/errors/i.test(entry)) {
    const summaryErr = entry.match(/<summary>([\s\S]*?)<\/summary>/)?.[1];
    throw new Error(
      `arXiv paper not found for "${arxivId}": ${summaryErr ? decodeXmlEntities(summaryErr) : 'invalid ID'}`
    );
  }

  const titleMatch = entry.match(/<title>([\s\S]*?)<\/title>/);
  const summaryMatch = entry.match(/<summary>([\s\S]*?)<\/summary>/);
  const publishedMatch = entry.match(/<published>(\d{4})-/);
  const journalMatch = entry.match(/<arxiv:journal_ref[^>]*>([\s\S]*?)<\/arxiv:journal_ref>/);
  const doiMatch = entry.match(/<arxiv:doi[^>]*>([\s\S]*?)<\/arxiv:doi>/);

  const authorMatches = [...entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/g)];
  const authors = authorMatches.map((m) => decodeXmlEntities(m[1])).filter(Boolean);

  const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : `arXiv:${baseId}`;
  const abstract = summaryMatch ? decodeXmlEntities(summaryMatch[1]) : '';
  const year = publishedMatch ? Number.parseInt(publishedMatch[1], 10) : null;
  const venue = journalMatch ? decodeXmlEntities(journalMatch[1]) : 'arXiv';
  const doi = doiMatch ? decodeXmlEntities(doiMatch[1]) : '';

  return {
    slug: slugifyPaperId(baseId),
    title,
    authors,
    year,
    venue,
    arxivId: baseId,
    doi,
    abstract,
    pdfUrl: `https://arxiv.org/pdf/${arxivId}.pdf`,
  };
}

function buildSlugFromMeta(authors: string[], year: number | null, title: string, fallback: string): string {
  const firstAuthor = authors[0]?.split(/\s+/).pop()?.toLowerCase() || '';
  const titleWords = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .slice(0, 3)
    .join('-');
  const combined = [firstAuthor, year ? String(year) : '', titleWords].filter(Boolean).join('-');
  return slugifyPaperId(combined || fallback);
}

export async function fetchDoiMetadata(rawDoi: string): Promise<ImportedPaperMeta> {
  const doi = normalizeDoi(rawDoi);
  const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) {
    throw new Error(`Crossref API request failed (${res.status}) for DOI ${doi}`);
  }
  const payload = (await res.json()) as {
    message?: {
      title?: string[];
      author?: Array<{ given?: string; family?: string; name?: string }>;
      published?: { 'date-parts'?: number[][] };
      issued?: { 'date-parts'?: number[][] };
      'container-title'?: string[];
      abstract?: string;
      link?: Array<{ URL?: string; 'content-type'?: string }>;
    };
  };
  const msg = payload.message;
  if (!msg) {
    throw new Error(`DOI metadata empty: ${doi}`);
  }

  const title = (msg.title?.[0] || doi).replace(/\s+/g, ' ').trim();
  const authors = (msg.author || [])
    .map((a) => a.name || [a.given, a.family].filter(Boolean).join(' ').trim())
    .filter(Boolean);
  const year =
    msg.published?.['date-parts']?.[0]?.[0] ??
    msg.issued?.['date-parts']?.[0]?.[0] ??
    null;
  const venue = msg['container-title']?.[0]?.trim() || '';
  let abstract = (msg.abstract || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let pdfUrl = msg.link?.find((l) => l['content-type'] === 'application/pdf')?.URL;
  let arxivId = '';

  // Try Semantic Scholar for Open Access PDF / arXiv ID / abstract enrichment
  try {
    const s2Res = await fetchWithTimeout(
      `https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(
        doi
      )}?fields=openAccessPdf,externalIds,abstract`,
      {},
      8_000
    );
    if (s2Res.ok) {
      const s2 = (await s2Res.json()) as {
        openAccessPdf?: { url?: string };
        externalIds?: { ArXiv?: string };
        abstract?: string;
      };
      if (!pdfUrl && s2.openAccessPdf?.url) {
        pdfUrl = s2.openAccessPdf.url;
      }
      if (s2.externalIds?.ArXiv) {
        arxivId = normalizeArxivId(s2.externalIds.ArXiv);
        if (!pdfUrl) pdfUrl = `https://arxiv.org/pdf/${arxivId}.pdf`;
      }
      if (!abstract && s2.abstract) {
        abstract = s2.abstract.trim();
      }
    }
  } catch {
    // Non-fatal
  }

  return {
    slug: buildSlugFromMeta(authors, year, title, doi),
    title,
    authors,
    year,
    venue,
    arxivId,
    doi,
    abstract,
    pdfUrl,
  };
}

/**
 * Fallback lookup by extracted PDF title against Crossref / OpenAlex.
 * Strictly requires title similarity >= 0.72 to prevent false matches.
 */
export async function searchMetadataByTitle(
  extractedTitle: string
): Promise<ImportedPaperMeta | null> {
  const cleanTitle = extractedTitle.replace(/\s+/g, ' ').trim();
  if (cleanTitle.length < 18 || cleanTitle.split(/\s+/).length < 3) {
    return null;
  }

  // 1. Try Crossref
  try {
    const res = await fetchWithTimeout(
      `https://api.crossref.org/works?query.title=${encodeURIComponent(
        cleanTitle
      )}&rows=3`,
      {},
      9_000
    );
    if (res.ok) {
      const data = (await res.json()) as {
        message?: {
          items?: Array<{
            DOI?: string;
            title?: string[];
            author?: Array<{ given?: string; family?: string; name?: string }>;
            published?: { 'date-parts'?: number[][] };
            issued?: { 'date-parts'?: number[][] };
            'container-title'?: string[];
            abstract?: string;
          }>;
        };
      };
      for (const item of data.message?.items || []) {
        const candTitle = item.title?.[0]?.replace(/\s+/g, ' ').trim() || '';
        if (!candTitle) continue;
        if (titleSimilarity(cleanTitle, candTitle) >= 0.72) {
          const authors = (item.author || [])
            .map((a) => a.name || [a.given, a.family].filter(Boolean).join(' ').trim())
            .filter(Boolean);
          const year =
            item.published?.['date-parts']?.[0]?.[0] ??
            item.issued?.['date-parts']?.[0]?.[0] ??
            null;
          const venue = item['container-title']?.[0]?.trim() || '';
          const doi = item.DOI ? normalizeDoi(item.DOI) : '';
          const abstract = (item.abstract || '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          return {
            slug: buildSlugFromMeta(authors, year, candTitle, doi || candTitle),
            title: candTitle,
            authors,
            year,
            venue,
            arxivId: '',
            doi,
            abstract,
          };
        }
      }
    }
  } catch {
    // Fall through to OpenAlex
  }

  // 2. Try OpenAlex
  try {
    const res = await fetchWithTimeout(
      `https://api.openalex.org/works?search=${encodeURIComponent(
        cleanTitle
      )}&per-page=3`,
      {},
      9_000
    );
    if (res.ok) {
      const data = (await res.json()) as {
        results?: Array<{
          title?: string;
          doi?: string;
          publication_year?: number;
          authorships?: Array<{ author?: { display_name?: string } }>;
          primary_location?: { source?: { display_name?: string } };
        }>;
      };
      for (const item of data.results || []) {
        const candTitle = item.title?.replace(/\s+/g, ' ').trim() || '';
        if (!candTitle) continue;
        if (titleSimilarity(cleanTitle, candTitle) >= 0.72) {
          const authors = (item.authorships || [])
            .map((a) => a.author?.display_name?.trim() || '')
            .filter(Boolean);
          const year = item.publication_year ?? null;
          const venue = item.primary_location?.source?.display_name?.trim() || '';
          const doi = item.doi ? normalizeDoi(item.doi) : '';
          return {
            slug: buildSlugFromMeta(authors, year, candTitle, doi || candTitle),
            title: candTitle,
            authors,
            year,
            venue,
            arxivId: '',
            doi,
            abstract: '',
          };
        }
      }
    }
  } catch {
    // Non-fatal
  }

  return null;
}

export async function downloadPdfToFile(url: string, targetPath: string): Promise<boolean> {
  const res = await fetchWithTimeout(url, { redirect: 'follow' }, 45_000);
  if (!res.ok) {
    return false;
  }
  const arrayBuf = await res.arrayBuffer();
  const buf = Buffer.from(arrayBuf);
  if (buf.length < 100 || !buf.subarray(0, 1024).toString('latin1').includes('%PDF-')) {
    return false;
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, buf);
  return true;
}

export function buildNotesTemplate(meta: {
  title: string;
  authors: string[];
  year: number | null;
  venue: string;
  arxivId: string;
  doi: string;
  abstract: string;
  impactFactor?: number | null;
  journalMetrics?: JournalMetrics | null;
  tags: string[];
  state: ReadingState;
}): string {
  const yamlQuote = (v: string) => JSON.stringify(v);
  const lines: string[] = [
    '---',
    `title: ${yamlQuote(meta.title)}`,
    `authors: [${meta.authors.map(yamlQuote).join(', ')}]`,
  ];
  if (meta.year) lines.push(`year: ${meta.year}`);
  if (meta.venue) lines.push(`venue: ${yamlQuote(meta.venue)}`);
  if (meta.arxivId) lines.push(`arxiv: ${yamlQuote(meta.arxivId)}`);
  if (meta.doi) lines.push(`doi: ${yamlQuote(meta.doi)}`);
  const jm = meta.journalMetrics;
  const ifVal = meta.impactFactor ?? jm?.impactFactor ?? null;
  if (typeof ifVal === 'number' && Number.isFinite(ifVal)) {
    lines.push(`impact_factor: ${ifVal}`);
  }
  if (jm?.casZone) lines.push(`cas_zone: ${yamlQuote(jm.casZone)}`);
  if (jm?.casTop) lines.push(`cas_top: true`);
  if (jm?.jcrZone) lines.push(`jcr_zone: ${yamlQuote(jm.jcrZone)}`);
  if (jm?.ccf) lines.push(`ccf: ${yamlQuote(jm.ccf)}`);
  if (jm?.coreBadges?.length) {
    lines.push(`core_badges: [${jm.coreBadges.map(yamlQuote).join(', ')}]`);
  }
  if (jm?.warning) lines.push(`journal_warning: ${yamlQuote(jm.warning)}`);
  lines.push(`state: ${meta.state}`);
  lines.push(`tags: [${meta.tags.map(yamlQuote).join(', ')}]`);
  lines.push('---', '');
  lines.push(`# ${meta.title}`, '');

  if (meta.abstract) {
    lines.push('## 摘要', '', `> ${meta.abstract}`, '');
  }

  lines.push(
    '## 核心问题与贡献',
    '',
    '- ',
    '',
    '## 方法要点',
    '',
    '- ',
    '',
    '## 实验与结论',
    '',
    '- ',
    '',
    '## 阅读批注',
    '',
    ''
  );

  return lines.join('\n');
}

export interface ParsedFrontmatter {
  title?: string;
  titleZh?: string;
  authors?: string[];
  year?: number | null;
  venue?: string;
  arxivId?: string;
  doi?: string;
  impactFactor?: number | null;
  journalMetrics?: JournalMetrics | null;
  tags?: string[];
  state?: ReadingState;
  kind?: NoteKind;
  papers?: string[];
  aliases?: string[];
  created?: string;
  updated?: string;
}

function parseYamlStringValue(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    try {
      return s.startsWith('"') ? JSON.parse(s) : s.slice(1, -1);
    } catch {
      return s.slice(1, -1);
    }
  }
  return s;
}

function parseYamlList(raw: string): string[] {
  const s = raw.trim();
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed)) return parsed.map(String).map((x) => x.trim()).filter(Boolean);
    } catch {
      // Fallback simple split
    }
    return inner
      .split(',')
      .map((x) => parseYamlStringValue(x))
      .filter(Boolean);
  }
  return s ? [parseYamlStringValue(s)] : [];
}

export function parseNotesFrontmatter(markdown: string): ParsedFrontmatter {
  const m = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const block = m[1];
  const result: ParsedFrontmatter = {};
  const lines = block.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const val = kv[2].trim();

    if (
      (key === 'tags' || key === 'authors' || key === 'papers' || key === 'aliases') &&
      !val
    ) {
      const items: string[] = [];
      while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) {
        i++;
        items.push(parseYamlStringValue(lines[i].replace(/^\s*-\s+/, '')));
      }
      if (key === 'tags') result.tags = items.filter(Boolean);
      if (key === 'authors') result.authors = items.filter(Boolean);
      if (key === 'papers') result.papers = items.filter(Boolean);
      if (key === 'aliases') result.aliases = items.filter(Boolean);
      continue;
    }

    if (key === 'title' && val) result.title = parseYamlStringValue(val);
    else if ((key === 'title_zh' || key === 'titlezh' || key === 'translated_title') && val) {
      result.titleZh = parseYamlStringValue(val);
    }
    else if (key === 'authors' && val) result.authors = parseYamlList(val);
    else if (key === 'papers' && val) result.papers = parseYamlList(val);
    else if (key === 'aliases' && val) result.aliases = parseYamlList(val);
    else if ((key === 'kind' || key === 'note_kind' || key === 'type') && val) {
      result.kind = normalizeNoteKind(parseYamlStringValue(val));
    } else if ((key === 'created' || key === 'created_at') && val) {
      result.created = parseYamlStringValue(val);
    } else if ((key === 'updated' || key === 'updated_at') && val) {
      result.updated = parseYamlStringValue(val);
    }
    else if (key === 'year' && val) {
      const n = Number.parseInt(parseYamlStringValue(val), 10);
      if (!Number.isNaN(n)) result.year = n;
    } else if (key === 'venue' && val) result.venue = parseYamlStringValue(val);
    else if ((key === 'arxiv' || key === 'arxiv_id') && val) {
      result.arxivId = normalizeArxivId(parseYamlStringValue(val));
    } else if (key === 'doi' && val) {
      result.doi = normalizeDoi(parseYamlStringValue(val));
    } else if (key === 'impact_factor' && val) {
      const n = Number.parseFloat(parseYamlStringValue(val));
      if (Number.isFinite(n)) {
        result.impactFactor = n;
        result.journalMetrics = { ...(result.journalMetrics || {}), impactFactor: n };
      }
    } else if (key === 'impact_factor_5' && val) {
      const n = Number.parseFloat(parseYamlStringValue(val));
      if (Number.isFinite(n)) {
        result.journalMetrics = { ...(result.journalMetrics || {}), impactFactor5: n };
      }
    } else if (key === 'cas_zone' && val) {
      result.journalMetrics = {
        ...(result.journalMetrics || {}),
        casZone: parseYamlStringValue(val),
      };
    } else if (key === 'cas_top' && val) {
      const b = /^true$/i.test(parseYamlStringValue(val));
      if (b) {
        result.journalMetrics = { ...(result.journalMetrics || {}), casTop: true };
      }
    } else if (key === 'jcr_zone' && val) {
      result.journalMetrics = {
        ...(result.journalMetrics || {}),
        jcrZone: parseYamlStringValue(val),
      };
    } else if (key === 'ccf' && val) {
      result.journalMetrics = {
        ...(result.journalMetrics || {}),
        ccf: parseYamlStringValue(val),
      };
    } else if (key === 'core_badges' && val) {
      const badges = parseYamlList(val);
      if (badges.length) {
        result.journalMetrics = { ...(result.journalMetrics || {}), coreBadges: badges };
      }
    } else if (key === 'journal_warning' && val) {
      result.journalMetrics = {
        ...(result.journalMetrics || {}),
        warning: parseYamlStringValue(val),
      };
    } else if (key === 'tags' && val) {
      result.tags = parseYamlList(val);
    } else if (key === 'state' && val) {
      const st = parseYamlStringValue(val).toLowerCase();
      if (st === 'unread' || st === 'reading' || st === 'done') {
        result.state = st;
      }
    }
  }
  return result;
}

export function upsertNotesFrontmatter(
  markdown: string,
  patch: Partial<{
    title: string;
    titleZh: string;
    authors: string[];
    year: number | null;
    venue: string;
    arxivId: string;
    doi: string;
    impactFactor: number | null;
    journalMetrics: JournalMetrics | null;
    tags: string[];
    state: ReadingState;
  }>
): string {
  const existing = parseNotesFrontmatter(markdown);
  const mergedMetrics: JournalMetrics | null =
    patch.journalMetrics !== undefined
      ? patch.journalMetrics
      : existing.journalMetrics ?? null;
  const mergedIf =
    patch.impactFactor !== undefined
      ? patch.impactFactor
      : mergedMetrics?.impactFactor ?? existing.impactFactor ?? null;

  const merged = {
    title: patch.title ?? existing.title ?? '',
    titleZh:
      patch.titleZh !== undefined ? patch.titleZh.trim() : (existing.titleZh ?? ''),
    authors: patch.authors ?? existing.authors ?? [],
    year: patch.year !== undefined ? patch.year : (existing.year ?? null),
    venue: patch.venue ?? existing.venue ?? '',
    arxivId: patch.arxivId ?? existing.arxivId ?? '',
    doi: patch.doi ?? existing.doi ?? '',
    impactFactor: mergedIf,
    journalMetrics: mergedMetrics,
    state: patch.state ?? existing.state ?? 'unread',
    tags: patch.tags ?? existing.tags ?? [],
  };

  const yamlQuote = (v: string) => JSON.stringify(v);
  const fmLines = ['---'];
  if (merged.title) fmLines.push(`title: ${yamlQuote(merged.title)}`);
  if (merged.titleZh) fmLines.push(`title_zh: ${yamlQuote(merged.titleZh)}`);
  if (merged.authors.length) fmLines.push(`authors: [${merged.authors.map(yamlQuote).join(', ')}]`);
  if (merged.year) fmLines.push(`year: ${merged.year}`);
  if (merged.venue) fmLines.push(`venue: ${yamlQuote(merged.venue)}`);
  if (merged.arxivId) fmLines.push(`arxiv: ${yamlQuote(merged.arxivId)}`);
  if (merged.doi) fmLines.push(`doi: ${yamlQuote(merged.doi)}`);
  if (typeof merged.impactFactor === 'number' && Number.isFinite(merged.impactFactor)) {
    fmLines.push(`impact_factor: ${merged.impactFactor}`);
  }
  if (
    typeof merged.journalMetrics?.impactFactor5 === 'number' &&
    Number.isFinite(merged.journalMetrics.impactFactor5)
  ) {
    fmLines.push(`impact_factor_5: ${merged.journalMetrics.impactFactor5}`);
  }
  if (merged.journalMetrics?.casZone) {
    fmLines.push(`cas_zone: ${yamlQuote(merged.journalMetrics.casZone)}`);
  }
  if (merged.journalMetrics?.casTop) {
    fmLines.push(`cas_top: true`);
  }
  if (merged.journalMetrics?.jcrZone) {
    fmLines.push(`jcr_zone: ${yamlQuote(merged.journalMetrics.jcrZone)}`);
  }
  if (merged.journalMetrics?.ccf) {
    fmLines.push(`ccf: ${yamlQuote(merged.journalMetrics.ccf)}`);
  }
  if (merged.journalMetrics?.coreBadges?.length) {
    fmLines.push(
      `core_badges: [${merged.journalMetrics.coreBadges.map(yamlQuote).join(', ')}]`
    );
  }
  if (merged.journalMetrics?.warning) {
    fmLines.push(`journal_warning: ${yamlQuote(merged.journalMetrics.warning)}`);
  }
  fmLines.push(`state: ${merged.state}`);
  fmLines.push(`tags: [${merged.tags.map(yamlQuote).join(', ')}]`);
  fmLines.push('---');
  const newBlock = fmLines.join('\n');

  if (/^---\r?\n[\s\S]*?\r?\n---/.test(markdown)) {
    return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---/, newBlock);
  }
  return `${newBlock}\n\n${markdown}`;
}

export function upsertVaultNoteFrontmatter(
  markdown: string,
  patch: Partial<{
    title: string;
    kind: NoteKind;
    papers: string[];
    tags: string[];
    created: string;
    updated: string;
  }>
): string {
  const existing = parseNotesFrontmatter(markdown);
  const today = new Date().toISOString().slice(0, 10);
  const merged = {
    title: patch.title ?? existing.title ?? '',
    kind: patch.kind ?? existing.kind ?? 'general',
    papers: Array.from(
      new Set((patch.papers ?? existing.papers ?? []).map((p) => p.trim()).filter(Boolean))
    ),
    tags: Array.from(
      new Set((patch.tags ?? existing.tags ?? []).map((t) => t.trim()).filter(Boolean))
    ),
    created: patch.created ?? existing.created ?? today,
    updated: patch.updated ?? today,
  };

  const yamlQuote = (v: string) => JSON.stringify(v);
  const fmLines = ['---'];
  if (merged.title) fmLines.push(`title: ${yamlQuote(merged.title)}`);
  fmLines.push(`kind: ${merged.kind}`);
  if (merged.papers.length > 0) {
    fmLines.push('papers:');
    for (const pid of merged.papers) {
      fmLines.push(`  - ${yamlQuote(pid)}`);
    }
  } else {
    fmLines.push('papers: []');
  }
  fmLines.push(`tags: [${merged.tags.map(yamlQuote).join(', ')}]`);
  fmLines.push(`created: ${yamlQuote(merged.created)}`);
  fmLines.push(`updated: ${yamlQuote(merged.updated)}`);
  fmLines.push('---');
  const newBlock = fmLines.join('\n');

  if (/^---\r?\n[\s\S]*?\r?\n---/.test(markdown)) {
    return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---/, newBlock);
  }
  return `${newBlock}\n\n${markdown}`;
}

export async function inspectLocalPdfMeta(
  buf: Buffer,
  originalFilename: string
): Promise<ImportedPaperMeta> {
  const extracted = await extractPdfFromBuffer(buf);
  const fromFile = detectIdFromFilename(originalFilename);
  const arxivId = extracted.detectedArxivId || fromFile.arxivId;
  const doi = extracted.detectedDoi || fromFile.doi;

  const fallbackSlug = slugifyPaperId(
    path.basename(originalFilename, path.extname(originalFilename))
  );
  const localTitle = extracted.metaTitle || fallbackSlug.replace(/[-_]+/g, ' ');

  // Tier 1: arXiv enrichment
  if (arxivId) {
    try {
      const arxivMeta = await fetchArxivMetadata(arxivId);
      return {
        ...arxivMeta,
        slug: arxivMeta.slug || fallbackSlug,
      };
    } catch {
      // Offline or unavailable; continue to next tier
    }
  }

  // Tier 2: DOI enrichment (Crossref + Semantic Scholar)
  if (doi) {
    try {
      const doiMeta = await fetchDoiMetadata(doi);
      return {
        ...doiMeta,
        slug: doiMeta.slug || fallbackSlug,
      };
    } catch {
      // Offline or unavailable; continue to next tier
    }
  }

  // Tier 3: High-confidence title lookup (Crossref -> OpenAlex, similarity >= 0.72)
  if (extracted.metaTitle) {
    const titleMeta = await searchMetadataByTitle(extracted.metaTitle);
    if (titleMeta) {
      return {
        ...titleMeta,
        slug: titleMeta.slug || fallbackSlug,
      };
    }
  }

  return {
    slug: arxivId ? slugifyPaperId(arxivId) : fallbackSlug,
    title: localTitle,
    authors: extracted.metaAuthors,
    year: null,
    venue: '',
    arxivId,
    doi,
    abstract: '',
  };
}
