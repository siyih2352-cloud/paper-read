import type { MarkRect, PaperRegion } from '../../shared/types';

export interface SentenceSpan {
  text: string;
  start: number;
  end: number;
}

const ABBREV_PATTERN =
  /(?:\b(?:Fig|Figs|Tab|Tabs|Eq|Eqs|Ref|Refs|Sec|Secs|Suppl|Ext|No|Nos|Vol|pp|vs|al|e\.g|i\.e|etc|Dr|Prof|Mr|Mrs|Ms|St|Jr|Sr|Jan|Feb|Mar|Apr|Aug|Sept|Sep|Oct|Nov|Dec|ca|approx|min|max|avg|cf|resp|dept|univ|inc|ltd|co)|\b[A-Z])$/i;

/**
 * Split academic text (English / Chinese / mixed) into clean sentences without
 * false breaks on Fig. 2, et al., e.g., i.e., p < 0.001, initials, or citations.
 */
export function splitAcademicSentences(text: string): SentenceSpan[] {
  const s = text;
  if (!s.trim()) return [];

  const spans: SentenceSpan[] = [];
  let start = 0;

  const pushSentence = (endIdx: number) => {
    let a = start;
    let b = endIdx;
    while (a < b && /\s/.test(s[a])) a++;
    while (b > a && /\s/.test(s[b - 1])) b--;
    if (b > a) {
      spans.push({ text: s.slice(a, b), start: a, end: b });
    }
    start = endIdx;
  };

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];

    // CJK sentence terminators
    if (ch === '。' || ch === '！' || ch === '？') {
      let end = i + 1;
      while (end < s.length && /[”’"'）\)】\]]/.test(s[end])) end++;
      pushSentence(end);
      i = end - 1;
      continue;
    }

    if (ch !== '.' && ch !== '!' && ch !== '?') continue;

    // Decimal number like 0.05 or version like 1.5
    if (
      ch === '.' &&
      i > 0 &&
      /\d/.test(s[i - 1]) &&
      i + 1 < s.length &&
      /\d/.test(s[i + 1])
    ) {
      continue;
    }

    // Ellipsis ...
    if (ch === '.' && (s[i + 1] === '.' || s[i - 1] === '.')) {
      continue;
    }

    // Protect academic abbreviations before '.'
    if (ch === '.') {
      const before = s.slice(Math.max(0, i - 16), i);
      if (ABBREV_PATTERN.test(before)) {
        continue;
      }
      // Inline e.g. / i.e. / U.S.A.
      if (i + 2 < s.length && /^[a-z]\./i.test(s.slice(i + 1, i + 3))) {
        continue;
      }
    }

    // Consume trailing closing quotes, parens, and superscript/bracket citation markers
    let end = i + 1;
    while (end < s.length) {
      const rest = s.slice(end);
      const citeMatch =
        rest.match(/^["'”’\)\]]+/) ||
        rest.match(/^\s*\$\s*\^\{[^}]+\}\s*\$/) ||
        rest.match(/^\s*\[\d+(?:\s*[-–,]\s*\d+)*\]/) ||
        rest.match(/^\s*\(\d+(?:\s*[-–,]\s*\d+)*\)/) ||
        rest.match(/^\d+(?:[-–,]\d+)*(?=\s+[A-Z\u4e00-\u9fff]|$)/);
      if (citeMatch) {
        end += citeMatch[0].length;
      } else {
        break;
      }
    }

    if (end >= s.length) {
      pushSentence(end);
      break;
    }

    const after = s.slice(end);
    if (/^\s+(?:[A-Z0-9"“‘'(\[$\u4e00-\u9fff])/.test(after)) {
      pushSentence(end);
      i = end - 1;
    }
  }

  if (start < s.length) {
    pushSentence(s.length);
  }

  return spans;
}

export function joinContinuedText(a: string, b: string): string {
  const left = a.trimEnd();
  const right = b.trimStart();
  if (!left) return right;
  if (!right) return left;
  if (/[a-zA-Z]-$/.test(left) && /^[a-z]/.test(right)) {
    return `${left.slice(0, -1)}${right}`;
  }
  return `${left} ${right}`;
}

export function collectLogicalParagraphChain(
  region: PaperRegion,
  regionsById: Map<string, PaperRegion>
): PaperRegion[] {
  const visited = new Set<string>();
  let head: PaperRegion = region;
  while (head.continuedFrom && !visited.has(head.continuedFrom)) {
    const prev = regionsById.get(head.continuedFrom);
    if (!prev) break;
    visited.add(head.id);
    head = prev;
  }

  const chain: PaperRegion[] = [];
  visited.clear();
  let cur: PaperRegion | undefined = head;
  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    chain.push(cur);
    cur = cur.continuedTo ? regionsById.get(cur.continuedTo) : undefined;
  }
  return chain;
}

export function buildStitchedParagraphText(
  chain: PaperRegion[]
): { text: string; pagesLabel: string; isStitched: boolean } {
  let text = '';
  for (const r of chain) {
    text = joinContinuedText(text, r.content);
  }
  const pages = Array.from(new Set(chain.map((r) => r.page)));
  const pagesLabel =
    pages.length > 1
      ? `p.${pages[0]}→p.${pages[pages.length - 1]}`
      : chain.length > 1
        ? `p.${pages[0]} 跨栏`
        : `p.${pages[0]}`;
  return {
    text,
    pagesLabel,
    isStitched: chain.length > 1,
  };
}

interface IndexedTextNode {
  node: Text;
  rawLength: number;
  start: number;
  end: number;
  rect: MarkRect;
  cx: number;
  cy: number;
}

function mergeLineRects(rects: MarkRect[]): MarkRect[] {
  if (rects.length <= 1) return rects;
  const sorted = [...rects].sort((a, b) =>
    Math.abs(a.y - b.y) > 0.007 ? a.y - b.y : a.x - b.x
  );
  const merged: MarkRect[] = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (
      last &&
      Math.abs(last.y - r.y) <= Math.max(0.008, last.h * 0.55) &&
      r.x <= last.x + last.w + 0.025
    ) {
      const x2 = Math.max(last.x + last.w, r.x + r.w);
      const y1 = Math.min(last.y, r.y);
      const y2 = Math.max(last.y + last.h, r.y + r.h);
      last.x = Math.min(last.x, r.x);
      last.y = y1;
      last.w = x2 - last.x;
      last.h = y2 - y1;
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

function getCaretPositionFromPoint(
  clientX: number,
  clientY: number
): { node: Node; offset: number } | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (
      x: number,
      y: number
    ) => { offsetNode: Node; offset: number } | null;
  };
  if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(clientX, clientY);
    if (range) {
      return { node: range.startContainer, offset: range.startOffset };
    }
  }
  if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(clientX, clientY);
    if (pos) {
      return { node: pos.offsetNode, offset: pos.offset };
    }
  }
  return null;
}

export interface SentenceSelectionItem {
  text: string;
  rects: MarkRect[];
  stitchedLabel?: string;
  sentenceIndex: number;
  totalSentences: number;
}

export interface SentenceNavigationGroup {
  page: number;
  region?: PaperRegion;
  items: SentenceSelectionItem[];
}

function computeRangeRectsForSentence(
  indexed: IndexedTextNode[],
  sentStart: number,
  sentEnd: number,
  pageRect: DOMRect
): MarkRect[] {
  const rawRects: MarkRect[] = [];

  for (const item of indexed) {
    if (item.end <= sentStart || item.start >= sentEnd) continue;
    const localStart = Math.max(0, Math.min(item.rawLength, sentStart - item.start));
    const localEnd = Math.max(localStart, Math.min(item.rawLength, sentEnd - item.start));
    if (localEnd <= localStart) continue;

    try {
      const range = document.createRange();
      range.setStart(item.node, localStart);
      range.setEnd(item.node, localEnd);
      const clientRects = Array.from(range.getClientRects()).filter(
        (r) => r.width > 1 && r.height > 1
      );
      for (const r of clientRects) {
        rawRects.push({
          x: Math.max(0, (r.left - pageRect.left) / pageRect.width),
          y: Math.max(0, (r.top - pageRect.top) / pageRect.height),
          w: Math.min(1, r.width / pageRect.width),
          h: Math.min(1, r.height / pageRect.height),
        });
      }
    } catch {
      rawRects.push(item.rect);
    }
  }

  return mergeLineRects(rawRects);
}

/**
 * Extract all sentences inside the clicked region (or column) with exact DOM character-level
 * Range rects, locate the exact sentence under (clientX, clientY) via caretRangeFromPoint,
 * and stitch cross-column/cross-page split sentences seamlessly.
 */
export function extractClickedSentenceGroup(params: {
  pageEl: HTMLElement;
  pageNum: number;
  clientX: number;
  clientY: number;
  region?: PaperRegion;
  regionsById: Map<string, PaperRegion>;
}): { group: SentenceNavigationGroup; activeIndex: number } | null {
  const { pageEl, pageNum, clientX, clientY, region, regionsById } = params;
  const textLayer = pageEl.querySelector<HTMLElement>('.textLayer');
  if (!textLayer) return null;

  const pageRect = pageEl.getBoundingClientRect();
  if (pageRect.width <= 0 || pageRect.height <= 0) return null;

  const clickNx = (clientX - pageRect.left) / pageRect.width;
  const clickNy = (clientY - pageRect.top) / pageRect.height;

  // Gather all Text nodes inside .textLayer spans falling within region bbox
  const rawNodes: Array<{
    node: Text;
    text: string;
    rect: MarkRect;
    cx: number;
    cy: number;
  }> = [];

  const pad = 0.012;
  const walker = document.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT);
  let curNode: Node | null;
  while ((curNode = walker.nextNode())) {
    const textNode = curNode as Text;
    const txt = textNode.nodeValue || '';
    if (!txt.trim()) continue;
    const parentEl = textNode.parentElement;
    if (!parentEl) continue;
    const r = parentEl.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;

    const nr: MarkRect = {
      x: Math.max(0, (r.left - pageRect.left) / pageRect.width),
      y: Math.max(0, (r.top - pageRect.top) / pageRect.height),
      w: Math.min(1, r.width / pageRect.width),
      h: Math.min(1, r.height / pageRect.height),
    };
    const cx = nr.x + nr.w / 2;
    const cy = nr.y + nr.h / 2;

    if (region) {
      const b = region.bbox;
      if (
        cx < b.x - pad ||
        cx > b.x + b.w + pad ||
        cy < b.y - pad ||
        cy > b.y + b.h + pad
      ) {
        continue;
      }
    } else {
      const clickColRight = clickNx >= 0.5;
      if (nr.w < 0.48 && (cx >= 0.5) !== clickColRight) continue;
    }

    rawNodes.push({ node: textNode, text: txt, rect: nr, cx, cy });
  }

  if (rawNodes.length === 0) return null;

  // Estimate median line height so superscripts stay clustered on their own line
  const heights = rawNodes.map((n) => n.rect.h).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 0.012;
  const lineThresh = Math.max(0.0055, medH * 0.62);

  // Cluster into visual lines using vertical center (cy)
  const byY = [...rawNodes].sort((a, b) => a.cy - b.cy);
  const lines: Array<{ centerY: number; items: typeof rawNodes }> = [];
  for (const item of byY) {
    let placed = false;
    for (let li = lines.length - 1; li >= Math.max(0, lines.length - 3); li--) {
      if (Math.abs(item.cy - lines[li].centerY) <= lineThresh) {
        lines[li].items.push(item);
        // Update weighted center only using normal-height spans (not tiny superscripts)
        if (item.rect.h >= medH * 0.72) {
          const normals = lines[li].items.filter((x) => x.rect.h >= medH * 0.72);
          lines[li].centerY =
            normals.reduce((acc, x) => acc + x.cy, 0) / normals.length;
        }
        placed = true;
        break;
      }
    }
    if (!placed) {
      lines.push({ centerY: item.cy, items: [item] });
    }
  }

  lines.sort((a, b) => a.centerY - b.centerY);
  const orderedNodes: typeof rawNodes = [];
  for (const line of lines) {
    line.items.sort((a, b) => a.rect.x - b.rect.x);
    orderedNodes.push(...line.items);
  }

  // Build exact character-offset mapping WITHOUT mutating text lengths inside a node
  let fullText = '';
  const indexed: IndexedTextNode[] = [];

  for (let i = 0; i < orderedNodes.length; i++) {
    const cur = orderedNodes[i];
    if (i > 0) {
      const prev = orderedNodes[i - 1];
      const sameLine = Math.abs(prev.cy - cur.cy) <= lineThresh;
      if (!sameLine && fullText.endsWith('-') && /^[a-z]/.test(cur.text.trimStart())) {
        // Keep hyphen offset simple: insert nothing so word joins seamlessly
      } else if (!fullText.endsWith(' ') && !cur.text.startsWith(' ')) {
        fullText += ' ';
      }
    }
    const start = fullText.length;
    fullText += cur.text;
    const end = fullText.length;
    indexed.push({
      node: cur.node,
      rawLength: cur.text.length,
      start,
      end,
      rect: cur.rect,
      cx: cur.cx,
      cy: cur.cy,
    });
  }

  // 1. Determine EXACT clicked character offset via document.caretRangeFromPoint
  let clickCharPos = -1;
  const caret = getCaretPositionFromPoint(clientX, clientY);
  if (caret) {
    const matched = indexed.find(
      (it) => it.node === caret.node || it.node.parentElement === caret.node
    );
    if (matched) {
      const clampedOffset = Math.max(0, Math.min(matched.rawLength, caret.offset));
      clickCharPos = matched.start + clampedOffset;
    }
  }

  // 2. Fallback: geometric hit-test + horizontal ratio interpolation inside closest span
  if (clickCharPos === -1) {
    let bestItem: IndexedTextNode | null = null;
    let bestDist = Infinity;
    for (const it of indexed) {
      const dx = Math.max(0, it.rect.x - clickNx, clickNx - (it.rect.x + it.rect.w));
      const dy = Math.max(0, it.rect.y - clickNy, clickNy - (it.rect.y + it.rect.h));
      const d = Math.hypot(dx, dy * 1.8);
      if (d < bestDist) {
        bestDist = d;
        bestItem = it;
      }
    }
    if (!bestItem || bestDist > 0.04) return null;
    const ratio =
      bestItem.rect.w > 0
        ? Math.max(0, Math.min(1, (clickNx - bestItem.rect.x) / bestItem.rect.w))
        : 0.5;
    clickCharPos = bestItem.start + Math.floor(ratio * bestItem.rawLength);
  }

  const sentences = splitAcademicSentences(fullText);
  if (sentences.length === 0) return null;

  let activeIndex = sentences.findIndex(
    (s) => clickCharPos >= s.start && clickCharPos <= s.end
  );
  if (activeIndex === -1) {
    let minD = Infinity;
    sentences.forEach((s, idx) => {
      const d = Math.min(
        Math.abs(clickCharPos - s.start),
        Math.abs(clickCharPos - s.end)
      );
      if (d < minD) {
        minD = d;
        activeIndex = idx;
      }
    });
  }

  // Precompute all sentences in this region so ↑/↓ stepping is instantaneous!
  const items: SentenceSelectionItem[] = sentences.map((s, idx) => {
    const rects = computeRangeRectsForSentence(indexed, s.start, s.end, pageRect);
    // Clean line-break hyphens like "mech-\nanism" -> "mechanism"
    let cleanText = s.text
      .replace(/([a-zA-Z])-\s+([a-z])/g, '$1$2')
      .replace(/\s+/g, ' ')
      .trim();
    let stitchedLabel: string | undefined;

    if (region) {
      if (idx === 0 && region.continuedFrom) {
        const prevReg = regionsById.get(region.continuedFrom);
        if (prevReg) {
          const prevSents = splitAcademicSentences(prevReg.content);
          const tail = prevSents[prevSents.length - 1]?.text;
          if (tail) {
            cleanText = joinContinuedText(tail, cleanText);
            stitchedLabel =
              prevReg.page === region.page
                ? '已拼接跨栏断句'
                : `已拼接 p.${prevReg.page}→p.${region.page}`;
          }
        }
      }
      if (idx === sentences.length - 1 && region.continuedTo) {
        const nextReg = regionsById.get(region.continuedTo);
        if (nextReg) {
          const nextSents = splitAcademicSentences(nextReg.content);
          const head = nextSents[0]?.text;
          if (head) {
            cleanText = joinContinuedText(cleanText, head);
            stitchedLabel =
              nextReg.page === region.page
                ? '已拼接跨栏断句'
                : `已拼接 p.${region.page}→p.${nextReg.page}`;
          }
        }
      }
    }

    return {
      text: cleanText,
      rects: rects.length > 0 ? rects : region ? [region.bbox] : [],
      stitchedLabel,
      sentenceIndex: idx,
      totalSentences: sentences.length,
    };
  });

  return {
    group: {
      page: pageNum,
      region,
      items,
    },
    activeIndex: Math.max(0, Math.min(items.length - 1, activeIndex)),
  };
}

export interface UnparsedParagraphBlock {
  text: string;
  rects: MarkRect[];
  bbox: MarkRect;
}

/**
 * Fallback paragraph extractor for PDFs that have NOT yet been parsed with PaddleOCR:
 * groups contiguous visual lines in the same column around (clientX, clientY),
 * stopping at paragraph vertical gaps, and returns both full text and tight rects.
 */
export function extractClickedParagraphBlock(params: {
  pageEl: HTMLElement;
  clientX: number;
  clientY: number;
}): UnparsedParagraphBlock | null {
  const { pageEl, clientX, clientY } = params;
  const textLayer = pageEl.querySelector<HTMLElement>('.textLayer');
  if (!textLayer) return null;

  const pageRect = pageEl.getBoundingClientRect();
  if (pageRect.width <= 0 || pageRect.height <= 0) return null;

  const nx = (clientX - pageRect.left) / pageRect.width;
  const ny = (clientY - pageRect.top) / pageRect.height;

  const rawNodes: Array<{ text: string; rect: MarkRect; cx: number; cy: number }> = [];
  const walker = document.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT);
  let curNode: Node | null;
  while ((curNode = walker.nextNode())) {
    const txt = curNode.nodeValue || '';
    if (!txt.trim()) continue;
    const parentEl = curNode.parentElement;
    if (!parentEl) continue;
    const r = parentEl.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const nr: MarkRect = {
      x: Math.max(0, (r.left - pageRect.left) / pageRect.width),
      y: Math.max(0, (r.top - pageRect.top) / pageRect.height),
      w: Math.min(1, r.width / pageRect.width),
      h: Math.min(1, r.height / pageRect.height),
    };
    const cx = nr.x + nr.w / 2;
    const cy = nr.y + nr.h / 2;
    const clickColRight = nx >= 0.5;
    if (nr.w < 0.48 && (cx >= 0.5) !== clickColRight) continue;
    rawNodes.push({ text: txt, rect: nr, cx, cy });
  }
  if (rawNodes.length === 0) return null;

  const heights = rawNodes.map((n) => n.rect.h).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 0.012;
  const lineThresh = Math.max(0.0055, medH * 0.62);

  const byY = [...rawNodes].sort((a, b) => a.cy - b.cy);
  const lines: Array<{
    centerY: number;
    y1: number;
    y2: number;
    x1: number;
    x2: number;
    items: typeof rawNodes;
  }> = [];

  for (const item of byY) {
    let placed = false;
    for (let li = lines.length - 1; li >= Math.max(0, lines.length - 3); li--) {
      if (Math.abs(item.cy - lines[li].centerY) <= lineThresh) {
        lines[li].items.push(item);
        lines[li].y1 = Math.min(lines[li].y1, item.rect.y);
        lines[li].y2 = Math.max(lines[li].y2, item.rect.y + item.rect.h);
        lines[li].x1 = Math.min(lines[li].x1, item.rect.x);
        lines[li].x2 = Math.max(lines[li].x2, item.rect.x + item.rect.w);
        placed = true;
        break;
      }
    }
    if (!placed) {
      lines.push({
        centerY: item.cy,
        y1: item.rect.y,
        y2: item.rect.y + item.rect.h,
        x1: item.rect.x,
        x2: item.rect.x + item.rect.w,
        items: [item],
      });
    }
  }

  lines.sort((a, b) => a.centerY - b.centerY);

  // Locate hovered/clicked line
  let hitIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (ny >= l.y1 - 0.005 && ny <= l.y2 + 0.005 && nx >= l.x1 - 0.02 && nx <= l.x2 + 0.02) {
      hitIdx = i;
      break;
    }
  }
  if (hitIdx === -1) return null;

  // Compute typical inter-line gap in this column
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const g = lines[i].y1 - lines[i - 1].y2;
    if (g >= -0.005 && g < medH * 2.5) gaps.push(g);
  }
  gaps.sort((a, b) => a - b);
  const medGap = gaps.length > 0 ? gaps[Math.floor(gaps.length / 2)] : medH * 0.35;
  const paraGapThresh = Math.max(medH * 0.9, medGap * 1.9 + 0.004);

  // Expand up and down until hitting a paragraph gap or indentation break
  let top = hitIdx;
  while (top > 0) {
    const gap = lines[top].y1 - lines[top - 1].y2;
    if (gap > paraGapThresh) break;
    // Detect first-line indent on current top line
    if (lines[top].x1 - lines[top - 1].x1 > 0.014) break;
    top--;
  }

  let bottom = hitIdx;
  while (bottom < lines.length - 1) {
    const gap = lines[bottom + 1].y1 - lines[bottom].y2;
    if (gap > paraGapThresh) break;
    if (lines[bottom + 1].x1 - lines[bottom].x1 > 0.014) break;
    bottom++;
  }

  const slice = lines.slice(top, bottom + 1);
  let text = '';
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  const rects: MarkRect[] = [];

  for (const l of slice) {
    l.items.sort((a, b) => a.rect.x - b.rect.x);
    const lineStr = l.items.map((x) => x.text).join(' ').replace(/\s+/g, ' ').trim();
    text = joinContinuedText(text, lineStr);
    minX = Math.min(minX, l.x1);
    minY = Math.min(minY, l.y1);
    maxX = Math.max(maxX, l.x2);
    maxY = Math.max(maxY, l.y2);
    rects.push({ x: l.x1, y: l.y1, w: l.x2 - l.x1, h: l.y2 - l.y1 });
  }

  const cleanText = text.replace(/([a-zA-Z])-\s+([a-z])/g, '$1$2').trim();
  if (!cleanText) return null;

  return {
    text: cleanText,
    rects,
    bbox: {
      x: Math.max(0, minX - 0.004),
      y: Math.max(0, minY - 0.003),
      w: Math.min(1, maxX - minX + 0.008),
      h: Math.min(1, maxY - minY + 0.006),
    },
  };
}

export interface ClickedWordResult {
  word: string;
  rects: MarkRect[];
  context?: string;
}

const LATIN_WORD_CHAR_RE = /[A-Za-z0-9'\u2019\u2013-]/;
const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;

export function findWordSpanAtOffset(
  text: string,
  offset: number
): { word: string; start: number; end: number } | null {
  if (!text) return null;
  let pos = Math.max(0, Math.min(text.length - 1, offset));
  // If caret landed right after a word (e.g. on space/punctuation), nudge 1 char left
  if (
    !LATIN_WORD_CHAR_RE.test(text[pos]) &&
    !CJK_CHAR_RE.test(text[pos]) &&
    pos > 0 &&
    (LATIN_WORD_CHAR_RE.test(text[pos - 1]) || CJK_CHAR_RE.test(text[pos - 1]))
  ) {
    pos = pos - 1;
  }

  const ch = text[pos];
  if (!ch) return null;

  if (LATIN_WORD_CHAR_RE.test(ch)) {
    let start = pos;
    let end = pos + 1;
    while (start > 0 && LATIN_WORD_CHAR_RE.test(text[start - 1])) start--;
    while (end < text.length && LATIN_WORD_CHAR_RE.test(text[end])) end++;
    // Trim dangling hyphens or apostrophes at word edges
    while (start < end && /['\u2019\u2013-]/.test(text[start])) start++;
    while (end > start && /['\u2019\u2013-]/.test(text[end - 1])) end--;
    if (end <= start) return null;
    const word = text.slice(start, end);
    if (!/[A-Za-z0-9]/.test(word)) return null;
    return { word, start, end };
  }

  if (CJK_CHAR_RE.test(ch)) {
    const SegCtor = (
      Intl as unknown as {
        Segmenter?: new (
          locale: string,
          opts: { granularity: string }
        ) => { segment: (s: string) => Iterable<{ segment: string; index: number }> };
      }
    ).Segmenter;
    if (SegCtor) {
      try {
        const seg = new SegCtor('zh', { granularity: 'word' });
        for (const part of seg.segment(text)) {
          const s = part.index;
          const e = s + part.segment.length;
          if (pos >= s && pos < e) {
            const w = part.segment.trim();
            if (w) return { word: w, start: s, end: e };
          }
        }
      } catch {
        // fall through to single-char fallback
      }
    }
    return { word: ch, start: pos, end: pos + 1 };
  }

  return null;
}

/**
 * Locate the exact word under (clientX, clientY) inside a PDF.js .textLayer
 * using caretRangeFromPoint, returning tight character-level rects and optional
 * surrounding sentence context for accurate academic term translation.
 */
export function extractClickedWord(params: {
  pageEl: HTMLElement;
  pageNum: number;
  clientX: number;
  clientY: number;
  region?: PaperRegion;
  regionsById?: Map<string, PaperRegion>;
  includeContext?: boolean;
}): ClickedWordResult | null {
  const { pageEl, pageNum, clientX, clientY, region, regionsById, includeContext } = params;
  const textLayer = pageEl.querySelector<HTMLElement>('.textLayer');
  if (!textLayer) return null;

  const caret = getCaretPositionFromPoint(clientX, clientY);
  if (!caret) return null;

  let textNode: Text | null = null;
  let offset = caret.offset;
  if (caret.node.nodeType === Node.TEXT_NODE) {
    textNode = caret.node as Text;
  } else if (caret.node instanceof HTMLElement && textLayer.contains(caret.node)) {
    const child = caret.node.firstChild;
    if (child && child.nodeType === Node.TEXT_NODE) {
      textNode = child as Text;
      offset = Math.min(offset, (textNode.nodeValue || '').length);
    }
  }
  if (!textNode || !textLayer.contains(textNode)) return null;

  const raw = textNode.nodeValue || '';
  const span = findWordSpanAtOffset(raw, offset);
  if (!span) return null;

  const pageRect = pageEl.getBoundingClientRect();
  if (pageRect.width <= 0 || pageRect.height <= 0) return null;

  let rects: MarkRect[] = [];
  try {
    const range = document.createRange();
    range.setStart(textNode, span.start);
    range.setEnd(textNode, span.end);
    const clientRects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 1 && r.height > 1
    );
    // Reject hits when cursor is far away from the word's actual bounding box (e.g. blank margin)
    const nearCursor = clientRects.some(
      (r) =>
        clientX >= r.left - 8 &&
        clientX <= r.right + 8 &&
        clientY >= r.top - 6 &&
        clientY <= r.bottom + 6
    );
    if (!nearCursor) return null;

    rects = mergeLineRects(
      clientRects.map((r) => ({
        x: Math.max(0, (r.left - pageRect.left) / pageRect.width),
        y: Math.max(0, (r.top - pageRect.top) / pageRect.height),
        w: Math.min(1, r.width / pageRect.width),
        h: Math.min(1, r.height / pageRect.height),
      }))
    );
  } catch {
    return null;
  }

  if (rects.length === 0) return null;

  let context: string | undefined;
  if (includeContext && regionsById) {
    const sentRes = extractClickedSentenceGroup({
      pageEl,
      pageNum,
      clientX,
      clientY,
      region,
      regionsById,
    });
    if (sentRes) {
      context = sentRes.group.items[sentRes.activeIndex]?.text;
    }
  }

  return { word: span.word, rects, context };
}
