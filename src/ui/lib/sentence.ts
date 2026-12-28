import type { MarkRect, PaperRegion } from '../../shared/types';
import {
  analyzeLocalPageLayout,
  cleanSentenceText,
  clusterSpansIntoLines,
  joinContinuedText,
  looksLikeTextContinuation,
  splitAcademicSentences,
  type ColumnInterval,
  type NormalizedTextSpan,
  type SentenceSpan,
  type VisualLine,
} from '../../shared/layout-analysis';

export {
  cleanSentenceText,
  joinContinuedText,
  looksLikeTextContinuation,
  splitAcademicSentences,
  type SentenceSpan,
};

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
    text: cleanSentenceText(text),
    pagesLabel,
    isStitched: chain.length > 1,
  };
}

interface DomTextSpan extends NormalizedTextSpan {
  node: Text;
  rawLength: number;
  cx: number;
  cy: number;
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

export function mergeLineRects(rects: MarkRect[]): MarkRect[] {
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
      r.x <= last.x + last.w + 0.028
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

function unionRects(rects: MarkRect[]): MarkRect {
  if (rects.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let x1 = 1;
  let y1 = 1;
  let x2 = 0;
  let y2 = 0;
  for (const r of rects) {
    if (r.x < x1) x1 = r.x;
    if (r.y < y1) y1 = r.y;
    if (r.x + r.w > x2) x2 = r.x + r.w;
    if (r.y + r.h > y2) y2 = r.y + r.h;
  }
  return {
    x: Math.max(0, x1),
    y: Math.max(0, y1),
    w: Math.max(0.002, Math.min(1, x2) - Math.max(0, x1)),
    h: Math.max(0.002, Math.min(1, y2) - Math.max(0, y1)),
  };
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

export interface PageHighlightSlice {
  page: number;
  rects: MarkRect[];
}

export interface SentenceSelectionItem {
  id: string;
  page: number;
  text: string;
  rects: MarkRect[];
  /** Multi-page highlights when a sentence spans across two pages */
  highlights: PageHighlightSlice[];
  stitchedLabel?: string;
  sentenceIndex: number;
  totalSentences: number;
  region?: PaperRegion;
}

export interface SentenceNavigationGroup {
  page: number;
  region?: PaperRegion;
  items: SentenceSelectionItem[];
}

export interface IndexedSentence {
  id: string;
  page: number;
  globalIndex: number;
  paragraphId: string;
  paragraphSentenceIndex: number;
  paragraphTotalSentences: number;
  text: string;
  rects: MarkRect[];
  bbox: MarkRect;
  region?: PaperRegion;
  /** Same-page cross-column stitched partner sentence id */
  stitchedPartnerId?: string;
  stitchedRole?: 'head' | 'tail';
  isFirstInParagraph: boolean;
  isLastInParagraph: boolean;
  isFirstBodyOnPage: boolean;
  isLastBodyOnPage: boolean;
}

export interface IndexedParagraph {
  id: string;
  page: number;
  text: string;
  rects: MarkRect[];
  bbox: MarkRect;
  region?: PaperRegion;
  sentenceIds: string[];
  continuedFrom?: string;
  continuedTo?: string;
  isHeaderOrFooter?: boolean;
}

export interface PageSentenceIndex {
  page: number;
  layoutKey: string;
  columns: ColumnInterval[];
  isMultiColumn: boolean;
  medianHeight: number;
  paragraphs: IndexedParagraph[];
  paragraphsById: Map<string, IndexedParagraph>;
  sentences: IndexedSentence[];
  sentencesById: Map<string, IndexedSentence>;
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
 * Assemble exact character-offset mapping across visual lines while explicitly
 * tracking line-break soft hyphens so de-hyphenation heals "mech-\nanism" -> "mechanism"
 * without damaging in-line compound words like "chemerin-CMKLR1".
 */
function buildOffsetTextFromLines(lines: VisualLine<DomTextSpan>[]): {
  fullText: string;
  indexed: IndexedTextNode[];
  softHyphenIndices: Set<number>;
} {
  let fullText = '';
  const indexed: IndexedTextNode[] = [];
  const softHyphenIndices = new Set<number>();

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    for (let si = 0; si < line.items.length; si++) {
      const cur = line.items[si];
      if (fullText.length > 0) {
        if (si === 0) {
          // Transition from previous line -> current line
          const prevLineTrimmed = fullText.trimEnd();
          const curTrimStart = cur.text.trimStart();
          if (
            /[a-zA-Z]-$/.test(prevLineTrimmed) &&
            /^[a-z]/.test(curTrimStart)
          ) {
            // Mark exact hyphen index so cleanText removes ONLY this line-break hyphen
            const hyphenIdx = prevLineTrimmed.length - 1;
            softHyphenIndices.add(hyphenIdx);
            // Do not insert an extra space so splitAcademicSentences sees a continuous word
          } else if (
            /[\u4e00-\u9fff]$/.test(prevLineTrimmed) &&
            /^[\u4e00-\u9fff]/.test(curTrimStart)
          ) {
            // No ASCII space between wrapped CJK lines
          } else if (!fullText.endsWith(' ') && !cur.text.startsWith(' ')) {
            fullText += ' ';
          }
        } else {
          // Same line: insert space only if geometric gap justifies it
          const prev = line.items[si - 1];
          const gap = cur.x - (prev.x + prev.w);
          const refH = Math.max(prev.h, cur.h, 0.006);
          const spaceThresh = Math.max(0.0022, refH * 0.16);
          if (gap > spaceThresh && !fullText.endsWith(' ') && !cur.text.startsWith(' ')) {
            fullText += ' ';
          }
        }
      }

      const start = fullText.length;
      fullText += cur.text;
      const end = fullText.length;
      indexed.push({
        node: cur.node,
        rawLength: cur.rawLength,
        start,
        end,
        rect: { x: cur.x, y: cur.y, w: cur.w, h: cur.h },
        cx: cur.cx,
        cy: cur.cy,
      });
    }
  }

  return { fullText, indexed, softHyphenIndices };
}

function extractCleanSlice(
  fullText: string,
  start: number,
  end: number,
  softHyphenIndices: Set<number>
): string {
  if (softHyphenIndices.size === 0) {
    return cleanSentenceText(fullText.slice(start, end));
  }
  let raw = '';
  for (let i = start; i < end; i++) {
    if (softHyphenIndices.has(i) && fullText[i] === '-') {
      continue;
    }
    raw += fullText[i];
  }
  return cleanSentenceText(raw);
}

function rectIntersectionArea(a: MarkRect, b: MarkRect): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ix * iy;
}

function findColumnIndex(cx: number, columns: ColumnInterval[]): number {
  for (let i = 0; i < columns.length; i++) {
    if (cx >= columns[i].x1 && cx <= columns[i].x2) return i;
  }
  return 0;
}

function regionSpansColumns(region: PaperRegion, columns: ColumnInterval[]): boolean {
  if (columns.length <= 1) return true;
  for (let i = 0; i < columns.length - 1; i++) {
    const cut = columns[i].x2;
    if (region.bbox.x < cut - 0.03 && region.bbox.x + region.bbox.w > cut + 0.03) {
      return true;
    }
  }
  return false;
}

export function computeRegionsLayoutKey(regions: PaperRegion[]): string {
  if (regions.length === 0) return 'local';
  return `${regions.length}:${regions[0]?.id || ''}:${regions[regions.length - 1]?.id || ''}`;
}

/**
 * Build a complete precomputed spatial index for a rendered PDF page ONCE after
 * `.textLayer` finishes rendering:
 *  - Zero DOM reads needed on subsequent hover/click interactions (<0.05ms lookup).
 *  - Fuses PaddleOCR semantic regions (when present) with PDF.js exact column geometry
 *    so slight bbox drift never swallows adjacent column characters.
 *  - Falls back seamlessly to 1/2/3-column XY-Cut local layout analysis on unparsed PDFs.
 *  - Pre-links same-page cross-column split sentences so both halves highlight together.
 */
export function buildPageSentenceIndex(params: {
  pageEl: HTMLElement;
  pageNum: number;
  pageRegions: PaperRegion[];
}): PageSentenceIndex | null {
  const { pageEl, pageNum, pageRegions } = params;
  const textLayer = pageEl.querySelector<HTMLElement>('.textLayer');
  if (!textLayer) return null;

  const pageRect = pageEl.getBoundingClientRect();
  if (pageRect.width <= 0 || pageRect.height <= 0) return null;

  // 1. Single batched DOM read of all Text nodes in .textLayer
  const domSpans: DomTextSpan[] = [];
  const walker = document.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT);
  let curNode: Node | null;
  let spanSeq = 0;
  while ((curNode = walker.nextNode())) {
    const textNode = curNode as Text;
    const txt = textNode.nodeValue || '';
    if (!txt.trim()) continue;
    const parentEl = textNode.parentElement;
    if (!parentEl) continue;
    const r = parentEl.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;

    const x = Math.max(0, (r.left - pageRect.left) / pageRect.width);
    const y = Math.max(0, (r.top - pageRect.top) / pageRect.height);
    const w = Math.min(1 - x, r.width / pageRect.width);
    const h = Math.min(1 - y, r.height / pageRect.height);
    if (w <= 0 || h <= 0) continue;

    domSpans.push({
      id: spanSeq++,
      node: textNode,
      rawLength: txt.length,
      text: txt,
      x,
      y,
      w,
      h,
      cx: x + w / 2,
      cy: y + h / 2,
    });
  }

  const layoutKey = computeRegionsLayoutKey(pageRegions);
  if (domSpans.length === 0) {
    return {
      page: pageNum,
      layoutKey,
      columns: [{ x1: 0, x2: 1 }],
      isMultiColumn: false,
      medianHeight: 0.012,
      paragraphs: [],
      paragraphsById: new Map(),
      sentences: [],
      sentencesById: new Map(),
    };
  }

  // 2. Run local geometric layout analysis (columns, superscript-safe lines, paragraph blocks)
  const geom = analyzeLocalPageLayout(domSpans, `p${pageNum}`);

  interface ParagraphCandidate {
    id: string;
    order: number;
    lines: VisualLine<DomTextSpan>[];
    region?: PaperRegion;
    continuedFromId?: string;
    continuedToId?: string;
    isHeaderOrFooter?: boolean;
  }

  const candidates: ParagraphCandidate[] = [];

  // 3. Dual-source fusion when PaddleOCR text regions are available
  const ocrTextRegions = pageRegions
    .filter((r) => r.kind === 'paragraph' || r.kind === 'heading' || r.kind === 'caption')
    .sort((a, b) => a.order - b.order);

  if (ocrTextRegions.length > 0) {
    const regionBuckets = new Map<string, DomTextSpan[]>();
    for (const r of ocrTextRegions) regionBuckets.set(r.id, []);
    const assignedSpanIds = new Set<number>();

    const regionMeta = ocrTextRegions.map((r) => ({
      region: r,
      spansCols: regionSpansColumns(r, geom.columns),
      colIdx: findColumnIndex(r.bbox.x + r.bbox.w / 2, geom.columns),
      area: Math.max(0.0001, r.bbox.w * r.bbox.h),
    }));

    for (const sp of domSpans) {
      const spArea = Math.max(0.00001, sp.w * sp.h);
      const spColIdx = findColumnIndex(sp.cx, geom.columns);
      let bestId: string | null = null;
      let bestScore = -1;

      for (const rm of regionMeta) {
        // Strict column gutter guard: never let a single-column OCR bbox swallow spans from an adjacent column!
        if (geom.isMultiColumn && !rm.spansCols && spColIdx !== rm.colIdx) {
          continue;
        }
        const b = rm.region.bbox;
        const padX = 0.004;
        const padY = 0.005;
        if (
          sp.x + sp.w < b.x - padX ||
          sp.x > b.x + b.w + padX ||
          sp.y + sp.h < b.y - padY ||
          sp.y > b.y + b.h + padY
        ) {
          continue;
        }
        const inter = rectIntersectionArea(sp, {
          x: Math.max(0, b.x - padX),
          y: Math.max(0, b.y - padY),
          w: Math.min(1, b.w + padX * 2),
          h: Math.min(1, b.h + padY * 2),
        });
        const coverage = inter / spArea;
        const centerInside =
          sp.cx >= b.x - 0.002 &&
          sp.cx <= b.x + b.w + 0.002 &&
          sp.cy >= b.y - 0.003 &&
          sp.cy <= b.y + b.h + 0.003;

        if (coverage >= 0.42 || centerInside) {
          const score = coverage * 2 + (centerInside ? 0.5 : 0) - rm.area * 0.25;
          if (score > bestScore) {
            bestScore = score;
            bestId = rm.region.id;
          }
        }
      }

      if (bestId) {
        regionBuckets.get(bestId)!.push(sp);
        assignedSpanIds.add(sp.id);
      }
    }

    for (const r of ocrTextRegions) {
      const bucket = regionBuckets.get(r.id) || [];
      if (bucket.length === 0) continue;
      const lines = clusterSpansIntoLines(bucket, geom.medianHeight);
      if (lines.length === 0) continue;
      candidates.push({
        id: r.id,
        order: r.order,
        lines,
        region: r,
        continuedFromId: r.continuedFrom,
        continuedToId: r.continuedTo,
        isHeaderOrFooter: false,
      });
    }

    // Preserve any text blocks missed by PaddleOCR using local geometric blocks
    let fallbackOrder =
      ocrTextRegions.reduce((mx, r) => Math.max(mx, r.order), 0) + 10;
    for (const lb of geom.blocks) {
      const leftover = lb.spans.filter((s) => !assignedSpanIds.has(s.id));
      if (leftover.length === 0) continue;
      const lines = clusterSpansIntoLines(leftover, geom.medianHeight);
      if (lines.length === 0) continue;
      candidates.push({
        id: lb.id,
        order: fallbackOrder++,
        lines,
        isHeaderOrFooter: lb.isHeaderOrFooter,
      });
    }
  } else {
    // Pure local geometric layout mode (unparsed PDF)
    geom.blocks.forEach((lb, idx) => {
      candidates.push({
        id: lb.id,
        order: idx,
        lines: lb.lines,
        continuedFromId: lb.continuedFrom,
        continuedToId: lb.continuedTo,
        isHeaderOrFooter: lb.isHeaderOrFooter,
      });
    });
  }

  // 4. Build precomputed paragraphs & sentences with exact DOM Range rects
  const paragraphs: IndexedParagraph[] = [];
  const paragraphsById = new Map<string, IndexedParagraph>();
  const sentences: IndexedSentence[] = [];
  const sentencesById = new Map<string, IndexedSentence>();

  for (const cand of candidates) {
    const { fullText, indexed, softHyphenIndices } = buildOffsetTextFromLines(cand.lines);
    if (!fullText.trim()) continue;

    const sentSpans = splitAcademicSentences(fullText);
    if (sentSpans.length === 0) continue;

    const paraSentIds: string[] = [];
    const paraRects: MarkRect[] = [];

    sentSpans.forEach((sp, sIdx) => {
      const rects = computeRangeRectsForSentence(indexed, sp.start, sp.end, pageRect);
      if (rects.length === 0) return;
      const clean = extractCleanSlice(fullText, sp.start, sp.end, softHyphenIndices);
      if (!clean) return;

      const globalIndex = sentences.length;
      const sentId = `p${pageNum}-s${globalIndex}`;
      const bbox = unionRects(rects);
      paraRects.push(...rects);
      paraSentIds.push(sentId);

      const item: IndexedSentence = {
        id: sentId,
        page: pageNum,
        globalIndex,
        paragraphId: cand.id,
        paragraphSentenceIndex: sIdx,
        paragraphTotalSentences: sentSpans.length,
        text: clean,
        rects,
        bbox,
        region: cand.region,
        isFirstInParagraph: sIdx === 0,
        isLastInParagraph: sIdx === sentSpans.length - 1,
        isFirstBodyOnPage: false,
        isLastBodyOnPage: false,
      };
      sentences.push(item);
      sentencesById.set(sentId, item);
    });

    if (paraSentIds.length === 0) continue;

    const mergedParaRects = mergeLineRects(paraRects);
    const paraBbox = unionRects(mergedParaRects);
    const paraText = extractCleanSlice(fullText, 0, fullText.length, softHyphenIndices);
    const para: IndexedParagraph = {
      id: cand.id,
      page: pageNum,
      text: paraText,
      rects: mergedParaRects,
      bbox: paraBbox,
      region: cand.region,
      sentenceIds: paraSentIds,
      continuedFrom: cand.continuedFromId,
      continuedTo: cand.continuedToId,
      isHeaderOrFooter: cand.isHeaderOrFooter,
    };
    paragraphs.push(para);
    paragraphsById.set(para.id, para);
  }

  // Mark first & last non-header/footer body sentences on this page for cross-page local stitching
  const bodyParas = paragraphs.filter(
    (p) => !p.isHeaderOrFooter && p.text.length >= 20 && p.sentenceIds.length > 0
  );
  if (bodyParas.length > 0) {
    const firstSent = sentencesById.get(bodyParas[0].sentenceIds[0]);
    if (firstSent) firstSent.isFirstBodyOnPage = true;
    const lastPara = bodyParas[bodyParas.length - 1];
    const lastSent = sentencesById.get(
      lastPara.sentenceIds[lastPara.sentenceIds.length - 1]
    );
    if (lastSent) lastSent.isLastBodyOnPage = true;
  }

  // 5. Link same-page cross-column continued sentences bidirectionally
  for (const para of paragraphs) {
    if (!para.continuedTo) continue;
    const nextPara = paragraphsById.get(para.continuedTo);
    if (!nextPara) continue;
    const headId = para.sentenceIds[para.sentenceIds.length - 1];
    const tailId = nextPara.sentenceIds[0];
    if (!headId || !tailId || headId === tailId) continue;
    const head = sentencesById.get(headId);
    const tail = sentencesById.get(tailId);
    if (!head || !tail) continue;
    if (
      looksLikeTextContinuation(head.text, tail.text) ||
      !/[.!?。！？:]["'”’\)\]]?$/.test(head.text.trim())
    ) {
      head.stitchedPartnerId = tail.id;
      head.stitchedRole = 'head';
      tail.stitchedPartnerId = head.id;
      tail.stitchedRole = 'tail';
    }
  }

  return {
    page: pageNum,
    layoutKey,
    columns: geom.columns,
    isMultiColumn: geom.isMultiColumn,
    medianHeight: geom.medianHeight,
    paragraphs,
    paragraphsById,
    sentences,
    sentencesById,
  };
}

function pointRectDistance(nx: number, ny: number, r: MarkRect): number {
  const dx = Math.max(0, r.x - nx, nx - (r.x + r.w));
  const dy = Math.max(0, r.y - ny, ny - (r.y + r.h));
  return Math.hypot(dx, dy * 1.45);
}

/**
 * O(N) pure-memory hit-test on precomputed PageSentenceIndex (<0.05ms, zero DOM reads!).
 * Rejects blank margins & inter-paragraph gaps cleanly to prevent ghost hover highlights.
 */
export function hitTestPageSentence(
  index: PageSentenceIndex,
  nx: number,
  ny: number
): IndexedSentence | null {
  const padX = 0.003;
  const padY = 0.0025;

  // Pass 1: Direct hit inside a sentence's character-level rects
  for (const s of index.sentences) {
    const b = s.bbox;
    if (
      nx < b.x - padX ||
      nx > b.x + b.w + padX ||
      ny < b.y - padY ||
      ny > b.y + b.h + padY
    ) {
      continue;
    }
    for (const r of s.rects) {
      if (
        nx >= r.x - padX &&
        nx <= r.x + r.w + padX &&
        ny >= r.y - padY &&
        ny <= r.y + r.h + padY
      ) {
        return s;
      }
    }
  }

  // Pass 2: Tight proximity fallback (handles hairline gap between adjacent words/lines)
  const maxDist = Math.min(0.0075, Math.max(0.004, index.medianHeight * 0.45));
  let best: IndexedSentence | null = null;
  let bestDist = maxDist;

  for (const s of index.sentences) {
    const b = s.bbox;
    if (
      nx < b.x - maxDist ||
      nx > b.x + b.w + maxDist ||
      ny < b.y - maxDist ||
      ny > b.y + b.h + maxDist
    ) {
      continue;
    }
    for (const r of s.rects) {
      const d = pointRectDistance(nx, ny, r);
      if (d < bestDist) {
        bestDist = d;
        best = s;
      }
    }
  }

  return best;
}

/**
 * Pure-memory paragraph hit-test on PageSentenceIndex (used for unparsed paragraph hover/click).
 */
export function hitTestPageParagraph(
  index: PageSentenceIndex,
  nx: number,
  ny: number
): IndexedParagraph | null {
  const padX = 0.005;
  const padY = 0.004;
  for (const p of index.paragraphs) {
    const b = p.bbox;
    if (
      nx >= b.x - padX &&
      nx <= b.x + b.w + padX &&
      ny >= b.y - padY &&
      ny <= b.y + b.h + padY
    ) {
      return p;
    }
  }
  return null;
}

/**
 * Resolve a precomputed IndexedSentence into its complete display text,
 * same-page cross-column rects, and cross-page multi-highlight slices!
 */
export function resolveIndexedSentence(params: {
  sentence: IndexedSentence;
  pageIndex: PageSentenceIndex;
  allPageIndices?: Map<number, PageSentenceIndex>;
  regionsById?: Map<string, PaperRegion>;
}): SentenceSelectionItem {
  const { sentence, pageIndex, allPageIndices, regionsById } = params;

  let text = sentence.text;
  let localRects = sentence.rects;
  let highlights: PageHighlightSlice[] = [{ page: sentence.page, rects: sentence.rects }];
  let stitchedLabel: string | undefined;

  // 1. Same-page cross-column stitching (both halves highlight together!)
  if (sentence.stitchedPartnerId) {
    const partner = pageIndex.sentencesById.get(sentence.stitchedPartnerId);
    if (partner) {
      if (sentence.stitchedRole === 'head') {
        text = joinContinuedText(sentence.text, partner.text);
        localRects = [...sentence.rects, ...partner.rects];
      } else {
        text = joinContinuedText(partner.text, sentence.text);
        localRects = [...partner.rects, ...sentence.rects];
      }
      highlights = [{ page: sentence.page, rects: localRects }];
      stitchedLabel = '已拼接跨栏断句';
    }
  }

  // 2. Cross-page stitching (PaddleOCR region links OR local page-boundary continuation)
  if (!stitchedLabel) {
    // 2A. Continuation FROM previous page
    if (sentence.isFirstInParagraph) {
      const prevRegion =
        sentence.region?.continuedFrom && regionsById
          ? regionsById.get(sentence.region.continuedFrom)
          : undefined;
      const targetPrevPage =
        prevRegion && prevRegion.page < sentence.page
          ? prevRegion.page
          : sentence.isFirstBodyOnPage && sentence.page > 1
            ? sentence.page - 1
            : null;

      if (targetPrevPage !== null) {
        const prevIdx = allPageIndices?.get(targetPrevPage);
        let partnerSent: IndexedSentence | undefined;
        if (prevIdx) {
          if (prevRegion) {
            const prevPara = prevIdx.paragraphsById.get(prevRegion.id);
            const lastId = prevPara?.sentenceIds[prevPara.sentenceIds.length - 1];
            if (lastId) partnerSent = prevIdx.sentencesById.get(lastId);
          } else {
            partnerSent = prevIdx.sentences.find((s) => s.isLastBodyOnPage);
          }
        }

        if (
          partnerSent &&
          (prevRegion || looksLikeTextContinuation(partnerSent.text, text))
        ) {
          text = joinContinuedText(partnerSent.text, text);
          highlights = [
            { page: targetPrevPage, rects: partnerSent.rects },
            { page: sentence.page, rects: localRects },
          ];
          stitchedLabel = `已拼接 p.${targetPrevPage}→p.${sentence.page}`;
        } else if (prevRegion) {
          const prevSents = splitAcademicSentences(prevRegion.content);
          const tail = prevSents[prevSents.length - 1]?.text;
          if (tail) {
            text = joinContinuedText(cleanSentenceText(tail), text);
            stitchedLabel = `已拼接 p.${prevRegion.page}→p.${sentence.page}`;
          }
        }
      }
    }

    // 2B. Continuation TO next page
    if (!stitchedLabel && sentence.isLastInParagraph) {
      const nextRegion =
        sentence.region?.continuedTo && regionsById
          ? regionsById.get(sentence.region.continuedTo)
          : undefined;
      const targetNextPage =
        nextRegion && nextRegion.page > sentence.page
          ? nextRegion.page
          : sentence.isLastBodyOnPage
            ? sentence.page + 1
            : null;

      if (targetNextPage !== null) {
        const nextIdx = allPageIndices?.get(targetNextPage);
        let partnerSent: IndexedSentence | undefined;
        if (nextIdx) {
          if (nextRegion) {
            const nextPara = nextIdx.paragraphsById.get(nextRegion.id);
            const firstId = nextPara?.sentenceIds[0];
            if (firstId) partnerSent = nextIdx.sentencesById.get(firstId);
          } else {
            partnerSent = nextIdx.sentences.find((s) => s.isFirstBodyOnPage);
          }
        }

        if (
          partnerSent &&
          (nextRegion || looksLikeTextContinuation(text, partnerSent.text))
        ) {
          text = joinContinuedText(text, partnerSent.text);
          highlights = [
            { page: sentence.page, rects: localRects },
            { page: targetNextPage, rects: partnerSent.rects },
          ];
          stitchedLabel = `已拼接 p.${sentence.page}→p.${targetNextPage}`;
        } else if (nextRegion) {
          const nextSents = splitAcademicSentences(nextRegion.content);
          const head = nextSents[0]?.text;
          if (head) {
            text = joinContinuedText(text, cleanSentenceText(head));
            stitchedLabel = `已拼接 p.${sentence.page}→p.${nextRegion.page}`;
          }
        }
      }
    }
  }

  return {
    id: sentence.id,
    page: sentence.page,
    text,
    rects: localRects,
    highlights,
    stitchedLabel,
    sentenceIndex: sentence.globalIndex,
    totalSentences: pageIndex.sentences.length,
    region: sentence.region,
  };
}

/**
 * Build a page-wide reading-order SentenceNavigationGroup (deduplicating stitched
 * cross-column tail duplicates so ↑/↓ never reads the same stitched sentence twice!).
 */
export function buildPageNavigationGroup(params: {
  pageIndex: PageSentenceIndex;
  activeSentence: IndexedSentence;
  allPageIndices?: Map<number, PageSentenceIndex>;
  regionsById?: Map<string, PaperRegion>;
}): { group: SentenceNavigationGroup; activeIndex: number } {
  const { pageIndex, activeSentence, allPageIndices, regionsById } = params;

  // Canonicalize stitched tail clicks to their head sentence so the group stays deduplicated
  const canonicalTargetId =
    activeSentence.stitchedRole === 'tail' && activeSentence.stitchedPartnerId
      ? activeSentence.stitchedPartnerId
      : activeSentence.id;

  const items: SentenceSelectionItem[] = [];
  let activeIndex = 0;

  for (const s of pageIndex.sentences) {
    if (s.stitchedRole === 'tail' && s.stitchedPartnerId) {
      continue;
    }
    const resolved = resolveIndexedSentence({
      sentence: s,
      pageIndex,
      allPageIndices,
      regionsById,
    });
    if (s.id === canonicalTargetId) {
      activeIndex = items.length;
    }
    items.push({
      ...resolved,
      sentenceIndex: items.length,
    });
  }

  const total = items.length;
  for (const it of items) {
    it.totalSentences = total;
  }

  return {
    group: {
      page: pageIndex.page,
      region: items[activeIndex]?.region,
      items,
    },
    activeIndex: Math.max(0, Math.min(items.length - 1, activeIndex)),
  };
}

/**
 * Backward-compatible helper that builds or reuses a PageSentenceIndex and extracts
 * the clicked sentence group.
 */
export function extractClickedSentenceGroup(params: {
  pageEl: HTMLElement;
  pageNum: number;
  clientX: number;
  clientY: number;
  region?: PaperRegion;
  pageRegions?: PaperRegion[];
  regionsById: Map<string, PaperRegion>;
  pageIndex?: PageSentenceIndex | null;
  allPageIndices?: Map<number, PageSentenceIndex>;
}): { group: SentenceNavigationGroup; activeIndex: number } | null {
  const {
    pageEl,
    pageNum,
    clientX,
    clientY,
    region,
    pageRegions,
    regionsById,
    allPageIndices,
  } = params;
  const pageRect = pageEl.getBoundingClientRect();
  if (pageRect.width <= 0 || pageRect.height <= 0) return null;

  const nx = (clientX - pageRect.left) / pageRect.width;
  const ny = (clientY - pageRect.top) / pageRect.height;

  const idx =
    params.pageIndex ??
    buildPageSentenceIndex({
      pageEl,
      pageNum,
      pageRegions: pageRegions ?? (region ? [region] : []),
    });
  if (!idx || idx.sentences.length === 0) return null;

  const hit = hitTestPageSentence(idx, nx, ny);
  if (!hit) return null;

  return buildPageNavigationGroup({
    pageIndex: idx,
    activeSentence: hit,
    allPageIndices,
    regionsById,
  });
}

export interface UnparsedParagraphBlock {
  text: string;
  rects: MarkRect[];
  bbox: MarkRect;
}

/**
 * Paragraph block extractor backed by the unified local geometric analyzer / PageSentenceIndex.
 */
export function extractClickedParagraphBlock(params: {
  pageEl: HTMLElement;
  clientX: number;
  clientY: number;
  pageNum?: number;
  pageIndex?: PageSentenceIndex | null;
}): UnparsedParagraphBlock | null {
  const { pageEl, clientX, clientY, pageNum = 1 } = params;
  const pageRect = pageEl.getBoundingClientRect();
  if (pageRect.width <= 0 || pageRect.height <= 0) return null;

  const nx = (clientX - pageRect.left) / pageRect.width;
  const ny = (clientY - pageRect.top) / pageRect.height;

  const idx =
    params.pageIndex ??
    buildPageSentenceIndex({
      pageEl,
      pageNum,
      pageRegions: [],
    });
  if (!idx) return null;

  const hit = hitTestPageParagraph(idx, nx, ny);
  if (!hit || !hit.text) return null;
  return {
    text: hit.text,
    rects: hit.rects,
    bbox: hit.bbox,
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
 * surrounding sentence context (resolved in O(1) from PageSentenceIndex when provided).
 */
export function extractClickedWord(params: {
  pageEl: HTMLElement;
  pageNum: number;
  clientX: number;
  clientY: number;
  region?: PaperRegion;
  regionsById?: Map<string, PaperRegion>;
  pageIndex?: PageSentenceIndex | null;
  allPageIndices?: Map<number, PageSentenceIndex>;
  includeContext?: boolean;
}): ClickedWordResult | null {
  const {
    pageEl,
    pageNum,
    clientX,
    clientY,
    region,
    regionsById,
    pageIndex,
    allPageIndices,
    includeContext,
  } = params;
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
  if (includeContext) {
    if (pageIndex) {
      const nx = (clientX - pageRect.left) / pageRect.width;
      const ny = (clientY - pageRect.top) / pageRect.height;
      const hit = hitTestPageSentence(pageIndex, nx, ny);
      if (hit) {
        context = resolveIndexedSentence({
          sentence: hit,
          pageIndex,
          allPageIndices,
          regionsById,
        }).text;
      }
    } else if (regionsById) {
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
  }

  return { word: cleanSentenceText(span.word), rects, context };
}
