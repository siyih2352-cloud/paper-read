import fs from 'node:fs';
import {
  analyzeLocalPageLayout,
  type NormalizedTextSpan,
} from '../shared/layout-analysis.js';

export interface ExtractedPdfPage {
  pageNum: number;
  text: string;
}

export interface PdfPageDimension {
  width: number;
  height: number;
}

export interface ExtractedPdfResult {
  pageCount: number;
  pages: ExtractedPdfPage[];
  pageDimensions: PdfPageDimension[];
  metaTitle: string;
  metaAuthors: string[];
  detectedArxivId: string;
  detectedDoi: string;
}

interface PositionedItem {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface TextLine {
  y: number;
  xMin: number;
  xMax: number;
  avgH: number;
  text: string;
}

function buildLines(items: PositionedItem[]): TextLine[] {
  if (items.length === 0) return [];
  // Sort by y descending (PDF coordinates have y=0 at bottom), then x ascending
  const sorted = [...items].sort((a, b) => {
    if (Math.abs(a.y - b.y) > 3.5) return b.y - a.y;
    return a.x - b.x;
  });

  const lines: Array<{ y: number; items: PositionedItem[] }> = [];
  for (const item of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - item.y) <= Math.max(3.5, item.h * 0.45)) {
      last.items.push(item);
    } else {
      lines.push({ y: item.y, items: [item] });
    }
  }

  return lines
    .map((line) => {
      line.items.sort((a, b) => a.x - b.x);
      let text = '';
      let prevEnd = -Infinity;
      let xMin = Infinity;
      let xMax = -Infinity;
      let hSum = 0;
      let hWeight = 0;

      for (const it of line.items) {
        const s = it.str;
        if (!s) continue;
        if (it.x < xMin) xMin = it.x;
        if (it.x + it.w > xMax) xMax = it.x + it.w;
        const len = s.trim().length || 1;
        hSum += it.h * len;
        hWeight += len;

        if (prevEnd !== -Infinity) {
          const gap = it.x - prevEnd;
          const spaceThresh = Math.max(1.5, it.h * 0.18);
          if (gap > spaceThresh && !text.endsWith(' ') && !s.startsWith(' ')) {
            text += ' ';
          }
        }
        text += s;
        prevEnd = it.x + it.w;
      }

      return {
        y: line.y,
        xMin: xMin === Infinity ? 0 : xMin,
        xMax: xMax === -Infinity ? 0 : xMax,
        avgH: hWeight > 0 ? hSum / hWeight : 10,
        text: text.replace(/\s+/g, ' ').trim(),
      };
    })
    .filter((l) => l.text.length > 0);
}

function joinLinesWithParagraphs(lines: TextLine[]): string {
  if (lines.length === 0) return '';
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cur = lines[i];
    if (i === 0) {
      out.push(cur.text);
      continue;
    }
    const prev = lines[i - 1];
    const dy = prev.y - cur.y;
    const prevStr = out[out.length - 1];

    if (dy > 18) {
      out.push('\n\n' + cur.text);
    } else if (prevStr.endsWith('-') && /^[a-z]/.test(cur.text)) {
      out[out.length - 1] = prevStr.slice(0, -1) + cur.text;
    } else {
      out.push('\n' + cur.text);
    }
  }
  return out.join('').trim();
}

function orderMultiColumnAware(
  items: PositionedItem[],
  pageWidth: number,
  pageHeight: number
): string {
  if (items.length === 0) return '';
  if (pageWidth <= 0 || pageHeight <= 0) {
    return joinLinesWithParagraphs(buildLines(items));
  }

  // Convert PDF bottom-left coordinates into normalized top-left [0..1] spans
  const spans: NormalizedTextSpan[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const hNorm = Math.max(0.004, Math.min(0.2, it.h / pageHeight));
    const xNorm = Math.max(0, Math.min(1, it.x / pageWidth));
    const wNorm = Math.max(0.002, Math.min(1 - xNorm, it.w / pageWidth));
    // PDF y is baseline from bottom; convert to top-left box y
    const yNorm = Math.max(0, Math.min(1 - hNorm, 1 - (it.y + it.h * 0.85) / pageHeight));
    spans.push({
      id: i,
      text: it.str,
      x: xNorm,
      y: yNorm,
      w: wNorm,
      h: hNorm,
    });
  }

  const geom = analyzeLocalPageLayout(spans, 'extract');
  if (geom.blocks.length === 0) {
    return joinLinesWithParagraphs(buildLines(items));
  }

  return geom.blocks
    .map((b) => b.text)
    .filter(Boolean)
    .join('\n\n');
}

function isLikelyHeaderNoise(text: string): boolean {
  const t = text.trim();
  if (t.length < 8) return true;
  // Spaced-out all-caps section banners like "C L I N I C A L  R E S E A R C H"
  if (/^(?:[A-Z]\s+){4,}/.test(t)) return true;
  if (
    /^(?:arXiv:|https?:\/\/|doi:|10\.\d{4,9}\/|proceedings\b|published\b|accepted\b|preprint\b|original\s+article|research\s+article|review\s+article|clinical\s+research|brief\s+report|the\s+journal\s+of\b|journal\s+of\b|nature\s+|science\s+|vol\.\s*\d|volume\s+\d|downloaded\s+from|copyright|©)/i.test(
      t
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Extract the most likely paper title from Page 1 using font-size prominence,
 * skipping journal banners, running headers, and metadata lines.
 */
function extractTitleByFontSize(
  page1Items: PositionedItem[],
  pageHeight: number
): string {
  const lines = buildLines(page1Items);
  if (lines.length === 0) return '';

  // Focus on upper 78% of page 1
  const upper = lines.filter(
    (l) => l.y >= pageHeight * 0.22 && !isLikelyHeaderNoise(l.text)
  );
  if (upper.length === 0) return '';

  const maxH = Math.max(...upper.map((l) => l.avgH));
  // Keep lines close to the largest font size (>= 86% of maxH)
  const threshold = maxH * 0.86;
  const titleLines: TextLine[] = [];

  for (const line of upper) {
    if (line.avgH >= threshold) {
      if (titleLines.length > 0) {
        const prev = titleLines[titleLines.length - 1];
        // Stop if there is a huge vertical jump to a different section heading
        if (prev.y - line.y > maxH * 2.4) break;
      }
      titleLines.push(line);
      if (titleLines.length >= 4) break;
    } else if (titleLines.length > 0) {
      // Stop once font drops below title size after starting the title block
      break;
    }
  }

  const joined = titleLines
    .map((l) => l.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return joined.length >= 8 ? joined.slice(0, 240) : '';
}

export function detectArxivAndDoiFromText(text: string): {
  arxivId: string;
  doi: string;
} {
  const arxivMatch = text.match(
    /\barXiv:\s*(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})\b/i
  );
  // Match DOI carefully, stripping trailing punctuation/brackets
  const doiMatch = text.match(/\b(10\.\d{4,9}\/[^\s"'<>\]\)]+)/i);
  const doi = doiMatch ? doiMatch[1].replace(/[.,;:\)\]]+$/, '') : '';
  return {
    arxivId: arxivMatch ? arxivMatch[1].replace(/v\d+$/i, '') : '',
    doi,
  };
}

export function detectIdFromFilename(filename: string): {
  arxivId: string;
  doi: string;
} {
  const stem = filename.replace(/\.pdf$/i, '').trim();
  // e.g. 1706.03762 or 2305.10601v2
  const arxivMatch = stem.match(/(?:^|[^0-9])(\d{4}\.\d{4,5})(?:v\d+)?(?:$|[^0-9])/);
  if (arxivMatch) {
    return { arxivId: arxivMatch[1], doi: '' };
  }
  // e.g. 10_1172_JCI186889 or 10.1172_JCI186889 or 10-1038-s41586-024-00001-1
  const doiUnderscore = stem.match(/^(10)[._-](\d{4,9})[_\/](.+)$/);
  if (doiUnderscore) {
    const suffix = doiUnderscore[3].replace(/_/g, '/');
    return { arxivId: '', doi: `${doiUnderscore[1]}.${doiUnderscore[2]}/${suffix}` };
  }
  return { arxivId: '', doi: '' };
}

/**
 * Minimal standards-compliant 2D DOMMatrix / ImageData / Path2D polyfill for Node.js
 * so pdfjs-dist text extraction runs 100% pure-JS cross-platform without needing
 * OS-specific native @napi-rs/canvas binaries.
 */
function ensurePdfJsDomGlobals(): void {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.DOMMatrix === 'undefined') {
    class SimpleDOMMatrix {
      a = 1;
      b = 0;
      c = 0;
      d = 1;
      e = 0;
      f = 0;
      get m11() { return this.a; }
      set m11(v: number) { this.a = v; }
      get m12() { return this.b; }
      set m12(v: number) { this.b = v; }
      get m21() { return this.c; }
      set m21(v: number) { this.c = v; }
      get m22() { return this.d; }
      set m22(v: number) { this.d = v; }
      get m41() { return this.e; }
      set m41(v: number) { this.e = v; }
      get m42() { return this.f; }
      set m42(v: number) { this.f = v; }
      get is2D() { return true; }

      constructor(init?: number[] | SimpleDOMMatrix) {
        if (Array.isArray(init)) {
          if (init.length >= 6) {
            [this.a, this.b, this.c, this.d, this.e, this.f] = init;
          }
        } else if (init && typeof init === 'object') {
          this.a = init.a ?? 1;
          this.b = init.b ?? 0;
          this.c = init.c ?? 0;
          this.d = init.d ?? 1;
          this.e = init.e ?? 0;
          this.f = init.f ?? 0;
        }
      }

      multiplySelf(other: SimpleDOMMatrix): this {
        const a = this.a * other.a + this.c * other.b;
        const b = this.b * other.a + this.d * other.b;
        const c = this.a * other.c + this.c * other.d;
        const d = this.b * other.c + this.d * other.d;
        const e = this.a * other.e + this.c * other.f + this.e;
        const f = this.b * other.e + this.d * other.f + this.f;
        this.a = a; this.b = b; this.c = c; this.d = d; this.e = e; this.f = f;
        return this;
      }

      preMultiplySelf(other: SimpleDOMMatrix): this {
        const copy = new SimpleDOMMatrix(other).multiplySelf(this);
        this.a = copy.a; this.b = copy.b; this.c = copy.c;
        this.d = copy.d; this.e = copy.e; this.f = copy.f;
        return this;
      }

      invertSelf(): this {
        const det = this.a * this.d - this.b * this.c;
        if (!det) {
          this.a = NaN; this.b = NaN; this.c = NaN; this.d = NaN; this.e = NaN; this.f = NaN;
          return this;
        }
        const a = this.d / det;
        const b = -this.b / det;
        const c = -this.c / det;
        const d = this.a / det;
        const e = (this.c * this.f - this.d * this.e) / det;
        const f = (this.b * this.e - this.a * this.f) / det;
        this.a = a; this.b = b; this.c = c; this.d = d; this.e = e; this.f = f;
        return this;
      }

      translate(tx = 0, ty = 0): SimpleDOMMatrix {
        return new SimpleDOMMatrix(this).multiplySelf(new SimpleDOMMatrix([1, 0, 0, 1, tx, ty]));
      }

      scale(sx = 1, sy = sx): SimpleDOMMatrix {
        return new SimpleDOMMatrix(this).multiplySelf(new SimpleDOMMatrix([sx, 0, 0, sy, 0, 0]));
      }

      transformPoint(pt?: { x?: number; y?: number }) {
        const x = pt?.x ?? 0;
        const y = pt?.y ?? 0;
        return {
          x: this.a * x + this.c * y + this.e,
          y: this.b * x + this.d * y + this.f,
          z: 0,
          w: 1,
        };
      }
    }
    g.DOMMatrix = SimpleDOMMatrix;
  }
  if (typeof g.ImageData === 'undefined') {
    g.ImageData = class SimpleImageData {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(widthOrData: number | Uint8ClampedArray, height: number, optHeight?: number) {
        if (typeof widthOrData === 'number') {
          this.width = widthOrData;
          this.height = height;
          this.data = new Uint8ClampedArray(widthOrData * height * 4);
        } else {
          this.data = widthOrData;
          this.width = height;
          this.height = optHeight ?? Math.floor(widthOrData.length / (4 * height));
        }
      }
    };
  }
  if (typeof g.Path2D === 'undefined') {
    g.Path2D = class SimplePath2D {
      addPath() {}
      moveTo() {}
      lineTo() {}
      bezierCurveTo() {}
      quadraticCurveTo() {}
      rect() {}
      closePath() {}
    };
  }
}

let pdfjsModulePromise: Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs')> | null =
  null;

async function getPdfJs() {
  if (!pdfjsModulePromise) {
    ensurePdfJsDomGlobals();
    pdfjsModulePromise = import('pdfjs-dist/legacy/build/pdf.mjs');
  }
  return pdfjsModulePromise;
}

export async function getPdfPageDimensions(
  pdfPath: string
): Promise<PdfPageDimension[]> {
  if (!pdfPath || !fs.existsSync(pdfPath)) return [];
  const buf = fs.readFileSync(pdfPath);
  if (buf.byteLength < 64) return [];
  const pdfjs = await getPdfJs();
  const data = new Uint8Array(buf.byteLength);
  data.set(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
  const doc = await pdfjs.getDocument({
    data,
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  }).promise;
  try {
    const dims: PdfPageDimension[] = [];
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      const vp = page.getViewport({ scale: 1 });
      dims.push({ width: vp.width, height: vp.height });
      page.cleanup();
    }
    return dims;
  } finally {
    await doc.destroy();
  }
}

export async function extractPdfFromPath(pdfPath: string): Promise<ExtractedPdfResult> {
  const buf = fs.readFileSync(pdfPath);
  return extractPdfFromBuffer(buf);
}

export async function extractPdfFromBuffer(
  buf: Buffer | Uint8Array
): Promise<ExtractedPdfResult> {
  if (!buf || buf.byteLength < 64) {
    throw new Error('PDF file is empty or truncated.');
  }
  const pdfjs = await getPdfJs();
  // IMPORTANT: Always copy into a standalone Uint8Array!
  // pdfjs-dist v5 transfers/detaches the underlying ArrayBuffer during load;
  // sharing buf.buffer would zero out the caller's Buffer before it can be written to disk.
  const data = new Uint8Array(buf.byteLength);
  data.set(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));

  const loadingTask = pdfjs.getDocument({
    data,
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });

  const doc = await loadingTask.promise;
  try {
    const pageCount = doc.numPages;
    let pdfInfoTitle = '';
    let metaAuthors: string[] = [];

    try {
      const meta = await doc.getMetadata();
      const info = meta?.info as Record<string, unknown> | undefined;
      if (info && typeof info.Title === 'string') {
        const cleaned = info.Title.trim();
        // Ignore generic/junk PDF producer titles like "Untitled", "Microsoft Word - ...", or raw filenames
        if (
          cleaned.length >= 6 &&
          !/^(untitled|document|microsoft word|latex|doi:|10\.\d{4,9}|.*\.pdf$)/i.test(
            cleaned
          )
        ) {
          pdfInfoTitle = cleaned;
        }
      }
      if (info && typeof info.Author === 'string' && info.Author.trim()) {
        metaAuthors = info.Author.split(/[;,]|\band\b/i)
          .map((s) => s.trim())
          .filter(Boolean);
      }
    } catch {
      // Ignore metadata extraction errors
    }

    const pages: ExtractedPdfPage[] = [];
    const pageDimensions: PdfPageDimension[] = [];
    let page1FontTitle = '';

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await doc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1 });
      pageDimensions.push({ width: viewport.width, height: viewport.height });
      const content = await page.getTextContent();
      const positioned: PositionedItem[] = [];

      for (const raw of content.items) {
        if (!('str' in raw) || typeof raw.str !== 'string') continue;
        const s = raw.str;
        if (!s.trim()) continue;
        const tr = raw.transform as number[];
        const x = tr?.[4] ?? 0;
        const y = tr?.[5] ?? 0;
        const h =
          Math.hypot(tr?.[2] ?? 0, tr?.[3] ?? 0) ||
          Math.abs(tr?.[3] ?? raw.height ?? 10) ||
          10;
        const w =
          typeof raw.width === 'number' && raw.width > 0
            ? raw.width
            : s.length * h * 0.5;
        positioned.push({ str: s, x, y, w, h });
      }

      if (pageNum === 1) {
        page1FontTitle = extractTitleByFontSize(positioned, viewport.height);
      }

      const text = orderMultiColumnAware(positioned, viewport.width, viewport.height);
      pages.push({ pageNum, text });
      page.cleanup();
    }

    const frontText = [pages[0]?.text || '', pages[1]?.text || ''].join('\n');
    const { arxivId, doi } = detectArxivAndDoiFromText(frontText);

    // Prefer font-size-prominent title on page 1 over generic PDF Info Title, with fallback
    let metaTitle = page1FontTitle || pdfInfoTitle;
    if (!metaTitle && pages[0]?.text) {
      const firstLines = pages[0].text
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => !isLikelyHeaderNoise(l));
      if (firstLines[0]) {
        metaTitle = firstLines[0].slice(0, 180);
      }
    }

    return {
      pageCount,
      pages,
      pageDimensions,
      metaTitle,
      metaAuthors,
      detectedArxivId: arxivId,
      detectedDoi: doi,
    };
  } finally {
    await doc.destroy();
  }
}
