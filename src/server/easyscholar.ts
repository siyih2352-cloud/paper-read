import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { JournalMetrics } from '../shared/types.js';

export const EASYSCHOLAR_ENDPOINT = 'https://www.easyscholar.cc/open/getPublicationRank';
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days for positive matches
const NEGATIVE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours for misses
const MAX_CACHED_JOURNALS = 2000;

function normalizeVenueKey(venue: string): string {
  return venue
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function parseNumberField(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const m = v.match(/(\d+(?:\.\d+)?)/);
    if (m) {
      const n = Number.parseFloat(m[1]);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function cleanStringField(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  return '';
}

function normalizeCasZone(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  const m = s.match(/([1-4])\s*区/);
  if (m) return `中科院${m[1]}区`;
  if (/^[1-4]$/.test(s)) return `中科院${s}区`;
  return s;
}

function normalizeJcrZone(raw: string): string {
  const s = raw.trim().toUpperCase();
  if (!s) return '';
  const m = s.match(/Q\s*([1-4])/);
  if (m) return `Q${m[1]}`;
  if (/^[1-4]$/.test(s)) return `Q${s}`;
  return s;
}

function normalizeCcf(raw: string): string {
  const s = raw.trim().toUpperCase();
  if (!s) return '';
  const m = s.match(/([ABC])/);
  if (m) return `CCF-${m[1]}`;
  return s;
}

export function parseEasyScholarResponse(payload: unknown): JournalMetrics | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  const data = obj.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== 'object') return null;

  const official = data.officialRank as Record<string, unknown> | undefined;
  const rankMap =
    (official?.all as Record<string, unknown> | undefined) ||
    (official?.select as Record<string, unknown> | undefined) ||
    (data.all as Record<string, unknown> | undefined);

  if (!rankMap || typeof rankMap !== 'object') return null;

  const impactFactor =
    parseNumberField(rankMap.sciif) ??
    parseNumberField(rankMap.impactFactor) ??
    parseNumberField(rankMap.if);
  const impactFactor5 = parseNumberField(rankMap.sciif5);

  const jcrZone = normalizeJcrZone(
    cleanStringField(rankMap.sci) ||
      cleanStringField(rankMap.jcrZone) ||
      cleanStringField(rankMap.ssci)
  );
  const casZone = normalizeCasZone(
    cleanStringField(rankMap.sciUp) ||
      cleanStringField(rankMap.sciZone) ||
      cleanStringField(rankMap.casZone) ||
      cleanStringField(rankMap.sciBase)
  );
  const casTopRaw = rankMap.sciUpTop;
  const casTop =
    casTopRaw === true ||
    (typeof casTopRaw === 'string' &&
      /^(?:是|top|yes|true|1)$/i.test(casTopRaw.trim()));

  const ccf = normalizeCcf(cleanStringField(rankMap.ccf));
  const warning = cleanStringField(rankMap.sciwarn);

  const coreBadges: string[] = [];
  const pushBadge = (val: unknown, fallbackLabel: string) => {
    if (val === true) {
      coreBadges.push(fallbackLabel);
    } else if (typeof val === 'string' && val.trim() && !/^(?:否|no|false|none|-)$/i.test(val.trim())) {
      coreBadges.push(val.trim().length <= 12 ? val.trim() : fallbackLabel);
    }
  };
  pushBadge(rankMap.pku ?? rankMap.pkuCore, '北大核心');
  pushBadge(rankMap.cssci, 'CSSCI');
  pushBadge(rankMap.cscd, 'CSCD');
  pushBadge(rankMap.ei, 'EI');
  if (cleanStringField(rankMap.ssci) && !jcrZone) {
    coreBadges.push(`SSCI ${cleanStringField(rankMap.ssci)}`);
  }

  const hasAny =
    impactFactor !== null ||
    impactFactor5 !== null ||
    Boolean(jcrZone) ||
    Boolean(casZone) ||
    casTop ||
    Boolean(ccf) ||
    coreBadges.length > 0 ||
    Boolean(warning);

  if (!hasAny) return null;

  return {
    impactFactor,
    impactFactor5,
    jcrZone: jcrZone || undefined,
    casZone: casZone || undefined,
    casTop: casTop || undefined,
    ccf: ccf || undefined,
    coreBadges: coreBadges.length > 0 ? Array.from(new Set(coreBadges)) : undefined,
    warning: warning || undefined,
    source: 'easyscholar',
    updatedAt: new Date().toISOString(),
  };
}

interface RankCacheRow {
  venue_key: string;
  venue_name: string;
  metrics_json: string;
  found: number;
  updated_at: number;
}

export class EasyScholarClient {
  private readonly dbPath: string;
  private readonly db: DatabaseSync;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, 'easyscholar-cache.sqlite');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS journal_rank_cache (
        venue_key TEXT PRIMARY KEY,
        venue_name TEXT NOT NULL,
        metrics_json TEXT NOT NULL DEFAULT '',
        found INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_journal_rank_lru
        ON journal_rank_cache(updated_at ASC);
    `);
  }

  private getCached(venueKey: string): { hit: true; metrics: JournalMetrics | null } | { hit: false } {
    const row = this.db
      .prepare('SELECT * FROM journal_rank_cache WHERE venue_key = ?')
      .get(venueKey) as unknown as RankCacheRow | undefined;
    if (!row) return { hit: false };

    const ttl = row.found ? CACHE_TTL_MS : NEGATIVE_TTL_MS;
    if (Date.now() - row.updated_at > ttl) {
      this.db.prepare('DELETE FROM journal_rank_cache WHERE venue_key = ?').run(venueKey);
      return { hit: false };
    }
    if (!row.found || !row.metrics_json) {
      return { hit: true, metrics: null };
    }
    try {
      return { hit: true, metrics: JSON.parse(row.metrics_json) as JournalMetrics };
    } catch {
      return { hit: false };
    }
  }

  private saveCached(venueKey: string, venueName: string, metrics: JournalMetrics | null): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO journal_rank_cache (venue_key, venue_name, metrics_json, found, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(venue_key) DO UPDATE SET
           venue_name = excluded.venue_name,
           metrics_json = excluded.metrics_json,
           found = excluded.found,
           updated_at = excluded.updated_at`
      )
      .run(venueKey, venueName, metrics ? JSON.stringify(metrics) : '', metrics ? 1 : 0, now);

    const cnt = (
      this.db.prepare('SELECT COUNT(*) AS c FROM journal_rank_cache').get() as { c: number }
    ).c;
    if (cnt > MAX_CACHED_JOURNALS) {
      this.db
        .prepare(
          `DELETE FROM journal_rank_cache WHERE venue_key IN (
             SELECT venue_key FROM journal_rank_cache ORDER BY updated_at ASC LIMIT ?
           )`
        )
        .run(cnt - MAX_CACHED_JOURNALS);
    }
  }

  async queryVenue(
    venue: string,
    secretKey: string,
    forceRefresh = false
  ): Promise<{ metrics: JournalMetrics | null; cached: boolean }> {
    const cleanVenue = venue.trim();
    const key = secretKey.trim();
    if (!cleanVenue || !key) return { metrics: null, cached: false };
    if (/^arxiv$/i.test(cleanVenue)) return { metrics: null, cached: false };

    const venueKey = normalizeVenueKey(cleanVenue);
    if (!forceRefresh) {
      const cached = this.getCached(venueKey);
      if (cached.hit) return { metrics: cached.metrics, cached: true };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const url = `${EASYSCHOLAR_ENDPOINT}?secretKey=${encodeURIComponent(
        key
      )}&publicationName=${encodeURIComponent(cleanVenue)}`;
      const res = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'PaperRead-MCP/1.8',
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`EasyScholar HTTP ${res.status}`);
      }
      const json = (await res.json()) as { code?: number; msg?: string };
      if (json.code !== undefined && json.code !== 200) {
        throw new Error(`EasyScholar API (${json.code}): ${json.msg || '查询失败'}`);
      }
      const metrics = parseEasyScholarResponse(json);
      this.saveCached(venueKey, cleanVenue, metrics);
      return { metrics, cached: false };
    } finally {
      clearTimeout(timer);
    }
  }

  getCacheStats(): { count: number; bytes: number } {
    try {
      const row = this.db
        .prepare('SELECT COUNT(*) AS c FROM journal_rank_cache')
        .get() as { c: number } | undefined;
      const count = row?.c ?? 0;
      if (count === 0) return { count: 0, bytes: 0 };
      let bytes = 0;
      for (const suffix of ['', '-wal', '-shm']) {
        const p = `${this.dbPath}${suffix}`;
        if (fs.existsSync(p)) {
          try {
            bytes += fs.statSync(p).size;
          } catch {
            // ignore
          }
        }
      }
      return { count, bytes };
    } catch {
      return { count: 0, bytes: 0 };
    }
  }

  clearCache(): { clearedCount: number } {
    try {
      const before = this.getCacheStats().count;
      this.db.exec('DELETE FROM journal_rank_cache;');
      try {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        // non-fatal
      }
      return { clearedCount: before };
    } catch {
      return { clearedCount: 0 };
    }
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore
    }
  }
}
