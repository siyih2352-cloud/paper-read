import type * as pdfjsLib from 'pdfjs-dist';
import type { MarkRect } from '../../shared/types';

const cropCache = new Map<string, string>();
const MAX_CACHE_ENTRIES = 80;

// Serialize heavy canvas renders gently (max 2 concurrent) to keep UI 60fps
let activeCount = 0;
const waitQueue: Array<() => void> = [];

function acquireSlot(): Promise<void> {
  if (activeCount < 2) {
    activeCount++;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    waitQueue.push(() => {
      activeCount++;
      resolve();
    });
  });
}

function releaseSlot() {
  activeCount = Math.max(0, activeCount - 1);
  const next = waitQueue.shift();
  if (next) next();
}

export function clearPdfCropCache() {
  cropCache.clear();
}

/**
 * Render an exact normalized bbox region of a PDF page into a crisp data URL
 * directly in-browser from the loaded pdfjsLib.PDFDocumentProxy (zero MCP calls!).
 */
export async function renderPdfRegionCrop(params: {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  cacheNamespace: string;
  pageNum: number;
  bbox: MarkRect;
  targetWidth?: number;
}): Promise<string> {
  const { pdfDoc, cacheNamespace, pageNum, bbox, targetWidth = 760 } = params;
  const key = `${cacheNamespace}:p${pageNum}:${bbox.x.toFixed(3)},${bbox.y.toFixed(
    3
  )},${bbox.w.toFixed(3)},${bbox.h.toFixed(3)}:${targetWidth}`;

  const cached = cropCache.get(key);
  if (cached) return cached;

  await acquireSlot();
  try {
    const cachedAgain = cropCache.get(key);
    if (cachedAgain) return cachedAgain;

    const clampedPage = Math.max(1, Math.min(pdfDoc.numPages, pageNum));
    const page = await pdfDoc.getPage(clampedPage);
    const baseVp = page.getViewport({ scale: 1 });

    const regionWidthPt = Math.max(40, bbox.w * baseVp.width);
    const renderScale = Math.max(1.2, Math.min(2.6, targetWidth / regionWidthPt));
    const vp = page.getViewport({ scale: renderScale });

    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = Math.ceil(vp.width);
    fullCanvas.height = Math.ceil(vp.height);
    const fullCtx = fullCanvas.getContext('2d');
    if (!fullCtx) throw new Error('Canvas 2D context unavailable');

    fullCtx.fillStyle = '#ffffff';
    fullCtx.fillRect(0, 0, fullCanvas.width, fullCanvas.height);

    await page.render({
      canvas: fullCanvas,
      canvasContext: fullCtx,
      viewport: vp,
    }).promise;

    const sx = Math.max(0, Math.floor(bbox.x * vp.width));
    const sy = Math.max(0, Math.floor(bbox.y * vp.height));
    const sw = Math.max(
      16,
      Math.min(fullCanvas.width - sx, Math.ceil(bbox.w * vp.width))
    );
    const sh = Math.max(
      16,
      Math.min(fullCanvas.height - sy, Math.ceil(bbox.h * vp.height))
    );

    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = sw;
    cropCanvas.height = sh;
    const cropCtx = cropCanvas.getContext('2d');
    if (!cropCtx) throw new Error('Crop canvas context unavailable');
    cropCtx.fillStyle = '#ffffff';
    cropCtx.fillRect(0, 0, sw, sh);
    cropCtx.drawImage(fullCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

    // Free full page canvas immediately
    fullCanvas.width = 0;
    fullCanvas.height = 0;

    const dataUrl = cropCanvas.toDataURL('image/jpeg', 0.92);
    cropCanvas.width = 0;
    cropCanvas.height = 0;

    if (cropCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = cropCache.keys().next().value;
      if (oldestKey) cropCache.delete(oldestKey);
    }
    cropCache.set(key, dataUrl);
    return dataUrl;
  } finally {
    releaseSlot();
  }
}
