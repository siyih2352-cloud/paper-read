import type { WikilinkTarget } from '../../shared/types';
import { sanitizeRenderedHtml } from '../../shared/html-sanitize';
import { renderMarkdownWithLinksAndMath } from './markdown';

export interface SplitFrontmatterResult {
  frontmatter: string;
  body: string;
}

const FRONTMATTER_RE = /^(---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$))/;

export function splitFrontmatter(markdown: string): SplitFrontmatterResult {
  const match = FRONTMATTER_RE.exec(markdown || '');
  if (!match) {
    return { frontmatter: '', body: markdown || '' };
  }
  const frontmatter = match[1];
  const rest = markdown.slice(frontmatter.length).replace(/^\r?\n/, '');
  return { frontmatter, body: rest };
}

export function joinFrontmatter(frontmatter: string, body: string): string {
  const cleanBody = body.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trimEnd();
  if (!frontmatter) return cleanBody ? `${cleanBody}\n` : '';
  const fm = frontmatter.endsWith('\n') ? frontmatter : `${frontmatter}\n`;
  return cleanBody ? `${fm}\n${cleanBody}\n` : fm;
}

function escapeHtmlAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Convert Markdown body (without YAML frontmatter) into clean rich-text HTML suitable for
 * a WYSIWYG contentEditable editor, preserving lossless metadata on images, jump links,
 * wikilinks, and LaTeX math tokens so serializing back to Markdown never loses syntax or
 * embeds base64 image data URIs.
 */
export function markdownBodyToRichHtml(
  body: string,
  links: WikilinkTarget[] = []
): string {
  const trimmed = (body || '').trim();
  if (!trimmed) {
    return '<p><br></p>';
  }

  // Protect raw LaTeX expressions before rendering so we can stamp `data-math-raw`
  const mathTokens: Array<{ placeholder: string; raw: string; display: boolean }> = [];
  let protectedBody = body.replace(/\r\n/g, '\n');

  // Protect fenced code blocks first so `$` inside code is untouched
  const codeFences: string[] = [];
  protectedBody = protectedBody.replace(/```[\s\S]*?```/g, (m) => {
    const idx = codeFences.length;
    codeFences.push(m);
    return `@@PR_CODEFENCE_${idx}@@`;
  });

  // Protect display math $$...$$
  protectedBody = protectedBody.replace(/\$\$([\s\S]+?)\$\$/g, (full) => {
    const idx = mathTokens.length;
    const placeholder = `@@PR_MATH_${idx}@@`;
    mathTokens.push({ placeholder, raw: full, display: true });
    return placeholder;
  });

  // Protect inline math $...$ (avoid escaped \$ and pure currency like $100)
  protectedBody = protectedBody.replace(
    /(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)\$/g,
    (full, inner: string) => {
      if (/^\d+(?:[.,]\d+)?$/.test(inner.trim())) return full;
      const idx = mathTokens.length;
      const placeholder = `@@PR_MATH_${idx}@@`;
      mathTokens.push({ placeholder, raw: full, display: false });
      return placeholder;
    }
  );

  // Restore code fences
  protectedBody = protectedBody.replace(
    /@@PR_CODEFENCE_(\d+)@@/g,
    (_, i) => codeFences[Number(i)] || ''
  );

  // Record original image src attributes so we can preserve relative paths & paperread://region URIs
  const imgSrcMap: string[] = [];
  protectedBody = protectedBody.replace(
    /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
    (full, _alt: string, src: string) => {
      imgSrcMap.push(src);
      return full;
    }
  );

  let html = renderMarkdownWithLinksAndMath(protectedBody, links);

  // Restore protected math tokens wrapped with data-math-raw so serialization is 100% lossless
  for (const tok of mathTokens) {
    const renderedMath = renderMarkdownWithLinksAndMath(tok.raw, []);
    const innerHtml = renderedMath
      .replace(/^<p>/, '')
      .replace(/<\/p>\s*$/, '')
      .trim();
    const wrapped = tok.display
      ? `<div class="rich-math-block" contenteditable="false" data-math-raw="${escapeHtmlAttr(tok.raw)}">${innerHtml}</div>`
      : `<span class="rich-math-inline" contenteditable="false" data-math-raw="${escapeHtmlAttr(tok.raw)}">${innerHtml}</span>`;
    html = html.split(tok.placeholder).join(wrapped);
  }

  // Stamp data-md-src on every <img> so live data-URI hydration never corrupts saved Markdown
  let imgCursor = 0;
  html = html.replace(/<img\b([^>]*?)>/gi, (tag, attrs: string) => {
    const originalSrc = imgSrcMap[imgCursor++];
    const srcMatch = /\bsrc="([^"]*)"/i.exec(attrs);
    const mdSrc = originalSrc || (srcMatch ? srcMatch[1] : '');
    if (/\bdata-md-src=/i.test(attrs)) return tag;
    return `<img data-md-src="${escapeHtmlAttr(mdSrc)}"${attrs}>`;
  });

  return sanitizeRenderedHtml(html) || '<p><br></p>';
}

function normalizeInlineWhitespace(text: string): string {
  return text.replace(/\u00a0/g, ' ');
}

function serializeInline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return normalizeInlineWhitespace(node.nodeValue || '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  // Lossless math token
  const mathRaw = el.getAttribute('data-math-raw');
  if (mathRaw) {
    return mathRaw;
  }

  if (tag === 'br') {
    return '\n';
  }

  if (tag === 'img') {
    const alt = (el.getAttribute('alt') || '').replace(/\]/g, '\\]');
    const mdSrc =
      el.getAttribute('data-md-src') ||
      (el.getAttribute('data-region-id')
        ? `paperread://region?id=${encodeURIComponent(el.getAttribute('data-region-id') || '')}${
            el.getAttribute('data-region-paper')
              ? `&paper=${encodeURIComponent(el.getAttribute('data-region-paper') || '')}`
              : ''
          }`
        : el.getAttribute('src') || '');
    if (!mdSrc || mdSrc.startsWith('data:')) return alt ? `![${alt}]()` : '';
    return `![${alt}](${mdSrc})`;
  }

  if (tag === 'a') {
    const wikiRaw = el.getAttribute('data-wikilink-raw');
    if (wikiRaw) {
      return `[[${wikiRaw}]]`;
    }
    const text = serializeChildrenInline(el).trim();
    const jumpPage = el.getAttribute('data-jump-page');
    if (jumpPage) {
      const jumpPaper = el.getAttribute('data-jump-paper');
      const jumpMark = el.getAttribute('data-jump-mark');
      const qs = new URLSearchParams();
      if (jumpPaper) qs.set('paper', jumpPaper);
      qs.set('page', jumpPage);
      if (jumpMark) qs.set('mark', jumpMark);
      return `[${text || `p.${jumpPage}`}](paperread://jump?${qs.toString()})`;
    }
    const href = el.getAttribute('href') || '';
    if (!href || href === '#') return text;
    return `[${text || href}](${href})`;
  }

  if (tag === 'strong' || tag === 'b') {
    const inner = serializeChildrenInline(el);
    if (!inner.trim()) return inner;
    const lead = inner.match(/^\s*/)?.[0] || '';
    const trail = inner.match(/\s*$/)?.[0] || '';
    return `${lead}**${inner.trim()}**${trail}`;
  }

  if (tag === 'em' || tag === 'i') {
    const inner = serializeChildrenInline(el);
    if (!inner.trim()) return inner;
    const lead = inner.match(/^\s*/)?.[0] || '';
    const trail = inner.match(/\s*$/)?.[0] || '';
    return `${lead}*${inner.trim()}*${trail}`;
  }

  if (tag === 'del' || tag === 's' || tag === 'strike') {
    const inner = serializeChildrenInline(el);
    if (!inner.trim()) return inner;
    const lead = inner.match(/^\s*/)?.[0] || '';
    const trail = inner.match(/\s*$/)?.[0] || '';
    return `${lead}~~${inner.trim()}~~${trail}`;
  }

  if (tag === 'code') {
    const raw = el.textContent || '';
    if (!raw) return '';
    const fence = raw.includes('`') ? '``' : '`';
    return `${fence}${raw}${fence}`;
  }

  if (tag === 'span' || tag === 'mark' || tag === 'u' || tag === 'sub' || tag === 'sup') {
    return serializeChildrenInline(el);
  }

  return serializeChildrenInline(el);
}

function serializeChildrenInline(el: HTMLElement): string {
  let out = '';
  el.childNodes.forEach((child) => {
    out += serializeInline(child);
  });
  return out;
}

function serializeList(listEl: HTMLElement, ordered: boolean, depth = 0): string {
  const lines: string[] = [];
  let idx = 1;
  const indent = '  '.repeat(depth);

  Array.from(listEl.children).forEach((child) => {
    if (child.tagName.toLowerCase() !== 'li') return;
    const li = child as HTMLElement;
    const nestedLists: string[] = [];
    let inlineText = '';

    li.childNodes.forEach((n) => {
      if (n.nodeType === Node.ELEMENT_NODE) {
        const t = (n as HTMLElement).tagName.toLowerCase();
        if (t === 'ul') {
          nestedLists.push(serializeList(n as HTMLElement, false, depth + 1));
          return;
        }
        if (t === 'ol') {
          nestedLists.push(serializeList(n as HTMLElement, true, depth + 1));
          return;
        }
        if (t === 'p' || t === 'div') {
          const piece = serializeChildrenInline(n as HTMLElement).trim();
          if (piece) inlineText = inlineText ? `${inlineText} ${piece}` : piece;
          return;
        }
      }
      inlineText += serializeInline(n);
    });

    const prefix = ordered ? `${idx++}. ` : '- ';
    lines.push(`${indent}${prefix}${inlineText.replace(/\n+/g, ' ').trim()}`);
    for (const sub of nestedLists) {
      if (sub) lines.push(sub);
    }
  });

  return lines.join('\n');
}

function serializeTable(tableEl: HTMLElement): string {
  const rows: string[][] = [];
  const trs = tableEl.querySelectorAll('tr');
  trs.forEach((tr) => {
    const cells: string[] = [];
    tr.querySelectorAll('th, td').forEach((cell) => {
      const txt = serializeChildrenInline(cell as HTMLElement)
        .replace(/\|/g, '\\|')
        .replace(/\n+/g, ' ')
        .trim();
      cells.push(txt);
    });
    if (cells.length > 0) rows.push(cells);
  });
  if (rows.length === 0) return '';

  const colCount = Math.max(...rows.map((r) => r.length));
  const padRow = (r: string[]) => {
    const padded = [...r];
    while (padded.length < colCount) padded.push('');
    return `| ${padded.join(' | ')} |`;
  };

  const header = padRow(rows[0]);
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
  const body = rows.slice(1).map(padRow);
  return [header, sep, ...body].join('\n');
}

function serializeBlock(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const txt = normalizeInlineWhitespace(node.nodeValue || '').trim();
    return txt;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  const mathRaw = el.getAttribute('data-math-raw');
  if (mathRaw) return mathRaw;

  if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6') {
    const level = Number(tag.slice(1));
    const text = serializeChildrenInline(el).replace(/\n+/g, ' ').trim();
    return text ? `${'#'.repeat(level)} ${text}` : '';
  }

  if (tag === 'hr') return '---';

  if (tag === 'pre') {
    const codeEl = el.querySelector('code');
    const className = codeEl?.className || '';
    const langMatch = /language-([a-zA-Z0-9_-]+)/.exec(className);
    const lang = langMatch ? langMatch[1] : '';
    const raw = (codeEl ? codeEl.textContent : el.textContent) || '';
    return `\`\`\`${lang}\n${raw.replace(/\n$/, '')}\n\`\`\``;
  }

  if (tag === 'blockquote') {
    const inner = serializeBlocks(el);
    if (!inner) return '';
    return inner
      .split('\n')
      .map((line) => (line.trim() ? `> ${line}` : '>'))
      .join('\n');
  }

  if (tag === 'ul') return serializeList(el, false, 0);
  if (tag === 'ol') return serializeList(el, true, 0);
  if (tag === 'table') return serializeTable(el);

  if (tag === 'figure') {
    const img = el.querySelector('img');
    if (!img) return '';
    const figcap = el.querySelector('figcaption');
    if (figcap) {
      const latestCaption = normalizeInlineWhitespace(figcap.textContent || '')
        .replace(/\s+/g, ' ')
        .trim();
      img.setAttribute('alt', latestCaption);
    }
    return serializeInline(img);
  }

  if (tag === 'p' || tag === 'div') {
    // If a div wraps nested block elements (e.g. browser paste), recurse blocks
    const hasBlockChild = Array.from(el.children).some((c) =>
      /^(p|div|h[1-6]|ul|ol|blockquote|pre|table|hr|figure)$/i.test(c.tagName)
    );
    if (hasBlockChild) {
      return serializeBlocks(el);
    }
    const text = serializeChildrenInline(el)
      .replace(/^\n+|\n+$/g, '')
      .trimEnd();
    return text;
  }

  return serializeInline(el).trim();
}

function serializeBlocks(container: HTMLElement): string {
  const blocks: string[] = [];
  let inlineBuffer = '';

  const flushInline = () => {
    const trimmed = inlineBuffer.trim();
    if (trimmed) blocks.push(trimmed);
    inlineBuffer = '';
  };

  container.childNodes.forEach((child) => {
    if (
      child.nodeType === Node.ELEMENT_NODE &&
      /^(p|div|h[1-6]|ul|ol|blockquote|pre|table|hr|figure)$/i.test(
        (child as HTMLElement).tagName
      )
    ) {
      flushInline();
      const b = serializeBlock(child);
      if (b) blocks.push(b);
    } else {
      inlineBuffer += serializeInline(child);
    }
  });

  flushInline();
  return blocks.join('\n\n');
}

/**
 * Serialize the rich-text contentEditable DOM back into clean standard Markdown.
 */
export function richHtmlToMarkdownBody(root: HTMLElement): string {
  return serializeBlocks(root).replace(/\n{3,}/g, '\n\n').trim();
}
