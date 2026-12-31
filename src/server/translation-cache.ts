import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  BilibiliTranslateModel,
  TranslateResult,
  TranslationCacheStats,
  TranslationConfig,
} from '../shared/types.js';

export const TRANSLATION_CACHE_MAX_ENTRIES = 5000;
export const TRANSLATION_CACHE_TTL_DAYS = 30;
const TRANSLATION_CACHE_TTL_MS = TRANSLATION_CACHE_TTL_DAYS * 24 * 60 * 60 * 1000;

export function normalizeTextForCache(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function resolveEffectiveModelKey(
  config: TranslationConfig,
  overrideBilibiliModel?: BilibiliTranslateModel
): string {
  let baseKey: string;
  if (overrideBilibiliModel) {
    baseKey = `bilibili:${overrideBilibiliModel}`;
  } else if (config.provider === 'bilibili') {
    baseKey = `bilibili:${config.bilibiliModel || 'Index-Translate-35B-A3B'}`;
  } else if (config.provider === 'openai') {
    baseKey = `openai:${config.openai.model || 'gpt-4o-mini'}`;
  } else if (config.provider === 'ollama') {
    baseKey = `ollama:${config.ollama.model || 'local'}`;
  } else if (config.provider === 'free') {
    return 'free:default';
  } else if (config.openai.apiKey) {
    baseKey = `openai:${config.openai.model || 'gpt-4o-mini'}`;
  } else if (config.ollama.model) {
    baseKey = `ollama:${config.ollama.model}`;
  } else {
    baseKey = `bilibili:${config.bilibiliModel || 'Index-Translate-35B-A3B'}`;
  }

  const customPrompt = (config.customPrompt || '').trim();
  if (!customPrompt) return baseKey;
  const promptHash = crypto
    .createHash('sha256')
    .update(customPrompt)
    .digest('hex')
    .slice(0, 8);
  return `${baseKey}:p_${promptHash}`;
}

export function buildOverlaySettingsFingerprint(
  config: TranslationConfig,
  preserveCitations: boolean,
  overrideBilibiliModel?: BilibiliTranslateModel
): string {
  return `overlay:${preserveCitations ? 'cites:' : ''}${resolveEffectiveModelKey(
    config,
    overrideBilibiliModel
  )}`;
}

/**
 * Determine whether a persisted `overlay.<lang>.json` matches the active translation
 * model, medical/custom prompt, and citation preservation setting.
 * Legacy overlay files without `settingsFingerprint` remain valid ONLY when using
 * default prompt and default `preserveCitations = false`.
 */
export function doesOverlayFingerprintMatch(params: {
  storedFingerprint?: string;
  expectedFingerprint: string;
  config: TranslationConfig;
  preserveCitations: boolean;
}): boolean {
  if (params.storedFingerprint) {
    return params.storedFingerprint === params.expectedFingerprint;
  }
  const hasCustomPrompt = Boolean((params.config.customPrompt || '').trim());
  return !hasCustomPrompt && !params.preserveCitations;
}

export function buildTranslationCacheKey(params: {
  text: string;
  targetLang: string;
  modelKey: string;
  context?: string;
}): string {
  const norm = normalizeTextForCache(params.text);
  const wordCount = norm.split(/\s+/).filter(Boolean).length;
  const ctxKey =
    wordCount <= 2 && params.context?.trim()
      ? `::ctx:${normalizeTextForCache(params.context).slice(0, 100)}`
      : '';
  return crypto
    .createHash('sha256')
    .update(`${params.targetLang || 'zh-CN'}::${params.modelKey}::${norm}${ctxKey}`)
    .digest('hex');
}

interface CacheRow {
  cache_key: string;
  source_text: string;
  translation: string;
  provider_used: string;
  target_lang: string;
  model_key: string;
  byte_size: number;
  hit_count: number;
  created_at: number;
  last_accessed_at: number;
}

/**
 * Bounded SQLite L2 LRU translation cache with TTL eviction and in-flight
 * deduplication. Prevents duplicate stacking and keeps disk/memory footprint
 * strictly bounded regardless of how many papers are translated.
 */
export class TranslationCache {
  private readonly db: DatabaseSync;
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly inFlight = new Map<string, Promise<TranslateResult>>();
  private writesSincePrune = 0;

  constructor(
    dataDir: string,
    opts?: { maxEntries?: number; ttlMs?: number }
  ) {
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'translation-cache.sqlite');
    this.maxEntries = opts?.maxEntries ?? TRANSLATION_CACHE_MAX_ENTRIES;
    this.ttlMs = opts?.ttlMs ?? TRANSLATION_CACHE_TTL_MS;

    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS translation_cache (
        cache_key TEXT PRIMARY KEY,
        source_text TEXT NOT NULL,
        translation TEXT NOT NULL,
        provider_used TEXT NOT NULL,
        target_lang TEXT NOT NULL,
        model_key TEXT NOT NULL,
        byte_size INTEGER NOT NULL DEFAULT 0,
        hit_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        last_accessed_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_translation_cache_lru
        ON translation_cache(last_accessed_at ASC);
    `);

    this.prune();
  }

  get(cacheKey: string): TranslateResult | null {
    const row = this.db
      .prepare('SELECT * FROM translation_cache WHERE cache_key = ?')
      .get(cacheKey) as unknown as CacheRow | undefined;
    if (!row) return null;

    const now = Date.now();
    if (now - row.last_accessed_at > this.ttlMs) {
      this.db.prepare('DELETE FROM translation_cache WHERE cache_key = ?').run(cacheKey);
      return null;
    }

    this.db
      .prepare(
        'UPDATE translation_cache SET last_accessed_at = ?, hit_count = hit_count + 1 WHERE cache_key = ?'
      )
      .run(now, cacheKey);

    return {
      translation: row.translation,
      providerUsed: row.provider_used,
      sourceText: row.source_text,
      targetLang: row.target_lang,
      cached: true,
    };
  }

  set(cacheKey: string, result: TranslateResult, modelKey: string): void {
    const now = Date.now();
    const byteSize =
      Buffer.byteLength(result.sourceText, 'utf8') +
      Buffer.byteLength(result.translation, 'utf8') +
      128;

    this.db
      .prepare(
        `INSERT INTO translation_cache (
           cache_key, source_text, translation, provider_used, target_lang,
           model_key, byte_size, hit_count, created_at, last_accessed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           source_text = excluded.source_text,
           translation = excluded.translation,
           provider_used = excluded.provider_used,
           target_lang = excluded.target_lang,
           model_key = excluded.model_key,
           byte_size = excluded.byte_size,
           last_accessed_at = excluded.last_accessed_at`
      )
      .run(
        cacheKey,
        result.sourceText,
        result.translation,
        result.providerUsed,
        result.targetLang,
        modelKey,
        byteSize,
        now,
        now
      );

    this.writesSincePrune++;
    if (this.writesSincePrune >= 10) {
      this.writesSincePrune = 0;
      this.prune();
    } else {
      // Also enforce strict cap immediately when near/over maxEntries
      const row = this.db
        .prepare('SELECT COUNT(*) AS cnt FROM translation_cache')
        .get() as { cnt: number };
      if (row.cnt > this.maxEntries) {
        this.prune();
      }
    }
  }

  /**
   * Look up L2 cache or deduplicate concurrent in-flight requests for the same key.
   */
  async getOrCompute(params: {
    cacheKey: string;
    modelKey: string;
    forceRefresh?: boolean;
    compute: () => Promise<TranslateResult>;
  }): Promise<TranslateResult> {
    const { cacheKey, modelKey, forceRefresh, compute } = params;

    if (!forceRefresh) {
      const hit = this.get(cacheKey);
      if (hit) return hit;

      const existingPromise = this.inFlight.get(cacheKey);
      if (existingPromise) return existingPromise;
    }

    const work = compute()
      .then((res) => {
        this.set(cacheKey, res, modelKey);
        return { ...res, cached: false };
      })
      .finally(() => {
        if (this.inFlight.get(cacheKey) === work) {
          this.inFlight.delete(cacheKey);
        }
      });

    this.inFlight.set(cacheKey, work);
    return work;
  }

  prune(): { evicted: number } {
    const cutoff = Date.now() - this.ttlMs;
    const expired = this.db
      .prepare('DELETE FROM translation_cache WHERE last_accessed_at < ?')
      .run(cutoff);
    let evicted = Number(expired.changes || 0);

    const total = (
      this.db.prepare('SELECT COUNT(*) AS cnt FROM translation_cache').get() as {
        cnt: number;
      }
    ).cnt;

    if (total > this.maxEntries) {
      const overflow = total - this.maxEntries;
      const trimmed = this.db
        .prepare(
          `DELETE FROM translation_cache WHERE cache_key IN (
             SELECT cache_key FROM translation_cache
             ORDER BY last_accessed_at ASC
             LIMIT ?
           )`
        )
        .run(overflow);
      evicted += Number(trimmed.changes || 0);
    }

    return { evicted };
  }

  getStats(): TranslationCacheStats {
    this.prune();
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt,
                COALESCE(SUM(byte_size), 0) AS bytes,
                COALESCE(SUM(hit_count), 0) AS hits
         FROM translation_cache`
      )
      .get() as { cnt: number; bytes: number; hits: number };
    return {
      count: Number(row.cnt || 0),
      approxBytes: Number(row.bytes || 0),
      maxEntries: this.maxEntries,
      ttlDays: Math.round(this.ttlMs / (24 * 60 * 60 * 1000)),
      totalHits: Number(row.hits || 0),
    };
  }

  clear(): { clearedCount: number } {
    const res = this.db.prepare('DELETE FROM translation_cache').run();
    try {
      this.db.exec('VACUUM;');
    } catch {
      // ignore if busy
    }
    return { clearedCount: Number(res.changes || 0) };
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore
    }
  }
}
