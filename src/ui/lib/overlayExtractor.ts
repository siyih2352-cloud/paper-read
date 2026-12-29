import type * as pdfjsLib from 'pdfjs-dist';
import type { PaperLayout, PaperRegion } from '../../shared/types';
import {
  buildLogicalOverlayUnits,
  extractPageOverlaySlices,
  isBackmatterSectionHeading,
  isMajorBodySectionHeading,
  isPostReferencesHeading,
  type ExtractedOverlaySlice,
  type LogicalOverlayTranslationUnit,
  type PageOverlayExtractionResult,
  type RawPageTextSpan,
} from '../../shared/overlay-layout';

const rawPageSpansCache = new WeakMap<
  pdfjsLib.PDFDocumentProxy,
  Map<number, Promise<RawPageTextSpan[]>>
>();

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function convertTextContentToSpans(
  tc: { items: unknown[]; styles?: Record<string, { fontFamily?: string }> },
  vp: pdfjsLib.PageViewport
): RawPageTextSpan[] {
  const spans: RawPageTextSpan[] = [];
  const styles = tc.styles || {};
  let seq = 0;

  for (const rawItem of tc.items) {
    const raw = rawItem as Record<string, unknown>;
    if (typeof raw?.str !== 'string') continue;
    const str = raw.str;
    if (!str || !str.trim()) continue;
    const tr = raw.transform as number[];
    if (!Array.isArray(tr) || tr.length < 6) continue;

    const a = tr[0];
    const b = tr[1];
    const c = tr[2];
    const d = tr[3];
    const tx = tr[4];
    const ty = tr[5];

    const isRotated =
      Math.abs(b) > Math.abs(a) * 1.35 && Math.abs(c) > Math.abs(d) * 1.35;

    const fontH = Math.hypot(c, d) || Math.hypot(a, b) || Number(raw.height) || 10;
    if (fontH < 3.5 || fontH > 64) continue;

    const wPdf =
      typeof raw.width === 'number' && raw.width > 0
        ? raw.width
        : Math.max(fontH * 0.4, str.length * fontH * 0.48);

    const [vx1, vyBase] = vp.convertToViewportPoint(tx, ty);
    const [vx2, vyEnd] = vp.convertToViewportPoint(
      tx + (isRotated ? 0 : wPdf),
      ty + (isRotated ? wPdf : 0)
    );

    const vyTop = Math.min(vyBase, vyEnd) - fontH * 0.84;
    const hPx = Math.max(fontH * 1.06, Math.abs(vyEnd - vyBase));
    const wPx = Math.max(2, Math.abs(vx2 - vx1));

    const x = clamp01(Math.min(vx1, vx2) / vp.width);
    const y = clamp01(vyTop / vp.height);
    const w = Math.min(1 - x, wPx / vp.width);
    const h = Math.min(1 - y, hPx / vp.height);
    if (w <= 0 || h <= 0) continue;

    const fontName = typeof raw.fontName === 'string' ? raw.fontName : '';
    const fontFamily = fontName ? styles[fontName]?.fontFamily || '' : '';

    spans.push({
      id: seq++,
      text: str,
      x,
      y,
      w,
      h,
      fontSize: fontH / vp.height,
      isRotated,
      fontName,
      fontFamily,
    });
  }

  return spans;
}

export async function getRawPdfPageSpans(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNum: number
): Promise<RawPageTextSpan[]> {
  let docMap = rawPageSpansCache.get(pdfDoc);
  if (!docMap) {
    docMap = new Map();
    rawPageSpansCache.set(pdfDoc, docMap);
  }
  const existing = docMap.get(pageNum);
  if (existing) return existing;

  const job = (async (): Promise<RawPageTextSpan[]> => {
    const page = await pdfDoc.getPage(pageNum);
    const vp = page.getViewport({ scale: 1 });
    if (vp.width <= 0 || vp.height <= 0) return [];
    const tc = await page.getTextContent();
    return convertTextContentToSpans(
      tc as { items: unknown[]; styles?: Record<string, { fontFamily?: string }> },
      vp
    );
  })();

  docMap.set(pageNum, job);
  return job;
}

/**
 * Determine whether `targetPage` starts inside a skipped backmatter section
 * (References / Acknowledgments / Funding / Conflicts) strictly from PaddleOCR layout regions.
 */
export function resolveBackmatterStateBeforePage(
  targetPage: number,
  layout: PaperLayout | null
): boolean {
  if (targetPage <= 1 || !layout?.regions?.length) return false;

  let inBackmatter = false;
  const priorRegions = layout.regions
    .filter(
      (r) =>
        r.page < targetPage &&
        (r.kind === 'heading' || r.kind === 'paragraph')
    )
    .sort((a, b) => a.page - b.page || a.order - b.order);

  for (const r of priorRegions) {
    const clean = (r.content || '').replace(/^#+\s*/, '').trim();
    if (isBackmatterSectionHeading(clean)) {
      inBackmatter = true;
    } else if (
      inBackmatter &&
      (isPostReferencesHeading(clean) || isMajorBodySectionHeading(clean))
    ) {
      inBackmatter = false;
    }
  }
  return inBackmatter;
}

export async function extractSinglePageOverlay(params: {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNum: number;
  layout: PaperLayout | null;
  inReferencesSection?: boolean;
  preserveCitations?: boolean;
}): Promise<PageOverlayExtractionResult> {
  const { pdfDoc, pageNum, layout, inReferencesSection, preserveCitations = false } = params;
  if (!layout || layout.regions.length === 0) {
    return {
      page: pageNum,
      layoutSource: 'paddle',
      medianLineHeight: 0.013,
      columns: [{ x1: 0, x2: 1 }],
      slices: [],
      nextInReferencesSection: false,
    };
  }

  const resolvedInRefs =
    typeof inReferencesSection === 'boolean'
      ? inReferencesSection
      : resolveBackmatterStateBeforePage(pageNum, layout);

  const spans = await getRawPdfPageSpans(pdfDoc, pageNum);
  const pageRegions: PaperRegion[] = layout.regions.filter((r) => r.page === pageNum);

  return extractPageOverlaySlices({
    pageNum,
    spans,
    paddleRegions: pageRegions,
    inReferencesSection: resolvedInRefs,
    preserveCitations,
  });
}

export {
  buildLogicalOverlayUnits,
  type ExtractedOverlaySlice,
  type LogicalOverlayTranslationUnit,
  type PageOverlayExtractionResult,
};
