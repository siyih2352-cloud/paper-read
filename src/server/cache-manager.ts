import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { UnifiedCacheOverview } from '../shared/types.js';
import type { EasyScholarClient } from './easyscholar.js';
import type { TranslationCache } from './translation-cache.js';
import type { VaultEngine } from './vault.js';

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

function inspectEasyScholarCacheFallback(dataDir: string): { count: number; bytes: number } {
  const sqlitePath = path.join(dataDir, 'easyscholar-cache.sqlite');
  if (fs.existsSync(sqlitePath)) {
    let tempDb: DatabaseSync | null = null;
    try {
      tempDb = new DatabaseSync(sqlitePath);
      const row = tempDb
        .prepare('SELECT COUNT(*) AS c FROM journal_rank_cache')
        .get() as { c: number } | undefined;
      const count = row?.c ?? 0;
      if (count === 0) return { count: 0, bytes: 0 };
      let bytes = 0;
      for (const suffix of ['', '-wal', '-shm']) {
        const p = `${sqlitePath}${suffix}`;
        if (fs.existsSync(p)) bytes += fs.statSync(p).size;
      }
      return { count, bytes };
    } catch {
      return { count: 0, bytes: 0 };
    } finally {
      try {
        tempDb?.close();
      } catch {
        // ignore
      }
    }
  }

  // Legacy JSON fallback for standalone unit tests
  const legacyJsonPath = path.join(dataDir, 'easyscholar-cache.json');
  if (!fs.existsSync(legacyJsonPath)) return { count: 0, bytes: 0 };
  try {
    const st = fs.statSync(legacyJsonPath);
    const raw = JSON.parse(fs.readFileSync(legacyJsonPath, 'utf8')) as {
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
  easyScholar?: EasyScholarClient;
}): UnifiedCacheOverview {
  const { dataDir, thumbsDir, translationCache, easyScholar } = params;
  const translation = translationCache.getStats();
  const thumbFiles = listFilesInDir(thumbsDir);
  const thumbBytes = thumbFiles.reduce((acc, f) => acc + f.size, 0);
  const easyscholar = easyScholar
    ? easyScholar.getCacheStats()
    : inspectEasyScholarCacheFallback(dataDir);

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
  easyScholar?: EasyScholarClient;
  vault?: VaultEngine;
}): {
  clearedCount: number;
  overview: UnifiedCacheOverview;
} {
  const { scope, dataDir, thumbsDir, translationCache, easyScholar, vault } = params;
  let clearedCount = 0;

  if (scope === 'all' || scope === 'translation') {
    clearedCount += translationCache.clear().clearedCount;
    if (vault) {
      clearedCount += vault.clearAllPaperOverlays();
    }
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
    if (easyScholar) {
      clearedCount += easyScholar.clearCache().clearedCount;
    } else {
      const sqlitePath = path.join(dataDir, 'easyscholar-cache.sqlite');
      if (fs.existsSync(sqlitePath)) {
        let tempDb: DatabaseSync | null = null;
        try {
          tempDb = new DatabaseSync(sqlitePath);
          const row = tempDb
            .prepare('SELECT COUNT(*) AS c FROM journal_rank_cache')
            .get() as { c: number } | undefined;
          tempDb.exec('DELETE FROM journal_rank_cache;');
          clearedCount += row?.c ?? 0;
        } catch {
          // ignore
        } finally {
          try {
            tempDb?.close();
          } catch {
            // ignore
          }
        }
      }
      const esJsonPath = path.join(dataDir, 'easyscholar-cache.json');
      if (fs.existsSync(esJsonPath)) {
        try {
          const info = inspectEasyScholarCacheFallback(dataDir);
          fs.unlinkSync(esJsonPath);
          clearedCount += Math.max(1, info.count);
        } catch {
          // ignore
        }
      }
    }
  }

  return {
    clearedCount,
    overview: getUnifiedCacheOverview({
      dataDir,
      thumbsDir,
      translationCache,
      easyScholar,
    }),
  };
}
