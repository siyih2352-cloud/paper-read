import type { PaperRecord, PluginSettings } from '../shared/types.js';
import { runAiCompletion, summarizeAiEngine } from './ai-engine.js';
import type { VaultEngine } from './vault.js';

const GENERIC_STOP_TAGS = new Set([
  'computer science',
  'artificial intelligence',
  'medicine',
  'biology',
  'physics',
  'mathematics',
  'engineering',
  'science',
  'research',
  'paper',
  'article',
  'study',
  'method',
  'model',
  'models',
  'algorithm',
  'algorithms',
  'data',
  'analysis',
  'system',
  'systems',
  'performance',
  'evaluation',
  'framework',
  'approach',
  'deep learning',
  'machine learning',
  'neural network',
  'neural networks',
  '论文',
  '研究',
  '方法',
  '模型',
  '算法',
  '综述',
]);

const ARXIV_CATEGORY_TAG_MAP: Record<string, string> = {
  'cs.cl': 'NLP',
  'cs.cv': 'CV',
  'cs.lg': 'ML',
  'cs.ai': 'AI',
  'cs.ro': 'Robotics',
  'cs.ir': 'IR',
  'cs.se': 'SE',
  'cs.dc': 'Distributed Systems',
  'cs.cr': 'Security',
  'cs.hc': 'HCI',
  'cs.db': 'Database',
  'cs.ne': 'Neural Computing',
  'stat.ml': 'ML',
  'q-bio.gn': 'Genomics',
  'q-bio.bm': 'Biomolecules',
  'q-bio.nc': 'Neuroscience',
  'q-bio.qm': 'Quantitative Biology',
  'physics.med-ph': 'Medical Physics',
};

export function normalizeAndAlignTags(
  candidates: string[],
  existingVaultTags: string[],
  maxCount = 4
): string[] {
  const existingByLower = new Map<string, string>();
  for (const t of existingVaultTags) {
    const clean = t.trim();
    if (clean) existingByLower.set(clean.toLowerCase(), clean);
  }

  const out: string[] = [];
  const seen = new Set<string>();

  for (const raw of candidates) {
    let tag = raw
      .replace(/^#+/, '')
      .replace(/["'`\[\]{}()]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!tag || tag.length < 2 || tag.length > 28) continue;
    const lower = tag.toLowerCase();
    if (GENERIC_STOP_TAGS.has(lower)) continue;

    // Prefer exact or case-insensitive reuse of an existing vault tag
    const reused = existingByLower.get(lower);
    if (reused) tag = reused;

    const dedupKey = tag.toLowerCase();
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    out.push(tag);
    if (out.length >= maxCount) break;
  }

  return out;
}

/**
 * Extract author-provided Keywords / Index Terms / 关键词 directly from PDF page 1 text.
 */
export function extractKeywordsFromPageText(pageText: string): string[] {
  if (!pageText) return [];
  const lines = pageText.split(/\r?\n/);
  let captured = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const m = line.match(
      /^(?:keywords?|key\s+words?|index\s+terms?|关键词|关键字)\s*[:：—–-]\s*(.+)$/i
    );
    if (m) {
      captured = m[1];
      // Grab at most one continuation line if it looks like part of keyword list
      if (i + 1 < lines.length) {
        const next = lines[i + 1].trim();
        if (
          next &&
          next.length < 110 &&
          !/^(1\.?\s+introduction|introduction|abstract|引言|一、)/i.test(next) &&
          /[,;·，；]/.test(next)
        ) {
          captured += ', ' + next;
        }
      }
      break;
    }
  }

  if (!captured) return [];
  return captured
    .replace(/\.$/, '')
    .split(/[,;·•，；、]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && s.length <= 32);
}

async function fetchMetadataTopicsOnline(paper: PaperRecord): Promise<string[]> {
  const tags: string[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7_000);

  try {
    // 1. If arXiv ID exists, inspect arXiv categories
    if (paper.arxivId) {
      try {
        const res = await fetch(
          `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(paper.arxivId)}`,
          {
            headers: { 'User-Agent': 'PaperRead-MCP/1.15' },
            signal: controller.signal,
          }
        );
        if (res.ok) {
          const xml = await res.text();
          const catMatches = [...xml.matchAll(/<category[^>]+term="([^"]+)"/g)];
          for (const cm of catMatches) {
            const code = cm[1].toLowerCase();
            if (ARXIV_CATEGORY_TAG_MAP[code]) {
              tags.push(ARXIV_CATEGORY_TAG_MAP[code]);
            }
          }
        }
      } catch {
        // non-fatal
      }
    }

    // 2. OpenAlex topics/keywords (works for DOI or title across all disciplines)
    const oaUrl = paper.doi
      ? `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(paper.doi)}`
      : paper.title && paper.title.length >= 10
        ? `https://api.openalex.org/works?search=${encodeURIComponent(paper.title)}&per-page=1`
        : '';
    if (oaUrl) {
      try {
        const res = await fetch(oaUrl, {
          headers: { 'User-Agent': 'PaperRead-MCP/1.15' },
          signal: controller.signal,
        });
        if (res.ok) {
          const raw = (await res.json()) as {
            results?: Array<{
              keywords?: Array<{ display_name?: string }>;
              topics?: Array<{ display_name?: string }>;
              concepts?: Array<{ display_name?: string; level?: number }>;
            }>;
            keywords?: Array<{ display_name?: string }>;
            topics?: Array<{ display_name?: string }>;
            concepts?: Array<{ display_name?: string; level?: number }>;
          };
          const work = Array.isArray(raw.results) ? raw.results[0] : raw;
          if (work) {
            for (const kw of work.keywords || []) {
              if (kw.display_name) tags.push(kw.display_name);
            }
            for (const tp of (work.topics || []).slice(0, 3)) {
              if (tp.display_name) tags.push(tp.display_name);
            }
            for (const c of (work.concepts || []).filter((x) => (x.level ?? 0) >= 2).slice(0, 4)) {
              if (c.display_name) tags.push(c.display_name);
            }
          }
        }
      } catch {
        // non-fatal
      }
    }
  } finally {
    clearTimeout(timer);
  }

  return tags;
}

export function parseAiTagsJson(rawText: string): string[] {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();

  const tryParse = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };

  let parsed = tryParse(cleaned);
  if (!parsed) {
    const arrMatch = cleaned.match(/\[[\s\S]*\]/);
    if (arrMatch) parsed = tryParse(arrMatch[0]);
  }
  if (!parsed) {
    const objMatch = cleaned.match(/\{[\s\S]*\}/);
    if (objMatch) parsed = tryParse(objMatch[0]);
  }

  if (Array.isArray(parsed)) {
    return parsed.map((x) => String(x).trim()).filter(Boolean);
  }
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { tags?: unknown }).tags)) {
    return (parsed as { tags: unknown[] }).tags.map((x) => String(x).trim()).filter(Boolean);
  }
  return cleaned
    .split(/[,，;\n]+/)
    .map((s) => s.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter((s) => s.length >= 2 && s.length <= 28);
}

/**
 * Generate 2–4 concise, consistent tags for a paper using:
 *  1) Local AI engine (when ready): title + abstract/page1 + existing vault tags (preferring reuse).
 *  2) Zero-cost metadata fallback: PDF page 1 Keywords + OpenAlex topics/keywords + arXiv category map.
 */
export async function generateAutoTagsForPaper(params: {
  vault: VaultEngine;
  settings: PluginSettings;
  paper: PaperRecord;
}): Promise<{ tags: string[]; source: string }> {
  const { vault, settings, paper } = params;
  const existingVaultTags = vault.listAllTags();

  let page1Text = '';
  if (paper.hasPdf && paper.pageCount > 0) {
    try {
      const p1 = vault.readPaperPages(paper.paperId, '1');
      page1Text = p1.pages[0]?.text || '';
    } catch {
      // ignore
    }
  }

  // Tier 1: Local AI Engine (subscription CLI / OpenAI / Ollama)
  const engineSummary = summarizeAiEngine(settings, { probeVersions: false });
  if (engineSummary.ready) {
    try {
      const systemPrompt = [
        'You assign 2 to 4 concise, high-signal research tags to an academic paper for a personal knowledge base.',
        'Rules:',
        '- Prefer REUSING exact tags from the user\'s existing tag vocabulary whenever semantically equivalent (avoid creating near-duplicates).',
        '- Mix concise English technical acronyms/terms (e.g. LLM, KV-Cache, RAG, Diffusion, Transformer) and concise Chinese domain terms (e.g. 哮喘, 单细胞, 气道炎症) naturally based on field convention.',
        '- Ban overly generic tags ("Computer Science", "Deep Learning", "Research", "Model", "论文").',
        '- Output STRICT JSON ONLY: {"tags":["tag1","tag2","tag3"]}',
      ].join('\n');

      const userPrompt = [
        `Title: ${paper.title}`,
        paper.titleZh ? `Title (ZH): ${paper.titleZh}` : '',
        paper.venue ? `Venue: ${paper.venue}` : '',
        paper.topic ? `Folder: ${paper.topic}` : '',
        paper.abstract
          ? `Abstract:\n${paper.abstract.slice(0, 1200)}`
          : page1Text
            ? `Page 1 excerpt:\n${page1Text.slice(0, 1200)}`
            : '',
        existingVaultTags.length > 0
          ? `User Existing Vault Tags (prefer reusing these): ${existingVaultTags.slice(0, 60).join(', ')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');

      const completion = await runAiCompletion({
        settings,
        systemPrompt,
        userPrompt,
        shortDirective:
          'Read the paper metadata on stdin and output ONLY the strict JSON object {"tags":[...]} with 2-4 concise tags.',
        timeoutMs: 35_000,
      });

      const parsed = parseAiTagsJson(completion.text);
      const aligned = normalizeAndAlignTags(parsed, existingVaultTags, 4);
      if (aligned.length > 0) {
        return { tags: aligned, source: completion.providerLabel };
      }
    } catch {
      // Fall through cleanly to metadata fallback
    }
  }

  // Tier 2: Zero-cost metadata extraction (PDF Keywords -> OpenAlex/arXiv -> Topic fallback)
  const rawCandidates: string[] = [];
  rawCandidates.push(...extractKeywordsFromPageText(page1Text));

  if (rawCandidates.length < 3) {
    const online = await fetchMetadataTopicsOnline(paper);
    rawCandidates.push(...online);
  }

  if (paper.topic) {
    for (const seg of paper.topic.split('/')) {
      if (seg.trim()) rawCandidates.push(seg.trim());
    }
  }

  const aligned = normalizeAndAlignTags(rawCandidates, existingVaultTags, 4);
  return {
    tags: aligned,
    source: aligned.length > 0 ? 'metadata' : 'none',
  };
}
