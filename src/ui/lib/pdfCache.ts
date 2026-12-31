/**
 * Bounded in-memory LRU cache for recently opened PDF binary buffers.
 * Eliminates repeated base64 chunk transfers over MCP when switching back to
 * recently viewed papers (0ms reopen). Always hands out an isolated copy so
 * pdfjs-dist v5 can safely transfer/detach its buffer without corrupting cache.
 */

const MAX_CACHED_PDFS = 4;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024; // 64 MiB cap

interface CachedPdfEntry {
  bytes: Uint8Array;
  size: number;
}

const pdfBufferMap = new Map<string, CachedPdfEntry>();
let totalCachedBytes = 0;

export function buildPdfCacheKey(params: {
  paperId: string;
  pdfSha256?: string;
  pdfSizeBytes?: number;
}): string {
  return `${params.paperId}::${params.pdfSha256 || ''}:${params.pdfSizeBytes || 0}`;
}

export function getCachedPdfBytes(key: string): Uint8Array | null {
  let hitKey = key;
  let hit = pdfBufferMap.get(key);
  if (!hit) {
    // Fallback match by paperId + byte size if one caller lacked pdfSha256
    const sepIdx = key.indexOf('::');
    const lastColon = key.lastIndexOf(':');
    if (sepIdx > 0 && lastColon > sepIdx) {
      const paperPrefix = key.slice(0, sepIdx + 2);
      const sizeSuffix = key.slice(lastColon);
      for (const [k, v] of pdfBufferMap.entries()) {
        if (k.startsWith(paperPrefix) && k.endsWith(sizeSuffix)) {
          hitKey = k;
          hit = v;
          break;
        }
      }
    }
  }
  if (!hit) return null;
  // Refresh LRU recency
  pdfBufferMap.delete(hitKey);
  pdfBufferMap.set(hitKey, hit);
  // Isolated copy so pdfjs-dist v5 never detaches cached buffer
  return hit.bytes.slice();
}

export function putCachedPdfBytes(key: string, bytes: Uint8Array): void {
  const size = bytes.byteLength;
  if (size === 0 || size > MAX_TOTAL_BYTES) return;

  const existing = pdfBufferMap.get(key);
  if (existing) {
    totalCachedBytes -= existing.size;
    pdfBufferMap.delete(key);
  }

  // Evict oldest entries until within count & byte budgets
  while (
    pdfBufferMap.size >= MAX_CACHED_PDFS ||
    totalCachedBytes + size > MAX_TOTAL_BYTES
  ) {
    const oldestKey = pdfBufferMap.keys().next().value;
    if (!oldestKey) break;
    const oldEntry = pdfBufferMap.get(oldestKey);
    if (oldEntry) totalCachedBytes -= oldEntry.size;
    pdfBufferMap.delete(oldestKey);
  }

  pdfBufferMap.set(key, { bytes: bytes.slice(), size });
  totalCachedBytes += size;
}

export function clearPdfMemoryCache(): void {
  pdfBufferMap.clear();
  totalCachedBytes = 0;
}

export function getPdfMemoryCacheStats(): { count: number; bytes: number } {
  return { count: pdfBufferMap.size, bytes: totalCachedBytes };
}
