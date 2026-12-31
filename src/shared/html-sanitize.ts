/**
 * Zero-dependency, single-pass HTML whitelist sanitizer for PaperRead Markdown,
 * MathML formulas, rich-text WYSIWYG notes, and AI chat bubbles.
 *
 * Strictly enforces CSP-safe rendering:
 * - Drops dangerous container elements (<script>, <style>, <iframe>, <svg>, <object>, etc.) AND their inner content.
 * - Strips form/control/metadata HTML tags (<input>, <form>, <button>, <meta>, <link>, etc.).
 * - Blocks all `on*` event attributes and `javascript:` / `vbscript:` / `data:text/*` / `data:image/svg+xml` URLs (including HTML-entity & control-char obfuscation).
 * - Preserves safe typography tags, MathML formula tags, and PaperRead's `data-jump-*`, `data-wikilink-*`, `data-region-*`, `data-math-raw`, and `data-md-src` attributes.
 * - Escapes unknown non-HTML pseudo-tags (such as `<bos>`, `<eos>`, `<unk>` in ML/NLP papers) into visible `&lt;...&gt;` text rather than silently deleting researcher prose.
 */

const VOID_TAGS = new Set(['br', 'hr', 'img']);

const HTML_SAFE_TAGS = new Set([
  'p',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'strike',
  'ins',
  'mark',
  'small',
  'sub',
  'sup',
  'code',
  'pre',
  'kbd',
  'samp',
  'var',
  'blockquote',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'a',
  'img',
  'figure',
  'figcaption',
  'span',
  'div',
  'details',
  'summary',
]);

const MATHML_TAGS = new Set([
  'math',
  'semantics',
  'mrow',
  'mi',
  'mn',
  'mo',
  'mtext',
  'mspace',
  'ms',
  'mfrac',
  'msqrt',
  'mroot',
  'mstyle',
  'mpadded',
  'mphantom',
  'mfenced',
  'menclose',
  'msub',
  'msup',
  'msubsup',
  'munder',
  'mover',
  'munderover',
  'mtable',
  'mtr',
  'mtd',
  'annotation',
]);

const DROP_WITH_CONTENT_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'applet',
  'svg',
  'template',
  'noscript',
  'noembed',
  'noframes',
  'frame',
  'frameset',
  'title',
  'xmp',
  'plaintext',
]);

const STRIP_TAG_ONLY_HTML = new Set([
  'html',
  'head',
  'body',
  'base',
  'link',
  'meta',
  'form',
  'input',
  'button',
  'select',
  'option',
  'optgroup',
  'textarea',
  'label',
  'fieldset',
  'legend',
  'datalist',
  'output',
  'progress',
  'meter',
  'audio',
  'video',
  'source',
  'track',
  'canvas',
  'map',
  'area',
  'dialog',
  'portal',
  'slot',
  'marquee',
  'blink',
  'bgsound',
  'keygen',
  'isindex',
  'param',
  'colgroup',
  'col',
]);

const GLOBAL_ALLOWED_ATTRS = new Set([
  'class',
  'title',
  'dir',
  'lang',
  'align',
  'role',
  'aria-hidden',
  'aria-label',
  'contenteditable',
  'data-math-raw',
  'data-md-src',
  'data-wikilink-raw',
  'data-wikilink-type',
  'data-wikilink-target',
  'data-region-paper',
  'data-region-id',
  'data-region-page',
  'data-jump-page',
  'data-jump-paper',
  'data-jump-mark',
]);

const MATHML_ALLOWED_ATTRS = new Set([
  'xmlns',
  'display',
  'mathvariant',
  'stretchy',
  'fence',
  'separator',
  'accent',
  'accentunder',
  'columnalign',
  'rowspacing',
  'columnspacing',
  'displaystyle',
  'scriptlevel',
  'linethickness',
  'lspace',
  'rspace',
  'minsize',
  'maxsize',
  'movablelimits',
  'symmetric',
  'voffset',
  'width',
  'height',
  'depth',
  'encoding',
  'rowspan',
  'columnspan',
]);

function escapeHtmlText(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttrValue(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);?/g, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : '';
    })
    .replace(/&#([0-9]+);?/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : '';
    })
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function normalizeUrlForSchemeCheck(decoded: string): string {
  // Strip ASCII control chars & whitespace used to bypass scheme checks (e.g. "java\nscript:")
  return decoded.replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
}

export function isSafeLinkUrl(rawHref: string): boolean {
  const decoded = decodeHtmlEntities(rawHref).trim();
  if (!decoded) return false;
  if (decoded.startsWith('#')) return true;
  const compact = normalizeUrlForSchemeCheck(decoded);
  if (
    compact.startsWith('http://') ||
    compact.startsWith('https://') ||
    compact.startsWith('mailto:') ||
    compact.startsWith('paperread://')
  ) {
    return true;
  }
  // Relative path without any scheme colon before first slash/query/hash
  const colonIdx = compact.indexOf(':');
  if (colonIdx === -1) return true;
  const slashIdx = compact.search(/[/?#]/);
  return slashIdx !== -1 && slashIdx < colonIdx;
}

export function isSafeImageUrl(rawSrc: string): boolean {
  const decoded = decodeHtmlEntities(rawSrc).trim();
  if (!decoded) return false;
  const compact = normalizeUrlForSchemeCheck(decoded);
  if (
    compact.startsWith('http://') ||
    compact.startsWith('https://') ||
    compact.startsWith('paperread://')
  ) {
    return true;
  }
  // Allow only raster data:image/* URIs (explicitly excludes data:image/svg+xml)
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]+$/i.test(compact)) {
    return true;
  }
  const colonIdx = compact.indexOf(':');
  if (colonIdx === -1) return true;
  const slashIdx = compact.search(/[/?#]/);
  return slashIdx !== -1 && slashIdx < colonIdx;
}

interface ParsedAttr {
  name: string;
  value: string;
}

function parseTagAttributes(attrSource: string): ParsedAttr[] {
  const attrs: ParsedAttr[] = [];
  const len = attrSource.length;
  let i = 0;

  while (i < len) {
    while (i < len && /[\s/]/.test(attrSource[i])) i++;
    if (i >= len) break;

    const nameStart = i;
    while (i < len && !/[\s=/<>]/.test(attrSource[i])) i++;
    const rawName = attrSource.slice(nameStart, i).toLowerCase();
    if (!rawName) {
      i++;
      continue;
    }

    while (i < len && /\s/.test(attrSource[i])) i++;
    let rawVal = '';
    if (i < len && attrSource[i] === '=') {
      i++;
      while (i < len && /\s/.test(attrSource[i])) i++;
      if (i < len && (attrSource[i] === '"' || attrSource[i] === "'")) {
        const quote = attrSource[i++];
        const valStart = i;
        while (i < len && attrSource[i] !== quote) i++;
        rawVal = attrSource.slice(valStart, i);
        if (i < len && attrSource[i] === quote) i++;
      } else {
        const valStart = i;
        while (i < len && !/\s/.test(attrSource[i])) i++;
        rawVal = attrSource.slice(valStart, i);
      }
    }

    attrs.push({ name: rawName, value: decodeHtmlEntities(rawVal) });
  }

  return attrs;
}

function sanitizeAllowedAttributes(tag: string, rawAttrSegment: string): string {
  const parsed = parseTagAttributes(rawAttrSegment);
  if (parsed.length === 0) return '';

  const isMathTag = MATHML_TAGS.has(tag);
  const kept = new Map<string, string>();

  for (const { name, value } of parsed) {
    if (!/^[a-z0-9:-]+$/.test(name)) continue;
    if (
      name.startsWith('on') ||
      name === 'style' ||
      name === 'srcdoc' ||
      name === 'formaction' ||
      name.startsWith('xlink:')
    ) {
      continue;
    }

    if (GLOBAL_ALLOWED_ATTRS.has(name)) {
      if (name === 'contenteditable') {
        if (value === 'true' || value === 'false') kept.set(name, value);
        continue;
      }
      kept.set(name, value);
      continue;
    }

    if (isMathTag && MATHML_ALLOWED_ATTRS.has(name)) {
      if (name === 'xmlns' && value !== 'http://www.w3.org/1998/Math/MathML') {
        continue;
      }
      kept.set(name, value);
      continue;
    }

    if (tag === 'a') {
      if (name === 'href') {
        if (isSafeLinkUrl(value)) kept.set('href', value.trim());
      } else if (name === 'target' && (value === '_blank' || value === '_self')) {
        kept.set('target', value);
      } else if (name === 'rel') {
        kept.set('rel', value);
      }
      continue;
    }

    if (tag === 'img') {
      if (name === 'src') {
        if (isSafeImageUrl(value)) kept.set('src', value.trim());
      } else if (
        name === 'alt' ||
        name === 'width' ||
        name === 'height' ||
        name === 'loading'
      ) {
        kept.set(name, value);
      }
      continue;
    }

    if ((tag === 'td' || tag === 'th') && (name === 'colspan' || name === 'rowspan' || name === 'scope')) {
      kept.set(name, value);
      continue;
    }

    if ((tag === 'ol' || tag === 'li') && (name === 'start' || name === 'value' || name === 'type')) {
      kept.set(name, value);
      continue;
    }

    if (tag === 'details' && name === 'open') {
      kept.set('open', '');
    }
  }

  if (tag === 'a' && kept.get('target') === '_blank') {
    kept.set('rel', 'noopener noreferrer');
  }

  if (kept.size === 0) return '';
  let out = '';
  for (const [k, v] of kept.entries()) {
    out += ` ${k}="${escapeAttrValue(v)}"`;
  }
  return out;
}

function findTagEndRespectingQuotes(html: string, startAfterLt: number): number {
  const len = html.length;
  let quote: string | null = null;
  for (let i = startAfterLt; i < len; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function findMatchingCloseTagEnd(
  html: string,
  searchFrom: number,
  lowerTag: string
): number {
  const closePattern = new RegExp(`<\\s*\\/\\s*${lowerTag}(?=[\\s>/])[^>]*>`, 'gi');
  closePattern.lastIndex = searchFrom;
  const m = closePattern.exec(html);
  return m ? m.index + m[0].length : html.length;
}

export function sanitizeRenderedHtml(html: string): string {
  if (!html) return '';
  const len = html.length;
  const out: string[] = [];
  let i = 0;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      out.push(html.slice(i));
      break;
    }
    if (lt > i) {
      out.push(html.slice(i, lt));
    }

    // 1. HTML comments <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const commentEnd = html.indexOf('-->', lt + 4);
      i = commentEnd === -1 ? len : commentEnd + 3;
      continue;
    }

    // 2. Doctype / CDATA / processing instructions <! ... > or <? ... >
    const nextCh = html[lt + 1] || '';
    if (nextCh === '!' || nextCh === '?') {
      const declEnd = html.indexOf('>', lt + 2);
      i = declEnd === -1 ? len : declEnd + 1;
      continue;
    }

    // 3. Parse optional closing slash + tag name
    let cursor = lt + 1;
    let isClosing = false;
    if (html[cursor] === '/') {
      isClosing = true;
      cursor++;
    }

    if (!/[a-zA-Z]/.test(html[cursor] || '')) {
      // Bare `<` in text (e.g. "p < 0.05")
      out.push('&lt;');
      i = lt + 1;
      continue;
    }

    const nameStart = cursor;
    while (cursor < len && /[a-zA-Z0-9:-]/.test(html[cursor])) {
      cursor++;
    }
    const lowerTag = html.slice(nameStart, cursor).toLowerCase();
    const boundaryCh = html[cursor] || '';
    if (boundaryCh && !/[\s/>]/.test(boundaryCh)) {
      out.push('&lt;');
      i = lt + 1;
      continue;
    }

    const gt = findTagEndRespectingQuotes(html, cursor);
    if (gt === -1) {
      // Unclosed tag at EOF -> escape `<` so unclosed `<script` cannot execute
      out.push('&lt;');
      i = lt + 1;
      continue;
    }

    const rawAttrSegment = html.slice(cursor, gt);
    const isSelfClosing = /\/\s*$/.test(rawAttrSegment);

    // Tier A: Dangerous container tags (<script>, <style>, <iframe>, <svg>, etc.) -> drop tag AND inner content
    if (DROP_WITH_CONTENT_TAGS.has(lowerTag)) {
      if (isClosing || isSelfClosing) {
        i = gt + 1;
      } else {
        i = findMatchingCloseTagEnd(html, gt + 1, lowerTag);
      }
      continue;
    }

    // Tier B: Disallowed HTML control/layout tags (<input>, <form>, <button>, <meta>, etc.) -> strip tag
    if (STRIP_TAG_ONLY_HTML.has(lowerTag)) {
      i = gt + 1;
      continue;
    }

    // Tier C: Allowed safe HTML & MathML tags -> keep tag with sanitized whitelisted attributes
    if (HTML_SAFE_TAGS.has(lowerTag) || MATHML_TAGS.has(lowerTag)) {
      if (isClosing) {
        if (!VOID_TAGS.has(lowerTag)) {
          out.push(`</${lowerTag}>`);
        }
      } else {
        const cleanAttrs = sanitizeAllowedAttributes(lowerTag, rawAttrSegment);
        out.push(`<${lowerTag}${cleanAttrs}>`);
      }
      i = gt + 1;
      continue;
    }

    // Tier D: Unknown non-HTML token (e.g. `<bos>`, `<eos>`, `<unk>` in ML/NLP paper text) -> render inertly as escaped text
    out.push(escapeHtmlText(html.slice(lt, gt + 1)));
    i = gt + 1;
  }

  return out.join('');
}
