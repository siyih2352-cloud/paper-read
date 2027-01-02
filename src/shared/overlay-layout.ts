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
  /** True PDF glyph font size normalized to page height (fontPt / pageHeightPt) */
  fontSize?: number;
  /** True when glyph baseline is rotated ~90/270 deg (margin watermarks) */
  isRotated?: boolean;
  fontName?: string;
  /** Resolved CSS/PDF font family from PDF.js styles table (helps detect bold/italic) */
  fontFamily?: string;
}

interface OverlayVisualLine {
  items: RawPageTextSpan[];
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  centerY: number;
  avgH: number;
  /** Dominant glyph font size normalized to page height */
  sourceFontSize: number;
  text: string;
  /** True when the majority of characters in this line use a bold PDF font */
  isBold: boolean;
  /** True when the majority of characters in this line use an italic PDF font */
  isItalic: boolean;
}

interface OverlayColumnInterval {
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
  isItalic?: boolean;
  bbox: MarkRect;
  avgLineHeight: number;
  /** True PDF glyph font size normalized to page height */
  sourceFontSize: number;
  /** True source baseline-to-baseline line-height ratio (pitch / sourceFontSize) */
  sourceLineHeight?: number;
  /** True first-line indent normalized to page width */
  firstLineIndent?: number;
  /** Original horizontal alignment (centered headings, justified paragraphs) */
  textAlign?: 'start' | 'center' | 'end' | 'justify';
  /** Column horizontal bounds [0..1] */
  columnX1?: number;
  columnX2?: number;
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
  isItalic?: boolean;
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
  /^(?:Keywords?|Key\s+Words?|Index\s+Terms?|Subject\s+Terms?|MeSH\s+Terms?|Abbreviations?|Correspondence(?:\s+to)?|Corresponding\s+Authors?|Address\s+correspondence|Author\s+Affiliations?|Author\s+Contributions?|Group\s+Information|Role\s+of\s+the\s+Funder(?:\/Sponsor)?|Funding\/Support|Disclaimer|Data\s+Sharing\s+Statement|E-?mail|Received|Revised|Accepted(?:\s+for\s+Publication)?|Published(?:\s+online)?|Available\s+online|Article\s+history|Article\s+info(?:rmation)?|DOI|ISSN|PMID|PMCID|Copyright|©|Cite\s+this\s+article|How\s+to\s+cite|Running\s+(?:title|head)|Short\s+title|Word\s+count|(?:Clinical\s+)?Trial\s+Registration|Supplemental\s+content|Supplementary\s+content|Editorial\s+page\s+\d+|URL\s*:|https?:\/\/)/i;

const BOLD_FONT_NAME_RE =
  /(?:bold|black|heavy|demi|semibold|semi-bold|extrabold|ultrabold|medium|medi|cmbx|[-_](?:bd|bx|b)\d*$|\b(?:bd|bx)\d*\b)/i;

const ITALIC_FONT_NAME_RE =
  /(?:italic|oblique|slant|cmti|cmsl|[-_](?:it|ti|sl|ob)\d*$|\b(?:it|ti)\d*\b)/i;

const COMMON_PROSE_WORDS_RE =
  /\b(?:the|and|of|in|to|with|for|were|was|is|are|that|from|by|as|at|on|this|these|patients|study|group|results|showed|associated|compared|between|using|after|during|levels|increased|decreased|significant|significantly|analysis|data|model|method|observed|indicate|suggest|however|moreover|therefore|although|while|which|have|has|had|been|can|may)\b/gi;

function isBoldFontName(fontName?: string, fontFamily?: string): boolean {
  if (fontName && BOLD_FONT_NAME_RE.test(fontName)) return true;
  if (fontFamily && BOLD_FONT_NAME_RE.test(fontFamily)) return true;
  return false;
}

function isItalicFontName(fontName?: string, fontFamily?: string): boolean {
  if (fontName && ITALIC_FONT_NAME_RE.test(fontName)) return true;
  if (fontFamily && ITALIC_FONT_NAME_RE.test(fontFamily)) return true;
  return false;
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

function joinOverlayContinuedText(a: string, b: string): string {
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
    /(?<!\d)([.!?;:)"'”’])(\d{1,3}(?:\s*[-–—,]\s*\d{1,3})*)(?=\s+(?:[A-Za-z\u4e00-\u9fff"“‘'(\[]|\d)|$)/g,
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

function looksLikeOverlayContinuation(prevRaw: string, nextRaw: string): boolean {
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

function estimateMedianHeight(spans: RawPageTextSpan[]): number {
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
  let fsSum = 0;
  let weightSum = 0;
  let boldWeight = 0;
  let italicWeight = 0;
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
    if (isBoldFontName(it.fontName, it.fontFamily)) {
      boldWeight += trimmedLen;
    }
    if (isItalicFontName(it.fontName, it.fontFamily)) {
      italicWeight += trimmedLen;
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

    const spanFs =
      typeof it.fontSize === 'number' && Number.isFinite(it.fontSize) && it.fontSize > 0
        ? it.fontSize
        : it.h / 1.06;

    if (it.h >= medH * 0.68) {
      cySum += (it.y + it.h / 2) * trimmedLen;
      hSum += it.h * trimmedLen;
      fsSum += spanFs * trimmedLen;
      weightSum += trimmedLen;
    }
  }

  if (weightSum === 0) {
    for (const it of items) {
      const w = Math.max(1, it.text.trim().length);
      const spanFs =
        typeof it.fontSize === 'number' && Number.isFinite(it.fontSize) && it.fontSize > 0
          ? it.fontSize
          : it.h / 1.06;
      cySum += (it.y + it.h / 2) * w;
      hSum += it.h * w;
      fsSum += spanFs * w;
      weightSum += w;
    }
  }

  const avgH = weightSum > 0 ? hSum / weightSum : medH;
  const sourceFontSize = weightSum > 0 ? fsSum / weightSum : medH / 1.06;

  return {
    items,
    x1: Number.isFinite(x1) ? x1 : 0,
    y1: Number.isFinite(y1) ? y1 : 0,
    x2: Number.isFinite(x2) ? x2 : 0,
    y2: Number.isFinite(y2) ? y2 : 0,
    centerY: weightSum > 0 ? cySum / weightSum : (y1 + y2) / 2,
    avgH,
    sourceFontSize,
    text: text.replace(/\s+/g, ' ').trim(),
    isBold: totalCharWeight > 0 && boldWeight / totalCharWeight >= 0.62,
    isItalic: totalCharWeight > 0 && italicWeight / totalCharWeight >= 0.65,
  };
}

/**
 * Two-pass visual line clustering that attaches superscripts/subscripts to their
 * host line instead of creating spurious micro-lines.
 */
function clusterOverlayLines(
  spans: RawPageTextSpan[],
  providedMedH?: number,
  preserveCitations = false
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
      // When preserveCitations is false (default), drop pure bibliographic superscript
      // citation spans (e.g. `1,2`, `12-15`) cleanly before joining.
      if (preserveCitations || !isSuperscriptCitationSpan(sp, bestLine)) {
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
function detectOverlayColumnsFromSpans(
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

  // Spaced-out journal box headers like "A R T I C L E   I N F O"
  const deSpaced = t.replace(/\s+/g, '');
  if (/^(?:ARTICLEINFO|ARTICLEINFORMATION|AUTHORAFFILIATIONS)$/i.test(deSpaced)) {
    return true;
  }

  const cleanPrefixTarget = t.replace(/^[+•·▪■●\-\s]+/, '');
  if (METADATA_PREFIX_RE.test(cleanPrefixTarget) && t.length < 900) return true;
  if (/@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(t) && t.length < 480) return true;
  // Journal citation lines with inline DOI (e.g. "JAMA Pediatr. 2025;179(9):957-970. doi:10.1001/...")
  if (/\bdoi\s*:\s*10\.\d{4,}\//i.test(t) && t.length < 320 && proseWords <= 6) {
    return true;
  }
  if (
    /^(?:[A-Za-z0-9-]+\.(?:com|org|edu|gov|net)|jamapediatrics\.com)$/i.test(t)
  ) {
    return true;
  }
  if (
    /\b(?:ORCID|https?:\/\/orcid\.org|NCT\d{6,}|ChiCTR[\w-]+|PROSPERO)\b/i.test(t) &&
    t.length < 360
  ) {
    return true;
  }
  if (
    /\b(?:All\s+rights\s+reserved|Creative\s+Commons|CC\s+BY|Elsevier|Springer\s+Nature|Wiley|Oxford\s+University\s+Press|Wolters\s+Kluwer|American\s+Heart\s+Association|American\s+Medical\s+Association)\b/i.test(
      t
    ) &&
    t.length < 480 &&
    proseWords <= 8
  ) {
    return true;
  }
  if (AFFILIATION_SIGNAL_RE.test(t) && t.length < 700 && proseWords <= 4) {
    return true;
  }
  // Multi-author clinical trial author lists (can exceed 1500+ chars in JAMA/NEJM/Lancet
  // and end with "for the ... Consortium and ... Network")
  const degreeMatches =
    t.match(/\b(?:MD|M\.D\.|PhD|Ph\.D\.|MBBS|MPH|MSc|MS|DrPH|ScD|RN|BS|FACC|FAHA|FRCP|FESC)\b/g)
      ?.length || 0;
  const semicolonCount = t.match(/;/g)?.length || 0;
  if (
    t.length < 2600 &&
    ((degreeMatches >= 4 && semicolonCount >= 3) ||
      (proseWords <= 3 && (degreeMatches >= 2 || (semicolonCount >= 3 && degreeMatches >= 1))))
  ) {
    return true;
  }
  if (
    t.length < 700 &&
    proseWords <= 1 &&
    ((t.match(/,/g)?.length || 0) >= 2 || degreeMatches >= 1) &&
    (/[1-9*†‡§¶;]/.test(t) || degreeMatches >= 1)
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
  // Short boilerplate snippets like "(continued)" inside vision_footnote
  if (normLabel === 'vision_footnote' && /^\(?continued\)?\.?$/i.test(t)) {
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

const LIST_ITEM_START_RE =
  /^(?:[•▪■●◦‣⁃*]\s+|[-–—]\s+(?=[A-Z0-9\u4e00-\u9fff])|(?:\(\d{1,2}\)|\d{1,2}[.)]|[a-zA-Z]\))\s+(?=[A-Z0-9\u4e00-\u9fff]))/;

const STRUCTURED_ABSTRACT_LEAD_RE =
  /^(?:BACKGROUND|OBJECTIVES?|PURPOSE|AIMS?|IMPORTANCE|DESIGN|SETTING|PARTICIPANTS?|PATIENTS?|METHODS?|EXPOSURES?|INTERVENTIONS?|MAIN\s+OUTCOMES?(?:\s+AND\s+MEASURES?)?|RESULTS?|FINDINGS?|CONCLUSIONS?(?:\s+AND\s+RELEVANCE)?|INTERPRETATION|FUNDING|TRIAL\s+REGISTRATION|LIMITATIONS?|MEANING|KEY\s+POINTS|SIGNIFICANCE|CONTEXT|EVIDENCE\s+BEFORE\s+THIS\s+STUDY|ADDED\s+VALUE\s+OF\s+THIS\s+STUDY|IMPLICATIONS\s+OF\s+ALL\s+THE\s+AVAILABLE\s+EVIDENCE)\s*[:.]/i;

/**
 * Compute median vertical center-to-center line pitch for a sequence of visual lines.
 */
function computeMedianLinePitch(lines: OverlayVisualLine[]): number | undefined {
  if (lines.length < 2) return undefined;
  const pitches: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const dy = lines[i].centerY - lines[i - 1].centerY;
    if (dy > 0.004 && dy < 0.08) {
      pitches.push(dy);
    }
  }
  if (pitches.length === 0) return undefined;
  pitches.sort((a, b) => a - b);
  return pitches[Math.floor(pitches.length / 2)];
}

/**
 * Split an over-merged PaddleOCR text/list region back into its true visual sub-blocks
 * (bullet/numbered list items, structured abstract sections, or tightly-spaced indented paragraphs)
 * using exact PDF.js line geometry so layout structure is preserved verbatim.
 */
function splitRegionLinesIntoSubBlocks(
  region: PaperRegion,
  lines: OverlayVisualLine[],
  medH: number
): OverlayVisualLine[][] {
  if (lines.length < 2) return [lines];
  if (region.kind === 'heading') return [lines];

  // 1. Bullet / numbered list item splitting when 2+ lines clearly begin list items
  const listStartIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (LIST_ITEM_START_RE.test(lines[i].text.trim())) {
      listStartIndices.push(i);
    }
  }
  const isListRegion = (region.rawLabel || '').toLowerCase().trim() === 'list';
  if (listStartIndices.length >= 2 || (isListRegion && listStartIndices.length >= 1)) {
    const groups: OverlayVisualLine[][] = [];
    let cur: OverlayVisualLine[] = [];
    for (let i = 0; i < lines.length; i++) {
      const startsItem = LIST_ITEM_START_RE.test(lines[i].text.trim());
      if (startsItem && cur.length > 0) {
        groups.push(cur);
        cur = [lines[i]];
      } else {
        cur.push(lines[i]);
      }
    }
    if (cur.length > 0) groups.push(cur);
    if (groups.length >= 2) return groups;
  }

  // 2. Merged paragraph / structured abstract splitting inside a single paragraph OCR region
  if (region.kind !== 'paragraph' || lines.length < 3) {
    return [lines];
  }

  const medPitch = computeMedianLinePitch(lines);
  if (!medPitch || medPitch <= 0) return [lines];

  const lefts = lines.map((l) => l.x1).sort((a, b) => a - b);
  const rights = lines.map((l) => l.x2).sort((a, b) => a - b);
  const bodyLeft = lefts[Math.floor(lefts.length * 0.25)];
  const bodyRight = rights[Math.floor(rights.length * 0.85)];
  const blockW = Math.max(0.05, bodyRight - bodyLeft);

  const groups: OverlayVisualLine[][] = [];
  let cur: OverlayVisualLine[] = [lines[0]];

  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1];
    const line = lines[i];
    const dy = line.centerY - prev.centerY;
    const prevClean = stripTrailingCitations(prev.text);
    const prevEndsSentence = /[.!?。！？:]$/.test(prevClean);
    const prevShortRight = bodyRight - prev.x2 > Math.max(0.028, blockW * 0.12);
    const nextIndented = line.x1 - bodyLeft >= Math.max(0.008, medH * 0.65);
    const nextStructuredLead = STRUCTURED_ABSTRACT_LEAD_RE.test(line.text.trim());
    const clearVerticalGap = dy > medPitch * 1.48 && dy > medH * 1.75;

    const shouldSplit =
      (clearVerticalGap && (prevEndsSentence || nextStructuredLead || prevShortRight)) ||
      (prevEndsSentence && nextStructuredLead) ||
      (prevEndsSentence && prevShortRight && nextIndented);

    if (shouldSplit && cur.length > 0) {
      groups.push(cur);
      cur = [line];
    } else {
      cur.push(line);
    }
  }
  if (cur.length > 0) groups.push(cur);
  return groups;
}

function estimateSourceLineHeightRatio(
  lines: OverlayVisualLine[],
  sourceFontSize: number
): number | undefined {
  if (lines.length < 2 || sourceFontSize <= 0.003) return undefined;
  const pitch = computeMedianLinePitch(lines);
  if (!pitch) return undefined;
  const ratio = pitch / sourceFontSize;
  if (!Number.isFinite(ratio) || ratio < 1.02 || ratio > 2.4) return undefined;
  return Number(Math.max(1.12, Math.min(1.62, ratio)).toFixed(3));
}

function detectHorizontalAlignment(params: {
  kind: OverlayBlockKind;
  lines: OverlayVisualLine[];
  bbox: MarkRect;
  colBounds: OverlayColumnInterval;
}): 'start' | 'center' | 'end' | 'justify' {
  const { kind, lines, bbox, colBounds } = params;
  if (lines.length === 0) return 'start';

  const colW = Math.max(0.1, colBounds.x2 - colBounds.x1);
  const colMid = (colBounds.x1 + colBounds.x2) / 2;
  const boxMid = bbox.x + bbox.w / 2;

  // Preserve centered headings (and short centered captions)
  if (kind === 'heading' && lines.length <= 2) {
    if (bbox.w < colW * 0.72 && Math.abs(boxMid - colMid) <= 0.025) {
      return 'center';
    }
    return 'start';
  }

  // Detect full-justified multi-line academic paragraphs/captions:
  // If >= 65% of non-final lines align flush to the block's right edge, use justify!
  if ((kind === 'paragraph' || kind === 'caption') && lines.length >= 3 && bbox.w >= 0.2) {
    const nonFinal = lines.slice(0, -1);
    const maxRight = Math.max(...nonFinal.map((l) => l.x2));
    const flushTol = Math.max(0.012, bbox.w * 0.045);
    const flushCount = nonFinal.filter((l) => maxRight - l.x2 <= flushTol).length;
    if (flushCount / nonFinal.length >= 0.65) {
      return 'justify';
    }
  }

  return 'start';
}

function clampBboxToRegion(inner: MarkRect, regionBox: MarkRect): MarkRect {
  const padX = 0.004;
  const padY = 0.004;
  const minX = Math.max(0, regionBox.x - padX);
  const minY = Math.max(0, regionBox.y - padY);
  const maxX = Math.min(1, regionBox.x + regionBox.w + padX);
  const maxY = Math.min(1, regionBox.y + regionBox.h + padY);
  const x1 = Math.max(minX, Math.min(maxX - 0.004, inner.x));
  const y1 = Math.max(minY, Math.min(maxY - 0.004, inner.y));
  const x2 = Math.max(x1 + 0.004, Math.min(maxX, inner.x + inner.w));
  const y2 = Math.max(y1 + 0.004, Math.min(maxY, inner.y + inner.h));
  return {
    x: x1,
    y: y1,
    w: x2 - x1,
    h: y2 - y1,
  };
}

/**
 * Fallback column detection directly from PaddleOCR text regions when PDF text spans
 * have ultra-narrow journal gutters (e.g. JAMA Pediatrics 0.8% gutter where histogram
 * valley detection on spans alone can miss the split).
 */
function detectColumnsFromPaddleRegions(
  regions: PaperRegion[]
): OverlayColumnInterval[] {
  const narrowBodies = regions.filter(
    (r) =>
      (r.kind === 'paragraph' || r.kind === 'heading') &&
      r.bbox.w >= 0.16 &&
      r.bbox.w <= 0.46 &&
      r.bbox.y >= 0.05 &&
      r.bbox.y + r.bbox.h <= 0.95
  );
  if (narrowBodies.length < 3) return [{ x1: 0, x2: 1 }];

  // Test candidate cut around page center [0.42..0.58]
  let bestCut = -1;
  let bestScore = -1;
  for (let cut = 0.42; cut <= 0.58; cut += 0.005) {
    let leftCount = 0;
    let rightCount = 0;
    let crossCount = 0;
    let maxLeftRight = 0;
    let minRightLeft = 1;
    for (const r of narrowBodies) {
      if (r.bbox.x + r.bbox.w <= cut + 0.006) {
        leftCount++;
        maxLeftRight = Math.max(maxLeftRight, r.bbox.x + r.bbox.w);
      } else if (r.bbox.x >= cut - 0.006) {
        rightCount++;
        minRightLeft = Math.min(minRightLeft, r.bbox.x);
      } else {
        crossCount++;
      }
    }
    if (leftCount >= 1 && rightCount >= 1 && crossCount === 0 && minRightLeft >= maxLeftRight - 0.006) {
      const midCut = (maxLeftRight + minRightLeft) / 2;
      const balance = Math.min(leftCount, rightCount);
      const score = balance * 10 - Math.abs(midCut - 0.5);
      if (score > bestScore) {
        bestScore = score;
        bestCut = midCut;
      }
    }
  }
  if (bestCut > 0) {
    return [
      { x1: 0, x2: Number(bestCut.toFixed(4)) },
      { x1: Number(bestCut.toFixed(4)), x2: 1 },
    ];
  }
  return [{ x1: 0, x2: 1 }];
}

/**
 * Extract translatable overlay slices for a single PDF page strictly from
 * PaddleOCR `layout.json` regions fused with PDF.js text spans (for crisp bbox, true fontSize & style).
 *
 * CRITICAL REGION-FIRST INVARIANT:
 * Each PDF text span is assigned to at most ONE PaddleOCR region whose bbox encloses it,
 * and visual lines are clustered INDEPENDENTLY inside each region. This makes cross-column
 * line fusion mathematically impossible even in ultra-narrow-gutter journals (e.g. 0.8% gutter).
 */
export function extractPageOverlaySlices(params: {
  pageNum: number;
  spans: RawPageTextSpan[];
  paddleRegions?: PaperRegion[];
  inReferencesSection?: boolean;
  preserveCitations?: boolean;
}): PageOverlayExtractionResult {
  const {
    pageNum,
    spans: rawSpans,
    paddleRegions = [],
    inReferencesSection = false,
    preserveCitations = false,
  } = params;

  const spans = rawSpans.filter(
    (s) => !s.isRotated && s.text && s.text.trim().length > 0 && s.w > 0 && s.h > 0
  );
  const medH = estimateMedianHeight(spans);
  let columns = detectOverlayColumnsFromSpans(spans);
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

  // If span histogram missed narrow two-column gutters, recover exact columns from PaddleOCR boxes
  if (columns.length <= 1) {
    const paddleCols = detectColumnsFromPaddleRegions(paddleTextRegions);
    if (paddleCols.length > 1) {
      columns = paddleCols;
    }
  }

  const paddleVisualRegions = paddleRegions.filter(
    (r) => r.kind === 'figure' || r.kind === 'table' || r.kind === 'formula'
  );

  // Region-first exclusive span assignment: assign each PDF span directly to the single best
  // enclosing PaddleOCR text region BEFORE clustering lines, so adjacent columns NEVER fuse.
  const spansByRegionId = new Map<string, RawPageTextSpan[]>();

  for (const sp of spans) {
    const cx = sp.x + sp.w / 2;
    const cy = sp.y + sp.h / 2;

    // Skip spans inside visual figure/table/formula boxes unless they belong to a caption region
    const insideVisual = paddleVisualRegions.some(
      (vr) =>
        cx >= vr.bbox.x &&
        cx <= vr.bbox.x + vr.bbox.w &&
        cy >= vr.bbox.y &&
        cy <= vr.bbox.y + vr.bbox.h
    );

    let bestRegion: PaperRegion | null = null;
    let bestScore = -Infinity;

    for (const r of paddleTextRegions) {
      if (insideVisual && r.kind !== 'caption') continue;

      // Reject spans that are dramatically wider than this region (cannot belong to this narrow box)
      if (sp.w > r.bbox.w + 0.05) continue;

      const padX = 0.004;
      const padY = 0.004;
      const rx1 = r.bbox.x - padX;
      const ry1 = r.bbox.y - padY;
      const rx2 = r.bbox.x + r.bbox.w + padX;
      const ry2 = r.bbox.y + r.bbox.h + padY;

      if (cx < rx1 || cx > rx2 || cy < ry1 || cy > ry2) continue;

      const ix = Math.min(sp.x + sp.w, rx2) - Math.max(sp.x, rx1);
      const iy = Math.min(sp.y + sp.h, ry2) - Math.max(sp.y, ry1);
      if (ix <= 0 || iy <= 0) continue;

      const hRatio = ix / Math.max(0.002, sp.w);
      const vRatio = iy / Math.max(0.002, sp.h);
      if (hRatio < 0.45 || vRatio < 0.4) continue;

      // Prefer exact interior containment + tighter (smaller-area) enclosing region
      const strictInside =
        cx >= r.bbox.x &&
        cx <= r.bbox.x + r.bbox.w &&
        cy >= r.bbox.y &&
        cy <= r.bbox.y + r.bbox.h
          ? 2.0
          : 0;
      const areaPenalty = r.bbox.w * r.bbox.h * 0.5;
      const score = strictInside + hRatio * vRatio - areaPenalty;
      if (score > bestScore) {
        bestScore = score;
        bestRegion = r;
      }
    }

    if (bestRegion) {
      const arr = spansByRegionId.get(bestRegion.id) || [];
      arr.push(sp);
      spansByRegionId.set(bestRegion.id, arr);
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

    const rSpans = spansByRegionId.get(r.id) || [];
    const rLines =
      rSpans.length > 0
        ? clusterOverlayLines(rSpans, medH, preserveCitations)
            .filter((l) => !isRunningHeaderOrFooterLine(l, medH))
            .sort((a, b) => a.centerY - b.centerY)
        : [];

    const lineGroups =
      rLines.length > 0 ? splitRegionLinesIntoSubBlocks(r, rLines, medH) : [[]];

    for (let gIdx = 0; gIdx < lineGroups.length; gIdx++) {
      const subLines = lineGroups[gIdx];
      let sourceText = '';
      let bbox: MarkRect = { ...r.bbox };
      let avgLineHeight = medH;
      let sourceFontSize = medH / 1.06;
      let sourceLineHeight: number | undefined;
      let isBold = r.kind === 'heading';
      let isItalic = false;
      let firstLineIndent: number | undefined;
      let textAlign: 'start' | 'center' | 'end' | 'justify' = 'start';

      const colBounds = spansCols
        ? { x1: 0.03, x2: 0.97 }
        : columns[rCol] || { x1: 0.03, x2: 0.97 };

      if (subLines.length > 0) {
        sourceText = joinBlockLinesText(subLines);
        // Clamp line-union bbox tightly to PaddleOCR's region bbox so boxes NEVER bleed across gutters
        bbox = clampBboxToRegion(unionLinesBbox(subLines), r.bbox);
        avgLineHeight =
          subLines.reduce((acc, l) => acc + l.avgH, 0) / subLines.length;
        // Character-weighted mean of true PDF glyph font size (Agentero sourceStyle)
        let fsW = 0;
        let fsAcc = 0;
        for (const l of subLines) {
          const w = Math.max(1, l.text.length);
          fsAcc += l.sourceFontSize * w;
          fsW += w;
        }
        sourceFontSize = fsW > 0 ? fsAcc / fsW : avgLineHeight / 1.06;
        sourceLineHeight = estimateSourceLineHeightRatio(subLines, sourceFontSize);

        const boldCount = subLines.filter((l) => l.isBold).length;
        const italicCount = subLines.filter((l) => l.isItalic).length;
        isBold = r.kind === 'heading' || boldCount / subLines.length >= 0.7;
        isItalic = r.kind !== 'heading' && italicCount / subLines.length >= 0.75;

        // Agentero faithful first-line indent detection: compare line 1 x1 against body lines 2+
        if (r.kind === 'paragraph' && subLines.length >= 2) {
          const restLefts = subLines
            .slice(1)
            .map((l) => l.x1)
            .sort((a, b) => a - b);
          const bodyLeft = restLefts[Math.floor(restLefts.length * 0.25)];
          const indentDiff = subLines[0].x1 - bodyLeft;
          // Genuine academic paragraph first-line indent (approx 0.5em - 3.8em)
          if (
            indentDiff >= sourceFontSize * 0.5 &&
            indentDiff <= Math.min(0.06, sourceFontSize * 3.8)
          ) {
            firstLineIndent = Number(indentDiff.toFixed(4));
          }
        }
      }
      if (!sourceText && gIdx === 0) {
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

      const normRawLabel = (r.rawLabel || '').toLowerCase().trim();
      const kind: OverlayBlockKind =
        r.kind === 'heading'
          ? 'heading'
          : r.kind === 'caption' || normRawLabel === 'vision_footnote'
            ? 'caption'
            : 'paragraph';

      if (subLines.length > 0) {
        textAlign = detectHorizontalAlignment({
          kind,
          lines: subLines,
          bbox,
          colBounds,
        });
      }

      if (!preserveCitations && (kind === 'paragraph' || kind === 'caption')) {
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
        isItalic: isItalic || undefined,
        bbox,
        avgLineHeight,
        sourceFontSize,
        sourceLineHeight,
        firstLineIndent,
        textAlign: textAlign !== 'start' ? textAlign : undefined,
        columnX1: Number(colBounds.x1.toFixed(4)),
        columnX2: Number(colBounds.x2.toFixed(4)),
        sourceText,
        sourceHash: hashOverlaySourceText(sourceText),
        regionId: r.id,
      };
      draftEntries.push({
        region: r,
        slice,
        lines: subLines,
        colIdx: rCol,
        spansCols,
      });
    }
  }

  // Intra-column paragraph boundary repair:
  // If PaddleOCR (or sub-block splitting) left trailing continuation line(s) of paragraph N
  // either standalone or at the top of paragraph N+1, move those orphaned lines cleanly back onto paragraph N.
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
    if (prev.lines.length === 0 || cur.lines.length === 0) continue;

    const verticalGap = cur.slice.bbox.y - (prev.slice.bbox.y + prev.slice.bbox.h);
    if (verticalGap < -0.01 || verticalGap > medH * 2.8) continue;

    if (!looksLikeOverlayContinuation(prev.slice.sourceText, cur.slice.sourceText)) {
      continue;
    }

    // Case 1: `cur` itself is a short (1-2 line) orphaned continuation tail with no indent -> absorb whole slice into `prev`
    if (
      cur.lines.length <= 2 &&
      !cur.slice.firstLineIndent &&
      /[.!?。！？]["'”’\)\]]*$/.test(stripTrailingCitations(cur.slice.sourceText))
    ) {
      prev.lines.push(...cur.lines);
      const prevJoined = joinBlockLinesText(prev.lines);
      prev.slice.sourceText = preserveCitations
        ? prevJoined
        : stripInlineNumericCitations(prevJoined);
      prev.slice.bbox = unionLinesBbox(prev.lines);
      prev.slice.sourceLineHeight = estimateSourceLineHeightRatio(
        prev.lines,
        prev.slice.sourceFontSize
      );
      prev.slice.sourceHash = hashOverlaySourceText(prev.slice.sourceText);
      draftEntries.splice(i + 1, 1);
      i--;
      continue;
    }

    if (cur.lines.length < 2) continue;

    // Case 2: Find if the orphaned continuation ends within the first 1-3 lines of `cur`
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

      const prevJoined = joinBlockLinesText(prev.lines);
      prev.slice.sourceText = preserveCitations
        ? prevJoined
        : stripInlineNumericCitations(prevJoined);
      prev.slice.bbox = unionLinesBbox(prev.lines);
      prev.slice.sourceLineHeight = estimateSourceLineHeightRatio(
        prev.lines,
        prev.slice.sourceFontSize
      );
      prev.slice.sourceHash = hashOverlaySourceText(prev.slice.sourceText);

      const curJoined = joinBlockLinesText(cur.lines);
      cur.slice.sourceText = preserveCitations
        ? curJoined
        : stripInlineNumericCitations(curJoined);
      cur.slice.bbox = unionLinesBbox(cur.lines);
      cur.slice.sourceLineHeight = estimateSourceLineHeightRatio(
        cur.lines,
        cur.slice.sourceFontSize
      );
      cur.slice.sourceHash = hashOverlaySourceText(cur.slice.sourceText);
    }
  }

  // Re-normalize sequential slice IDs and order indices after any merged orphans
  for (let i = 0; i < draftEntries.length; i++) {
    draftEntries[i].slice.id = `p${pageNum}-ov-${i + 1}`;
    draftEntries[i].slice.order = i;
  }

  // Agentero Layout Fidelity: NEVER snap or mutate paragraph bboxes onto synthetic column rails!
  // Each block preserves its authentic source PDF bbox, margins, and first-line indent verbatim.

  const slices: ExtractedOverlaySlice[] = [];
  const firstSliceByRegionId = new Map<string, ExtractedOverlaySlice>();
  const lastSliceByRegionId = new Map<string, ExtractedOverlaySlice>();
  for (const e of draftEntries) {
    slices.push(e.slice);
    if (!firstSliceByRegionId.has(e.region.id)) {
      firstSliceByRegionId.set(e.region.id, e.slice);
    }
    lastSliceByRegionId.set(e.region.id, e.slice);
  }

  for (const r of paddleTextRegions) {
    const curSlice = lastSliceByRegionId.get(r.id);
    if (!curSlice) continue;
    if (r.continuedTo) {
      const nextSlice = firstSliceByRegionId.get(r.continuedTo);
      if (nextSlice && nextSlice.id !== curSlice.id) {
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
      isItalic: chain[0].isItalic,
      text: fullText,
      sourceHash: hashOverlaySourceText(fullText),
      slices: chain,
    });
  }

  return units;
}

interface OverlayTypographyFit {
  fontSizePx: number;
  lineHeight: number;
  minFontSizePx: number;
}

const OVERLAY_FONT_STACKS: Record<OverlayFontFamily, string> = {
  serif:
    "ui-serif, 'Times New Roman', Times, 'Source Han Serif SC', 'Noto Serif CJK SC', 'Songti SC', 'STSong', 'SimSun', Georgia, serif",
  sans: "'PingFang SC', 'Hiragino Sans GB', 'Noto Sans CJK SC', 'Microsoft YaHei', system-ui, -apple-system, sans-serif",
  kaiti: "'Kaiti SC', 'STKaiti', 'KaiTi', 'LXGW WenKai Lite', 'LXGW WenKai', serif",
  fangsong: "'STFangsong', 'FangSong', 'Songti SC', 'SimSun', serif",
  lxgw: "'LXGW WenKai Lite', 'LXGW WenKai', 'Kaiti SC', 'STKaiti', 'KaiTi', serif",
  'source-serif':
    "'Source Han Serif SC', 'Noto Serif CJK SC', 'Songti SC', 'STSong', 'SimSun', Georgia, serif",
  'source-sans':
    "'Source Han Sans SC', 'Noto Sans CJK SC', 'PingFang SC', 'Microsoft YaHei', sans-serif",
};

export function resolveOverlayFontStack(family?: OverlayFontFamily): string {
  return (family && OVERLAY_FONT_STACKS[family]) || OVERLAY_FONT_STACKS.serif;
}

/**
 * Compute ONE unified document/page median true PDF glyph font size across body paragraphs
 * (Agentero-aligned: grounded in actual PDF fontSize rather than padded line-box height).
 */
export function computeUniformBodyLineHeight(
  blocks: Array<{
    kind: OverlayBlockKind;
    avgLineHeight?: number;
    sourceFontSize?: number;
    sourceText?: string;
    translation?: string;
  }>
): number {
  const entries: Array<{ h: number; w: number }> = [];
  let totalW = 0;
  for (const b of blocks) {
    if (b.kind !== 'paragraph') continue;
    const rawFs =
      typeof b.sourceFontSize === 'number' &&
      Number.isFinite(b.sourceFontSize) &&
      b.sourceFontSize > 0.004 &&
      b.sourceFontSize < 0.036
        ? b.sourceFontSize
        : typeof b.avgLineHeight === 'number' &&
            Number.isFinite(b.avgLineHeight) &&
            b.avgLineHeight > 0.004 &&
            b.avgLineHeight < 0.04
          ? b.avgLineHeight / 1.08
          : 0;
    if (rawFs <= 0) continue;
    const w = Math.max(10, (b.sourceText || b.translation || '').length);
    entries.push({ h: rawFs, w });
    totalW += w;
  }
  if (entries.length === 0) return 0.0118;
  entries.sort((a, b) => a.h - b.h);
  const half = totalW / 2;
  let acc = 0;
  for (const e of entries) {
    acc += e.w;
    if (acc >= half) return Math.max(0.008, Math.min(0.02, e.h));
  }
  return Math.max(0.008, Math.min(0.02, entries[Math.floor(entries.length / 2)].h));
}

/**
 * Agentero-aligned initial typography estimation:
 * - Starts directly from the paper's true PDF glyph fontSize (or unified document body fontSize)
 * - Uses crisp academic leading 1.25 (stepping down 1.25 -> 1.20 -> 1.15 -> 1.10 on overflow)
 * - Leaves exact box-fitting & page-level commonScale harmonization to the DOM binary-search fitter.
 */
export function estimateInitialOverlayTypography(params: {
  bbox: MarkRect;
  avgLineHeight?: number;
  sourceFontSize?: number;
  sourceLineHeight?: number;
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
    sourceFontSize,
    sourceLineHeight,
    unifiedBodyLineHeight,
    fontScale = 1.0,
    kind,
    headingLevel,
    pageHeightPx,
  } = params;

  const clampedScale = Math.max(0.75, Math.min(1.3, fontScale));
  const blockOwnFs =
    typeof sourceFontSize === 'number' && sourceFontSize > 0
      ? sourceFontSize
      : avgLineHeight && avgLineHeight > 0
        ? avgLineHeight / 1.08
        : 0.0118;

  const refBodyNormFs =
    unifiedBodyLineHeight && unifiedBodyLineHeight > 0
      ? unifiedBodyLineHeight
      : blockOwnFs;

  // Body paragraphs stay harmonized around the document's true PDF body fontSize
  const bodyFontPx = Math.max(
    8.5,
    Math.min(22, refBodyNormFs * pageHeightPx * clampedScale)
  );

  let targetFontPx = bodyFontPx;
  let initialLineHeight =
    typeof sourceLineHeight === 'number' &&
    Number.isFinite(sourceLineHeight) &&
    sourceLineHeight >= 1.12 &&
    sourceLineHeight <= 1.62
      ? Number(Math.max(1.2, Math.min(1.52, sourceLineHeight)).toFixed(2))
      : 1.25;

  if (kind === 'heading') {
    const ownHeadingPx = blockOwnFs * pageHeightPx * clampedScale;
    const mult = headingLevel === 1 ? 1.18 : headingLevel === 2 ? 1.08 : 1.02;
    targetFontPx = Math.max(bodyFontPx * mult, Math.min(28, ownHeadingPx));
    initialLineHeight = 1.2;
  } else if (kind === 'caption') {
    const ownCaptionPx = blockOwnFs * pageHeightPx * clampedScale;
    targetFontPx = Math.max(8, Math.min(bodyFontPx * 0.94, ownCaptionPx * 1.02));
    initialLineHeight =
      typeof sourceLineHeight === 'number' && Number.isFinite(sourceLineHeight)
        ? Number(Math.max(1.16, Math.min(1.36, sourceLineHeight)).toFixed(2))
        : 1.22;
  }

  const fontSizePx = Number(targetFontPx.toFixed(2));
  // Binary-search DOM fit can shrink dense CJK blocks cleanly down to 68% of source size so zero text ever clips
  const minFontSizePx = Number(Math.max(7.2, fontSizePx * 0.68).toFixed(2));

  return {
    fontSizePx,
    lineHeight: initialLineHeight,
    minFontSizePx,
  };
}
