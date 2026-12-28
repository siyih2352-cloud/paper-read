import { marked } from 'marked';
import type { WikilinkTarget } from '../../shared/types';
import { renderLatexToMathML } from '../../shared/latex';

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

  return html;
}
