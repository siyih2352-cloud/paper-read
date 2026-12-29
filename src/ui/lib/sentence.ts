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

/**
 * Merge same-line character/span boxes cleanly, clamp stray PDF font-metric outliers
 * inside optional `clampBbox`, and trim vertical seam overlaps between adjacent lines
 * so highlights never produce uneven double-painted gray stripes.
 */
export function normalizeLineRects(
  rects: MarkRect[],
  clampBbox?: MarkRect
): MarkRect[] {
  if (rects.length === 0) return [];

  const filtered: MarkRect[] = [];
  for (const r of rects) {
    if (r.w <= 0.0005 || r.h <= 0.0005) continue;
    if (clampBbox) {
      const cx = r.x + r.w / 2;
      const cy = r.y + r.h / 2;
      const padX = 0.008;
      const padY = 0.008;
      if (
        cx < clampBbox.x - padX ||
        cx > clampBbox.x + clampBbox.w + padX ||
        cy < clampBbox.y - padY ||
        cy > clampBbox.y + clampBbox.h + padY
      ) {
        continue;
      }
      const x1 = Math.max(clampBbox.x - 0.003, r.x);
      const y1 = Math.max(clampBbox.y - 0.003, r.y);
      const x2 = Math.min(clampBbox.x + clampBbox.w + 0.003, r.x + r.w);
      const y2 = Math.min(clampBbox.y + clampBbox.h + 0.003, r.y + r.h);
      if (x2 <= x1 || y2 <= y1) continue;
      filtered.push({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
    } else {
      filtered.push({ ...r });
    }
  }

  if (filtered.length <= 1) return filtered;

  // Cluster by visual line center (cy) first so superscripts/italics on the same line stay unified
  const heights = filtered.map((r) => r.h).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 0.012;
  const lineTol = Math.max(0.005, medH * 0.62);

  const byY = [...filtered].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2));
  const rowGroups: Array<{ cy: number; items: MarkRect[] }> = [];
  for (const r of byY) {
    const cy = r.y + r.h / 2;
    let placed = false;
    for (let i = rowGroups.length - 1; i >= Math.max(0, rowGroups.length - 3); i--) {
      if (Math.abs(cy - rowGroups[i].cy) <= lineTol) {
        rowGroups[i].items.push(r);
        placed = true;
        break;
      }
    }
    if (!placed) {
      rowGroups.push({ cy, items: [r] });
    }
  }

  const merged: MarkRect[] = [];
  for (const grp of rowGroups) {
    grp.items.sort((a, b) => a.x - b.x);
    for (const r of grp.items) {
      const last = merged[merged.length - 1];
      const sameRow =
        last && Math.abs(last.y + last.h / 2 - (r.y + r.h / 2)) <= lineTol;
      if (sameRow && r.x <= last.x + last.w + 0.038) {
        const x1 = Math.min(last.x, r.x);
        const y1 = Math.min(last.y, r.y);
        const x2 = Math.max(last.x + last.w, r.x + r.w);
        const y2 = Math.max(last.y + last.h, r.y + r.h);
        last.x = x1;
        last.y = y1;
        last.w = x2 - x1;
        last.h = y2 - y1;
      } else {
        merged.push({ ...r });
      }
    }
  }

  // Trim any vertical overlap between consecutive lines cleanly at their midpoint
  merged.sort((a, b) => (Math.abs(a.y - b.y) > 0.002 ? a.y - b.y : a.x - b.x));
  for (let i = 1; i < merged.length; i++) {
    const prev = merged[i - 1];
    const cur = merged[i];
    const horizOverlap =
      Math.min(prev.x + prev.w, cur.x + cur.w) - Math.max(prev.x, cur.x);
    if (horizOverlap <= 0) continue;
    const prevBottom = prev.y + prev.h;
    if (prevBottom > cur.y) {
      const mid = (prevBottom + cur.y) / 2;
      const halfGap = 0.0005;
      const nextPrevH = Math.max(0.002, mid - halfGap - prev.y);
      const nextCurY = Math.min(cur.y + cur.h - 0.002, mid + halfGap);
      const nextCurH = Math.max(0.002, cur.y + cur.h - nextCurY);
      prev.h = nextPrevH;
      cur.y = nextCurY;
      cur.h = nextCurH;
    }
  }

  return merged;
}

function mergeLineRects(rects: MarkRect[], clampBbox?: MarkRect): MarkRect[] {
  return normalizeLineRects(rects, clampBbox);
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
  pageRect: DOMRect,
  clampBbox?: MarkRect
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

  return normalizeLineRects(rawRects, clampBbox);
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

  const pad = 0.005;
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
      const ix =
        Math.min(nr.x + nr.w, b.x + b.w + pad) - Math.max(nr.x, b.x - pad);
      const iy =
        Math.min(nr.y + nr.h, b.y + b.h + pad) - Math.max(nr.y, b.y - pad);
      const spanArea = Math.max(1e-7, nr.w * nr.h);
      const overlapRatio = ix > 0 && iy > 0 ? (ix * iy) / spanArea : 0;
      if (
        overlapRatio < 0.45 &&
        (cx < b.x - pad ||
          cx > b.x + b.w + pad ||
          cy < b.y - pad ||
          cy > b.y + b.h + pad)
      ) {
        continue;
      }
      // Reject wide spans that cross into an adjacent column far outside region.bbox
      if (overlapRatio < 0.35) continue;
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

  // 1. Determine clicked character offset via document.caretRangeFromPoint ONLY when its
  // geometric box genuinely matches (clickNx, clickNy) — prevents Chromium caret snap-jumps
  // to distant lines or adjacent columns when clicking inter-line gaps.
  let clickCharPos = -1;
  const caret = getCaretPositionFromPoint(clientX, clientY);
  if (caret) {
    const matched = indexed.find(
      (it) => it.node === caret.node || it.node.parentElement === caret.node
    );
    if (matched) {
      const dx = Math.max(
        0,
        matched.rect.x - clickNx,
        clickNx - (matched.rect.x + matched.rect.w)
      );
      const dy = Math.max(
        0,
        matched.rect.y - clickNy,
        clickNy - (matched.rect.y + matched.rect.h)
      );
      if (dx <= 0.022 && dy <= Math.max(0.012, medH * 0.95)) {
        const clampedOffset = Math.max(0, Math.min(matched.rawLength, caret.offset));
        clickCharPos = matched.start + clampedOffset;
      }
    }
  }

  // 2. Precision line-first geometric hit-test: lock onto the exact visual line under clickNy
  // before choosing the nearest span along X, eliminating vertical/cross-line jump bugs.
  if (clickCharPos === -1) {
    const yTol = Math.max(0.01, medH * 0.85);
    const sameLineCandidates = indexed.filter(
      (it) => clickNy >= it.rect.y - yTol && clickNy <= it.rect.y + it.rect.h + yTol
    );
    const pool = sameLineCandidates.length > 0 ? sameLineCandidates : indexed;

    let bestItem: IndexedTextNode | null = null;
    let bestDist = Infinity;
    for (const it of pool) {
      const dx = Math.max(0, it.rect.x - clickNx, clickNx - (it.rect.x + it.rect.w));
      const dy = Math.max(0, it.rect.y - clickNy, clickNy - (it.rect.y + it.rect.h));
      const d = Math.hypot(dx, dy * 3.2);
      if (d < bestDist) {
        bestDist = d;
        bestItem = it;
      }
    }
    if (!bestItem || bestDist > Math.max(0.032, medH * 2.2)) return null;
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

  // Precompute all sentences in this region so stepping is instantaneous and clamped inside region
  const items: SentenceSelectionItem[] = sentences.map((s, idx) => {
    const rects = computeRangeRectsForSentence(
      indexed,
      s.start,
      s.end,
      pageRect,
      region?.bbox
    );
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
