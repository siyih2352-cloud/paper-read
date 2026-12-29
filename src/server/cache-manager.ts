import fs from 'node:fs';
import path from 'node:path';
import type { UnifiedCacheOverview } from '../shared/types.js';
import type { TranslationCache } from './translation-cache.js';

export const THUMB_CACHE_MAX_FILES = 250;
export const THUMB_CACHE_MAX_BYTES = 40 * 1024 * 1024; // 40 MiB

interface FileStatEntry {
  name: string;
  fullPath: string;
  size: number;
  mtimeMs: number;
}

function listFilesInDir(dir: string): FileStatEntry[] {
  if (!fs.existsSync(dir)) return [];
  const entries: FileStatEntry[] = [];
  try {
    for (const name of fs.readdirSync(dir)) {
      const fullPath = path.join(dir, name);
      try {
        const st = fs.statSync(fullPath);
        if (!st.isFile()) continue;
        entries.push({ name, fullPath, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        // ignore vanished file
      }
    }
  } catch {
    // ignore unreadable dir
  }
  return entries;
}

/**
 * Enforce bounded LRU eviction (max file count & max byte budget) and optional
 * orphan cleanup on the `${PLUGIN_DATA}/thumbs` JPEG cover cache.
 */
export function pruneThumbnailCache(
  thumbsDir: string,
  opts?: {
    maxFiles?: number;
    maxBytes?: number;
    validFilenames?: ReadonlySet<string>;
  }
): { removedCount: number; freedBytes: number } {
  const maxFiles = opts?.maxFiles ?? THUMB_CACHE_MAX_FILES;
  const maxBytes = opts?.maxBytes ?? THUMB_CACHE_MAX_BYTES;
  const validFilenames = opts?.validFilenames;

  const files = listFilesInDir(thumbsDir);
  let removedCount = 0;
  let freedBytes = 0;
  const survivors: FileStatEntry[] = [];

  for (const f of files) {
    if (validFilenames && !validFilenames.has(f.name)) {
      try {
        fs.unlinkSync(f.fullPath);
        removedCount++;
        freedBytes += f.size;
      } catch {
        // ignore
      }
      continue;
    }
    survivors.push(f);
  }

  // Sort oldest-first by mtime for LRU eviction
  survivors.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let totalBytes = survivors.reduce((acc, f) => acc + f.size, 0);
  let remaining = survivors.length;

  for (const f of survivors) {
    if (remaining <= maxFiles && totalBytes <= maxBytes) break;
    try {
      fs.unlinkSync(f.fullPath);
      removedCount++;
      freedBytes += f.size;
      totalBytes -= f.size;
      remaining--;
    } catch {
      // ignore
    }
  }

  return { removedCount, freedBytes };
}

function inspectEasyScholarCache(dataDir: string): { count: number; bytes: number } {
  const cachePath = path.join(dataDir, 'easyscholar-cache.json');
  if (!fs.existsSync(cachePath)) return { count: 0, bytes: 0 };
  try {
    const st = fs.statSync(cachePath);
    const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as {
      entries?: Record<string, unknown>;
    };
    const count =
      raw && typeof raw.entries === 'object' && raw.entries
        ? Object.keys(raw.entries).length
        : 0;
    return { count, bytes: st.size };
  } catch {
    return { count: 0, bytes: 0 };
  }
}

export function getUnifiedCacheOverview(params: {
  dataDir: string;
  thumbsDir: string;
  translationCache: TranslationCache;
}): UnifiedCacheOverview {
  const { dataDir, thumbsDir, translationCache } = params;
  const translation = translationCache.getStats();
  const thumbFiles = listFilesInDir(thumbsDir);
  const thumbBytes = thumbFiles.reduce((acc, f) => acc + f.size, 0);
  const easyscholar = inspectEasyScholarCache(dataDir);

  return {
    translation,
    thumbnails: {
      count: thumbFiles.length,
      bytes: thumbBytes,
      maxFiles: THUMB_CACHE_MAX_FILES,
      maxBytes: THUMB_CACHE_MAX_BYTES,
    },
    easyscholar,
    totalBytes: translation.approxBytes + thumbBytes + easyscholar.bytes,
  };
}

export function clearUnifiedCache(params: {
  scope: 'all' | 'translation' | 'thumbnails' | 'easyscholar';
  dataDir: string;
  thumbsDir: string;
  translationCache: TranslationCache;
}): {
  clearedCount: number;
  overview: UnifiedCacheOverview;
} {
  const { scope, dataDir, thumbsDir, translationCache } = params;
  let clearedCount = 0;

  if (scope === 'all' || scope === 'translation') {
    clearedCount += translationCache.clear().clearedCount;
  }

  if (scope === 'all' || scope === 'thumbnails') {
    for (const f of listFilesInDir(thumbsDir)) {
      try {
        fs.unlinkSync(f.fullPath);
        clearedCount++;
      } catch {
        // ignore
      }
    }
  }

  if (scope === 'all' || scope === 'easyscholar') {
    const esPath = path.join(dataDir, 'easyscholar-cache.json');
    if (fs.existsSync(esPath)) {
      try {
        const info = inspectEasyScholarCache(dataDir);
        fs.unlinkSync(esPath);
        clearedCount += Math.max(1, info.count);
      } catch {
        // ignore
      }
    }
  }

  return {
    clearedCount,
    overview: getUnifiedCacheOverview({ dataDir, thumbsDir, translationCache }),
  };
}
