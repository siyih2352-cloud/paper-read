import type React from 'react';
import { marked } from 'marked';
import type { PaperRecord, VaultNoteSummary, WikilinkTarget } from '../../shared/types';
import { sanitizeRenderedHtml } from '../../shared/html-sanitize';
import { renderLatexToMathML } from '../../shared/latex';
import type { PaperReadHostBridge } from './mcp';

export function stripFrontmatter(md: string): string {
  return md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
}

function escapeHtmlAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Extracts $$...$$ display math and $...$ inline math outside code blocks/spans,
 * renders them to CSP-safe MathML, and restores placeholders after Markdown parsing.
 */
function protectMathExpressions(input: string): {
  text: string;
  placeholders: Map<string, string>;
} {
  const placeholders = new Map<string, string>();
  let counter = 0;
  const stash = (html: string) => {
    const key = `@@PRMATH${counter++}@@`;
    placeholders.set(key, html);
    return key;
  };

  // Temporarily shield fenced code blocks and inline code spans so `$VAR` in code is untouched
  const codeShield = new Map<string, string>();
  let codeCounter = 0;
  let working = input.replace(/```[\s\S]*?```|`[^`\n]+`/g, (m) => {
    const key = `@@PRCODE${codeCounter++}@@`;
    codeShield.set(key, m);
    return key;
  });

  // 1. Display math: $$...$$ (multi-line or single-line)
  working = working.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr: string) => {
    const rendered = renderLatexToMathML(expr, true);
    return `\n\n${stash(rendered)}\n\n`;
  });

  // 2. Inline math: $...$ (single line, non-empty, not starting/ending with space, not escaped \$)
  working = working.replace(
    /(^|[^\\$])\$(?!\s)([^\n$]+?)(?<!\s)\$(?!\$)/g,
    (_m, prefix: string, expr: string) => {
      // Avoid accidental currency pairs like "$100 to $200" (starts with digit + pure currency-like prose)
      if (/^\d[\d,.]*\s+[a-zA-Z\u4e00-\u9fff]/.test(expr)) {
        return `${prefix}$${expr}$`;
      }
      const rendered = renderLatexToMathML(expr, false);
      return `${prefix}${stash(rendered)}`;
    }
  );

  // Restore shielded code blocks/spans
  for (const [key, raw] of codeShield.entries()) {
    working = working.split(key).join(raw);
  }

  return { text: working, placeholders };
}

export function renderMarkdownWithLinksAndMath(
  markdown: string,
  links: WikilinkTarget[]
): string {
  const linkMap = new Map<string, WikilinkTarget>();
  for (const l of links) {
    linkMap.set(l.raw, l);
  }

  let body = stripFrontmatter(markdown);

  // Protect & render LaTeX math before marked touches underscores/asterisks
  const { text: mathProtected, placeholders } = protectMathExpressions(body);
  body = mathProtected;

  // Replace [[wikilinks]] with interactive anchor chips
  body = body.replace(/\[\[([^\[\]\n]+)\]\]/g, (_match, rawInner: string) => {
    const raw = rawInner.trim();
    const resolved = linkMap.get(raw);
    const label = resolved?.alias || raw.split('|')[0].trim();
    const status = resolved?.resolvedType || 'missing';
    const targetId = resolved?.targetId || '';
    const cls = status === 'missing' ? 'wikilink-chip missing' : 'wikilink-chip';
    return `<a href="#wikilink" class="${cls}" data-wikilink-raw="${escapeHtmlAttr(
      raw
    )}" data-wikilink-type="${escapeHtmlAttr(status)}" data-wikilink-target="${escapeHtmlAttr(
      targetId
    )}">${escapeHtmlAttr(label)}</a>`;
  });

  // Replace ![caption](paperread://region?paper=...&id=...) before marked parses
  body = body.replace(
    /!\[([^\]]*)\]\(paperread:\/\/region\?([^)\s]+)\)/g,
    (_m, alt: string, rawQuery: string) => {
      const params = new URLSearchParams(rawQuery.replace(/&amp;/g, '&'));
      const paper = params.get('paper') || '';
      const regionId = params.get('id') || '';
      if (!regionId) return _m;
      const cap = alt.trim();
      return `\n\n<figure class="pr-region-figure" data-region-paper="${escapeHtmlAttr(
        paper
      )}" data-region-id="${escapeHtmlAttr(regionId)}"><img class="pr-region-img" data-region-paper="${escapeHtmlAttr(
        paper
      )}" data-region-id="${escapeHtmlAttr(regionId)}" alt="${escapeHtmlAttr(
        cap || regionId
      )}" />${cap ? `<figcaption>${escapeHtmlAttr(cap)}</figcaption>` : ''}</figure>\n\n`;
    }
  );

  // Replace [label](paperread://jump?paper=...&page=X&mark=ID) and [p.X](paperread://jump?page=X)
  body = body.replace(
    /\[([^\]]+)\]\(paperread:\/\/jump\?([^)\s]+)\)/g,
    (_m, label: string, rawQuery: string) => {
      const normalizedQuery = rawQuery.replace(/&amp;/g, '&');
      const params = new URLSearchParams(normalizedQuery);
      const page = params.get('page') || '';
      const paper = params.get('paper') || '';
      const mark = params.get('mark') || '';
      if (!/^\d+$/.test(page)) return _m;
      return `<a href="#jump" class="page-cite-chip" data-jump-page="${escapeHtmlAttr(
        page
      )}" data-jump-paper="${escapeHtmlAttr(paper)}" data-jump-mark="${escapeHtmlAttr(
        mark
      )}">${escapeHtmlAttr(label)}</a>`;
    }
  );

  let html = marked.parse(body, { gfm: true, breaks: true }) as string;

  // Restore rendered MathML HTML
  for (const [key, rendered] of placeholders.entries()) {
    html = html.split(key).join(rendered);
  }

  return sanitizeRenderedHtml(html);
}

function resolvePaperIdFuzzy(
  rawRef: string,
  allPapers?: PaperRecord[]
): string | null {
  const clean = rawRef.trim().replace(/^\/+|\/+$/g, '').replace(/\/NOTES\.md$/i, '');
  if (!clean) return null;
  if (!allPapers || allPapers.length === 0) return clean;
  const exact = allPapers.find((p) => p.paperId === clean);
  if (exact) return exact.paperId;
  const lower = clean.toLowerCase();
  const hit = allPapers.find((p) => {
    const leaf = p.paperId.split('/').pop()?.toLowerCase() || '';
    return (
      p.paperId.toLowerCase() === lower ||
      leaf === lower ||
      (Boolean(p.arxivId) && p.arxivId.toLowerCase() === lower) ||
      p.title.toLowerCase() === lower
    );
  });
  return hit ? hit.paperId : clean;
}

/**
 * Shared delegated click handler for rendered Markdown containers (AiWorkbenchView,
 * PaperChatPanel, NotesPanel). Handles `[p.X](paperread://jump?...)` chips,
 * `[[wikilink]]` chips, and external `http(s)://` links uniformly.
 */
export async function handleInteractiveMarkdownClick(
  e: React.MouseEvent<HTMLElement>,
  opts: {
    currentPaperId?: string;
    allPapers?: PaperRecord[];
    allNotes?: VaultNoteSummary[];
    bridge: PaperReadHostBridge;
    onJumpToPage?: (page: number, markId?: string) => void;
    onOpenPaper?: (paperId: string, page?: number, markId?: string) => void;
    onOpenVaultNote?: (notePath: string) => void;
    onToast?: (msg: string) => void;
  }
): Promise<boolean> {
  const anchor = (e.target as HTMLElement | null)?.closest('a');
  if (!anchor) return false;

  // 1. Page citation jump chips (`data-jump-page`)
  const jumpPageAttr = anchor.getAttribute('data-jump-page');
  if (jumpPageAttr) {
    e.preventDefault();
    const pageNum = Number.parseInt(jumpPageAttr, 10);
    if (!Number.isFinite(pageNum) || pageNum < 1) return true;
    const rawJumpPaper = anchor.getAttribute('data-jump-paper') || '';
    const markId = anchor.getAttribute('data-jump-mark') || undefined;
    const resolvedPaperId = rawJumpPaper
      ? resolvePaperIdFuzzy(rawJumpPaper, opts.allPapers)
      : null;

    if (
      resolvedPaperId &&
      opts.onOpenPaper &&
      (!opts.currentPaperId || resolvedPaperId !== opts.currentPaperId)
    ) {
      opts.onOpenPaper(resolvedPaperId, pageNum, markId);
    } else if (opts.onJumpToPage) {
      opts.onJumpToPage(pageNum, markId);
    } else if (opts.currentPaperId && opts.onOpenPaper) {
      opts.onOpenPaper(opts.currentPaperId, pageNum, markId);
    }
    return true;
  }

  // 2. [[Wikilink]] chips (`data-wikilink-raw`)
  const wikiRaw = anchor.getAttribute('data-wikilink-raw');
  if (wikiRaw) {
    e.preventDefault();
    const wikiType = anchor.getAttribute('data-wikilink-type') || '';
    const wikiTarget = anchor.getAttribute('data-wikilink-target') || '';

    if (wikiType === 'paper' && wikiTarget && opts.onOpenPaper) {
      opts.onOpenPaper(wikiTarget);
      return true;
    }
    if (wikiType === 'note' && wikiTarget && opts.onOpenVaultNote) {
      opts.onOpenVaultNote(wikiTarget);
      return true;
    }

    // Dynamic fallback when rendered without pre-resolved links array (e.g. AI chat bubbles)
    const stem = wikiRaw.split('|')[0].split('#')[0].trim();
    if (stem) {
      const lower = stem.toLowerCase().replace(/\.md$/i, '');
      const matchedPaper = opts.allPapers?.find((p) => {
        const leaf = p.paperId.split('/').pop()?.toLowerCase() || '';
        return (
          p.paperId.toLowerCase() === lower ||
          leaf === lower ||
          (Boolean(p.arxivId) && p.arxivId.toLowerCase() === lower) ||
          p.title.toLowerCase() === lower
        );
      });
      if (matchedPaper && opts.onOpenPaper) {
        opts.onOpenPaper(matchedPaper.paperId);
        return true;
      }

      const matchedNote = opts.allNotes?.find((n) => {
        const noExt = n.notePath.replace(/\.md$/i, '').toLowerCase();
        const leaf = noExt.split('/').pop() || '';
        return (
          n.notePath.toLowerCase() === stem.toLowerCase() ||
          noExt === lower ||
          leaf === lower ||
          n.title.toLowerCase() === lower
        );
      });
      if (matchedNote && opts.onOpenVaultNote) {
        opts.onOpenVaultNote(matchedNote.notePath);
        return true;
      }

      try {
        const resolved = await opts.bridge.callTool<WikilinkTarget>(
          'resolve_wikilink',
          { target: stem }
        );
        if (resolved?.resolvedType === 'paper' && resolved.targetId && opts.onOpenPaper) {
          opts.onOpenPaper(resolved.targetId);
          return true;
        }
        if (resolved?.resolvedType === 'note' && resolved.targetId && opts.onOpenVaultNote) {
          opts.onOpenVaultNote(resolved.targetId);
          return true;
        }
      } catch {
        // fall through
      }
    }
    opts.onToast?.(`未在文库中找到双链目标：${stem || wikiRaw}`);
    return true;
  }

  // 3. Fallback raw paperread://jump hrefs & external http(s) links
  const href = anchor.getAttribute('href') || '';
  if (href.startsWith('paperread://jump')) {
    e.preventDefault();
    try {
      const u = new URL(href);
      const rawPid = u.searchParams.get('paper') || '';
      const pg = Number.parseInt(u.searchParams.get('page') || '1', 10);
      const pageNum = Number.isFinite(pg) && pg >= 1 ? pg : 1;
      const pid = rawPid ? resolvePaperIdFuzzy(rawPid, opts.allPapers) : null;
      if (pid && opts.onOpenPaper && (!opts.currentPaperId || pid !== opts.currentPaperId)) {
        opts.onOpenPaper(pid, pageNum);
      } else if (opts.onJumpToPage) {
        opts.onJumpToPage(pageNum);
      }
    } catch {
      // ignore malformed URL
    }
    return true;
  }

  if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
    e.preventDefault();
    opts.bridge.openExternalLink(href);
    return true;
  }

  return false;
}
