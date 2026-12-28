import type { MarkRect } from './types.js';

export interface NormalizedTextSpan {
  id: number;
  text: string;
  /** Normalized [0..1] top-left coordinates */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface VisualLine<T extends NormalizedTextSpan = NormalizedTextSpan> {
  items: T[];
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Weighted vertical center of normal-height spans on this line */
  centerY: number;
  /** Weighted average height of normal-height spans on this line */
  avgH: number;
  /** Reconstructed plain text of this line */
  text: string;
}

export interface ColumnInterval {
  x1: number;
  x2: number;
}

export interface LocalParagraphBlock<T extends NormalizedTextSpan = NormalizedTextSpan> {
  id: string;
  bandIndex: number;
  columnIndex: number;
  isSpanning: boolean;
  isHeaderOrFooter: boolean;
  lines: VisualLine<T>[];
  spans: T[];
  bbox: MarkRect;
  text: string;
  avgH: number;
  continuedFrom?: string;
  continuedTo?: string;
}

export interface PageGeometryResult<T extends NormalizedTextSpan = NormalizedTextSpan> {
  medianHeight: number;
  medianLineGap: number;
  columns: ColumnInterval[];
  isMultiColumn: boolean;
  blocks: LocalParagraphBlock<T>[];
}

export interface SentenceSpan {
  text: string;
  start: number;
  end: number;
}

const UNICODE_LIGATURES: Array<[RegExp, string]> = [
  [/\uFB00/g, 'ff'],
  [/\uFB01/g, 'fi'],
  [/\uFB02/g, 'fl'],
  [/\uFB03/g, 'ffi'],
  [/\uFB04/g, 'ffl'],
  [/\uFB05/g, 'st'],
  [/\uFB06/g, 'st'],
];

export function normalizeAcademicLigatures(text: string): string {
  let out = text;
  for (const [re, repl] of UNICODE_LIGATURES) {
    out = out.replace(re, repl);
  }
  return out;
}

/**
 * Clean line-break soft hyphens (marked with \u00AD or explicit break offsets)
 * and normalize whitespace / ligatures for display & translation without corrupting
 * genuine in-line compound words like "well-known" or "chemerin-CMKLR1".
 */
export function cleanSentenceText(text: string): string {
  return normalizeAcademicLigatures(text)
    .replace(/([a-zA-Z])-\u00AD([a-z])/g, '$1$2')
    .replace(/\u00AD/g, '')
    .replace(/([a-zA-Z])-\s+([a-z])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

export function joinContinuedText(a: string, b: string): string {
  const left = a.trimEnd();
  const right = b.trimStart();
  if (!left) return right;
  if (!right) return left;
  if (/[a-zA-Z]-$/.test(left) && /^[a-z]/.test(right)) {
    return `${left.slice(0, -1)}${right}`;
  }
  // CJK text does not need an ASCII space between continued fragments
  if (/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]$/.test(left) && /^[\u4e00-\u9fff]/.test(right)) {
    return `${left}${right}`;
  }
  return `${left} ${right}`;
}

export function stripTrailingCitationMarkers(text: string): string {
  return text
    .trim()
    .replace(/\s*\$\s*\^\{[^}]+\}\s*\$\s*$/g, '')
    .replace(/\s*\[\d+(?:\s*[-–—,]\s*\d+)*\]\s*$/g, '')
    .replace(/\s*\(\d+(?:\s*[-–—,]\s*\d+)*\)\s*$/g, '')
    .replace(/[¹²³⁴⁵⁶⁷⁸⁹⁰,\-–—]+$/g, '')
    .replace(/["'”’\)\]]+$/g, '')
    .trim();
}

/**
 * Determine whether two consecutive text blocks (cross-column or cross-page)
 * belong to the same logical paragraph.
 */
export function looksLikeTextContinuation(
  prevRawInput: string,
  nextRawInput: string
): boolean {
  const prevRaw = prevRawInput.trim();
  const nextRaw = nextRawInput.trim();
  const hasCjkPrev = /[\u4e00-\u9fff]/.test(prevRaw);
  const hasCjkNext = /[\u4e00-\u9fff]/.test(nextRaw);
  if (
    prevRaw.length < (hasCjkPrev ? 6 : 18) ||
    nextRaw.length < (hasCjkNext ? 4 : 12)
  ) {
    return false;
  }

  // Never merge into a canonical caption or numbered section heading
  if (
    /^(?:Extended\s+Data\s+|Supplementary\s+)?(?:Figure|Fig\.?|Table|Tab\.?|图|表)\s*[S]?\d+\s*[.:|—–-]/i.test(
      nextRaw
    )
  ) {
    return false;
  }
  if (/^(?:\d+(?:\.\d+)*\.?\s+[A-Z]|#{1,6}\s+)/.test(nextRaw)) {
    return false;
  }

  // Case 1: hyphenated word split at end of previous block
  if (/[a-zA-Z]-$/.test(prevRaw) && /^[a-z]/.test(nextRaw)) {
    return true;
  }

  const prevClean = stripTrailingCitationMarkers(prevRaw);
  const endsWithSentencePunct = /[.!?。！？:]$/.test(prevClean);
  if (endsWithSentencePunct) return false;

  // Case 2: CJK continuation (neither ends with CJK terminal punctuation nor starts as heading)
  if (
    /[\u4e00-\u9fff，、；]$/.test(prevClean) &&
    /^[\u4e00-\u9fff（(《「“a-zA-Z0-9]/.test(nextRaw)
  ) {
    return true;
  }

  // Case 3: next block starts with lowercase, closing bracket/paren, continuation punct, or Greek/math
  const startsContinuation =
    /^[a-z,;)\]\u0370-\u03ff±×÷=<>≤≥]/.test(nextRaw) ||
    /^(?:and|or|but|nor|yet|that|which|where|when|while|with|without|from|to|in|into|of|for|by|as|at|than|were|was|is|are|be|been|being|had|have|has|can|could|may|might|will|would|should|using|including|between|among|during|after|before|under|over|through)\b/i.test(
      nextRaw
    );
  if (startsContinuation) return true;

  // Case 4: prev ends mid-clause (comma, semicolon, open paren, preposition/conjunction/article)
  if (
    /(?:[,;(\[]|\b(?:in|of|for|with|without|and|or|to|from|by|as|at|the|a|an|that|which|between|among|including|such as|versus|vs|both|either|neither|than|into|onto|upon|via|per))$/i.test(
      prevClean
    )
  ) {
    return true;
  }

  return false;
}

const KNOWN_ABBREV_RE =
  /\b(?:Fig|Figs|Tab|Tabs|Eq|Eqs|Ref|Refs|Sec|Secs|Suppl|Ext|No|Nos|Vol|pp|vs|al|cf|ca|approx|e\.g|i\.e|etc|Dr|Prof|Mr|Mrs|Ms|St|Jr|Sr|Inc|Ltd|Corp|Dept|Univ|Jan|Feb|Mar|Apr|Aug|Sept|Sep|Oct|Nov|Dec|min|max|avg|resp|std|conc|wt|sp|spp|var|subsp|i\.v|i\.p|s\.c|p\.o|i\.m|b\.i\.d|t\.i\.d|q\.d)$/i;

/**
 * Words that commonly precede a single-letter label at the end of a sentence
 * (e.g., "...in group A. Patients in group B...").
 * When these precede a single uppercase letter + '.', it is a real sentence boundary,
 * NOT a person's initial like "J. Smith".
 */
const NON_INITIAL_PRECEDERS_RE =
  /\b(?:group|type|class|stage|grade|phase|cohort|arm|panel|figure|fig|table|vitamin|hepatitis|model|part|section|appendix|factor|receptor|chain|subunit|region|cluster|subtype|variant|strain|line|zone|level|score|category|tier|set|sample|patient|subject|donor|mouse|rat|cell|gene|protein|protein\s+kinase|apolipoprotein|immunoglobulin|complement|interleukin|angiotensin|channel|pathway|domain|site|locus|allele|box|column|row|method|protocol|plan|option|case|item|step|series|version|grade)\s+[A-Z]$/i;

/**
 * Split academic text (English / Chinese / mixed) into clean sentences without
 * false breaks on Fig. 2, et al., e.g., i.e., i.v., p < 0.001, initials, or citations,
 * while properly breaking after sentence-final single-letter labels like "group A."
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
      // Also swallow trailing citation markers like [1,2] or superscript digits
      while (end < s.length) {
        const rest = s.slice(end);
        const citeMatch =
          rest.match(/^\s*\[\d+(?:\s*[-–—,]\s*\d+)*\]/) ||
          rest.match(/^\s*\(\d+(?:\s*[-–—,]\s*\d+)*\)/) ||
          rest.match(/^[¹²³⁴⁵⁶⁷⁸⁹⁰,\-–—]+/);
        if (citeMatch) end += citeMatch[0].length;
        else break;
      }
      pushSentence(end);
      i = end - 1;
      continue;
    }

    if (ch !== '.' && ch !== '!' && ch !== '?') continue;

    // Decimal number like 0.05 or version like 1.16.0 or section number 2.1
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

    // URL or DOI inside text (e.g. doi.org, 10.1172/JCI)
    if (
      ch === '.' &&
      i > 0 &&
      /[a-zA-Z0-9]/.test(s[i - 1]) &&
      i + 1 < s.length &&
      /[a-z]/.test(s[i + 1])
    ) {
      continue;
    }

    // Protect academic & biomedical abbreviations before '.'
    if (ch === '.') {
      const before24 = s.slice(Math.max(0, i - 28), i);
      if (KNOWN_ABBREV_RE.test(before24)) {
        // Exception: "et al." at the end of a sentence followed by a new capitalized sentence
        // (not a year/paren/comma), e.g., "...as reported by Smith et al. Here, we show..."
        const isEtAl = /\bet\s+al$/i.test(before24);
        if (!isEtAl) {
          continue;
        }
        const afterEtAl = s.slice(i + 1);
        if (!/^\s+(?:However|Moreover|Furthermore|Therefore|Thus|Here|In|We|These|This|The|Our|To|Although|While|Notably|Importantly|Collectively|Together|Interestingly|Consistent|Taken|Overall|Next|Finally|Specifically)\b/.test(afterEtAl)) {
          continue;
        }
      }

      // Multi-part inline abbreviations like e.g. / i.e. / U.S.A. / i.v. / b.i.d.
      if (i + 2 < s.length && /^[a-z]\./i.test(s.slice(i + 1, i + 3))) {
        continue;
      }

      // Single-letter initial like "J. Smith", "by J. Smith", or "A. B. Chen",
      // while NOT merging sentence-final labels like "...in group A. Next..."
      if (/\b[A-Z]$/.test(before24) && !NON_INITIAL_PRECEDERS_RE.test(before24)) {
        const beforeSingle = before24.slice(0, -1).trim();
        const looksLikeInitial =
          beforeSingle.length === 0 ||
          /(?:[,;(&]|\b(?:and|or|by|from|with|of|see|Dr\.|Prof\.|Mr\.|Mrs\.|Ms\.|cf\.)|\b[A-Z]\.)$/i.test(
            beforeSingle
          );
        const afterSingle = s.slice(i + 1);
        const followedByNameOrInitial = /^\s+[A-Z][a-zA-Z.-]/.test(afterSingle);
        if (looksLikeInitial && followedByNameOrInitial) {
          continue;
        }
      }

      // Numbered list / heading prefix at start of sentence, e.g. "1. Introduction"
      const curSentPrefix = s.slice(start, i).trim();
      if (/^(?:\d{1,2}|[A-Z]|[ivxIVX]{1,4})$/.test(curSentPrefix)) {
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
        rest.match(/^\s*\[\d+(?:\s*[-–—,]\s*\d+)*\]/) ||
        rest.match(/^\s*\(\d+(?:\s*[-–—,]\s*\d+)*\)/) ||
        rest.match(/^[¹²³⁴⁵⁶⁷⁸⁹⁰,\-–—]+/) ||
        rest.match(/^\s*\d+(?:[-–—,]\d+)*(?=\s+[A-Z\u4e00-\u9fff"“‘'(\[]|$)/);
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
    if (/^\s+(?:[A-Z0-9"“‘'(\[$\u4e00-\u9fff\u0370-\u03ff])/.test(after)) {
      pushSentence(end);
      i = end - 1;
    }
  }

  if (start < s.length) {
    pushSentence(s.length);
  }

  return spans;
}

/**
 * Compute character-length-weighted median height of text spans, ignoring
 * tiny superscripts and oversized display headings when possible.
 */
export function estimateMedianSpanHeight(spans: NormalizedTextSpan[]): number {
  if (spans.length === 0) return 0.012;
  const entries: Array<{ h: number; w: number }> = [];
  let totalW = 0;
  for (const s of spans) {
    if (!Number.isFinite(s.h) || s.h <= 0) continue;
    const len = Math.max(1, s.text.trim().length);
    entries.push({ h: s.h, w: len });
    totalW += len;
  }
  if (entries.length === 0) return 0.012;
  entries.sort((a, b) => a.h - b.h);
  let acc = 0;
  const half = totalW / 2;
  for (const e of entries) {
    acc += e.w;
    if (acc >= half) return e.h;
  }
  return entries[Math.floor(entries.length / 2)].h;
}

function reconstructLineText(items: NormalizedTextSpan[]): string {
  if (items.length === 0) return '';
  let text = '';
  let prev: NormalizedTextSpan | null = null;
  for (const it of items) {
    const s = it.text;
    if (!s) continue;
    if (prev) {
      const gap = it.x - (prev.x + prev.w);
      const refH = Math.max(prev.h, it.h, 0.006);
      const spaceThresh = Math.max(0.0022, refH * 0.16);
      if (gap > spaceThresh && !text.endsWith(' ') && !s.startsWith(' ')) {
        text += ' ';
      }
    }
    text += s;
    prev = it;
  }
  return text.replace(/\s+/g, ' ').trim();
}

function finalizeVisualLine<T extends NormalizedTextSpan>(
  items: T[],
  medH: number
): VisualLine<T> {
  items.sort((a, b) => a.x - b.x || a.y - b.y);
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  let cySum = 0;
  let hSum = 0;
  let weightSum = 0;

  for (const it of items) {
    if (it.x < x1) x1 = it.x;
    if (it.y < y1) y1 = it.y;
    if (it.x + it.w > x2) x2 = it.x + it.w;
    if (it.y + it.h > y2) y2 = it.y + it.h;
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
    text: reconstructLineText(items),
  };
}

/**
 * Two-pass visual line clustering that protects superscript citations and subscripts
 * from jumping into an adjacent line!
 *  - Pass 1 clusters normal-height spans by vertical center & vertical overlap.
 *  - Pass 2 attaches small spans (superscripts/subscripts) to their true host line using
 *    both vertical baseline relationship and horizontal proximity.
 */
export function clusterSpansIntoLines<T extends NormalizedTextSpan>(
  spans: T[],
  providedMedH?: number
): VisualLine<T>[] {
  if (spans.length === 0) return [];
  const medH = providedMedH ?? estimateMedianSpanHeight(spans);
  const smallThresh = medH * 0.68;

  const normalSpans: T[] = [];
  const smallSpans: T[] = [];
  for (const s of spans) {
    if (s.h < smallThresh && s.text.trim().length <= 16) {
      smallSpans.push(s);
    } else {
      normalSpans.push(s);
    }
  }

  // Fallback if all spans are small (e.g., dense footnote-only selection)
  const primary = normalSpans.length > 0 ? normalSpans : spans;
  const secondary = normalSpans.length > 0 ? smallSpans : [];

  const sortedPrimary = [...primary].sort(
    (a, b) => a.y + a.h / 2 - (b.y + b.h / 2) || a.x - b.x
  );

  interface MutableLine {
    items: T[];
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
      const overlap =
        Math.min(item.y + item.h, line.y2) - Math.max(item.y, line.y1);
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
      bestLine.centerY = (bestLine.centerY * bestLine.weight + itemCy * w) / (bestLine.weight + w);
      bestLine.avgH = (bestLine.avgH * bestLine.weight + item.h * w) / (bestLine.weight + w);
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

  // Pass 2: Attach small spans (superscripts, subscripts, inline math indices)
  for (const sp of secondary) {
    const spBottom = sp.y + sp.h;
    const spCy = sp.y + sp.h / 2;
    const spText = sp.text.trim();
    const isLikelySuperscriptCite = /^[\d,\-–—∗*†‡§a-z()\[\]]{1,10}$/i.test(spText);

    let bestLine: MutableLine | null = null;
    let bestScore = Infinity;

    for (const line of rawLines) {
      const lineH = Math.max(line.avgH, medH);
      // Must be within vertical reach of this line (superscript sits above y1, subscript below y2)
      if (spBottom < line.y1 - lineH * 0.45 || sp.y > line.y2 + lineH * 0.45) {
        continue;
      }

      // Compute horizontal proximity to any normal span in this line
      let minHx = Infinity;
      let rightAfterNormal = false;
      for (const it of line.items) {
        const dx =
          sp.x >= it.x && sp.x <= it.x + it.w
            ? 0
            : sp.x > it.x + it.w
              ? sp.x - (it.x + it.w)
              : it.x - (sp.x + sp.w);
        if (dx < minHx) minHx = dx;
        if (sp.x >= it.x + it.w - 0.004 && sp.x <= it.x + it.w + 0.015) {
          rightAfterNormal = true;
        }
      }

      // Reject lines in a completely different column (far horizontally)
      if (minHx > 0.08) continue;

      // Vertical relationship score:
      // A superscript sits near the top of its host line (sp.y around line.y1 - 0.3*lineH .. line.y1 + 0.45*lineH)
      // while a subscript sits near the bottom of its host line.
      const isSuperscriptPos =
        sp.y >= line.y1 - lineH * 0.42 && spBottom <= line.y2 + lineH * 0.12;
      const isSubscriptPos =
        sp.y >= line.y1 + lineH * 0.25 && spBottom <= line.y2 + lineH * 0.42;

      let score = Math.abs(spCy - line.centerY) / lineH;
      score += minHx * 6;
      if (rightAfterNormal) score -= 0.35;
      if (isLikelySuperscriptCite && isSuperscriptPos) score -= 0.55;
      else if (!isLikelySuperscriptCite && isSubscriptPos) score -= 0.25;

      // Penalize pulling a superscript upward into the line above it when it sits well below that line's bottom
      if (sp.y >= line.y2 - lineH * 0.12) {
        score += 0.65;
      }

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
  return rawLines.map((l) => finalizeVisualLine(l.items, medH)).filter((l) => l.text.length > 0);
}

/**
 * Detect page columns (1, 2, or 3 columns) via X-projection valley analysis.
 * Properly keeps single-column pages as 1 column even when last lines of paragraphs are short!
 */
export function detectPageColumns<T extends NormalizedTextSpan>(
  lines: VisualLine<T>[]
): ColumnInterval[] {
  // Ignore running header/footer lines during column detection
  const bodyLines = lines.filter((l) => l.y1 >= 0.055 && l.y2 <= 0.945 && l.x2 - l.x1 >= 0.02);
  if (bodyLines.length < 8) {
    return [{ x1: 0, x2: 1 }];
  }

  // Count wide lines that clearly span across the page center (single-column signature)
  const spanningCount = bodyLines.filter(
    (l) => l.x2 - l.x1 > 0.54 && l.x1 < 0.42 && l.x2 > 0.58
  ).length;
  const nonSpanning = bodyLines.filter((l) => l.x2 - l.x1 <= 0.54);

  // If majority of body lines span across center, it's definitely a single-column page
  if (nonSpanning.length < 8 || spanningCount > bodyLines.length * 0.55) {
    return [{ x1: 0, x2: 1 }];
  }

  const BINS = 200;
  const hist = new Float32Array(BINS);
  for (const l of nonSpanning) {
    const startBin = Math.max(0, Math.min(BINS - 1, Math.floor(l.x1 * BINS)));
    const endBin = Math.max(0, Math.min(BINS - 1, Math.floor(l.x2 * BINS)));
    for (let b = startBin; b <= endBin; b++) {
      hist[b] += 1;
    }
  }

  let peak = 0;
  for (let b = 0; b < BINS; b++) {
    if (hist[b] > peak) peak = hist[b];
  }
  if (peak < 4) return [{ x1: 0, x2: 1 }];

  // Find deep gutters (bins with very low occupancy, e.g., <= 8% of peak and <= 2 lines)
  const valleyThresh = Math.min(2, peak * 0.08);
  const gutters: Array<{ center: number; width: number }> = [];
  let inValley = false;
  let vStart = 0;

  // Only look for gutters inside [0.22, 0.78]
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

  if (gutters.length === 0) {
    return [{ x1: 0, x2: 1 }];
  }

  // Validate candidate cuts: each resulting column must contain substantial lines (>= 4)
  // AND have genuine column width (>= 0.16)
  const validateCuts = (cuts: number[]): ColumnInterval[] | null => {
    const sortedCuts = [...cuts].sort((a, b) => a - b);
    const bounds = [0, ...sortedCuts, 1];
    const intervals: ColumnInterval[] = [];
    for (let i = 0; i < bounds.length - 1; i++) {
      const x1 = bounds[i];
      const x2 = bounds[i + 1];
      if (x2 - x1 < 0.16) return null;
      const colLines = nonSpanning.filter((l) => {
        const cx = (l.x1 + l.x2) / 2;
        return cx >= x1 && cx <= x2 && l.x1 >= x1 - 0.025 && l.x2 <= x2 + 0.025;
      });
      if (colLines.length < 4) return null;
      intervals.push({ x1, x2 });
    }
    return intervals;
  };

  // Try 3-column first if 2 well-separated gutters exist around ~1/3 and ~2/3
  if (gutters.length >= 2) {
    const leftGutter = gutters.find((g) => g.center >= 0.25 && g.center <= 0.42);
    const rightGutter = gutters.find((g) => g.center >= 0.58 && g.center <= 0.75);
    if (leftGutter && rightGutter && rightGutter.center - leftGutter.center >= 0.2) {
      const threeCols = validateCuts([leftGutter.center, rightGutter.center]);
      if (threeCols) return threeCols;
    }
  }

  // Try 2-column using the widest/most-central gutter
  const rankedTwoCol = [...gutters].sort((a, b) => {
    const scoreA = a.width * 2 - Math.abs(a.center - 0.5) * 0.4;
    const scoreB = b.width * 2 - Math.abs(b.center - 0.5) * 0.4;
    return scoreB - scoreA;
  });

  for (const g of rankedTwoCol) {
    const twoCols = validateCuts([g.center]);
    if (twoCols) return twoCols;
  }

  return [{ x1: 0, x2: 1 }];
}

function isRunningHeaderOrFooterLine(line: VisualLine, medH: number): boolean {
  const t = line.text.trim();
  const isTopEdge = line.y1 < 0.048 && line.avgH <= medH * 1.15;
  const isBottomEdge = line.y2 > 0.952 && line.avgH <= medH * 1.15;
  if (!isTopEdge && !isBottomEdge) return false;
  // Pure page numbers or short journal running headers/footers
  if (/^\d{1,4}$/.test(t)) return true;
  if (t.length <= 120) return true;
  return false;
}

function splitLinesIntoParagraphs<T extends NormalizedTextSpan>(
  lines: VisualLine<T>[],
  medH: number,
  medGap: number,
  bandIndex: number,
  columnIndex: number,
  isSpanning: boolean,
  idPrefix: string
): LocalParagraphBlock<T>[] {
  if (lines.length === 0) return [];
  const sorted = [...lines].sort((a, b) => a.centerY - b.centerY);

  // Estimate column left & right edges from majority of lines
  const x1s = sorted.map((l) => l.x1).sort((a, b) => a - b);
  const x2s = sorted.map((l) => l.x2).sort((a, b) => a - b);
  const colLeft = x1s[Math.floor(x1s.length * 0.2)] ?? sorted[0].x1;
  const colRight = x2s[Math.floor(x2s.length * 0.8)] ?? sorted[0].x2;
  const colWidth = Math.max(0.1, colRight - colLeft);

  const paraGapThresh = Math.max(medH * 0.88, medGap * 1.85 + 0.003);
  const indentThresh = Math.max(0.011, medH * 0.85);

  const groups: VisualLine<T>[][] = [[sorted[0]]];

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    const gap = cur.y1 - prev.y2;

    const largeGap = gap > paraGapThresh;
    const heightJump = Math.abs(cur.avgH - prev.avgH) / Math.max(medH, 0.005) > 0.2;
    const curIndented =
      cur.x1 - colLeft > indentThresh &&
      cur.x1 - prev.x1 > indentThresh * 0.85 &&
      // Guard against centered single-line headings/equations being misread
      cur.x2 >= colLeft + colWidth * 0.5;
    const prevShortEndedSentence =
      prev.x2 < colRight - Math.max(0.045, colWidth * 0.14) &&
      /[.!?。！？]["'”’\)\]]?(?:\s*\[\d+(?:[-–,]\d+)*\]|\s*\d+)?$/.test(prev.text.trim()) &&
      gap > medGap * 0.7;
    const curIsCaptionOrHeading =
      /^(?:Extended\s+Data\s+|Supplementary\s+)?(?:Figure|Fig\.?|Table|Tab\.?|图|表)\s*[S]?\d+\s*[.:|—–-]/i.test(
        cur.text.trim()
      ) ||
      /^(?:Abstract|Introduction|Results|Discussion|Methods|Materials\s+and\s+Methods|Conclusion|Conclusions|References|Acknowledgments|Acknowledgements|Funding|摘要|引言|方法|结果|讨论|结论|参考文献)\b/i.test(
        cur.text.trim()
      );

    if (
      largeGap ||
      heightJump ||
      curIndented ||
      prevShortEndedSentence ||
      curIsCaptionOrHeading
    ) {
      groups.push([cur]);
    } else {
      groups[groups.length - 1].push(cur);
    }
  }

  return groups.map((grp, idx) => {
    let x1 = 1;
    let y1 = 1;
    let x2 = 0;
    let y2 = 0;
    let hSum = 0;
    const spans: T[] = [];
    let text = '';

    for (const l of grp) {
      x1 = Math.min(x1, l.x1);
      y1 = Math.min(y1, l.y1);
      x2 = Math.max(x2, l.x2);
      y2 = Math.max(y2, l.y2);
      hSum += l.avgH;
      spans.push(...l.items);
      text = joinContinuedText(text, l.text);
    }

    const avgH = hSum / grp.length;
    const isHeaderOrFooter =
      grp.length === 1 && isRunningHeaderOrFooterLine(grp[0], medH);

    return {
      id: `${idPrefix}-b${bandIndex}-c${columnIndex}-p${idx}`,
      bandIndex,
      columnIndex,
      isSpanning,
      isHeaderOrFooter,
      lines: grp,
      spans,
      bbox: {
        x: Math.max(0, x1),
        y: Math.max(0, y1),
        w: Math.max(0.004, Math.min(1, x2) - Math.max(0, x1)),
        h: Math.max(0.004, Math.min(1, y2) - Math.max(0, y1)),
      },
      text: cleanSentenceText(text),
      avgH,
    };
  });
}

/**
 * Full local geometric layout analysis for a single PDF page (100% pure JS, <3ms/page):
 *  1. Superscript/subscript-safe line clustering
 *  2. X-projection 1/2/3-column detection
 *  3. Vertical band splitting (spanning title/abstract/footnotes vs multi-column body)
 *  4. Paragraph segmentation by vertical gap, first-line indent, font change & short-line end
 *  5. Same-page cross-column paragraph continuation linking
 */
export function analyzeLocalPageLayout<T extends NormalizedTextSpan>(
  spans: T[],
  idPrefix = 'local'
): PageGeometryResult<T> {
  if (spans.length === 0) {
    return {
      medianHeight: 0.012,
      medianLineGap: 0.004,
      columns: [{ x1: 0, x2: 1 }],
      isMultiColumn: false,
      blocks: [],
    };
  }

  const medH = estimateMedianSpanHeight(spans);
  // First pass: detect global columns on preliminary clustered lines
  // (We first cluster loosely without cross-column merging by splitting spans that have a huge horizontal gap!)
  const preliminaryLines = clusterSpansIntoLines(spans, medH);

  // Split preliminary lines wherever there is a large horizontal gutter (>= 0.032) so
  // left-column and right-column text at the same Y do NOT fuse into one wide line!
  const columnSafeLines: VisualLine<T>[] = [];
  const gutterSplitThresh = Math.max(0.026, medH * 2.2);
  for (const line of preliminaryLines) {
    if (line.items.length <= 1) {
      columnSafeLines.push(line);
      continue;
    }
    const subGroups: T[][] = [[line.items[0]]];
    for (let i = 1; i < line.items.length; i++) {
      const prev = line.items[i - 1];
      const cur = line.items[i];
      const gap = cur.x - (prev.x + prev.w);
      if (gap > gutterSplitThresh) {
        subGroups.push([cur]);
      } else {
        subGroups[subGroups.length - 1].push(cur);
      }
    }
    for (const sg of subGroups) {
      columnSafeLines.push(finalizeVisualLine(sg, medH));
    }
  }

  const columns = detectPageColumns(columnSafeLines);
  const isMultiColumn = columns.length > 1;

  // Estimate typical inter-line gap within columns
  const gaps: number[] = [];
  if (!isMultiColumn) {
    const sorted = [...preliminaryLines].sort((a, b) => a.centerY - b.centerY);
    for (let i = 1; i < sorted.length; i++) {
      const g = sorted[i].y1 - sorted[i - 1].y2;
      if (g >= -0.004 && g < medH * 2.2) gaps.push(g);
    }
  } else {
    for (let ci = 0; ci < columns.length; ci++) {
      const col = columns[ci];
      const colLines = columnSafeLines
        .filter((l) => l.x1 >= col.x1 - 0.02 && l.x2 <= col.x2 + 0.02)
        .sort((a, b) => a.centerY - b.centerY);
      for (let i = 1; i < colLines.length; i++) {
        const g = colLines[i].y1 - colLines[i - 1].y2;
        if (g >= -0.004 && g < medH * 2.2) gaps.push(g);
      }
    }
  }
  gaps.sort((a, b) => a - b);
  const medGap =
    gaps.length > 0 ? gaps[Math.floor(gaps.length * 0.45)] : medH * 0.35;

  const blocks: LocalParagraphBlock<T>[] = [];

  if (!isMultiColumn) {
    // Re-cluster cleanly without horizontal gutter splitting so normal spaced words stay intact
    blocks.push(
      ...splitLinesIntoParagraphs(
        preliminaryLines,
        medH,
        medGap,
        0,
        0,
        true,
        idPrefix
      )
    );
  } else {
    // Partition lines into spanning vs column-bound lines
    const isSpanningLine = (l: VisualLine<T>): boolean => {
      // Crosses an interior column boundary by more than a small tolerance
      for (let ci = 0; ci < columns.length - 1; ci++) {
        const cut = columns[ci].x2;
        if (l.x1 < cut - 0.025 && l.x2 > cut + 0.025) return true;
      }
      return false;
    };

    // For spanning lines, re-merge sub-lines on the same Y that together span across columns
    // (e.g., wide title or abstract lines that had wide word spacing)
    const spanTagged: Array<{
      line: VisualLine<T>;
      spanning: boolean;
      colIdx: number;
    }> = [];

    for (const l of columnSafeLines) {
      if (isSpanningLine(l)) {
        spanTagged.push({ line: l, spanning: true, colIdx: -1 });
      } else {
        const cx = (l.x1 + l.x2) / 2;
        let colIdx = 0;
        for (let ci = 0; ci < columns.length; ci++) {
          if (cx >= columns[ci].x1 && cx <= columns[ci].x2) {
            colIdx = ci;
            break;
          }
        }
        spanTagged.push({ line: l, spanning: false, colIdx });
      }
    }

    spanTagged.sort((a, b) => a.line.centerY - b.line.centerY);

    // Group into vertical bands: consecutive spanning lines form a spanning band;
    // consecutive column lines between spanning bands form a multi-column band.
    type Band =
      | { kind: 'spanning'; lines: VisualLine<T>[] }
      | { kind: 'columns'; byCol: VisualLine<T>[][] };

    const bands: Band[] = [];
    for (const item of spanTagged) {
      const last = bands[bands.length - 1];
      if (item.spanning) {
        if (last && last.kind === 'spanning') {
          last.lines.push(item.line);
        } else {
          bands.push({ kind: 'spanning', lines: [item.line] });
        }
      } else {
        if (last && last.kind === 'columns') {
          last.byCol[item.colIdx].push(item.line);
        } else {
          const byCol: VisualLine<T>[][] = columns.map(() => []);
          byCol[item.colIdx].push(item.line);
          bands.push({ kind: 'columns', byCol });
        }
      }
    }

    bands.forEach((band, bandIdx) => {
      if (band.kind === 'spanning') {
        blocks.push(
          ...splitLinesIntoParagraphs(
            band.lines,
            medH,
            medGap,
            bandIdx,
            0,
            true,
            idPrefix
          )
        );
      } else {
        for (let ci = 0; ci < band.byCol.length; ci++) {
          // Re-cluster spans within this column cleanly so intra-column spacing stays intact
          const colSpans = band.byCol[ci].flatMap((l) => l.items);
          const cleanColLines = clusterSpansIntoLines(colSpans, medH);
          blocks.push(
            ...splitLinesIntoParagraphs(
              cleanColLines,
              medH,
              medGap,
              bandIdx,
              ci,
              false,
              idPrefix
            )
          );
        }
      }
    });
  }

  // Link same-page cross-column continued paragraphs (e.g., bottom of col 0 -> top of col 1)
  const bodyBlocks = blocks.filter((b) => !b.isHeaderOrFooter && b.text.length >= 18);
  for (let i = 0; i < bodyBlocks.length - 1; i++) {
    const prev = bodyBlocks[i];
    const next = bodyBlocks[i + 1];
    // Only link across columns or across bands (interrupted by a spanning figure/table)
    if (prev.columnIndex === next.columnIndex && prev.bandIndex === next.bandIndex) {
      continue;
    }
    if (looksLikeTextContinuation(prev.text, next.text)) {
      prev.continuedTo = next.id;
      next.continuedFrom = prev.id;
    }
  }

  return {
    medianHeight: medH,
    medianLineGap: medGap,
    columns,
    isMultiColumn,
    blocks,
  };
}
