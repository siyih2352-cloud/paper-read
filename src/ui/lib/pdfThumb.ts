import { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import * as pdfjsWorker from 'pdfjs-dist/build/pdf.worker.mjs';
import type { PaperReadHostBridge } from './mcp';
import {
  buildPdfCacheKey,
  getCachedPdfBytes,
  putCachedPdfBytes,
} from './pdfCache';

if (!(globalThis as unknown as { pdfjsWorker?: unknown }).pdfjsWorker) {
  (globalThis as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = pdfjsWorker;
}

const MAX_MEMORY_THUMBS = 120;
const thumbCache = new Map<string, string>();
const failedCache = new Set<string>();
const diskChecked = new Set<string>();
const listeners = new Set<() => void>();

function setBoundedThumbCache(paperId: string, dataUrl: string) {
  if (thumbCache.has(paperId)) {
    thumbCache.delete(paperId);
  } else if (thumbCache.size >= MAX_MEMORY_THUMBS) {
    const oldest = thumbCache.keys().next().value;
    if (oldest) thumbCache.delete(oldest);
  }
  thumbCache.set(paperId, dataUrl);
}

export function clearMemoryThumbCache() {
  thumbCache.clear();
  failedCache.clear();
  diskChecked.clear();
  notifyListeners();
}

function notifyListeners() {
  for (const fn of listeners) fn();
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

const renderQueue: Array<{
  paperId: string;
  bridge: PaperReadHostBridge;
}> = [];
const queuedSet = new Set<string>();
let queueActive = false;

async function renderOneThumbnail(
  bridge: PaperReadHostBridge,
  paperId: string
): Promise<string | null> {
  let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;
  try {
    const info = await bridge.callTool<{
      totalBytes: number;
      chunkSize: number;
      totalChunks: number;
      pdfSha256?: string;
    }>('app_read_pdf_info', { paper_id: paperId });

    // Skip abnormally massive PDFs (> 45 MB) for automatic cover thumbs
    if (!info || info.totalBytes <= 0 || info.totalBytes > 45 * 1024 * 1024) {
      return null;
    }

    const cacheKey = buildPdfCacheKey({
      paperId,
      pdfSha256: info.pdfSha256,
      pdfSizeBytes: info.totalBytes,
    });
    let merged = getCachedPdfBytes(cacheKey);
    if (!merged) {
      const chunks: Uint8Array[] = new Array(info.totalChunks);
      const concurrency = 4;
      for (let start = 0; start < info.totalChunks; start += concurrency) {
        const batch: Promise<void>[] = [];
        for (
          let idx = start;
          idx < Math.min(start + concurrency, info.totalChunks);
          idx++
        ) {
          batch.push(
            bridge
              .callTool<{ dataBase64: string }>('app_read_pdf_chunk', {
                paper_id: paperId,
                chunk_index: idx,
                chunk_size: info.chunkSize,
              })
              .then((chunk) => {
                chunks[idx] = base64ToUint8Array(chunk.dataBase64);
              })
          );
        }
        await Promise.all(batch);
      }

      merged = new Uint8Array(info.totalBytes);
      let offset = 0;
      for (const c of chunks) {
        if (!c) continue;
        merged.set(c, offset);
        offset += c.byteLength;
      }
      putCachedPdfBytes(cacheKey, merged);
    }

    const task = pdfjsLib.getDocument({
      data: merged.slice(),
      useSystemFonts: true,
    });
    loadedDoc = await task.promise;
    const page = await loadedDoc.getPage(1);
    const baseVp = page.getViewport({ scale: 1 });
    const targetWidth = 340;
    const scale = Math.max(0.25, Math.min(1.6, targetWidth / Math.max(1, baseVp.width)));
    const vp = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.min(540, Math.round(vp.height)));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport: vp,
      canvas,
    }).promise;

    const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
    // Release canvas backing memory promptly
    canvas.width = 0;
    canvas.height = 0;

    if (dataUrl && dataUrl.length > 100) {
      setBoundedThumbCache(paperId, dataUrl);
      notifyListeners();
      bridge
        .callTool('app_save_paper_thumbnail', {
          paper_id: paperId,
          data_url: dataUrl,
        })
        .catch(() => {});
      return dataUrl;
    }
    return null;
  } catch {
    failedCache.add(paperId);
    return null;
  } finally {
    if (loadedDoc) {
      loadedDoc.destroy().catch(() => {});
    }
  }
}

async function pumpQueue() {
  if (queueActive) return;
  queueActive = true;
  try {
    while (renderQueue.length > 0) {
      const next = renderQueue.shift()!;
      queuedSet.delete(next.paperId);
      if (thumbCache.has(next.paperId) || failedCache.has(next.paperId)) continue;
      await renderOneThumbnail(next.bridge, next.paperId);
      // Yield briefly to keep UI scrolling/interactions silky-smooth
      await new Promise((r) => window.setTimeout(r, 40));
    }
  } finally {
    queueActive = false;
  }
}

function enqueueRender(bridge: PaperReadHostBridge, paperId: string) {
  if (
    thumbCache.has(paperId) ||
    failedCache.has(paperId) ||
    queuedSet.has(paperId)
  ) {
    return;
  }
  queuedSet.add(paperId);
  renderQueue.push({ bridge, paperId });
  void pumpQueue();
}

export function getPaperThumbnailSync(paperId: string): string | undefined {
  return thumbCache.get(paperId);
}

/**
 * Hydrates cached page-1 PDF cover thumbnails from disk in a single batch call,
 * then lazily renders any missing covers in a serialized background queue.
 */
export function usePaperThumbnails(
  bridge: PaperReadHostBridge,
  paperIds: string[],
  enabled: boolean
): Record<string, string> {
  const [, setTick] = useState(0);
  const key = paperIds.join('|');
  const idsRef = useRef<string[]>(paperIds);
  idsRef.current = paperIds;

  useEffect(() => {
    const onChange = () => setTick((t) => t + 1);
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, []);

  useEffect(() => {
    if (!enabled || idsRef.current.length === 0) return;
    let cancelled = false;

    const toCheck = idsRef.current.filter(
      (id) => !thumbCache.has(id) && !failedCache.has(id) && !diskChecked.has(id)
    );
    const alreadyCheckedMissing = idsRef.current.filter(
      (id) => !thumbCache.has(id) && !failedCache.has(id) && diskChecked.has(id)
    );

    const run = async () => {
      if (toCheck.length > 0) {
        // Fetch cached disk thumbnails in batches of 30
        for (let i = 0; i < toCheck.length; i += 30) {
          if (cancelled) return;
          const slice = toCheck.slice(i, i + 30);
          slice.forEach((id) => diskChecked.add(id));
          try {
            const res = await bridge.callTool<{ thumbnails?: Record<string, string> }>(
              'app_get_paper_thumbnails',
              { paper_ids: slice }
            );
            const map = res?.thumbnails || {};
            let added = 0;
            for (const [id, url] of Object.entries(map)) {
              if (url) {
                setBoundedThumbCache(id, url);
                added++;
              }
            }
            if (added > 0 && !cancelled) notifyListeners();
          } catch {
            // ignore and fall through to lazy render
          }
        }
      }

      if (cancelled) return;
      // Enqueue missing covers for serialized background rendering (cap initial batch to 24 visible items)
      const missing = [...toCheck, ...alreadyCheckedMissing]
        .filter((id) => !thumbCache.has(id) && !failedCache.has(id))
        .slice(0, 24);
      for (const id of missing) {
        enqueueRender(bridge, id);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [bridge, key, enabled]);

  const snapshot: Record<string, string> = {};
  for (const id of paperIds) {
    const url = thumbCache.get(id);
    if (url) snapshot[id] = url;
  }
  return snapshot;
}
