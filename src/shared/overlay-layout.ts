import type {
  MarkRect,
  OverlayBlockKind,
  PaperRegion,
} from './types.js';
import {
  hashOverlaySourceText,
  normalizeOverlaySourceText,
} from './overlay-hash.js';

export interface RawPageTextSpan {
  id: number;
  text: string;
  /** Normalized [0..1] top-left coordinates */
  x: number;
  y: number;
  w: number;
  h: number;
  /** True when glyph baseline is rotated ~90/270 deg (margin watermarks) */
  isRotated?: boolean;
  fontName?: string;
}

export interface OverlayVisualLine {
  items: RawPageTextSpan[];
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  centerY: number;
  avgH: number;
  text: string;
  /** Number of horizontally separated cell clusters (wide gaps > 0.032) */
  wideGapClusters: number;
}

export interface OverlayColumnInterval {
  x1: number;
  x2: number;
}

export interface ExtractedOverlaySlice {
  id: string;
  page: number;
  order: number;
  kind: OverlayBlockKind;
  bbox: MarkRect;
  avgLineHeight: number;
  sourceText: string;
  sourceHash: string;
  regionId?: string;
  continuedFromId?: string;
  continuedToId?: string;
}

export interface LogicalOverlayTranslationUnit {
  logicalId: string;
  kind: OverlayBlockKind;
  text: string;
  sourceHash: string;
  slices: ExtractedOverlaySlice[];
}

export interface PageOverlayExtractionResult {
  page: number;
  layoutSource: 'local' | 'paddle';
  medianLineHeight: number;
  columns: OverlayColumnInterval[];
  slices: ExtractedOverlaySlice[];
  nextInReferencesSection: boolean;
}

const REFERENCES_HEADING_RE =
  /^(?:(?:\d+(?:\.\d+)*|[IVX]{1,4})\.?\s+)?(?:References|Bibliography|Literature\s+Cited|Works\s+Cited|Cited\s+Literature|参考文献)\s*$/i;

const POST_REFERENCES_HEADING_RE =
  /^(?:(?:\d+(?:\.\d+)*|[IVX]{1,4}|[A-Z])\.?\s+)?(?:Appendix|Appendices|Supplementary(?:\s+(?:Materials?|Information|Data|Methods?|Tables?|Figures?))?|Supplemental(?:\s+(?:Materials?|Information|Data))?|Extended\s+Data|Supporting\s+Information|附录|补充材料)\b/i;

const CAPTION_START_RE =
  /^(?:Extended\s+Data\s+|Supplementary\s+|Supplemental\s+)?(?:Figure|Fig\.?|Figures|Figs\.?|Table|Tab\.?|Scheme|Chart|Box|图|表)\s*[S]?\d+[A-Za-z]?(?:\s*[-–—]\s*\d+)?\s*(?:[.:|—–-]|\([A-Za-z]\)|\s+[A-Z\u4e00-\u9fff])/i;

const TABLE_CAPTION_START_RE =
  /^(?:Extended\s+Data\s+|Supplementary\s+|Supplemental\s+)?(?:Table|Tab\.?|表)\s*[S]?\d+[A-Za-z]?\s*(?:[.:|—–-]|\s+[A-Z\u4e00-\u9fff])/i;

const FIGURE_CAPTION_START_RE =
  /^(?:Extended\s+Data\s+|Supplementary\s+|Supplemental\s+)?(?:Figure|Fig\.?|Figures|Figs\.?|Scheme|图)\s*[S]?\d+[A-Za-z]?\s*(?:[.:|—–-]|\([A-Za-z]\)|\s+[A-Z\u4e00-\u9fff])/i;

const CANONICAL_SECTION_HEADING_RE =
  /^(?:(?:\d+(?:\.\d+){0,2}|[IVX]{1,4})\.?\s+)?(?:Abstract|Summary|Introduction|Background|Related\s+Work|Materials?\s+and\s+Methods?|Methods?|Patients?\s+and\s+Methods?|Study\s+Design|Statistical\s+Analysis|Results?(?:\s+and\s+Discussion)?|Experiments?|Evaluation|Discussion|Limitations?|Conclusions?|Concluding\s+Remarks|Clinical\s+Perspectives?|What\s+Is\s+New\??|What\s+Are\s+the\s+Clinical\s+Implications\??|Research\s+in\s+Context|Acknowledgments?|Acknowledgements?|Funding|Disclosures?|Conflicts?\s+of\s+Interest|Data\s+Availability|Author\s+Contributions?)\s*[:.]?$/i;

const COMMON_PROSE_WORDS_RE =
  /\b(?:the|and|of|in|to|with|for|were|was|is|are|that|from|by|as|at|on|this|these|patients|study|group|results|showed|associated|compared|between|using|after|during|levels|increased|decreased|significant|significantly|analysis|data|model|method|observed|indicate|suggest|however|moreover|therefore|although|while|which|have|has|had|been|can|may)\b/gi;

export function isReferencesSectionHeading(text: string): boolean {
  const clean = text.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim();
  if ( clean.length > 48 ) return false;
  return REFERENCES_HEADING_RE.test(clean);
}

export function isPostReferencesHeading(text: string): boolean {
  const clean = text.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim();
  if (clean.length > 80) return false;
  return POST_REFERENCES_HEADING_RE.test(clean);
}

export function isCaptionText(text: string): boolean {
  const clean = text.replace(/^#+\s*/, '').trim();
  return CAPTION_START_RE.test(clean);
}

export function joinOverlayContinuedText(a: string, b: string): string {
  const left = a.trimEnd();
  const right = b.trimStart();
  if (!left) return right;
  if (!right) return left;
  if (/[a-zA-Z]-$/.test(left) && /^[a-z]/.test(right)) {
    return `${left.slice(0, -1)}${right}`;
  }
  if (
    /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]$/.test(left) &&
    /^[\u4e00-\u9fff]/.test(right)
  ) {
    return `${left}${right}`;
  }
  return `${left} ${right}`;
}

function stripTrailingCitations(text: string): string {
  return text
    .trim()
    .replace(/\s*\[\d+(?:\s*[-–—,]\s*\d+)*\]\s*$/g, '')
    .replace(/\s*\(\d+(?:\s*[-–—,]\s*\d+)*\)\s*$/g, '')
    .replace(/[¹²³⁴⁵⁶⁷⁸⁹⁰,\-–—]+$/g, '')
    .replace(/["'”’\)\]]+$/g, '')
    .trim();
}

export function looksLikeOverlayContinuation(prevRaw: string, nextRaw: string): boolean {
  const prev = prevRaw.trim();
  const next = nextRaw.trim();
  if (prev.length < 20 || next.length < 12) return false;
  if (isCaptionText(next) || isReferencesSectionHeading(next)) return false;
  if (CANONICAL_SECTION_HEADING_RE.test(next)) return false;
  if (/^(?:\d+(?:\.\d+)*\.?\s+[A-Z]|#{1,6}\s+)/.test(next)) return false;

  if (/[a-zA-Z]-$/.test(prev) && /^[a-z]/.test(next)) return true;

  const prevClean = stripTrailingCitations(prev);
  if (/[.!?。！？:]$/.test(prevClean)) return false;

  const startsContinuation =
    /^[a-z,;)\]\u0370-\u03ff±×÷=<>≤≥]/.test(next) ||
    /^(?:and|or|but|nor|yet|that|which|where|when|while|with|without|from|to|in|into|of|for|by|as|at|than|were|was|is|are|be|been|being|had|have|has|can|could|may|might|will|would|should|using|including|between|among|during|after|before|under|over|through)\b/i.test(
      next
    );
  if (startsContinuation) return true;

  if (
    /(?:[,;(\[]|\b(?:in|of|for|with|without|and|or|to|from|by|as|at|the|a|an|that|which|between|among|including|such as|versus|vs|both|either|neither|than|into|onto|upon|via|per))$/i.test(
      prevClean
    )
  ) {
    return true;
  }

  return false;
}

export function estimateMedianHeight(spans: RawPageTextSpan[]): number {
  if (spans.length === 0) return 0.013;
  const entries: Array<{ h: number; w: number }> = [];
  let totalW = 0;
  for (const s of spans) {
    if (!Number.isFinite(s.h) || s.h <= 0) continue;
    const len = Math.max(1, s.text.trim().length);
    entries.push({ h: s.h, w: len });
    totalW += len;
  }
  if (entries.length === 0) return 0.013;
  entries.sort((a, b) => a.h - b.h);
  let acc = 0;
  const half = totalW / 2;
  for (const e of entries) {
    acc += e.w;
    if (acc >= half) return e.h;
  }
  return entries[Math.floor(entries.length / 2)].h;
}

function finalizeLine(items: RawPageTextSpan[], medH: number): OverlayVisualLine {
  items.sort((a, b) => a.x - b.x || a.y - b.y);
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  let cySum = 0;
  let hSum = 0;
  let weightSum = 0;

  let text = '';
  let prev: RawPageTextSpan | null = null;
  let wideGapClusters = 0;

  for (const it of items) {
    if (it.x < x1) x1 = it.x;
    if (it.y < y1) y1 = it.y;
    if (it.x + it.w > x2) x2 = it.x + it.w;
    if (it.y + it.h > y2) y2 = it.y + it.h;

    const s = it.text;
    if (s) {
      if (!prev) {
        wideGapClusters = 1;
      } else {
        const gap = it.x - (prev.x + prev.w);
        const refH = Math.max(prev.h, it.h, 0.006);
        if (gap > Math.max(0.032, refH * 2.4)) {
          wideGapClusters++;
        }
        const spaceThresh = Math.max(0.002, refH * 0.16);
        if (gap > spaceThresh && !text.endsWith(' ') && !s.startsWith(' ')) {
          text += ' ';
        }
      }
      text += s;
      prev = it;
    }

    if (it.h >= medH * 0.68) {
      const w = Math.max(1, it.text.trim().length);
      cySum += (it.y + it.h / 2) * w;
      hSum += it.h * w;
      weightSum += w;
    }
  }

  if (weightSum === 0) {
    for (const it of items) {
      const w = Math.max(1, it.text.trim().length);
      cySum += (it.y + it.h / 2) * w;
      hSum += it.h * w;
      weightSum += w;
    }
  }

  return {
    items,
    x1: Number.isFinite(x1) ? x1 : 0,
    y1: Number.isFinite(y1) ? y1 : 0,
    x2: Number.isFinite(x2) ? x2 : 0,
    y2: Number.isFinite(y2) ? y2 : 0,
    centerY: weightSum > 0 ? cySum / weightSum : (y1 + y2) / 2,
    avgH: weightSum > 0 ? hSum / weightSum : medH,
    text: text.replace(/\s+/g, ' ').trim(),
    wideGapClusters,
  };
}

/**
 * Two-pass visual line clustering that attaches superscripts/subscripts to their
 * host line instead of creating spurious micro-lines.
 */
export function clusterOverlayLines(
  spans: RawPageTextSpan[],
  providedMedH?: number
): OverlayVisualLine[] {
  if (spans.length === 0) return [];
  const medH = providedMedH ?? estimateMedianHeight(spans);
  const smallThresh = medH * 0.68;

  const normalSpans: RawPageTextSpan[] = [];
  const smallSpans: RawPageTextSpan[] = [];
  for (const s of spans) {
    if (s.h < smallThresh && s.text.trim().length <= 16) {
      smallSpans.push(s);
    } else {
      normalSpans.push(s);
    }
  }

  const primary = normalSpans.length > 0 ? normalSpans : spans;
  const secondary = normalSpans.length > 0 ? smallSpans : [];
  const sortedPrimary = [...primary].sort(
    (a, b) => a.y + a.h / 2 - (b.y + b.h / 2) || a.x - b.x
  );

  interface MutableLine {
    items: RawPageTextSpan[];
    y1: number;
    y2: number;
    centerY: number;
    avgH: number;
    weight: number;
  }

  const rawLines: MutableLine[] = [];
  for (const item of sortedPrimary) {
    const itemCy = item.y + item.h / 2;
    let bestLine: MutableLine | null = null;
    let bestDiff = Infinity;

    for (let li = rawLines.length - 1; li >= Math.max(0, rawLines.length - 6); li--) {
      const line = rawLines[li];
      const refH = Math.max(medH, Math.min(line.avgH, item.h));
      const diff = Math.abs(itemCy - line.centerY);
      const overlap = Math.min(item.y + item.h, line.y2) - Math.max(item.y, line.y1);
      const minH = Math.max(0.002, Math.min(item.h, line.y2 - line.y1));

      if (
        (diff <= Math.max(0.0038, refH * 0.48) || overlap >= minH * 0.45) &&
        diff < bestDiff
      ) {
        bestDiff = diff;
        bestLine = line;
      }
    }

    if (bestLine) {
      bestLine.items.push(item);
      const w = Math.max(1, item.text.trim().length);
      bestLine.centerY =
        (bestLine.centerY * bestLine.weight + itemCy * w) / (bestLine.weight + w);
      bestLine.avgH =
        (bestLine.avgH * bestLine.weight + item.h * w) / (bestLine.weight + w);
      bestLine.weight += w;
      bestLine.y1 = Math.min(bestLine.y1, item.y);
      bestLine.y2 = Math.max(bestLine.y2, item.y + item.h);
    } else {
      const w = Math.max(1, item.text.trim().length);
      rawLines.push({
        items: [item],
        y1: item.y,
        y2: item.y + item.h,
        centerY: itemCy,
        avgH: item.h,
        weight: w,
      });
    }
  }

  rawLines.sort((a, b) => a.centerY - b.centerY);

  for (const sp of secondary) {
    const spBottom = sp.y + sp.h;
    const spCy = sp.y + sp.h / 2;
    let bestLine: MutableLine | null = null;
    let bestScore = Infinity;

    for (const line of rawLines) {
      const lineH = Math.max(line.avgH, medH);
      if (spBottom < line.y1 - lineH * 0.45 || sp.y > line.y2 + lineH * 0.45) continue;

      let minHx = Infinity;
      for (const it of line.items) {
        const dx =
          sp.x >= it.x && sp.x <= it.x + it.w
            ? 0
            : sp.x > it.x + it.w
              ? sp.x - (it.x + it.w)
              : it.x - (sp.x + sp.w);
        if (dx < minHx) minHx = dx;
      }
      if (minHx > 0.08) continue;

      const score = Math.abs(spCy - line.centerY) / lineH + minHx * 6;
      if (score < bestScore) {
        bestScore = score;
        bestLine = line;
      }
    }

    if (bestLine && bestScore < 2.2) {
      bestLine.items.push(sp);
    } else {
      rawLines.push({
        items: [sp],
        y1: sp.y,
        y2: sp.y + sp.h,
        centerY: spCy,
        avgH: sp.h,
        weight: 1,
      });
    }
  }

  rawLines.sort((a, b) => a.centerY - b.centerY);
  return rawLines
    .map((l) => finalizeLine(l.items, medH))
    .filter((l) => l.text.length > 0);
}

function spanCrossesCut(s: RawPageTextSpan, cut: number): boolean {
  return s.x < cut - 0.02 && s.x + s.w > cut + 0.02;
}

function spanSpansAnyColumnCut(
  s: RawPageTextSpan,
  columns: OverlayColumnInterval[]
): boolean {
  if (columns.length <= 1) return false;
  for (let i = 0; i < columns.length - 1; i++) {
    if (spanCrossesCut(s, columns[i].x2)) return true;
  }
  return false;
}

/**
 * Detect 1, 2, or 3 page columns directly from raw PDF text spans via X-projection
 * valley analysis BEFORE line clustering so same-Y spans in Left and Right columns
 * never merge across the column gutter!
 */
export function detectOverlayColumnsFromSpans(
  spans: RawPageTextSpan[]
): OverlayColumnInterval[] {
  const rawBodySpans = spans.filter(
    (s) => !s.isRotated && s.y >= 0.055 && s.y + s.h <= 0.945 && s.w >= 0.006
  );
  if (rawBodySpans.length < 6) {
    return [{ x1: 0, x2: 1 }];
  }

  const medH = estimateMedianHeight(rawBodySpans);

  // Pre-merge word-fragmented inline spans (e.g. pdflatex per-word TextItems separated by normal spaces <= 0.017)
  // without crossing genuine column gutters (>= 0.020) or wide table cell gaps (>= 0.032).
  const sortedRaw = [...rawBodySpans].sort(
    (a, b) => a.y + a.h / 2 - (b.y + b.h / 2) || a.x - b.x
  );
  interface InlineRun {
    x: number;
    y: number;
    w: number;
    h: number;
    cy: number;
  }
  const bodyRuns: InlineRun[] = [];
  const maxWordSpace = Math.min(0.017, Math.max(0.009, medH * 1.25));

  for (const sp of sortedRaw) {
    const cy = sp.y + sp.h / 2;
    let merged = false;
    for (let i = bodyRuns.length - 1; i >= Math.max(0, bodyRuns.length - 8); i--) {
      const run = bodyRuns[i];
      if (Math.abs(cy - run.cy) > Math.max(0.0035, medH * 0.45)) continue;
      const gap = sp.x - (run.x + run.w);
      if (gap >= -0.004 && gap <= maxWordSpace) {
        const x1 = Math.min(run.x, sp.x);
        const x2 = Math.max(run.x + run.w, sp.x + sp.w);
        run.x = x1;
        run.w = x2 - x1;
        run.y = Math.min(run.y, sp.y);
        run.h = Math.max(run.h, sp.h);
        merged = true;
        break;
      }
    }
    if (!merged) {
      bodyRuns.push({ x: sp.x, y: sp.y, w: sp.w, h: sp.h, cy });
    }
  }

  if (bodyRuns.length < 6) {
    return [{ x1: 0, x2: 1 }];
  }

  // Separate spanning runs (full-width lines or centered lines crossing [0.44, 0.56] with width > 0.36;
  // 3-column middle columns have width ~0.26..0.30 so they remain in candidateRuns!)
  const wideSpanning = bodyRuns.filter(
    (s) => s.w > 0.36 && s.x < 0.44 && s.x + s.w > 0.56
  );
  const candidateSpans = bodyRuns.filter(
    (s) => !(s.w > 0.36 && s.x < 0.44 && s.x + s.w > 0.56)
  ).map((r, idx) => ({
    id: idx,
    text: 'x',
    x: r.x,
    y: r.y,
    w: r.w,
    h: r.h,
  }));

  // On a true single-column page, most lines cross [0.44, 0.56], leaving only short paragraph-tail lines in candidateSpans
  if (
    candidateSpans.length < 6 ||
    candidateSpans.length < (wideSpanning.length + candidateSpans.length) * 0.4
  ) {
    return [{ x1: 0, x2: 1 }];
  }

  const BINS = 200;
  const hist = new Float32Array(BINS);
  for (const s of candidateSpans) {
    const sBin = Math.max(0, Math.min(BINS - 1, Math.floor(s.x * BINS)));
    const eBin = Math.max(0, Math.min(BINS - 1, Math.floor((s.x + s.w) * BINS)));
    for (let b = sBin; b <= eBin; b++) {
      hist[b] += 1;
    }
  }

  let peak = 0;
  for (let b = 0; b < BINS; b++) {
    if (hist[b] > peak) peak = hist[b];
  }
  if (peak < 3) return [{ x1: 0, x2: 1 }];

  const valleyThresh = Math.max(0, Math.min(2, peak * 0.06));
  const gutters: Array<{ center: number; width: number }> = [];
  let inValley = false;
  let vStart = 0;
  const minBin = Math.floor(0.22 * BINS);
  const maxBin = Math.floor(0.78 * BINS);

  for (let b = minBin; b <= maxBin; b++) {
    if (hist[b] <= valleyThresh) {
      if (!inValley) {
        inValley = true;
        vStart = b;
      }
    } else if (inValley) {
      inValley = false;
      const width = (b - vStart) / BINS;
      if (width >= 0.012) {
        gutters.push({ center: (vStart + b) / (2 * BINS), width });
      }
    }
  }
  if (inValley) {
    const width = (maxBin - vStart) / BINS;
    if (width >= 0.012) {
      gutters.push({ center: (vStart + maxBin) / (2 * BINS), width });
    }
  }

  if (gutters.length === 0) return [{ x1: 0, x2: 1 }];

  // Also ensure word-fragmented single-column prose doesn't false-trigger a column cut:
  // On a true multi-column gutter, almost NO candidate spans cross the cut!
  const validateCuts = (cuts: number[]): OverlayColumnInterval[] | null => {
    const sortedCuts = [...cuts].sort((a, b) => a - b);
    for (const cut of sortedCuts) {
      const crossingCount = candidateSpans.filter((s) => spanCrossesCut(s, cut)).length;
      if (crossingCount > Math.max(2, candidateSpans.length * 0.08)) {
        return null;
      }
    }

    const bounds = [0, ...sortedCuts, 1];
    const intervals: OverlayColumnInterval[] = [];
    for (let i = 0; i < bounds.length - 1; i++) {
      const x1 = bounds[i];
      const x2 = bounds[i + 1];
      if (x2 - x1 < 0.16) return null;
      const colSpans = candidateSpans.filter((s) => {
        const cx = s.x + s.w / 2;
        return cx >= x1 && cx <= x2 && s.x >= x1 - 0.025 && s.x + s.w <= x2 + 0.025;
      });
      if (colSpans.length < 3) return null;
      intervals.push({ x1, x2 });
    }
    return intervals;
  };

  if (gutters.length >= 2) {
    const leftG = gutters.find((g) => g.center >= 0.25 && g.center <= 0.42);
    const rightG = gutters.find((g) => g.center >= 0.58 && g.center <= 0.75);
    if (leftG && rightG && rightG.center - leftG.center >= 0.2) {
      const threeCols = validateCuts([leftG.center, rightG.center]);
      if (threeCols) return threeCols;
    }
  }

  const rankedTwoCol = [...gutters].sort((a, b) => {
    const sA = a.width * 2 - Math.abs(a.center - 0.5) * 0.4;
    const sB = b.width * 2 - Math.abs(b.center - 0.5) * 0.4;
    return sB - sA;
  });
  for (const g of rankedTwoCol) {
    const twoCols = validateCuts([g.center]);
    if (twoCols) return twoCols;
  }

  return [{ x1: 0, x2: 1 }];
}

function isRunningHeaderOrFooterLine(line: OverlayVisualLine, medH: number): boolean {
  const t = line.text.trim();
  const isTopEdge = line.y1 < 0.048 && line.avgH <= medH * 1.18;
  const isBottomEdge = line.y2 > 0.952 && line.avgH <= medH * 1.18;
  if (!isTopEdge && !isBottomEdge) return false;
  if (/^\d{1,4}$/.test(t)) return true;
  if (t.length <= 130) return true;
  return false;
}

function lineSpansColumnCuts(
  line: OverlayVisualLine,
  columns: OverlayColumnInterval[]
): boolean {
  if (columns.length <= 1) return false;
  for (let i = 0; i < columns.length - 1; i++) {
    const cut = columns[i].x2;
    if (line.x1 < cut - 0.025 && line.x2 > cut + 0.025) {
      return true;
    }
  }
  return false;
}

interface RawParagraphCandidate {
  lines: OverlayVisualLine[];
  bbox: MarkRect;
  avgH: number;
  text: string;
  isSpanning: boolean;
  columnIndex: number;
  bandIndex: number;
}

function unionLinesBbox(lines: OverlayVisualLine[]): MarkRect {
  let x1 = 1;
  let y1 = 1;
  let x2 = 0;
  let y2 = 0;
  for (const l of lines) {
    if (l.x1 < x1) x1 = l.x1;
    if (l.y1 < y1) y1 = l.y1;
    if (l.x2 > x2) x2 = l.x2;
    if (l.y2 > y2) y2 = l.y2;
  }
  return {
    x: Math.max(0, x1),
    y: Math.max(0, y1),
    w: Math.max(0.004, Math.min(1, x2) - Math.max(0, x1)),
    h: Math.max(0.004, Math.min(1, y2) - Math.max(0, y1)),
  };
}

function joinBlockLinesText(lines: OverlayVisualLine[]): string {
  let out = '';
  for (const l of lines) {
    const cur = l.text.trim();
    if (!cur) continue;
    if (!out) {
      out = cur;
      continue;
    }
    if (/[a-zA-Z]-$/.test(out) && /^[a-z]/.test(cur)) {
      out = `${out.slice(0, -1)}${cur}`;
    } else {
      out = `${out} ${cur}`;
    }
  }
  return normalizeOverlaySourceText(out);
}

function splitColumnLinesIntoBlocks(
  lines: OverlayVisualLine[],
  medH: number,
  medGap: number,
  bandIndex: number,
  columnIndex: number,
  isSpanning: boolean
): RawParagraphCandidate[] {
  if (lines.length === 0) return [];
  const sorted = [...lines].sort((a, b) => a.centerY - b.centerY);

  const x1s = sorted.map((l) => l.x1).sort((a, b) => a - b);
  const x2s = sorted.map((l) => l.x2).sort((a, b) => a - b);
  const colLeft = x1s[Math.floor(x1s.length * 0.2)] ?? sorted[0].x1;
  const colRight = x2s[Math.floor(x2s.length * 0.8)] ?? sorted[0].x2;
  const colWidth = Math.max(0.1, colRight - colLeft);

  const paraGapThresh = Math.max(medH * 0.82, medGap * 1.8 + 0.0028);
  const indentThresh = Math.max(0.011, medH * 0.85);

  const groups: OverlayVisualLine[][] = [[sorted[0]]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    const gap = cur.y1 - prev.y2;

    const largeGap = gap > paraGapThresh;
    const heightJump = Math.abs(cur.avgH - prev.avgH) / Math.max(medH, 0.005) > 0.19;
    const curIndented =
      cur.x1 - colLeft > indentThresh &&
      cur.x1 - prev.x1 > indentThresh * 0.85 &&
      cur.x2 >= colLeft + colWidth * 0.48;
    const prevShortEnded =
      prev.x2 < colRight - Math.max(0.042, colWidth * 0.14) &&
      /[.!?。！？:]["'”’\)\]]?(?:\s*\[\d+(?:[-–,]\d+)*\]|\s*\d+)?$/.test(prev.text.trim()) &&
      gap > medGap * 0.55;
    const curStartsSpecial =
      isCaptionText(cur.text) ||
      isReferencesSectionHeading(cur.text) ||
      CANONICAL_SECTION_HEADING_RE.test(cur.text.trim());
    const prevWasStandaloneHeading =
      groups[groups.length - 1].length === 1 &&
      (CANONICAL_SECTION_HEADING_RE.test(prev.text.trim()) ||
        isReferencesSectionHeading(prev.text) ||
        prev.avgH > medH * 1.18);

    // Separate table-like multi-cell rows from adjacent normal prose paragraphs
    const tableTransition =
      (prev.wideGapClusters >= 3) !== (cur.wideGapClusters >= 3);

    if (
      largeGap ||
      heightJump ||
      curIndented ||
      prevShortEnded ||
      curStartsSpecial ||
      prevWasStandaloneHeading ||
      tableTransition
    ) {
      groups.push([cur]);
    } else {
      groups[groups.length - 1].push(cur);
    }
  }

  return groups
    .map((grp) => {
      const avgH =
        grp.reduce((acc, l) => acc + l.avgH, 0) / Math.max(1, grp.length);
      return {
        lines: grp,
        bbox: unionLinesBbox(grp),
        avgH,
        text: joinBlockLinesText(grp),
        isSpanning,
        columnIndex,
        bandIndex,
      };
    })
    .filter((b) => b.text.length > 0);
}

function estimateMedianLineGap(lines: OverlayVisualLine[], medH: number): number {
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const g = lines[i].y1 - lines[i - 1].y2;
    if (g >= 0 && g <= medH * 1.2) gaps.push(g);
  }
  if (gaps.length === 0) return medH * 0.28;
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

function rectIntersectionArea(a: MarkRect, b: MarkRect): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ix * iy;
}

/**
 * Guardrail #1: Detect text blocks located inside embedded bitmap/vector Figures
 * or looking like axis tick clusters / sub-panel markers "(A)", "p < 0.05", "WT".
 */
function isFigureInternalBlock(
  cand: RawParagraphCandidate,
  visualBoxes: MarkRect[],
  figureCaptionBoxes: MarkRect[]
): boolean {
  const text = cand.text.trim();
  if (isCaptionText(text) || CANONICAL_SECTION_HEADING_RE.test(text)) {
    return false;
  }

  const area = Math.max(0.00001, cand.bbox.w * cand.bbox.h);
  for (const vb of visualBoxes) {
    const inter = rectIntersectionArea(cand.bbox, vb);
    if (inter / area >= 0.42) {
      // Allow genuine shaded prose callout boxes (long multi-sentence prose >= 170 chars)
      const proseMatches = text.match(COMMON_PROSE_WORDS_RE)?.length || 0;
      if (text.length >= 170 && proseMatches >= 6) {
        return false;
      }
      return true;
    }
  }

  // Pure axis tick / scale labels (e.g. "0 20 40 60 80 100", "(A) (B)", "***", "p = 0.003")
  if (
    /^[\d\s.,%±+\-–—/*()A-Da-d<>≤≥=]+$/.test(text) &&
    !/^(?:\d+(?:\.\d+)*)\s+[A-Za-z]{4,}/.test(text)
  ) {
    return true;
  }

  // Short isolated non-prose label sitting immediately above a Figure caption (pure-vector plots!)
  if (text.length <= 55 && cand.lines.length <= 2) {
    const proseWords = text.match(COMMON_PROSE_WORDS_RE)?.length || 0;
    const endsWithPeriod = /[.!?]$/.test(text);
    if (proseWords === 0 && !endsWithPeriod) {
      for (const fc of figureCaptionBoxes) {
        const horizOverlap =
          Math.min(cand.bbox.x + cand.bbox.w, fc.x + fc.w + 0.04) -
          Math.max(cand.bbox.x, fc.x - 0.04);
        const vertAbove = fc.y - (cand.bbox.y + cand.bbox.h);
        if (horizOverlap > 0 && vertAbove >= -0.01 && vertAbove <= 0.36) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Guardrail #2: Detect three-line statistical / clinical Table cell blocks.
 */
function isStatisticalTableBlock(
  cand: RawParagraphCandidate,
  tableCaptionBoxes: MarkRect[]
): boolean {
  const text = cand.text.trim();
  if (isCaptionText(text) || CANONICAL_SECTION_HEADING_RE.test(text)) {
    return false;
  }

  // 1. Multi-column wide-gap cells across lines (classic 3+ column table row signature)
  const multiCellLines = cand.lines.filter((l) => l.wideGapClusters >= 3).length;
  if (
    multiCellLines >= 2 ||
    (cand.lines.length === 1 && multiCellLines === 1 && (text.match(COMMON_PROSE_WORDS_RE)?.length || 0) <= 1)
  ) {
    return true;
  }

  // 2. High numeric/statistical cell density (Mean ± SD, n (%), IQR, P-value columns)
  const statTokens =
    text.match(
      /(?:±|\b\d+\.\d+\b|\(\d+(?:\.\d+)?%\)|<\s*0\.0\d+|\bIQR\b|\bSD\b|\bRef\.?\b|\bN\/A\b)/g
    )?.length || 0;
  const proseWords = text.match(COMMON_PROSE_WORDS_RE)?.length || 0;
  const wordCount = text.split(/\s+/).filter(Boolean).length;

  if (wordCount >= 4 && statTokens >= 3 && proseWords <= Math.floor(wordCount * 0.08)) {
    return true;
  }

  // 3. Inside a Table zone right below a "Table N." caption
  for (const tc of tableCaptionBoxes) {
    const horizOverlap =
      Math.min(cand.bbox.x + cand.bbox.w, tc.x + tc.w + 0.05) -
      Math.max(cand.bbox.x, tc.x - 0.05);
    const vertBelow = cand.bbox.y - (tc.y + tc.h);
    if (horizOverlap > 0 && vertBelow >= -0.01 && vertBelow <= 0.42) {
      if (
        cand.lines.some((l) => l.wideGapClusters >= 2) &&
        proseWords <= Math.max(1, Math.floor(wordCount * 0.12))
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Guardrail #3: Detect standalone display equations (e.g. centered math + "(1)").
 */
function isStandaloneFormulaBlock(cand: RawParagraphCandidate): boolean {
  const text = cand.text.trim();
  if (cand.lines.length > 4 || text.length > 220) return false;
  if (isCaptionText(text) || CANONICAL_SECTION_HEADING_RE.test(text)) return false;

  const proseWords = text.match(COMMON_PROSE_WORDS_RE)?.length || 0;
  if (proseWords >= 4) return false;

  const hasEqNumber = /\((?:\d+(?:\.\d+)?|[A-Z]?\d+[a-z]?)\)\s*$/.test(text);
  const mathChars =
    text.match(/[=+\-×÷±∑∏∫√∂∇∞≈≠≤≥<>∈∉⊂⊃∪∩→←↔\u0370-\u03ff^_{}]/g)?.length || 0;
  const nonSpaceLen = Math.max(1, text.replace(/\s+/g, '').length);

  if (hasEqNumber && mathChars >= 2 && proseWords <= 2) return true;
  if (mathChars / nonSpaceLen >= 0.28 && proseWords <= 1) return true;
  return false;
}

function hasBibliographySignature(text: string): boolean {
  const t = text.trim();
  if (!/^(?:\[\d{1,3}\]|\d{1,3}\.)\s+[A-Z]/.test(t)) return false;
  const hasYear = /\b(?:19|20)\d{2}[a-z]?\b/.test(t);
  const hasCiteDetail =
    /(?:\b\d+\s*[:;(]\s*\d+|\bpp?\.\s*\d+|doi\s*[:/]\s*10\.|arXiv:\d{4}\.|\bJ\.\s+[A-Z]|\bMed\.|\bCardiol\.|\bLancet\b|\bCirculation\b|\bPediatr\.)/i.test(
      t
    );
  return hasYear && hasCiteDetail;
}

/**
 * Guardrail #1b: Skip journal boilerplate / author affiliation / correspondence metadata lines
 * so author names and email addresses stay crisp in their original English typography.
 */
function isFrontmatterBoilerplateBlock(
  cand: RawParagraphCandidate,
  pageNum: number,
  medH: number
): boolean {
  const t = cand.text.trim();
  if (/@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(t) && t.length < 260) return true;
  if (/^(?:DOI|ISSN|PMID|Received|Accepted|Published\s+online|Copyright|©)\b/i.test(t) && t.length < 260) {
    return true;
  }
  // Author roster line on Page 1 (comma-separated names with affiliation digits/asterisks, no prose verbs, not oversized paper title)
  if (
    pageNum === 1 &&
    cand.avgH < medH * 1.42 &&
    t.length < 320 &&
    (t.match(/,/g)?.length || 0) >= 2 &&
    (t.match(COMMON_PROSE_WORDS_RE)?.length || 0) === 0 &&
    /[1-9*†‡§]/.test(t) &&
    !isCaptionText(t)
  ) {
    return true;
  }
  return false;
}

function classifyOverlayBlockKind(
  cand: RawParagraphCandidate,
  pageNum: number,
  medH: number
): OverlayBlockKind {
  const t = cand.text.trim();
  if (isCaptionText(t)) return 'caption';
  if (
    isReferencesSectionHeading(t) ||
    isPostReferencesHeading(t) ||
    CANONICAL_SECTION_HEADING_RE.test(t)
  ) {
    return 'heading';
  }
  if (
    cand.lines.length <= 3 &&
    t.length <= 180 &&
    (cand.avgH >= medH * 1.18 ||
      (pageNum === 1 && cand.bbox.y < 0.28 && cand.avgH >= medH * 1.12) ||
      /^(?:\d+(?:\.\d+){0,2}|[IVX]{1,4})\.?\s+[A-Z]/.test(t)) &&
    !/[.!?]$/.test(t)
  ) {
    return 'heading';
  }
  return 'paragraph';
}

function findColumnIdx(cx: number, columns: OverlayColumnInterval[]): number {
  for (let i = 0; i < columns.length; i++) {
    if (cx >= columns[i].x1 && cx <= columns[i].x2) return i;
  }
  return 0;
}

function regionSpansCols(region: PaperRegion, columns: OverlayColumnInterval[]): boolean {
  if (columns.length <= 1) return true;
  for (let i = 0; i < columns.length - 1; i++) {
    const cut = columns[i].x2;
    if (region.bbox.x < cut - 0.03 && region.bbox.x + region.bbox.w > cut + 0.03) {
      return true;
    }
  }
  return false;
}

function cleanPaddleRegionMarkdown(raw: string): string {
  return normalizeOverlaySourceText(
    (raw || '')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
  );
}

/**
 * Extract translatable overlay slices for a single PDF page using:
 *  - Dual-source fusion when PaddleOCR `paddleRegions` exist for this page, OR
 *  - Instant local XY-Cut multi-band/multi-column geometric analysis + 5 scientific guardrails!
 */
export function extractPageOverlaySlices(params: {
  pageNum: number;
  spans: RawPageTextSpan[];
  visualBoxes?: MarkRect[];
  paddleRegions?: PaperRegion[];
  inReferencesSection?: boolean;
}): PageOverlayExtractionResult {
  const {
    pageNum,
    spans: rawSpans,
    visualBoxes = [],
    paddleRegions = [],
    inReferencesSection = false,
  } = params;

  // Guardrail #4a: Strip 90-degree rotated margin watermarks & empty spans
  const spans = rawSpans.filter(
    (s) => !s.isRotated && s.text && s.text.trim().length > 0 && s.w > 0 && s.h > 0
  );

  const medH = estimateMedianHeight(spans);
  // Detect columns directly from spans BEFORE line clustering so left & right column spans at identical Y never merge!
  const columns = detectOverlayColumnsFromSpans(spans);

  // Cluster lines separately for spanning spans vs each column's spans
  let allLines: OverlayVisualLine[] = [];
  if (columns.length <= 1) {
    allLines = clusterOverlayLines(spans, medH);
  } else {
    const spanningSpans: RawPageTextSpan[] = [];
    const colSpanBuckets: RawPageTextSpan[][] = columns.map(() => []);
    for (const sp of spans) {
      if (spanSpansAnyColumnCut(sp, columns)) {
        spanningSpans.push(sp);
      } else {
        const cIdx = findColumnIdx(sp.x + sp.w / 2, columns);
        colSpanBuckets[cIdx].push(sp);
      }
    }
    if (spanningSpans.length > 0) {
      allLines.push(...clusterOverlayLines(spanningSpans, medH));
    }
    for (const bucket of colSpanBuckets) {
      if (bucket.length > 0) {
        allLines.push(...clusterOverlayLines(bucket, medH));
      }
    }
  }

  const bodyLines = allLines.filter((l) => !isRunningHeaderOrFooterLine(l, medH));
  let inRefs = inReferencesSection;

  const paddleTextRegions = paddleRegions
    .filter((r) => r.kind === 'heading' || r.kind === 'paragraph' || r.kind === 'caption')
    .sort((a, b) => a.order - b.order);

  // =========================================================================
  // Path A: PaddleOCR Dual-Source Fusion (when layout.json regions exist)
  // =========================================================================
  if (paddleTextRegions.length > 0) {
    const paddleVisualRegions = paddleRegions.filter(
      (r) => r.kind === 'figure' || r.kind === 'table' || r.kind === 'formula'
    );
    const slices: ExtractedOverlaySlice[] = [];
    const slicesByRegionId = new Map<string, ExtractedOverlaySlice>();

    for (let idx = 0; idx < paddleTextRegions.length; idx++) {
      const r = paddleTextRegions[idx];
      const spansCols = regionSpansCols(r, columns);
      const rCol = findColumnIdx(r.bbox.x + r.bbox.w / 2, columns);

      // Collect matching PDF text spans inside this OCR region (with column gutter guard)
      const matchedSpans = spans.filter((sp) => {
        const cx = sp.x + sp.w / 2;
        const cy = sp.y + sp.h / 2;
        if (columns.length > 1 && !spansCols && findColumnIdx(cx, columns) !== rCol) {
          return false;
        }
        // Never absorb spans sitting inside a visual figure/table/formula box
        for (const vr of paddleVisualRegions) {
          if (
            cx >= vr.bbox.x &&
            cx <= vr.bbox.x + vr.bbox.w &&
            cy >= vr.bbox.y &&
            cy <= vr.bbox.y + vr.bbox.h &&
            r.kind !== 'caption'
          ) {
            return false;
          }
        }
        const padX = 0.005;
        const padY = 0.006;
        return (
          cx >= r.bbox.x - padX &&
          cx <= r.bbox.x + r.bbox.w + padX &&
          cy >= r.bbox.y - padY &&
          cy <= r.bbox.y + r.bbox.h + padY
        );
      });

      let sourceText = '';
      let bbox: MarkRect = { ...r.bbox };
      let avgLineHeight = medH;

      if (matchedSpans.length > 0) {
        const rLines = clusterOverlayLines(matchedSpans, medH).filter(
          (l) => !isRunningHeaderOrFooterLine(l, medH)
        );
        if (rLines.length > 0) {
          sourceText = joinBlockLinesText(rLines);
          bbox = unionLinesBbox(rLines);
          avgLineHeight =
            rLines.reduce((acc, l) => acc + l.avgH, 0) / rLines.length;
        }
      }
      if (!sourceText) {
        sourceText = cleanPaddleRegionMarkdown(r.content);
      }
      if (!sourceText || sourceText.length < 2) continue;

      // Guardrail #5: References section state machine
      if (isReferencesSectionHeading(sourceText)) {
        inRefs = true;
        const slice: ExtractedOverlaySlice = {
          id: `p${pageNum}-ov-${slices.length + 1}`,
          page: pageNum,
          order: slices.length,
          kind: 'heading',
          bbox,
          avgLineHeight,
          sourceText,
          sourceHash: hashOverlaySourceText(sourceText),
          regionId: r.id,
        };
        slices.push(slice);
        slicesByRegionId.set(r.id, slice);
        continue;
      }

      if (inRefs) {
        if (isPostReferencesHeading(sourceText)) {
          inRefs = false;
        } else {
          continue;
        }
      }

      if (hasBibliographySignature(sourceText)) {
        continue;
      }

      const kind: OverlayBlockKind =
        r.kind === 'heading'
          ? 'heading'
          : r.kind === 'caption'
            ? 'caption'
            : 'paragraph';

      const slice: ExtractedOverlaySlice = {
        id: `p${pageNum}-ov-${slices.length + 1}`,
        page: pageNum,
        order: slices.length,
        kind,
        bbox,
        avgLineHeight,
        sourceText,
        sourceHash: hashOverlaySourceText(sourceText),
        regionId: r.id,
      };
      slices.push(slice);
      slicesByRegionId.set(r.id, slice);
    }

    // Preserve PaddleOCR logical continuation links across columns/pages
    for (const r of paddleTextRegions) {
      const curSlice = slicesByRegionId.get(r.id);
      if (!curSlice) continue;
      if (r.continuedTo) {
        const nextSlice = slicesByRegionId.get(r.continuedTo);
        if (nextSlice) {
          curSlice.continuedToId = nextSlice.id;
          nextSlice.continuedFromId = curSlice.id;
        }
      }
    }

    return {
      page: pageNum,
      layoutSource: 'paddle',
      medianLineHeight: medH,
      columns,
      slices,
      nextInReferencesSection: inRefs,
    };
  }

  // =========================================================================
  // Path B: Instant Local XY-Cut Geometric Analysis + 5 Scientific Guardrails
  // =========================================================================
  if (bodyLines.length === 0) {
    return {
      page: pageNum,
      layoutSource: 'local',
      medianLineHeight: medH,
      columns,
      slices: [],
      nextInReferencesSection: inRefs,
    };
  }

  const medGap = estimateMedianLineGap(bodyLines, medH);

  // Partition bodyLines into vertical bands of spanning vs multi-column lines
  interface LineBand {
    isSpanning: boolean;
    lines: OverlayVisualLine[];
  }

  const sortedLines = [...bodyLines].sort((a, b) => a.centerY - b.centerY);
  const bands: LineBand[] = [];
  for (const line of sortedLines) {
    const spanning = columns.length > 1 && lineSpansColumnCuts(line, columns);
    const lastBand = bands[bands.length - 1];
    if (!lastBand || lastBand.isSpanning !== spanning) {
      bands.push({ isSpanning: spanning, lines: [line] });
    } else {
      lastBand.lines.push(line);
    }
  }

  const candidates: RawParagraphCandidate[] = [];
  bands.forEach((band, bandIdx) => {
    if (band.isSpanning || columns.length === 1) {
      candidates.push(
        ...splitColumnLinesIntoBlocks(
          band.lines,
          medH,
          medGap,
          bandIdx,
          0,
          band.isSpanning
        )
      );
    } else {
      const colBuckets: OverlayVisualLine[][] = columns.map(() => []);
      for (const l of band.lines) {
        const colIdx = findColumnIdx((l.x1 + l.x2) / 2, columns);
        colBuckets[colIdx].push(l);
      }
      colBuckets.forEach((bucket, colIdx) => {
        candidates.push(
          ...splitColumnLinesIntoBlocks(
            bucket,
            medH,
            medGap,
            bandIdx,
            colIdx,
            false
          )
        );
      });
    }
  });

  // Pre-collect Figure & Table caption bboxes on this page to anchor adjacent zone guards
  const figureCaptionBoxes: MarkRect[] = [];
  const tableCaptionBoxes: MarkRect[] = [];
  for (const c of candidates) {
    if (FIGURE_CAPTION_START_RE.test(c.text)) {
      figureCaptionBoxes.push(c.bbox);
    } else if (TABLE_CAPTION_START_RE.test(c.text)) {
      tableCaptionBoxes.push(c.bbox);
    }
  }

  const slices: ExtractedOverlaySlice[] = [];
  const sliceMeta: Array<{ slice: ExtractedOverlaySlice; cand: RawParagraphCandidate }> = [];

  for (const cand of candidates) {
    const text = cand.text.trim();
    if (text.length < 2) continue;

    // Guardrail #5: References section state machine
    if (isReferencesSectionHeading(text)) {
      inRefs = true;
      const slice: ExtractedOverlaySlice = {
        id: `p${pageNum}-ov-${slices.length + 1}`,
        page: pageNum,
        order: slices.length,
        kind: 'heading',
        bbox: cand.bbox,
        avgLineHeight: cand.avgH,
        sourceText: text,
        sourceHash: hashOverlaySourceText(text),
      };
      slices.push(slice);
      sliceMeta.push({ slice, cand });
      continue;
    }

    if (inRefs) {
      if (isPostReferencesHeading(text)) {
        inRefs = false;
      } else {
        continue;
      }
    }

    if (hasBibliographySignature(text)) {
      continue;
    }

    // Guardrail #1b: Frontmatter author roster / email / DOI boilerplate
    if (isFrontmatterBoilerplateBlock(cand, pageNum, medH)) {
      continue;
    }

    // Guardrail #1: Figure internal text / axis labels
    if (isFigureInternalBlock(cand, visualBoxes, figureCaptionBoxes)) {
      continue;
    }

    // Guardrail #2: Three-line statistical / clinical Table cells
    if (isStatisticalTableBlock(cand, tableCaptionBoxes)) {
      continue;
    }

    // Guardrail #3: Standalone display formula
    if (isStandaloneFormulaBlock(cand)) {
      continue;
    }

    const kind = classifyOverlayBlockKind(cand, pageNum, medH);
    const slice: ExtractedOverlaySlice = {
      id: `p${pageNum}-ov-${slices.length + 1}`,
      page: pageNum,
      order: slices.length,
      kind,
      bbox: cand.bbox,
      avgLineHeight: cand.avgH,
      sourceText: text,
      sourceHash: hashOverlaySourceText(text),
    };
    slices.push(slice);
    sliceMeta.push({ slice, cand });
  }

  // Link same-page cross-column continued paragraphs (bottom of col i -> top of col i+1)
  if (columns.length > 1 && sliceMeta.length >= 2) {
    for (let i = 0; i < sliceMeta.length - 1; i++) {
      const cur = sliceMeta[i];
      const next = sliceMeta[i + 1];
      if (
        !cur.cand.isSpanning &&
        !next.cand.isSpanning &&
        cur.cand.bandIndex === next.cand.bandIndex &&
        next.cand.columnIndex === cur.cand.columnIndex + 1 &&
        cur.slice.kind === 'paragraph' &&
        next.slice.kind === 'paragraph' &&
        looksLikeOverlayContinuation(cur.slice.sourceText, next.slice.sourceText)
      ) {
        cur.slice.continuedToId = next.slice.id;
        next.slice.continuedFromId = cur.slice.id;
      }
    }
  }

  return {
    page: pageNum,
    layoutSource: 'local',
    medianLineHeight: medH,
    columns,
    slices,
    nextInReferencesSection: inRefs,
  };
}

/**
 * Stitch cross-column and cross-page continued paragraph slices into coherent
 * LogicalOverlayTranslationUnit items so the LLM translates the complete sentence/paragraph
 * before proportional box splitting.
 */
export function buildLogicalOverlayUnits(
  pagesResults: PageOverlayExtractionResult[]
): LogicalOverlayTranslationUnit[] {
  const orderedPages = [...pagesResults]
    .sort((a, b) => a.page - b.page)
    .map((pr) => ({
      ...pr,
      slices: pr.slices.map((s) => ({ ...s })),
    }));
  const allSlices: ExtractedOverlaySlice[] = [];
  const sliceById = new Map<string, ExtractedOverlaySlice>();

  for (const pr of orderedPages) {
    for (const s of pr.slices) {
      allSlices.push(s);
      sliceById.set(s.id, s);
    }
  }

  // Link cross-page continuations (last paragraph slice of page P -> first paragraph slice of page P+1)
  for (let pi = 0; pi < orderedPages.length - 1; pi++) {
    const pCur = orderedPages[pi];
    const pNext = orderedPages[pi + 1];
    if (pNext.page !== pCur.page + 1) continue;

    const lastPara = [...pCur.slices]
      .reverse()
      .find((s) => s.kind === 'paragraph' && !s.continuedToId);
    const firstPara = pNext.slices.find(
      (s) => s.kind === 'paragraph' && !s.continuedFromId
    );
    if (
      lastPara &&
      firstPara &&
      looksLikeOverlayContinuation(lastPara.sourceText, firstPara.sourceText)
    ) {
      lastPara.continuedToId = firstPara.id;
      firstPara.continuedFromId = lastPara.id;
    }
  }

  const visited = new Set<string>();
  const units: LogicalOverlayTranslationUnit[] = [];

  for (const s of allSlices) {
    if (visited.has(s.id)) continue;
    // Walk backward to chain head if needed
    let head = s;
    const guard = new Set<string>();
    while (
      head.continuedFromId &&
      sliceById.has(head.continuedFromId) &&
      !guard.has(head.continuedFromId)
    ) {
      guard.add(head.id);
      head = sliceById.get(head.continuedFromId)!;
    }

    const chain: ExtractedOverlaySlice[] = [];
    let cur: ExtractedOverlaySlice | undefined = head;
    while (cur && !visited.has(cur.id)) {
      visited.add(cur.id);
      chain.push(cur);
      cur = cur.continuedToId ? sliceById.get(cur.continuedToId) : undefined;
    }
    if (chain.length === 0) continue;

    let fullText = '';
    for (const part of chain) {
      fullText = joinOverlayContinuedText(fullText, part.sourceText);
    }
    fullText = normalizeOverlaySourceText(fullText);

    units.push({
      logicalId: chain.length > 1 ? `chain-${chain[0].id}` : chain[0].id,
      kind: chain[0].kind,
      text: fullText,
      sourceHash: hashOverlaySourceText(fullText),
      slices: chain,
    });
  }

  return units;
}

export interface OverlayTypographyFit {
  fontSizePx: number;
  lineHeight: number;
  minFontSizePx: number;
}

/**
 * Compute initial pixel font size & line height for an overlay block at the current
 * rendered page pixel dimensions before DOM scrollHeight fine-tuning.
 */
export function estimateInitialOverlayTypography(params: {
  bbox: MarkRect;
  avgLineHeight?: number;
  kind: OverlayBlockKind;
  translationLength: number;
  pageWidthPx: number;
  pageHeightPx: number;
}): OverlayTypographyFit {
  const {
    bbox,
    avgLineHeight,
    kind,
    translationLength,
    pageWidthPx,
    pageHeightPx,
  } = params;

  const boxW = Math.max(24, bbox.w * pageWidthPx);
  const boxH = Math.max(12, bbox.h * pageHeightPx);

  // Estimate original font size from PDF span line height (~1.12x em height)
  const rawLinePx =
    avgLineHeight && avgLineHeight > 0
      ? avgLineHeight * pageHeightPx
      : kind === 'heading'
        ? 15
        : kind === 'caption'
          ? 11.5
          : 13;

  const baseFontPx = Math.max(
    9.5,
    Math.min(kind === 'heading' ? 24 : 18, rawLinePx * 0.86)
  );
  const minFontSizePx = Math.max(9.0, Number((baseFontPx * 0.82).toFixed(2)));

  // Estimate how many lines the Chinese string needs at baseFontPx
  const charsPerLine = Math.max(4, Math.floor(boxW / Math.max(9, baseFontPx * 1.03)));
  const estLines = Math.max(1, Math.ceil(Math.max(1, translationLength) / charsPerLine));

  if (kind === 'heading' && estLines === 1) {
    const fitted = Math.min(baseFontPx, boxH * 0.82);
    return {
      fontSizePx: Number(Math.max(minFontSizePx, fitted).toFixed(2)),
      lineHeight: 1.24,
      minFontSizePx,
    };
  }

  const availPerLine = boxH / estLines;
  const ratio = availPerLine / baseFontPx;

  if (ratio >= 1.45) {
    // Plenty of room (Chinese is shorter than English): keep base font size, relax line-height comfortably
    return {
      fontSizePx: Number(baseFontPx.toFixed(2)),
      lineHeight: Number(Math.min(1.64, Math.max(1.38, ratio * 0.9)).toFixed(2)),
      minFontSizePx,
    };
  }

  if (ratio >= 1.24) {
    return {
      fontSizePx: Number(baseFontPx.toFixed(2)),
      lineHeight: Number(Math.max(1.24, ratio * 0.96).toFixed(2)),
      minFontSizePx,
    };
  }

  // Tight fit: shrink font down toward minFontSizePx (82% floor) with compact 1.24 lineHeight
  const neededFont = boxH / (estLines * 1.25);
  const clampedFont = Math.max(minFontSizePx, Math.min(baseFontPx, neededFont));
  return {
    fontSizePx: Number(clampedFont.toFixed(2)),
    lineHeight: 1.24,
    minFontSizePx,
  };
}
