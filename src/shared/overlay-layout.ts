import type {
  MarkRect,
  OverlayBlockKind,
  OverlayFontFamily,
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
  /** True when the majority of characters in this line use a bold PDF font */
  isBold: boolean;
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
  headingLevel?: 1 | 2 | 3;
  isBold?: boolean;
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
  headingLevel?: 1 | 2 | 3;
  isBold?: boolean;
  text: string;
  sourceHash: string;
  slices: ExtractedOverlaySlice[];
}

export interface PageOverlayExtractionResult {
  page: number;
  layoutSource: 'paddle';
  medianLineHeight: number;
  columns: OverlayColumnInterval[];
  slices: ExtractedOverlaySlice[];
  nextInReferencesSection: boolean;
}

const REFERENCES_HEADING_RE =
  /^(?:(?:\d+(?:\.\d+)*|[IVX]{1,4})\.?\s+)?(?:References|Bibliography|Literature\s+Cited|Works\s+Cited|Cited\s+Literature|参考文献)\s*[:.]?$/i;

const BACKMATTER_BOILERPLATE_HEADING_RE =
  /^(?:(?:\d+(?:\.\d+)*|[IVX]{1,4})\.?\s+)?(?:Acknowledgments?|Acknowledgements?|Sources?\s+of\s+Funding|Funding(?:\s+(?:Statement|Information|Support))?|Financial\s+(?:Support|Disclosures?)|Grant\s+Support|Disclosures?|Declaration\s+of\s+(?:Competing\s+|Conflicting\s+)?Interests?|Conflicts?\s+of\s+Interest|Competing\s+Interests?|Author\s+Contributions?|CRediT\s+Authorship\s+Contribution\s+Statement|Data\s+Availability(?:\s+Statement)?|Code\s+Availability(?:\s+Statement)?|Availability\s+of\s+Data(?:\s+and\s+Materials?)?|Ethics(?:\s+(?:Statement|Approval(?:\s+and\s+Consent\s+to\s+Participate)?))?|Ethical\s+(?:Approval|Considerations?|Statement)|Institutional\s+Review\s+Board(?:\s+Statement)?|Informed\s+Consent(?:\s+Statement)?|Consent\s+for\s+Publication|(?:Clinical\s+)?Trial\s+Registration|Publisher'?s\s+Note|Article\s+Information|Affiliations?|Additional\s+Information|Footnotes?|Open\s+Access|致谢|基金资助|利益冲突|作者贡献|数据可用性|伦理声明)\s*[:.]?$/i;

const POST_REFERENCES_HEADING_RE =
  /^(?:(?:\d+(?:\.\d+)*|[IVX]{1,4}|[A-Z])\.?\s+)?(?:Appendix|Appendices|Supplementary(?:\s+(?:Materials?|Information|Data|Methods?|Tables?|Figures?))?|Supplemental(?:\s+(?:Materials?|Information|Data))?|Extended\s+Data|Supporting\s+Information|附录|补充材料)\b/i;

const CAPTION_START_RE =
  /^(?:Extended\s+Data\s+|Supplementary\s+|Supplemental\s+)?(?:Figure|Fig\.?|Figures|Figs\.?|Table|Tab\.?|Scheme|Chart|Box|图|表)\s*[S]?\d+[A-Za-z]?(?:\s*[-–—]\s*\d+)?\s*(?:[.:|—–-]|\([A-Za-z]\)|\s+[A-Z\u4e00-\u9fff])/i;

const MAJOR_BODY_SECTION_HEADING_RE =
  /^(?:(?:\d+(?:\.\d+){0,2}|[IVX]{1,4})\.?\s+)?(?:Abstract|Structured\s+Abstract|Summary|Introduction|Background|Related\s+Work|Materials?\s+and\s+Methods?|Methods?|Patients?\s+and\s+Methods?|Study\s+Design|Statistical\s+Analysis|Results?(?:\s+and\s+Discussion)?|Experiments?|Evaluation|Discussion|Limitations?|Conclusions?|Concluding\s+Remarks|Clinical\s+Perspectives?|What\s+Is\s+New\??|What\s+Are\s+the\s+Clinical\s+Implications\??|Research\s+in\s+Context|Highlights|Key\s+Points|Significance(?:\s+Statement)?|In\s+Brief|Case\s+(?:Report|Presentation))\s*[:.]?$/i;

const FRONTMATTER_LABEL_BANNER_RE =
  /^(?:ORIGINAL\s+(?:ARTICLE|RESEARCH|INVESTIGATION|PAPER|CONTRIBUTION)|RESEARCH\s+(?:ARTICLE|PAPER|REPORT|LETTER)|CLINICAL\s+(?:RESEARCH|INVESTIGATION|TRIAL|STUDY|PERSPECTIVE)|BRIEF\s+(?:REPORT|COMMUNICATION)|SHORT\s+(?:REPORT|COMMUNICATION)|REVIEW(?:\s+ARTICLE)?|SYSTEMATIC\s+REVIEW|META-?ANALYSIS|CASE\s+REPORT|EDITORIAL|COMMENTARY|PERSPECTIVE|SPECIAL\s+ARTICLE|CORRESPONDENCE|LETTER\s+TO\s+THE\s+EDITOR|OPEN\s+ACCESS|PREPRINT|ARTICLES?)\b/i;

const AFFILIATION_SIGNAL_RE =
  /\b(?:Department\s+of|Division\s+of|School\s+of|College\s+of|Faculty\s+of|Institute\s+of|Institut\s+f[üu]r|Center\s+for|Centre\s+for|Hospital|University|Universit[äa]t|Medical\s+Center|Medical\s+School|Medical\s+College|Health\s+Science|Key\s+Laboratory|National\s+Clinical\s+Research|Academy\s+of\s+Medical|Ministry\s+of\s+Education|Children'?s\s+Hospital|Heart\s+Center|Cardiovascular\s+Center|Research\s+Institute|Laboratory\s+of|Clinic\b|Street\b|Avenue\b|Road\b|Blvd\b|Postal\s+Code|P\.?R\.?\s*China|People'?s\s+Republic\s+of\s+China|United\s+States|United\s+Kingdom)\b/i;

const METADATA_PREFIX_RE =
  /^(?:Keywords?|Key\s+Words?|Index\s+Terms?|Subject\s+Terms?|MeSH\s+Terms?|Abbreviations?|Correspondence(?:\s+to)?|Corresponding\s+Authors?|Address\s+correspondence|E-?mail|Received|Revised|Accepted|Published(?:\s+online)?|Available\s+online|Article\s+history|Article\s+info|DOI|ISSN|PMID|PMCID|Copyright|©|Cite\s+this\s+article|How\s+to\s+cite|Running\s+(?:title|head)|Short\s+title|Word\s+count|Clinical\s+Trial\s+Registration|Trial\s+Registration|URL\s*:|https?:\/\/)/i;

const BOLD_FONT_NAME_RE =
  /(?:bold|black|heavy|demi|semibold|semi-bold|extrabold|ultrabold|medium|medi|cmbx|[-_](?:bd|bx|b)\d*$|\b(?:bd|bx)\d*\b)/i;

const COMMON_PROSE_WORDS_RE =
  /\b(?:the|and|of|in|to|with|for|were|was|is|are|that|from|by|as|at|on|this|these|patients|study|group|results|showed|associated|compared|between|using|after|during|levels|increased|decreased|significant|significantly|analysis|data|model|method|observed|indicate|suggest|however|moreover|therefore|although|while|which|have|has|had|been|can|may)\b/gi;

export function isBoldFontName(fontName?: string): boolean {
  if (!fontName) return false;
  return BOLD_FONT_NAME_RE.test(fontName);
}

export function isReferencesSectionHeading(text: string): boolean {
  const clean = text.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim();
  if (clean.length > 48) return false;
  return REFERENCES_HEADING_RE.test(clean);
}

export function isBackmatterSectionHeading(text: string): boolean {
  const clean = text.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim();
  if (clean.length > 72) return false;
  return REFERENCES_HEADING_RE.test(clean) || BACKMATTER_BOILERPLATE_HEADING_RE.test(clean);
}

export function isPostReferencesHeading(text: string): boolean {
  const clean = text.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim();
  if (clean.length > 80) return false;
  return POST_REFERENCES_HEADING_RE.test(clean);
}

export function isMajorBodySectionHeading(text: string): boolean {
  const clean = text.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim();
  if (clean.length > 80) return false;
  return MAJOR_BODY_SECTION_HEADING_RE.test(clean);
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

const PURE_SUPERSCRIPT_CITE_TEXT_RE =
  /^[\[\(\s]*\d{1,3}(?:\s*[-–—,;\s]\s*\d{1,3})*[\]\)\s]*$/;

const SCIENTIFIC_EXPONENT_PRECEDER_RE =
  /(?:10|×|\bx|\b[eE]|\^|[−\-+±=<>≤≥/]|m|cm|mm|km|μm|nm|kg|mg|μg|mol|mmol|g|L|mL|μL|s|ms|K|°|R|r|χ|t|F|z|O|H|N|C|Ca|Mg|Na|Cl|Fe|Zn|CO|SO|NO|PO|NH|CH)\s*$/;

/**
 * Strip inline numeric bibliographic citations (`[1]`, `[1,2]`, `[3-5]`, Unicode superscripts,
 * and flattened trailing superscript digits like `...asthma.12,13 `) while strictly preserving
 * experimental values, P-values, CIs, units (`m²`, `10⁶`), and gene/protein symbols (`IL-13`).
 */
export function stripInlineNumericCitations(text: string): string {
  if (!text) return '';
  let out = text;

  // 1. Bracketed numeric citations like [1], [1, 2], [3-5], [1, 4–7, 12]
  // Preserve statistical intervals like `95% CI [1.2-3.4]` or `IQR [10-20]`
  out = out.replace(
    /(?<![=<>≤≥±\d])\s*\[\s*\d{1,3}(?:\s*[-–—,;\s]\s*\d{1,3})*\s*\](?=\s*[,.;:!?）\)\s]|$)/g,
    (match, offset: number, full: string) => {
      const before = full.slice(Math.max(0, offset - 18), offset);
      if (/\b(?:CI|IQR|range|SD|SE|95%|90%|99%)\s*$/i.test(before)) {
        return match;
      }
      return '';
    }
  );

  // 2. Unicode superscript numeric citations (¹²³, ¹,², ¹–³), preserving unit/stat exponents (m², cm³, R², χ², 10⁶)
  out = out.replace(
    /([.,;:!?)"'”’\]a-zA-Z\d])\s*([¹²³⁴⁵⁶⁷⁸⁹⁰]+(?:\s*[,;\-–—]\s*[¹²³⁴⁵⁶⁷⁸⁹⁰]+)*)/g,
    (match, prevChar: string, sup: string, offset: number, full: string) => {
      const before = full.slice(Math.max(0, offset - 8), offset + 1);
      if (SCIENTIFIC_EXPONENT_PRECEDER_RE.test(before)) {
        return match;
      }
      // Preserve powers like `2³` or `10⁶` (preceded by standalone integer), strip after decimals like `0.89¹⁴`
      if (/\d/.test(prevChar) && !/\.\d+$/.test(before)) {
        return match;
      }
      return prevChar;
    }
  );

  // 3. Flattened PDF superscript digits glued right after sentence/clause punctuation
  // Negative lookbehind `(?<!\d)` strictly protects decimal numbers like `0.001` or `1.2`!
  out = out.replace(
    /(?<!\d)([.!?;:)"'”’])(\d{1,3}(?:\s*[-–—,]\s*\d{1,3})*)(?=\s+(?:[A-Z\u4e00-\u9fff"“‘'(\[]|and\b|or\b|but\b|which\b|that\b|where\b|while\b|however\b|although\b)|$)/g,
    '$1'
  );
  out = out.replace(
    /(?<!\d)(,)(\d{1,3}(?:\s*[-–—,]\s*\d{1,3})*)(?=\s+(?:[a-zA-Z\u4e00-\u9fff"“‘'(\[]))/g,
    '$1'
  );

  return out
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function isSuperscriptCitationSpan(
  sp: RawPageTextSpan,
  line: { items: RawPageTextSpan[]; centerY: number; avgH: number }
): boolean {
  const txt = sp.text.trim();
  if (!txt || !PURE_SUPERSCRIPT_CITE_TEXT_RE.test(txt)) return false;

  // Must sit vertically above baseline center (superscript position, NOT subscript like H2O / IL-13)
  const spCy = sp.y + sp.h / 2;
  const isElevated =
    spCy < line.centerY - line.avgH * 0.08 ||
    sp.y + sp.h <= line.centerY + line.avgH * 0.22;
  if (!isElevated) return false;

  // Check immediately preceding span on the same line to avoid stripping 10^6, R^2, m^2, etc.
  let prevSpan: RawPageTextSpan | null = null;
  let bestGap = Infinity;
  for (const it of line.items) {
    if (it.x + it.w <= sp.x + 0.008) {
      const gap = sp.x - (it.x + it.w);
      if (gap >= -0.01 && gap < bestGap) {
        bestGap = gap;
        prevSpan = it;
      }
    }
  }
  if (!prevSpan) return false;
  const prevText = prevSpan.text.trimEnd();
  if (!prevText) return false;
  if (SCIENTIFIC_EXPONENT_PRECEDER_RE.test(prevText)) return false;

  // Confirm preceded by sentence/clause punctuation or a word (typical citation anchor)
  return /[.,;:!?)"'”’\]a-zA-Z%]$/.test(prevText);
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
  if (isCaptionText(next) || isBackmatterSectionHeading(next)) return false;
  if (MAJOR_BODY_SECTION_HEADING_RE.test(next)) return false;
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
  let boldWeight = 0;
  let totalCharWeight = 0;

  let text = '';
  let prev: RawPageTextSpan | null = null;

  for (const it of items) {
    if (it.x < x1) x1 = it.x;
    if (it.y < y1) y1 = it.y;
    if (it.x + it.w > x2) x2 = it.x + it.w;
    if (it.y + it.h > y2) y2 = it.y + it.h;

    const s = it.text;
    const trimmedLen = Math.max(1, s.trim().length);
    totalCharWeight += trimmedLen;
    if (isBoldFontName(it.fontName)) {
      boldWeight += trimmedLen;
    }

    if (s) {
      if (prev) {
        const gap = it.x - (prev.x + prev.w);
        const refH = Math.max(prev.h, it.h, 0.006);
        const spaceThresh = Math.max(0.002, refH * 0.16);
        if (gap > spaceThresh && !text.endsWith(' ') && !s.startsWith(' ')) {
          text += ' ';
        }
      }
      text += s;
      prev = it;
    }

    if (it.h >= medH * 0.68) {
      cySum += (it.y + it.h / 2) * trimmedLen;
      hSum += it.h * trimmedLen;
      weightSum += trimmedLen;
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
    isBold: totalCharWeight > 0 && boldWeight / totalCharWeight >= 0.62,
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
    x1: number;
    x2: number;
    y1: number;
    y2: number;
    centerY: number;
    avgH: number;
    weight: number;
  }

  const maxInlineGap = Math.max(0.045, medH * 3.8);
  const rawLines: MutableLine[] = [];
  for (const item of sortedPrimary) {
    const itemCy = item.y + item.h / 2;
    let bestLine: MutableLine | null = null;
    let bestDiff = Infinity;

    for (let li = rawLines.length - 1; li >= Math.max(0, rawLines.length - 8); li--) {
      const line = rawLines[li];
      const refH = Math.max(medH, Math.min(line.avgH, item.h));
      const diff = Math.abs(itemCy - line.centerY);
      const overlap = Math.min(item.y + item.h, line.y2) - Math.max(item.y, line.y1);
      const minH = Math.max(0.002, Math.min(item.h, line.y2 - line.y1));

      // Never merge two spans across a column-gutter horizontal gap!
      const horizGap =
        item.x >= line.x2
          ? item.x - line.x2
          : line.x1 >= item.x + item.w
            ? line.x1 - (item.x + item.w)
            : 0;
      if (horizGap > maxInlineGap) continue;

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
      bestLine.x1 = Math.min(bestLine.x1, item.x);
      bestLine.x2 = Math.max(bestLine.x2, item.x + item.w);
      bestLine.y1 = Math.min(bestLine.y1, item.y);
      bestLine.y2 = Math.max(bestLine.y2, item.y + item.h);
    } else {
      const w = Math.max(1, item.text.trim().length);
      rawLines.push({
        items: [item],
        x1: item.x,
        x2: item.x + item.w,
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
      // Drop pure bibliographic superscript citation spans (e.g. `1,2`, `12-15`) cleanly before joining
      if (!isSuperscriptCitationSpan(sp, bestLine)) {
        bestLine.items.push(sp);
      }
    } else {
      rawLines.push({
        items: [sp],
        x1: sp.x,
        x2: sp.x + sp.w,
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

/**
 * Detect 1, 2, or 3 page columns from PDF text spans to guard PaddleOCR regions
 * against bleeding across column gutters.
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

  if (bodyRuns.length < 6) return [{ x1: 0, x2: 1 }];

  const wideSpanning = bodyRuns.filter(
    (s) => s.w > 0.36 && s.x < 0.44 && s.x + s.w > 0.56
  );
  const candidateSpans = bodyRuns
    .filter((s) => !(s.w > 0.36 && s.x < 0.44 && s.x + s.w > 0.56))
    .map((r, idx) => ({ id: idx, text: 'x', x: r.x, y: r.y, w: r.w, h: r.h }));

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
    for (let b = sBin; b <= eBin; b++) hist[b] += 1;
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
      if (width >= 0.012) gutters.push({ center: (vStart + b) / (2 * BINS), width });
    }
  }
  if (inValley) {
    const width = (maxBin - vStart) / BINS;
    if (width >= 0.012) gutters.push({ center: (vStart + maxBin) / (2 * BINS), width });
  }
  if (gutters.length === 0) return [{ x1: 0, x2: 1 }];

  const validateCuts = (cuts: number[]): OverlayColumnInterval[] | null => {
    const sortedCuts = [...cuts].sort((a, b) => a - b);
    for (const cut of sortedCuts) {
      const crossingCount = candidateSpans.filter((s) => spanCrossesCut(s, cut)).length;
      if (crossingCount > Math.max(2, candidateSpans.length * 0.08)) return null;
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
  return /^\d{1,4}$/.test(t) || t.length <= 130;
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

function isMetadataOrAffiliationText(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (isCaptionText(t) || isMajorBodySectionHeading(t) || isPostReferencesHeading(t)) {
    return false;
  }
  const proseWords = t.match(COMMON_PROSE_WORDS_RE)?.length || 0;

  if (METADATA_PREFIX_RE.test(t) && t.length < 480) return true;
  if (/@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(t) && t.length < 420) return true;
  if (
    /\b(?:ORCID|https?:\/\/orcid\.org|NCT\d{6,}|ChiCTR[\w-]+|PROSPERO)\b/i.test(t) &&
    t.length < 320
  ) {
    return true;
  }
  if (
    /\b(?:All\s+rights\s+reserved|Creative\s+Commons|CC\s+BY|Elsevier|Springer\s+Nature|Wiley|Oxford\s+University\s+Press|Wolters\s+Kluwer|American\s+Heart\s+Association)\b/i.test(
      t
    ) &&
    t.length < 420 &&
    proseWords <= 8
  ) {
    return true;
  }
  if (AFFILIATION_SIGNAL_RE.test(t) && t.length < 520 && proseWords <= 4) {
    return true;
  }
  if (
    t.length < 420 &&
    proseWords <= 1 &&
    ((t.match(/,/g)?.length || 0) >= 2 ||
      /\b(?:MD|M\.D\.|PhD|Ph\.D\.|MBBS|MPH|MSc|FACC|FAHA|FRCP|FESC)\b/.test(t)) &&
    (/[1-9*†‡§¶]/.test(t) || /\b(?:MD|M\.D\.|PhD|Ph\.D\.|MBBS|FACC|FAHA)\b/.test(t))
  ) {
    return true;
  }
  return false;
}

function isPage1FrontmatterBlock(params: {
  text: string;
  bbox: MarkRect;
  avgH: number;
  medH: number;
  pageNum: number;
  passedFrontmatter: boolean;
  rawLabel?: string;
}): boolean {
  const { text, bbox, avgH, medH, pageNum, passedFrontmatter, rawLabel } = params;
  const t = text.trim();
  if (!t) return true;
  if (isCaptionText(t) || isMajorBodySectionHeading(t) || isPostReferencesHeading(t)) {
    return false;
  }

  const normLabel = (rawLabel || '').toLowerCase().trim();
  if (
    normLabel === 'doc_title' ||
    normLabel === 'header' ||
    normLabel === 'footer' ||
    normLabel === 'footnote' ||
    normLabel === 'reference' ||
    normLabel === 'reference_content'
  ) {
    return true;
  }
  if (isMetadataOrAffiliationText(t)) return true;
  if (pageNum !== 1 || passedFrontmatter) return false;

  if (FRONTMATTER_LABEL_BANNER_RE.test(t) && t.length <= 120) return true;

  const proseWords = t.match(COMMON_PROSE_WORDS_RE)?.length || 0;
  const hasSentencePunct = /[.!?。！？]/.test(t);

  if (avgH >= medH * 1.24 && t.length <= 360 && (!hasSentencePunct || t.length <= 220)) {
    return true;
  }
  if (bbox.y < 0.34 && t.length <= 260 && !hasSentencePunct && proseWords <= 8) {
    return true;
  }
  if (
    t.length < 360 &&
    !hasSentencePunct &&
    proseWords <= 2 &&
    ((t.match(/,/g)?.length || 0) >= 1 || /\band\b/.test(t))
  ) {
    return true;
  }
  if (t.length < 180 && proseWords <= 3 && !/[.!?]$/.test(t)) {
    return true;
  }
  return false;
}

function shouldMarkBodyStarted(params: {
  text: string;
  avgH: number;
  medH: number;
}): boolean {
  const { text, avgH, medH } = params;
  const t = text.trim();
  if (isMajorBodySectionHeading(t) || isCaptionText(t)) return true;
  if (isMetadataOrAffiliationText(t)) return false;
  const proseWords = t.match(COMMON_PROSE_WORDS_RE)?.length || 0;
  if (avgH <= medH * 1.22 && /[.!?。！？]/.test(t)) {
    if (t.length >= 130 && proseWords >= 4) return true;
    if (t.length >= 75 && proseWords >= 4 && /[.!?。！？]$/.test(t)) return true;
  }
  return false;
}

function classifyHeadingLevel(params: {
  text: string;
  avgH: number;
  medH: number;
  isBold: boolean;
  kind: OverlayBlockKind;
}): 1 | 2 | 3 | undefined {
  const { text, avgH, medH, isBold, kind } = params;
  if (kind !== 'heading') return undefined;
  const t = text.replace(/^#+\s*/, '').trim();

  if (/^\d+\.\d+\.\d+\.?\s+/.test(t)) return 3;
  if (/^\d+\.\d+\.?\s+/.test(t)) return 2;
  if (
    isMajorBodySectionHeading(t) ||
    isPostReferencesHeading(t) ||
    /^(?:\d+|[IVX]{1,4})\.?\s+[A-Z]/.test(t) ||
    avgH >= medH * 1.28
  ) {
    return 1;
  }
  if (avgH >= medH * 1.12 || isBold) return 2;
  return 3;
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
 * Extract translatable overlay slices for a single PDF page strictly from
 * PaddleOCR `layout.json` regions fused with PDF.js text spans (for crisp bbox & bold hints).
 * Non-OCR fallback is intentionally omitted; papers must be parsed with PaddleOCR first.
 */
export function extractPageOverlaySlices(params: {
  pageNum: number;
  spans: RawPageTextSpan[];
  paddleRegions?: PaperRegion[];
  inReferencesSection?: boolean;
}): PageOverlayExtractionResult {
  const {
    pageNum,
    spans: rawSpans,
    paddleRegions = [],
    inReferencesSection = false,
  } = params;

  const spans = rawSpans.filter(
    (s) => !s.isRotated && s.text && s.text.trim().length > 0 && s.w > 0 && s.h > 0
  );
  const medH = estimateMedianHeight(spans);
  const columns = detectOverlayColumnsFromSpans(spans);
  let inRefs = inReferencesSection;

  const paddleTextRegions = paddleRegions
    .filter((r) => r.kind === 'heading' || r.kind === 'paragraph' || r.kind === 'caption')
    .sort((a, b) => a.order - b.order);

  if (paddleTextRegions.length === 0) {
    return {
      page: pageNum,
      layoutSource: 'paddle',
      medianLineHeight: medH,
      columns,
      slices: [],
      nextInReferencesSection: inRefs,
    };
  }

  const paddleVisualRegions = paddleRegions.filter(
    (r) => r.kind === 'figure' || r.kind === 'table' || r.kind === 'formula'
  );

  // Exclusive visual-line assignment: cluster all non-visual page lines ONCE and assign
  // each line to at most ONE best-matching PaddleOCR text region so border lines are
  // never duplicated or stolen between consecutive paragraphs.
  const nonVisualSpans = spans.filter((sp) => {
    const cx = sp.x + sp.w / 2;
    const cy = sp.y + sp.h / 2;
    for (const vr of paddleVisualRegions) {
      if (
        cx >= vr.bbox.x &&
        cx <= vr.bbox.x + vr.bbox.w &&
        cy >= vr.bbox.y &&
        cy <= vr.bbox.y + vr.bbox.h
      ) {
        return false;
      }
    }
    return true;
  });

  // Cluster lines PER COLUMN (and a separate bucket for cross-column wide spans)
  // so left-column & right-column lines at identical Y NEVER fuse across column gutters!
  const spansByBucket = new Map<number, RawPageTextSpan[]>();
  const spansAcrossCut = (sp: RawPageTextSpan): boolean => {
    for (let i = 0; i < columns.length - 1; i++) {
      if (spanCrossesCut(sp, columns[i].x2)) return true;
    }
    return false;
  };
  for (const sp of nonVisualSpans) {
    const bucket =
      columns.length > 1 && spansAcrossCut(sp)
        ? -1
        : findColumnIdx(sp.x + sp.w / 2, columns);
    const list = spansByBucket.get(bucket) || [];
    list.push(sp);
    spansByBucket.set(bucket, list);
  }

  const allPageLines: OverlayVisualLine[] = [];
  for (const bucketSpans of spansByBucket.values()) {
    const lines = clusterOverlayLines(bucketSpans, medH).filter(
      (l) => !isRunningHeaderOrFooterLine(l, medH)
    );
    allPageLines.push(...lines);
  }
  const linesByRegionId = new Map<string, OverlayVisualLine[]>();

  for (const line of allPageLines) {
    const lcx = (line.x1 + line.x2) / 2;
    const lcy = line.centerY;
    const lCol = findColumnIdx(lcx, columns);
    const lineW = Math.max(0.004, line.x2 - line.x1);
    const lineH = Math.max(0.004, line.y2 - line.y1);

    let bestRegion: PaperRegion | null = null;
    let bestScore = 0;

    for (const r of paddleTextRegions) {
      const spansCols = regionSpansCols(r, columns);
      const rCol = findColumnIdx(r.bbox.x + r.bbox.w / 2, columns);
      if (columns.length > 1 && !spansCols && lCol !== rCol) continue;

      const padX = 0.006;
      const padY = 0.005;
      const ix =
        Math.min(line.x2, r.bbox.x + r.bbox.w + padX) -
        Math.max(line.x1, r.bbox.x - padX);
      const iy =
        Math.min(line.y2, r.bbox.y + r.bbox.h + padY) -
        Math.max(line.y1, r.bbox.y - padY);
      if (ix <= 0 || iy <= 0) continue;

      const hRatio = ix / lineW;
      const vRatio = iy / lineH;
      if (hRatio < 0.35 || vRatio < 0.35) continue;

      // Prefer region whose vertical band directly contains line centerY
      const centerBonus = lcy >= r.bbox.y && lcy <= r.bbox.y + r.bbox.h ? 0.5 : 0;
      const score = hRatio * vRatio + centerBonus;
      if (score > bestScore) {
        bestScore = score;
        bestRegion = r;
      }
    }

    if (bestRegion) {
      const arr = linesByRegionId.get(bestRegion.id) || [];
      arr.push(line);
      linesByRegionId.set(bestRegion.id, arr);
    }
  }

  interface DraftSliceEntry {
    region: PaperRegion;
    slice: ExtractedOverlaySlice;
    lines: OverlayVisualLine[];
    colIdx: number;
    spansCols: boolean;
  }

  const draftEntries: DraftSliceEntry[] = [];
  let passedFrontmatter = pageNum > 1;

  for (const r of paddleTextRegions) {
    const spansCols = regionSpansCols(r, columns);
    const rCol = findColumnIdx(r.bbox.x + r.bbox.w / 2, columns);

    let rLines = (linesByRegionId.get(r.id) || []).sort((a, b) => a.centerY - b.centerY);

    // Captions sometimes overlap visual figure/table bboxes slightly; allow caption fallback spans
    if (rLines.length === 0 && r.kind === 'caption') {
      const capSpans = spans.filter((sp) => {
        const cx = sp.x + sp.w / 2;
        const cy = sp.y + sp.h / 2;
        if (columns.length > 1 && !spansCols && findColumnIdx(cx, columns) !== rCol) {
          return false;
        }
        return (
          cx >= r.bbox.x - 0.005 &&
          cx <= r.bbox.x + r.bbox.w + 0.005 &&
          cy >= r.bbox.y - 0.006 &&
          cy <= r.bbox.y + r.bbox.h + 0.006
        );
      });
      if (capSpans.length > 0) {
        rLines = clusterOverlayLines(capSpans, medH).filter(
          (l) => !isRunningHeaderOrFooterLine(l, medH)
        );
      }
    }

    let sourceText = '';
    let bbox: MarkRect = { ...r.bbox };
    let avgLineHeight = medH;
    let isBold = r.kind === 'heading';

    if (rLines.length > 0) {
      sourceText = joinBlockLinesText(rLines);
      bbox = unionLinesBbox(rLines);
      avgLineHeight = rLines.reduce((acc, l) => acc + l.avgH, 0) / rLines.length;
      const boldCount = rLines.filter((l) => l.isBold).length;
      isBold = r.kind === 'heading' || boldCount / rLines.length >= 0.7;
    }
    if (!sourceText) {
      sourceText = cleanPaddleRegionMarkdown(r.content);
    }
    if (!sourceText || sourceText.length < 2) continue;

    if (isBackmatterSectionHeading(sourceText)) {
      inRefs = true;
      continue;
    }

    if (inRefs) {
      if (isPostReferencesHeading(sourceText) || isMajorBodySectionHeading(sourceText)) {
        inRefs = false;
      } else {
        continue;
      }
    }

    if (hasBibliographySignature(sourceText)) continue;

    if (
      isPage1FrontmatterBlock({
        text: sourceText,
        bbox,
        avgH: avgLineHeight,
        medH,
        pageNum,
        passedFrontmatter,
        rawLabel: r.rawLabel,
      })
    ) {
      continue;
    }

    if (
      !passedFrontmatter &&
      shouldMarkBodyStarted({ text: sourceText, avgH: avgLineHeight, medH })
    ) {
      passedFrontmatter = true;
    }

    const kind: OverlayBlockKind =
      r.kind === 'heading'
        ? 'heading'
        : r.kind === 'caption'
          ? 'caption'
          : 'paragraph';

    if (kind === 'paragraph' || kind === 'caption') {
      sourceText = stripInlineNumericCitations(sourceText);
    }
    if (!sourceText || sourceText.length < 2) continue;

    const headingLevel = classifyHeadingLevel({
      text: sourceText,
      avgH: avgLineHeight,
      medH,
      isBold,
      kind,
    });

    const slice: ExtractedOverlaySlice = {
      id: `p${pageNum}-ov-${draftEntries.length + 1}`,
      page: pageNum,
      order: draftEntries.length,
      kind,
      headingLevel,
      isBold: isBold || undefined,
      bbox,
      avgLineHeight,
      sourceText,
      sourceHash: hashOverlaySourceText(sourceText),
      regionId: r.id,
    };
    draftEntries.push({
      region: r,
      slice,
      lines: rLines,
      colIdx: rCol,
      spansCols,
    });
  }

  // Intra-column paragraph boundary repair:
  // If PaddleOCR accidentally pushed the trailing continuation line(s) of paragraph N
  // onto the top of paragraph N+1, move those orphaned lines cleanly back onto paragraph N.
  for (let i = 0; i < draftEntries.length - 1; i++) {
    const prev = draftEntries[i];
    const cur = draftEntries[i + 1];
    const isMultiColSpan = columns.length > 1 && (prev.spansCols || cur.spansCols);
    if (
      prev.slice.kind !== 'paragraph' ||
      cur.slice.kind !== 'paragraph' ||
      isMultiColSpan ||
      prev.colIdx !== cur.colIdx
    ) {
      continue;
    }
    if (Math.abs(prev.slice.bbox.x - cur.slice.bbox.x) > 0.14) continue;
    if (prev.lines.length === 0 || cur.lines.length < 2) continue;

    const verticalGap = cur.slice.bbox.y - (prev.slice.bbox.y + prev.slice.bbox.h);
    if (verticalGap < -0.01 || verticalGap > medH * 2.8) continue;

    if (!looksLikeOverlayContinuation(prev.slice.sourceText, cur.slice.sourceText)) {
      continue;
    }

    // Find if the orphaned continuation ends within the first 1-3 lines of `cur`
    let splitLineIdx = -1;
    for (let li = 0; li < Math.min(3, cur.lines.length - 1); li++) {
      const candidateLine = cur.lines[li].text.trim();
      const nextLine = cur.lines[li + 1].text.trim();
      if (
        /[.!?。！？]["'”’\)\]]*$/.test(stripTrailingCitations(candidateLine)) &&
        /^[A-Z0-9"“‘'(\[\u4e00-\u9fff]/.test(nextLine)
      ) {
        splitLineIdx = li;
        break;
      }
    }

    if (splitLineIdx >= 0) {
      const movedLines = cur.lines.splice(0, splitLineIdx + 1);
      prev.lines.push(...movedLines);

      prev.slice.sourceText = stripInlineNumericCitations(joinBlockLinesText(prev.lines));
      prev.slice.bbox = unionLinesBbox(prev.lines);
      prev.slice.sourceHash = hashOverlaySourceText(prev.slice.sourceText);

      cur.slice.sourceText = stripInlineNumericCitations(joinBlockLinesText(cur.lines));
      cur.slice.bbox = unionLinesBbox(cur.lines);
      cur.slice.sourceHash = hashOverlaySourceText(cur.slice.sourceText);
    }
  }

  // Unified flush-left column alignment: snap all single-column body paragraphs in the same
  // column to a single clean left/right rail (eliminating ragged OCR x-jitter and uneven indents).
  const bodyByCol = new Map<number, DraftSliceEntry[]>();
  for (const e of draftEntries) {
    const isMultiColSpan = columns.length > 1 && e.spansCols;
    if (e.slice.kind === 'paragraph' && !isMultiColSpan) {
      const list = bodyByCol.get(e.colIdx) || [];
      list.push(e);
      bodyByCol.set(e.colIdx, list);
    }
  }

  const overlapsVisual = (box: MarkRect): boolean =>
    paddleVisualRegions.some((vr) => {
      const ix = Math.min(box.x + box.w, vr.bbox.x + vr.bbox.w) - Math.max(box.x, vr.bbox.x);
      const iy = Math.min(box.y + box.h, vr.bbox.y + vr.bbox.h) - Math.max(box.y, vr.bbox.y);
      return ix > 0.004 && iy > 0.004;
    });

  for (const [, colEntries] of bodyByCol.entries()) {
    if (colEntries.length < 2) continue;
    const lefts = colEntries.map((e) => e.slice.bbox.x).sort((a, b) => a - b);
    const rights = colEntries
      .map((e) => e.slice.bbox.x + e.slice.bbox.w)
      .sort((a, b) => a - b);
    const canonicalLeft = lefts[Math.floor(lefts.length * 0.15)];
    const canonicalRight = rights[Math.min(rights.length - 1, Math.floor(rights.length * 0.85))];
    const canonicalWidth = canonicalRight - canonicalLeft;
    if (canonicalWidth < 0.18) continue;

    for (const e of colEntries) {
      const curBox = e.slice.bbox;
      // Only snap paragraphs that sit within typical indent/OCR jitter range of the column rail
      const leftDiff = curBox.x - canonicalLeft;
      if (leftDiff >= -0.012 && leftDiff <= 0.045) {
        const nextRight = Math.max(curBox.x + curBox.w, canonicalRight);
        const snapped: MarkRect = {
          x: canonicalLeft,
          y: curBox.y,
          w: Math.min(1 - canonicalLeft, Math.max(curBox.w, nextRight - canonicalLeft)),
          h: curBox.h,
        };
        if (!overlapsVisual(snapped)) {
          e.slice.bbox = snapped;
        }
      }
    }
  }

  const slices: ExtractedOverlaySlice[] = [];
  const slicesByRegionId = new Map<string, ExtractedOverlaySlice>();
  for (const e of draftEntries) {
    slices.push(e.slice);
    slicesByRegionId.set(e.region.id, e.slice);
  }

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

  // Also link consecutive same-column paragraphs that still end mid-sentence after line repair
  for (let i = 0; i < draftEntries.length - 1; i++) {
    const prev = draftEntries[i];
    const cur = draftEntries[i + 1];
    const isMultiColSpan = columns.length > 1 && (prev.spansCols || cur.spansCols);
    if (
      prev.slice.kind === 'paragraph' &&
      cur.slice.kind === 'paragraph' &&
      !isMultiColSpan &&
      prev.colIdx === cur.colIdx &&
      Math.abs(prev.slice.bbox.x - cur.slice.bbox.x) <= 0.14 &&
      !prev.slice.continuedToId &&
      !cur.slice.continuedFromId &&
      looksLikeOverlayContinuation(prev.slice.sourceText, cur.slice.sourceText)
    ) {
      prev.slice.continuedToId = cur.slice.id;
      cur.slice.continuedFromId = prev.slice.id;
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

/**
 * Stitch cross-column and cross-page continued paragraph slices into coherent
 * LogicalOverlayTranslationUnit items without mutating caller-owned slice arrays.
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
      headingLevel: chain[0].headingLevel,
      isBold: chain[0].isBold,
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

export const OVERLAY_FONT_STACKS: Record<OverlayFontFamily, string> = {
  sans: "'PingFang SC', 'Hiragino Sans GB', 'Noto Sans CJK SC', 'Microsoft YaHei', system-ui, -apple-system, sans-serif",
  serif: "'Songti SC', 'STSong', 'Noto Serif CJK SC', 'SimSun', Georgia, serif",
  kaiti: "'Kaiti SC', 'STKaiti', 'KaiTi', 'LXGW WenKai Lite', 'LXGW WenKai', serif",
  fangsong: "'STFangsong', 'FangSong', 'Songti SC', 'SimSun', serif",
  lxgw: "'LXGW WenKai Lite', 'LXGW WenKai', 'Kaiti SC', 'STKaiti', 'KaiTi', serif",
  'source-serif':
    "'Source Han Serif SC', 'Noto Serif CJK SC', 'Songti SC', 'STSong', 'SimSun', serif",
  'source-sans':
    "'Source Han Sans SC', 'Noto Sans CJK SC', 'PingFang SC', 'Microsoft YaHei', sans-serif",
};

export function resolveOverlayFontStack(family?: OverlayFontFamily): string {
  return (family && OVERLAY_FONT_STACKS[family]) || OVERLAY_FONT_STACKS.sans;
}

/**
 * Compute ONE unified document/page median body line height across all paragraph blocks
 * so every body paragraph renders at the exact same font size with zero per-block drift.
 */
export function computeUniformBodyLineHeight(
  blocks: Array<{
    kind: OverlayBlockKind;
    avgLineHeight?: number;
    sourceText?: string;
    translation?: string;
  }>
): number {
  const entries: Array<{ h: number; w: number }> = [];
  let totalW = 0;
  for (const b of blocks) {
    if (b.kind !== 'paragraph') continue;
    const h = b.avgLineHeight;
    if (typeof h !== 'number' || !Number.isFinite(h) || h <= 0.004 || h >= 0.04) continue;
    const w = Math.max(10, (b.sourceText || b.translation || '').length);
    entries.push({ h, w });
    totalW += w;
  }
  if (entries.length === 0) return 0.013;
  entries.sort((a, b) => a.h - b.h);
  const half = totalW / 2;
  let acc = 0;
  for (const e of entries) {
    acc += e.w;
    if (acc >= half) return Math.max(0.0085, Math.min(0.022, e.h));
  }
  return Math.max(0.0085, Math.min(0.022, entries[Math.floor(entries.length / 2)].h));
}

export function estimateInitialOverlayTypography(params: {
  bbox: MarkRect;
  avgLineHeight?: number;
  unifiedBodyLineHeight?: number;
  fontScale?: number;
  kind: OverlayBlockKind;
  headingLevel?: 1 | 2 | 3;
  translationLength: number;
  pageWidthPx: number;
  pageHeightPx: number;
}): OverlayTypographyFit {
  const {
    avgLineHeight,
    unifiedBodyLineHeight,
    fontScale = 0.95,
    kind,
    headingLevel,
    pageHeightPx,
  } = params;

  const clampedScale = Math.max(0.75, Math.min(1.3, fontScale));
  const refBodyNormH =
    unifiedBodyLineHeight && unifiedBodyLineHeight > 0
      ? unifiedBodyLineHeight
      : avgLineHeight && avgLineHeight > 0
        ? avgLineHeight
        : 0.013;

  // Strictly lock ONE identical body font size across all paragraphs on the page/document
  const bodyFontPx = Math.max(
    10.5,
    Math.min(22, refBodyNormH * pageHeightPx * clampedScale)
  );

  let targetFontPx = bodyFontPx;
  let initialLineHeight = 1.38;

  if (kind === 'heading') {
    const mult = headingLevel === 1 ? 1.22 : headingLevel === 2 ? 1.12 : 1.04;
    targetFontPx = Math.min(28, bodyFontPx * mult);
    initialLineHeight = 1.26;
  } else if (kind === 'caption') {
    targetFontPx = Math.max(9.5, bodyFontPx * 0.9);
    initialLineHeight = 1.32;
  }

  // Strictly cap extreme-overflow shrink to at most 10% so visual uniformity never breaks
  const fontSizePx = Number(targetFontPx.toFixed(2));
  const minFontSizePx = Number(Math.max(9.0, fontSizePx * 0.9).toFixed(2));

  return {
    fontSizePx,
    lineHeight: initialLineHeight,
    minFontSizePx,
  };
}
