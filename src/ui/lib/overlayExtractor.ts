import * as pdfjsLib from 'pdfjs-dist';
import type { MarkRect, PaperLayout, PaperRegion } from '../../shared/types';
import {
  buildLogicalOverlayUnits,
  clusterOverlayLines,
  extractPageOverlaySlices,
  isPostReferencesHeading,
  isReferencesSectionHeading,
  type ExtractedOverlaySlice,
  type LogicalOverlayTranslationUnit,
  type PageOverlayExtractionResult,
  type RawPageTextSpan,
} from '../../shared/overlay-layout';

interface CachedRawPageGeometry {
  spans: RawPageTextSpan[];
  visualBoxes: MarkRect[];
}

const rawPageCache = new WeakMap<
  pdfjsLib.PDFDocumentProxy,
  Map<number, Promise<CachedRawPageGeometry>>
>();

const pageRefTransitionCache = new WeakMap<
  pdfjsLib.PDFDocumentProxy,
  Map<number, Promise<'enter_refs' | 'exit_refs' | 'none'>>
>();

type Matrix2D = [number, number, number, number, number, number];

function multiplyMatrix(m1: Matrix2D, m2: Matrix2D): Matrix2D {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMatrix(m: Matrix2D, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

async function extractVisualBoxesFromOperatorList(
  page: pdfjsLib.PDFPageProxy,
  vp: pdfjsLib.PageViewport
): Promise<MarkRect[]> {
  const boxes: MarkRect[] = [];
  if (vp.width <= 0 || vp.height <= 0) return boxes;

  try {
    const opList = await page.getOperatorList();
    const OPS = pdfjsLib.OPS;
    const stack: Matrix2D[] = [];
    let ctm: Matrix2D = [1, 0, 0, 1, 0, 0];

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        stack.push([...ctm] as Matrix2D);
      } else if (fn === OPS.restore) {
        if (stack.length > 0) {
          ctm = stack.pop()!;
        }
      } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
        const nextM: Matrix2D = [
          Number(args[0]) || 0,
          Number(args[1]) || 0,
          Number(args[2]) || 0,
          Number(args[3]) || 0,
          Number(args[4]) || 0,
          Number(args[5]) || 0,
        ];
        ctm = multiplyMatrix(ctm, nextM);
      } else if (
        fn === OPS.paintImageXObject ||
        fn === OPS.paintInlineImageXObject ||
        fn === OPS.paintImageXObjectRepeat
      ) {
        // PDF Image XObjects occupy unit square [0,1]x[0,1] in current CTM space
        const corners: Array<[number, number]> = [
          [0, 0],
          [1, 0],
          [0, 1],
          [1, 1],
        ];
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;

        for (const [ux, uy] of corners) {
          const [px, py] = applyMatrix(ctm, ux, uy);
          const [vx, vy] = vp.convertToViewportPoint(px, py);
          if (vx < minX) minX = vx;
          if (vy < minY) minY = vy;
          if (vx > maxX) maxX = vx;
          if (vy > maxY) maxY = vy;
        }

        const x = clamp01(minX / vp.width);
        const y = clamp01(minY / vp.height);
        const w = clamp01(maxX / vp.width) - x;
        const h = clamp01(maxY / vp.height) - y;
        const area = w * h;

        // Keep genuine embedded figure bitmaps; ignore tiny logos/icons and full-page scans
        if (w >= 0.05 && h >= 0.035 && area >= 0.004 && area <= 0.82) {
          boxes.push({ x, y, w, h });
        }
      }
    }
  } catch {
    // Non-fatal fallback if operator stream is unconventional
  }

  return boxes;
}

function convertTextContentToSpans(
  tc: { items: unknown[] },
  vp: pdfjsLib.PageViewport
): RawPageTextSpan[] {
  const spans: RawPageTextSpan[] = [];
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

    spans.push({
      id: seq++,
      text: str,
      x,
      y,
      w,
      h,
      isRotated,
      fontName: typeof raw.fontName === 'string' ? raw.fontName : '',
    });
  }

  return spans;
}

export async function getRawPdfPageGeometry(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNum: number
): Promise<CachedRawPageGeometry> {
  let docMap = rawPageCache.get(pdfDoc);
  if (!docMap) {
    docMap = new Map();
    rawPageCache.set(pdfDoc, docMap);
  }
  const existing = docMap.get(pageNum);
  if (existing) return existing;

  const job = (async (): Promise<CachedRawPageGeometry> => {
    const page = await pdfDoc.getPage(pageNum);
    const vp = page.getViewport({ scale: 1 });
    if (vp.width <= 0 || vp.height <= 0) {
      return { spans: [], visualBoxes: [] };
    }

    const [tc, visualBoxes] = await Promise.all([
      page.getTextContent(),
      extractVisualBoxesFromOperatorList(page, vp),
    ]);

    return {
      spans: convertTextContentToSpans(tc as { items: unknown[] }, vp),
      visualBoxes,
    };
  })();

  docMap.set(pageNum, job);
  return job;
}

async function getPageRefTransition(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNum: number
): Promise<'enter_refs' | 'exit_refs' | 'none'> {
  let docMap = pageRefTransitionCache.get(pdfDoc);
  if (!docMap) {
    docMap = new Map();
    pageRefTransitionCache.set(pdfDoc, docMap);
  }
  const cached = docMap.get(pageNum);
  if (cached) return cached;

  const job = (async (): Promise<'enter_refs' | 'exit_refs' | 'none'> => {
    // Reuse full geometry cache if already computed
    const existingGeom = rawPageCache.get(pdfDoc)?.get(pageNum);
    let spans: RawPageTextSpan[];
    if (existingGeom) {
      spans = (await existingGeom).spans;
    } else {
      const page = await pdfDoc.getPage(pageNum);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      spans = convertTextContentToSpans(tc as { items: unknown[] }, vp);
    }

    const lines = clusterOverlayLines(spans.filter((s) => !s.isRotated));
    let state: 'enter_refs' | 'exit_refs' | 'none' = 'none';
    for (const l of lines) {
      if (isReferencesSectionHeading(l.text)) {
        state = 'enter_refs';
      } else if (state === 'enter_refs' && isPostReferencesHeading(l.text)) {
        state = 'exit_refs';
      } else if (isPostReferencesHeading(l.text) && state === 'none') {
        state = 'exit_refs';
      }
    }
    return state;
  })();

  docMap.set(pageNum, job);
  return job;
}

/**
 * Determine whether `targetPage` starts inside the `References` section even when
 * the user jumps straight to `targetPage` out of order (viewport-first P0 preemption).
 */
export async function resolveReferencesStateBeforePage(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  targetPage: number,
  layout: PaperLayout | null
): Promise<boolean> {
  if (targetPage <= 1) return false;

  if (layout && layout.regions.length > 0) {
    let inRefs = false;
    const priorRegions = layout.regions
      .filter(
        (r) =>
          r.page < targetPage &&
          (r.kind === 'heading' || r.kind === 'paragraph')
      )
      .sort((a, b) => a.page - b.page || a.order - b.order);
    for (const r of priorRegions) {
      const clean = (r.content || '').replace(/^#+\s*/, '').trim();
      if (isReferencesSectionHeading(clean)) inRefs = true;
      else if (inRefs && isPostReferencesHeading(clean)) inRefs = false;
    }
    return inRefs;
  }

  let inRefs = false;
  for (let p = 1; p < targetPage; p++) {
    const tr = await getPageRefTransition(pdfDoc, p);
    if (tr === 'enter_refs') inRefs = true;
    else if (tr === 'exit_refs') inRefs = false;
  }
  return inRefs;
}

export async function extractSinglePageOverlay(params: {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNum: number;
  layout: PaperLayout | null;
  inReferencesSection?: boolean;
}): Promise<PageOverlayExtractionResult> {
  const { pdfDoc, pageNum, layout, inReferencesSection } = params;
  const resolvedInRefs =
    typeof inReferencesSection === 'boolean'
      ? inReferencesSection
      : await resolveReferencesStateBeforePage(pdfDoc, pageNum, layout);

  const geom = await getRawPdfPageGeometry(pdfDoc, pageNum);
  const pageRegions: PaperRegion[] = layout
    ? layout.regions.filter((r) => r.page === pageNum)
    : [];

  return extractPageOverlaySlices({
    pageNum,
    spans: geom.spans,
    visualBoxes: geom.visualBoxes,
    paddleRegions: pageRegions,
    inReferencesSection: resolvedInRefs,
  });
}

export {
  buildLogicalOverlayUnits,
  type ExtractedOverlaySlice,
  type LogicalOverlayTranslationUnit,
  type PageOverlayExtractionResult,
};
