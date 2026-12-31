import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  OVERLAY_EXTRACTOR_VERSION,
  type DuplicateGroup,
  type DuplicateResolutionMode,
  type HighlightColor,
  type ImportResult,
  type JournalMetrics,
  type LinkedPaperBrief,
  type MarkKind,
  type MarkRect,
  type NoteDocument,
  type NoteKind,
  type PaperLayout,
  type PaperMark,
  type PaperOverlayBlock,
  type PaperOverlayDocument,
  type PaperOverlayTranslationEntry,
  type PaperRecord,
  type PaperRegion,
  type ReadingState,
  type RegionKind,
  type SearchHit,
  type TrashItem,
  type VaultNoteSummary,
  type WikilinkTarget,
} from '../shared/types.js';
import {
  NOTE_KIND_META,
  inferNoteKindFromPath,
  normalizeNoteKind,
} from '../shared/skills.js';
import {
  buildNotesTemplate,
  downloadPdfToFile,
  fetchArxivMetadata,
  fetchDoiMetadata,
  inspectLocalPdfMeta,
  normalizeArxivId,
  normalizeDoi,
  parseNotesFrontmatter,
  sanitizeTopicPath,
  searchMetadataByTitle,
  slugifyPaperId,
  titleSimilarity,
  upsertNotesFrontmatter,
  upsertVaultNoteFrontmatter,
} from './importer.js';
import { extractPdfFromPath } from './pdf-extract.js';
import { normalizePaperLayout } from './paddle-parser.js';
import { KeyedMutex, writeFileAtomicSync } from './fs-atomic.js';
import { PaperChatStore } from './paper-chat.js';
import {
  hashOverlaySourceText,
  normalizeOverlaySourceText,
} from '../shared/overlay-hash.js';

interface PaperRow {
  paper_id: string;
  title: string;
  title_zh: string;
  authors_json: string;
  year: number | null;
  venue: string;
  arxiv_id: string;
  doi: string;
  abstract: string;
  impact_factor: number | null;
  journal_metrics_json: string;
  topic: string;
  pdf_filename: string;
  pdf_size_bytes: number;
  pdf_sha256: string;
  has_pdf: number;
  has_notes: number;
  has_paper_md: number;
  has_layout?: number;
  has_overlay?: number;
  page_count: number;
  state: string;
  tags_json: string;
  marks_count: number;
  pdf_mtime_ms: number;
  notes_mtime_ms: number;
  paper_md_mtime_ms: number;
  marks_mtime_ms: number;
  overlay_mtime_ms?: number;
  created_at: string;
  updated_at: string;
}

interface AgenteroCatalogEntry {
  title?: string;
  authors?: string[];
  year?: number | null;
  venue?: string;
  arxivId?: string;
  doi?: string;
  abstract?: string;
  state?: ReadingState;
  tags?: string[];
}

function sha256Hex(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function sha256Short(content: string | Buffer): string {
  return sha256Hex(content).slice(0, 12);
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function isValidPdfBuffer(buf: Buffer): boolean {
  return buf.byteLength >= 64 && buf.subarray(0, 1024).toString('latin1').includes('%PDF-');
}

export function parsePageSpec(spec: string, maxPages: number): number[] {
  const result = new Set<number>();
  const parts = spec
    .split(/[,;\s]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  for (const part of parts) {
    const range = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const a = Math.max(1, Number.parseInt(range[1], 10));
      const b = Math.min(maxPages, Number.parseInt(range[2], 10));
      for (let p = Math.min(a, b); p <= Math.max(a, b); p++) {
        if (p >= 1 && p <= maxPages) result.add(p);
      }
    } else if (/^\d+$/.test(part)) {
      const p = Number.parseInt(part, 10);
      if (p >= 1 && p <= maxPages) result.add(p);
    }
  }
  return [...result].sort((a, b) => a - b);
}

function sanitizeFtsQuery(raw: string): string {
  const tokens = raw
    .replace(/["'()*:^~{}\[\]\\]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !/^(AND|OR|NOT|NEAR)$/i.test(t));
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"*`).join(' ');
}

function hasCjk(text: string): boolean {
  return /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(text);
}

function buildSnippetAround(text: string, needle: string, radius = 110): string {
  const lower = text.toLowerCase();
  const terms = needle
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  let idx = -1;
  for (const term of terms) {
    const found = lower.indexOf(term);
    if (found !== -1) {
      idx = found;
      break;
    }
  }
  if (idx === -1) {
    return text.slice(0, radius * 2).replace(/\s+/g, ' ').trim();
  }
  const start = Math.max(0, idx - radius);
  const end = Math.min(text.length, idx + radius);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;
}

function stripFrontmatterAndEmptyTemplate(md: string): string {
  const body = md
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
    .replace(/^#\s+.*$/m, '')
    .replace(/##\s*(摘要|核心问题与贡献|方法要点|实验与结论|阅读批注)/g, '')
    .replace(/^\s*-\s*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  return body;
}

function stateRank(s: ReadingState): number {
  if (s === 'done') return 2;
  if (s === 'reading') return 1;
  return 0;
}

export class VaultEngine {
  private readonly dataDir: string;
  private vaultPath: string;
  private db!: DatabaseSync;
  private readonly writeMutex = new KeyedMutex();
  private readonly chatStore: PaperChatStore;
  private agenteroCatalogDetected = false;
  private papersMutationVersion = 0;
  private cachedDuplicates: { version: number; groups: DuplicateGroup[] } | null = null;

  constructor(dataDir: string, vaultPath: string) {
    this.dataDir = dataDir;
    this.vaultPath = path.resolve(vaultPath);
    this.chatStore = new PaperChatStore(this.vaultPath);
    this.ensureVaultSkeleton();
    this.openDb();
  }

  getChatStore(): PaperChatStore {
    return this.chatStore;
  }

  getVaultPath(): string {
    return this.vaultPath;
  }

  isAgenteroCatalogDetected(): boolean {
    return this.agenteroCatalogDetected;
  }

  vaultExists(): boolean {
    return fs.existsSync(this.vaultPath);
  }

  switchVault(newVaultPath: string): void {
    const resolved = path.resolve(newVaultPath);
    if (resolved === this.vaultPath) return;
    try {
      this.db?.close();
    } catch {
      // ignore close errors
    }
    this.vaultPath = resolved;
    this.chatStore.switchVault(resolved);
    this.papersMutationVersion++;
    this.cachedDuplicates = null;
    this.ensureVaultSkeleton();
    this.openDb();
  }

  close(): void {
    try {
      this.db?.close();
    } catch {
      // ignore
    }
  }

  ensureVaultSkeleton(): void {
    fs.mkdirSync(this.vaultPath, { recursive: true });
    fs.mkdirSync(path.join(this.vaultPath, 'papers'), { recursive: true });
    fs.mkdirSync(path.join(this.vaultPath, 'notes'), { recursive: true });
    const agentsMdPath = path.join(this.vaultPath, 'AGENTS.md');
    if (!fs.existsSync(agentsMdPath)) {
      fs.writeFileSync(
        agentsMdPath,
        [
          '# PaperRead Research Vault',
          '',
          'This directory follows the Agentero-compatible Vault layout:',
          '- `papers/<topic>/<paper-id>/`: PDF, `NOTES.md`, optional `PAPER.md`, and `marks/*.json`.',
          '- `notes/`: Cross-paper concept notes with `[[wikilink]]` references.',
          '- `.paperread/.trash/`: Soft-deleted papers and notes.',
          '',
          'Use the PaperRead MCP tools (`search_vault`, `read_paper_pages`, `open_paper_reader`, `read_note`, `update_note`) to collaborate on papers and notes.',
          '',
        ].join('\n'),
        'utf8'
      );
    }
  }

  private openDb(): void {
    const hash = sha256Short(this.vaultPath);
    const dbPath = path.join(this.dataDir, `vault-index-${hash}.sqlite`);
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS papers (
        paper_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        title_zh TEXT NOT NULL DEFAULT '',
        authors_json TEXT NOT NULL DEFAULT '[]',
        year INTEGER,
        venue TEXT NOT NULL DEFAULT '',
        arxiv_id TEXT NOT NULL DEFAULT '',
        doi TEXT NOT NULL DEFAULT '',
        abstract TEXT NOT NULL DEFAULT '',
        impact_factor REAL,
        journal_metrics_json TEXT NOT NULL DEFAULT '',
        topic TEXT NOT NULL DEFAULT '',
        pdf_filename TEXT NOT NULL DEFAULT '',
        pdf_size_bytes INTEGER NOT NULL DEFAULT 0,
        pdf_sha256 TEXT NOT NULL DEFAULT '',
        has_pdf INTEGER NOT NULL DEFAULT 0,
        has_notes INTEGER NOT NULL DEFAULT 0,
        has_paper_md INTEGER NOT NULL DEFAULT 0,
        has_layout INTEGER NOT NULL DEFAULT 0,
        has_overlay INTEGER NOT NULL DEFAULT 0,
        page_count INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT 'unread',
        tags_json TEXT NOT NULL DEFAULT '[]',
        marks_count INTEGER NOT NULL DEFAULT 0,
        pdf_mtime_ms REAL NOT NULL DEFAULT 0,
        notes_mtime_ms REAL NOT NULL DEFAULT 0,
        paper_md_mtime_ms REAL NOT NULL DEFAULT 0,
        marks_mtime_ms REAL NOT NULL DEFAULT 0,
        overlay_mtime_ms REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS paper_pages (
        paper_id TEXT NOT NULL,
        page_num INTEGER NOT NULL,
        text TEXT NOT NULL,
        PRIMARY KEY (paper_id, page_num)
      );

      CREATE TABLE IF NOT EXISTS vault_notes (
        note_path TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'general',
        papers_json TEXT NOT NULL DEFAULT '[]',
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT '',
        mtime_ms REAL NOT NULL DEFAULT 0,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS note_paper_links (
        note_path TEXT NOT NULL,
        paper_id TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'frontmatter',
        PRIMARY KEY (note_path, paper_id)
      );
      CREATE INDEX IF NOT EXISTS idx_npl_paper ON note_paper_links(paper_id);
      CREATE INDEX IF NOT EXISTS idx_npl_note ON note_paper_links(note_path);
      CREATE INDEX IF NOT EXISTS idx_papers_topic ON papers(topic);
      CREATE INDEX IF NOT EXISTS idx_papers_state ON papers(state);
      CREATE INDEX IF NOT EXISTS idx_papers_updated ON papers(updated_at DESC);
    `);

    try {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS fts_chunks USING fts5(
          source_type,
          source_id,
          title,
          page_num UNINDEXED,
          mark_id UNINDEXED,
          content,
          tokenize = 'unicode61'
        );
      `);
    } catch {
      // Fallback for Node builds whose bundled SQLite lacks FTS5 (search() falls back to LIKE)
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS fts_chunks (
          source_type TEXT NOT NULL,
          source_id TEXT NOT NULL,
          title TEXT NOT NULL,
          page_num INTEGER NOT NULL DEFAULT 0,
          mark_id TEXT NOT NULL DEFAULT '',
          content TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_fts_chunks_source ON fts_chunks(source_type, source_id);
      `);
    }

    // Safe online schema migration for existing v1.0 index DBs
    const cols = new Set(
      (
        this.db.prepare('PRAGMA table_info(papers)').all() as Array<{ name: string }>
      ).map((c) => c.name)
    );
    if (!cols.has('pdf_size_bytes')) {
      this.db.exec('ALTER TABLE papers ADD COLUMN pdf_size_bytes INTEGER NOT NULL DEFAULT 0;');
    }
    if (!cols.has('pdf_sha256')) {
      this.db.exec("ALTER TABLE papers ADD COLUMN pdf_sha256 TEXT NOT NULL DEFAULT '';");
    }
    if (!cols.has('impact_factor')) {
      this.db.exec('ALTER TABLE papers ADD COLUMN impact_factor REAL;');
    }
    if (!cols.has('journal_metrics_json')) {
      this.db.exec(
        "ALTER TABLE papers ADD COLUMN journal_metrics_json TEXT NOT NULL DEFAULT '';"
      );
    }
    if (!cols.has('title_zh')) {
      this.db.exec("ALTER TABLE papers ADD COLUMN title_zh TEXT NOT NULL DEFAULT '';");
    }
    if (!cols.has('has_layout')) {
      this.db.exec('ALTER TABLE papers ADD COLUMN has_layout INTEGER NOT NULL DEFAULT 0;');
      // Backfill has_layout for existing rows cleanly on migration
      const existingIds = this.db
        .prepare('SELECT paper_id FROM papers')
        .all() as Array<{ paper_id: string }>;
      const upd = this.db.prepare('UPDATE papers SET has_layout = 1 WHERE paper_id = ?');
      for (const r of existingIds) {
        try {
          if (fs.existsSync(path.join(this.safeResolve(r.paper_id), 'source', 'layout.json'))) {
            upd.run(r.paper_id);
          }
        } catch {
          // ignore
        }
      }
    }
    if (!cols.has('has_overlay')) {
      this.db.exec('ALTER TABLE papers ADD COLUMN has_overlay INTEGER NOT NULL DEFAULT 0;');
    }
    if (!cols.has('overlay_mtime_ms')) {
      this.db.exec('ALTER TABLE papers ADD COLUMN overlay_mtime_ms REAL NOT NULL DEFAULT 0;');
    }

    const noteCols = new Set(
      (
        this.db.prepare('PRAGMA table_info(vault_notes)').all() as Array<{ name: string }>
      ).map((c) => c.name)
    );
    let noteSchemaMigrated = false;
    if (!noteCols.has('kind')) {
      this.db.exec("ALTER TABLE vault_notes ADD COLUMN kind TEXT NOT NULL DEFAULT 'general';");
      noteSchemaMigrated = true;
    }
    if (!noteCols.has('papers_json')) {
      this.db.exec("ALTER TABLE vault_notes ADD COLUMN papers_json TEXT NOT NULL DEFAULT '[]';");
      noteSchemaMigrated = true;
    }
    if (!noteCols.has('tags_json')) {
      this.db.exec("ALTER TABLE vault_notes ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';");
      noteSchemaMigrated = true;
    }
    if (!noteCols.has('created_at')) {
      this.db.exec("ALTER TABLE vault_notes ADD COLUMN created_at TEXT NOT NULL DEFAULT '';");
      noteSchemaMigrated = true;
    }
    if (noteSchemaMigrated) {
      // Force re-indexing existing vault notes so kind, tags, and note_paper_links are populated
      this.db.exec('UPDATE vault_notes SET mtime_ms = 0;');
    }
  }

  private safeResolve(vaultRelPath: string): string {
    const cleaned = vaultRelPath.replace(/^\/+/, '');
    const resolved = path.resolve(this.vaultPath, cleaned);
    const base = path.resolve(this.vaultPath);
    if (resolved !== base && !resolved.startsWith(base + path.sep)) {
      throw new Error(`Path escapes vault boundary: ${vaultRelPath}`);
    }
    return resolved;
  }

  private getTrashRoot(): string {
    const dir = path.join(this.vaultPath, '.paperread', '.trash');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private getAllTrashRoots(): string[] {
    return [
      path.join(this.vaultPath, '.paperread', '.trash'),
      path.join(this.vaultPath, '.agentero', '.trash'),
    ];
  }

  private readAgenteroCatalog(): Map<string, AgenteroCatalogEntry> {
    const map = new Map<string, AgenteroCatalogEntry>();
    const catalogPath = path.join(this.vaultPath, '.agentero', 'catalog.sqlite');
    if (!fs.existsSync(catalogPath)) {
      this.agenteroCatalogDetected = false;
      return map;
    }
    this.agenteroCatalogDetected = true;

    let catDb: DatabaseSync | null = null;
    try {
      catDb = new DatabaseSync(catalogPath, { readOnly: true });
      const tables = catDb
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name: string }>;
      const hasPapers = tables.some((t) => t.name === 'papers');
      if (!hasPapers) return map;

      const cols = (
        catDb.prepare('PRAGMA table_info(papers)').all() as Array<{ name: string }>
      ).map((c) => c.name);
      const colSet = new Set(cols);
      const pathCol = ['path', 'rel_path', 'paper_id', 'folder', 'id'].find((c) =>
        colSet.has(c)
      );
      if (!pathCol) return map;

      const rows = catDb.prepare('SELECT * FROM papers').all() as Array<
        Record<string, unknown>
      >;
      for (const row of rows) {
        const rawKey = typeof row[pathCol] === 'string' ? (row[pathCol] as string) : '';
        if (!rawKey) continue;
        const normalizedKey = toPosix(rawKey).replace(/^\/+|\/+$/g, '');
        const entry: AgenteroCatalogEntry = {};

        if (typeof row.title === 'string' && row.title.trim()) entry.title = row.title.trim();
        if (typeof row.venue === 'string' && row.venue.trim()) entry.venue = row.venue.trim();
        if (typeof row.abstract === 'string' && row.abstract.trim()) {
          entry.abstract = row.abstract.trim();
        }
        if (typeof row.year === 'number') entry.year = row.year;
        else if (typeof row.year === 'string' && /^\d{4}$/.test(row.year)) {
          entry.year = Number.parseInt(row.year, 10);
        }
        const arxivRaw = row.arxiv_id ?? row.arxiv;
        if (typeof arxivRaw === 'string' && arxivRaw.trim()) {
          entry.arxivId = normalizeArxivId(arxivRaw);
        }
        if (typeof row.doi === 'string' && row.doi.trim()) {
          entry.doi = normalizeDoi(row.doi);
        }
        const stateRaw = row.state ?? row.reading_state ?? row.status;
        if (
          typeof stateRaw === 'string' &&
          ['unread', 'reading', 'done'].includes(stateRaw.toLowerCase())
        ) {
          entry.state = stateRaw.toLowerCase() as ReadingState;
        }
        const authorsRaw = row.authors_json ?? row.authors;
        if (typeof authorsRaw === 'string' && authorsRaw.trim()) {
          const parsed = safeJsonParse<unknown>(authorsRaw, null);
          if (Array.isArray(parsed)) {
            entry.authors = parsed.map(String).filter(Boolean);
          } else {
            entry.authors = authorsRaw
              .split(/[;,]/)
              .map((s) => s.trim())
              .filter(Boolean);
          }
        }
        const tagsRaw = row.tags_json ?? row.tags;
        if (typeof tagsRaw === 'string' && tagsRaw.trim()) {
          const parsed = safeJsonParse<unknown>(tagsRaw, null);
          if (Array.isArray(parsed)) {
            entry.tags = parsed.map(String).filter(Boolean);
          } else {
            entry.tags = tagsRaw
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);
          }
        }
        map.set(normalizedKey, entry);
      }
    } catch {
      // Non-fatal
    } finally {
      try {
        catDb?.close();
      } catch {
        // ignore
      }
    }
    return map;
  }

  private discoverPaperDirs(): string[] {
    const papersRoot = path.join(this.vaultPath, 'papers');
    if (!fs.existsSync(papersRoot)) return [];
    const results: string[] = [];

    const walk = (absDir: string) => {
      if (absDir !== papersRoot && this.isPaperDirectory(absDir)) {
        const rel = toPosix(path.relative(this.vaultPath, absDir));
        results.push(rel);
        return;
      }

      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(absDir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const e of entries) {
        if (!e.isDirectory()) continue;
        if (e.name.startsWith('.') || e.name === 'assets' || e.name === 'attachments') {
          continue;
        }
        walk(path.join(absDir, e.name));
      }
    };

    walk(papersRoot);
    return results.sort();
  }

  private discoverVaultNotes(): string[] {
    const notesRoot = path.join(this.vaultPath, 'notes');
    if (!fs.existsSync(notesRoot)) return [];
    const results: string[] = [];

    const walk = (absDir: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        const full = path.join(absDir, e.name);
        if (e.isDirectory()) {
          if (e.name === 'assets') continue;
          walk(full);
        } else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
          results.push(toPosix(path.relative(this.vaultPath, full)));
        }
      }
    };
    walk(notesRoot);
    return results.sort();
  }

  private findMainPdf(paperAbsDir: string, leafName: string): string {
    try {
      const files = fs
        .readdirSync(paperAbsDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.pdf'))
        .map((e) => e.name);
      if (files.length === 0) return '';
      const exact = files.find(
        (f) => f.toLowerCase() === `${leafName.toLowerCase()}.pdf`
      );
      return exact || files.sort()[0];
    } catch {
      return '';
    }
  }

  private getMarksDirStats(paperAbsDir: string): { count: number; maxMtimeMs: number } {
    const marksDir = path.join(paperAbsDir, 'marks');
    if (!fs.existsSync(marksDir)) return { count: 0, maxMtimeMs: 0 };
    try {
      const files = fs
        .readdirSync(marksDir)
        .filter((f) => f.toLowerCase().endsWith('.json'));
      let maxMtime = 0;
      for (const f of files) {
        const st = fs.statSync(path.join(marksDir, f));
        if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
      }
      return { count: files.length, maxMtimeMs: maxMtime };
    } catch {
      return { count: 0, maxMtimeMs: 0 };
    }
  }

  hasIndexedPapers(): boolean {
    try {
      const row = this.db.prepare('SELECT 1 AS ok FROM papers LIMIT 1').get() as
        | { ok?: number }
        | undefined;
      return Boolean(row?.ok);
    } catch {
      return false;
    }
  }

  async rescan(): Promise<{
    papersIndexed: number;
    papersTotal: number;
    notesTotal: number;
    agenteroCatalogDetected: boolean;
  }> {
    this.ensureVaultSkeleton();
    const agenteroMap = this.readAgenteroCatalog();
    const discoveredPaperIds = this.discoverPaperDirs();
    const discoveredSet = new Set(discoveredPaperIds);

    const existingRows = this.db
      .prepare('SELECT paper_id FROM papers')
      .all() as Array<{ paper_id: string }>;
    for (const row of existingRows) {
      if (!discoveredSet.has(row.paper_id)) {
        this.removePaperFromIndex(row.paper_id);
      }
    }

    let papersIndexed = 0;
    for (const paperId of discoveredPaperIds) {
      const changed = await this.indexSinglePaper(paperId, agenteroMap.get(paperId));
      if (changed) papersIndexed++;
    }

    const discoveredNotes = this.discoverVaultNotes();
    const notesSet = new Set(discoveredNotes);
    const existingNotes = this.db
      .prepare('SELECT note_path FROM vault_notes')
      .all() as Array<{ note_path: string }>;
    for (const row of existingNotes) {
      if (!notesSet.has(row.note_path)) {
        this.removeNoteFromIndex(row.note_path);
      }
    }

    for (const notePath of discoveredNotes) {
      this.indexSingleVaultNote(notePath, papersIndexed > 0);
    }

    return {
      papersIndexed,
      papersTotal: discoveredPaperIds.length,
      notesTotal: discoveredNotes.length,
      agenteroCatalogDetected: this.agenteroCatalogDetected,
    };
  }

  private removePaperFromIndex(paperId: string): void {
    this.papersMutationVersion++;
    this.cachedDuplicates = null;
    this.db.prepare('DELETE FROM papers WHERE paper_id = ?').run(paperId);
    this.db.prepare('DELETE FROM paper_pages WHERE paper_id = ?').run(paperId);
    this.db.prepare('DELETE FROM fts_chunks WHERE source_id = ?').run(paperId);
    this.db.prepare('DELETE FROM note_paper_links WHERE paper_id = ?').run(paperId);
  }

  private removeNoteFromIndex(notePath: string): void {
    this.db.prepare('DELETE FROM vault_notes WHERE note_path = ?').run(notePath);
    this.db.prepare('DELETE FROM note_paper_links WHERE note_path = ?').run(notePath);
    this.db
      .prepare("DELETE FROM fts_chunks WHERE source_type = 'note' AND source_id = ?")
      .run(notePath);
  }

  async indexSinglePaper(
    paperId: string,
    agenteroMeta?: AgenteroCatalogEntry
  ): Promise<boolean> {
    const absDir = this.safeResolve(paperId);
    if (!fs.existsSync(absDir)) return false;

    const leafName = path.basename(paperId);
    const relFromPapers = paperId.replace(/^papers\/?/, '');
    const parentTopic = path.posix.dirname(relFromPapers);
    const topic = parentTopic === '.' ? '' : parentTopic;

    const pdfFilename = this.findMainPdf(absDir, leafName);
    const pdfAbs = pdfFilename ? path.join(absDir, pdfFilename) : '';
    const notesAbs = path.join(absDir, 'NOTES.md');
    const paperMdAbs = path.join(absDir, 'PAPER.md');
    const legacyMetaAbs = path.join(absDir, 'metadata.json');

    const pdfStat = pdfAbs && fs.existsSync(pdfAbs) ? fs.statSync(pdfAbs) : null;
    const pdfMtime = pdfStat ? pdfStat.mtimeMs : 0;
    const pdfSizeBytes = pdfStat ? pdfStat.size : 0;
    const notesMtime = fs.existsSync(notesAbs) ? fs.statSync(notesAbs).mtimeMs : 0;
    const paperMdMtime = fs.existsSync(paperMdAbs) ? fs.statSync(paperMdAbs).mtimeMs : 0;
    const marksStats = this.getMarksDirStats(absDir);
    const overlayStats = this.getOverlayDirStats(absDir);

    const existing = this.db
      .prepare('SELECT * FROM papers WHERE paper_id = ?')
      .get(paperId) as PaperRow | undefined;

    const pdfChanged =
      !existing ||
      existing.pdf_mtime_ms !== pdfMtime ||
      existing.pdf_filename !== pdfFilename ||
      existing.pdf_size_bytes !== pdfSizeBytes;
    const notesChanged = !existing || existing.notes_mtime_ms !== notesMtime;
    const paperMdChanged = !existing || existing.paper_md_mtime_ms !== paperMdMtime;
    const marksChanged =
      !existing ||
      existing.marks_mtime_ms !== marksStats.maxMtimeMs ||
      existing.marks_count !== marksStats.count;
    const overlayChanged =
      !existing ||
      (existing.overlay_mtime_ms ?? 0) !== overlayStats.maxMtimeMs ||
      (existing.has_overlay ?? 0) !== (overlayStats.count > 0 ? 1 : 0);

    if (!pdfChanged && !notesChanged && !paperMdChanged && !marksChanged && !overlayChanged) {
      return false;
    }

    const nowIso = new Date().toISOString();
    let title = existing?.title || leafName;
    let titleZh = existing?.title_zh || '';
    let authors = existing ? safeJsonParse<string[]>(existing.authors_json, []) : [];
    let year: number | null = existing?.year ?? null;
    let venue = existing?.venue || '';
    let arxivId = existing?.arxiv_id || '';
    let doi = existing?.doi || '';
    let abstract = existing?.abstract || '';
    let impactFactor: number | null =
      typeof existing?.impact_factor === 'number' ? existing.impact_factor : null;
    let journalMetrics: JournalMetrics | null = existing?.journal_metrics_json
      ? safeJsonParse<JournalMetrics | null>(existing.journal_metrics_json, null)
      : null;
    let state: ReadingState = (existing?.state as ReadingState) || 'unread';
    let tags = existing ? safeJsonParse<string[]>(existing.tags_json, []) : [];
    let pageCount = existing?.page_count || 0;
    let pdfSha256 = existing?.pdf_sha256 || '';
    let validPdf = existing ? existing.has_pdf === 1 : false;

    // 1. Optional legacy metadata.json
    if (fs.existsSync(legacyMetaAbs)) {
      const m = safeJsonParse<Record<string, unknown>>(
        fs.readFileSync(legacyMetaAbs, 'utf8'),
        {}
      );
      if (typeof m.title === 'string' && m.title.trim()) title = m.title.trim();
      if (typeof m.titleZh === 'string' && m.titleZh.trim()) titleZh = m.titleZh.trim();
      if (Array.isArray(m.authors)) authors = m.authors.map(String).filter(Boolean);
      if (typeof m.year === 'number') year = m.year;
      if (typeof m.venue === 'string') venue = m.venue;
      if (typeof m.arxivId === 'string') arxivId = m.arxivId;
      if (typeof m.doi === 'string') doi = m.doi;
      if (typeof m.abstract === 'string') abstract = m.abstract;
    }

    // 2. Agentero catalog read-only hydration
    if (agenteroMeta) {
      if (agenteroMeta.title && (!existing || title === leafName)) title = agenteroMeta.title;
      if (agenteroMeta.authors?.length && authors.length === 0) authors = agenteroMeta.authors;
      if (agenteroMeta.year && !year) year = agenteroMeta.year;
      if (agenteroMeta.venue && !venue) venue = agenteroMeta.venue;
      if (agenteroMeta.arxivId && !arxivId) arxivId = agenteroMeta.arxivId;
      if (agenteroMeta.doi && !doi) doi = agenteroMeta.doi;
      if (agenteroMeta.abstract && !abstract) abstract = agenteroMeta.abstract;
      if (agenteroMeta.state && !existing) state = agenteroMeta.state;
      if (agenteroMeta.tags?.length && tags.length === 0) tags = agenteroMeta.tags;
    }

    // 3. Extract PDF pages & SHA-256 if changed
    if (pdfChanged) {
      this.db.prepare('DELETE FROM paper_pages WHERE paper_id = ?').run(paperId);
      this.db
        .prepare("DELETE FROM fts_chunks WHERE source_type = 'pdf_page' AND source_id = ?")
        .run(paperId);

      if (pdfAbs && pdfSizeBytes >= 64) {
        const rawBuf = fs.readFileSync(pdfAbs);
        if (isValidPdfBuffer(rawBuf)) {
          validPdf = true;
          pdfSha256 = sha256Hex(rawBuf);
          try {
            const extracted = await extractPdfFromPath(pdfAbs);
            pageCount = extracted.pageCount;
            if (title === leafName && extracted.metaTitle) {
              title = extracted.metaTitle;
            }
            if (authors.length === 0 && extracted.metaAuthors.length > 0) {
              authors = extracted.metaAuthors;
            }
            if (!arxivId && extracted.detectedArxivId) arxivId = extracted.detectedArxivId;
            if (!doi && extracted.detectedDoi) doi = extracted.detectedDoi;

            const insertPage = this.db.prepare(
              'INSERT OR REPLACE INTO paper_pages (paper_id, page_num, text) VALUES (?, ?, ?)'
            );
            const insertFts = this.db.prepare(
              'INSERT INTO fts_chunks (source_type, source_id, title, page_num, mark_id, content) VALUES (?, ?, ?, ?, ?, ?)'
            );
            for (const p of extracted.pages) {
              insertPage.run(paperId, p.pageNum, p.text);
              if (p.text.trim()) {
                insertFts.run('pdf_page', paperId, title, p.pageNum, '', p.text);
              }
            }
          } catch {
            pageCount = 0;
          }
        } else {
          validPdf = false;
          pdfSha256 = '';
          pageCount = 0;
        }
      } else {
        validPdf = false;
        pdfSha256 = '';
        pageCount = 0;
      }
    }

    // 4. Parse & index NOTES.md
    if (notesChanged) {
      this.db
        .prepare("DELETE FROM fts_chunks WHERE source_type = 'note' AND source_id = ?")
        .run(paperId);
      if (fs.existsSync(notesAbs)) {
        const md = fs.readFileSync(notesAbs, 'utf8');
        const fm = parseNotesFrontmatter(md);
        if (fm.title) title = fm.title;
        if (fm.titleZh !== undefined) titleZh = fm.titleZh;
        else if (existing?.title_zh && !/^title_zh\s*:/mi.test(md)) titleZh = '';
        if (fm.authors && fm.authors.length > 0) authors = fm.authors;
        if (fm.year !== undefined) year = fm.year;
        if (fm.venue !== undefined) venue = fm.venue;
        if (fm.arxivId !== undefined) arxivId = fm.arxivId;
        if (fm.doi !== undefined) doi = fm.doi;
        if (fm.journalMetrics !== undefined) {
          journalMetrics = fm.journalMetrics;
        }
        if (fm.impactFactor !== undefined) {
          impactFactor = fm.impactFactor;
        } else if (fm.journalMetrics?.impactFactor !== undefined) {
          impactFactor = fm.journalMetrics.impactFactor ?? null;
        }
        if (fm.state) state = fm.state;
        if (fm.tags) tags = fm.tags;
        if (md.trim()) {
          this.db
            .prepare(
              'INSERT INTO fts_chunks (source_type, source_id, title, page_num, mark_id, content) VALUES (?, ?, ?, ?, ?, ?)'
            )
            .run('note', paperId, title, 0, '', md);
        }
      }
    }

    // 5. Index optional PAPER.md
    if (paperMdChanged) {
      this.db
        .prepare("DELETE FROM fts_chunks WHERE source_type = 'paper_md' AND source_id = ?")
        .run(paperId);
      if (fs.existsSync(paperMdAbs)) {
        const md = fs.readFileSync(paperMdAbs, 'utf8');
        if (md.trim()) {
          this.db
            .prepare(
              'INSERT INTO fts_chunks (source_type, source_id, title, page_num, mark_id, content) VALUES (?, ?, ?, ?, ?, ?)'
            )
            .run('paper_md', paperId, title, 0, '', md);
        }
      }
    }

    // 6. Index marks/*.json
    const marks = this.listMarks(paperId);
    if (marksChanged) {
      this.db
        .prepare("DELETE FROM fts_chunks WHERE source_type = 'mark' AND source_id = ?")
        .run(paperId);
      const insertFts = this.db.prepare(
        'INSERT INTO fts_chunks (source_type, source_id, title, page_num, mark_id, content) VALUES (?, ?, ?, ?, ?, ?)'
      );
      for (const mk of marks) {
        const combined = [mk.text, mk.note, mk.translation].filter(Boolean).join('\n');
        if (combined.trim()) {
          insertFts.run('mark', paperId, title, mk.page, mk.id, combined);
        }
      }
    }

    if (overlayChanged) {
      this.reindexPaperOverlayChunks(paperId, absDir, title);
    }

    if (existing && existing.title !== title) {
      this.db
        .prepare('UPDATE fts_chunks SET title = ? WHERE source_id = ?')
        .run(title, paperId);
    }

    const hasLayoutNow = fs.existsSync(path.join(absDir, 'source', 'layout.json')) ? 1 : 0;
    const hasOverlayNow = overlayStats.count > 0 ? 1 : 0;

    this.db
      .prepare(
        `INSERT INTO papers (
          paper_id, title, title_zh, authors_json, year, venue, arxiv_id, doi, abstract,
          impact_factor, journal_metrics_json,
          topic, pdf_filename, pdf_size_bytes, pdf_sha256, has_pdf, has_notes,
          has_paper_md, has_layout, has_overlay, page_count, state, tags_json, marks_count, pdf_mtime_ms,
          notes_mtime_ms, paper_md_mtime_ms, marks_mtime_ms, overlay_mtime_ms, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(paper_id) DO UPDATE SET
          title = excluded.title,
          title_zh = excluded.title_zh,
          authors_json = excluded.authors_json,
          year = excluded.year,
          venue = excluded.venue,
          arxiv_id = excluded.arxiv_id,
          doi = excluded.doi,
          abstract = excluded.abstract,
          impact_factor = excluded.impact_factor,
          journal_metrics_json = excluded.journal_metrics_json,
          topic = excluded.topic,
          pdf_filename = excluded.pdf_filename,
          pdf_size_bytes = excluded.pdf_size_bytes,
          pdf_sha256 = excluded.pdf_sha256,
          has_pdf = excluded.has_pdf,
          has_notes = excluded.has_notes,
          has_paper_md = excluded.has_paper_md,
          has_layout = excluded.has_layout,
          has_overlay = excluded.has_overlay,
          page_count = excluded.page_count,
          state = excluded.state,
          tags_json = excluded.tags_json,
          marks_count = excluded.marks_count,
          pdf_mtime_ms = excluded.pdf_mtime_ms,
          notes_mtime_ms = excluded.notes_mtime_ms,
          paper_md_mtime_ms = excluded.paper_md_mtime_ms,
          marks_mtime_ms = excluded.marks_mtime_ms,
          overlay_mtime_ms = excluded.overlay_mtime_ms,
          updated_at = excluded.updated_at`
      )
      .run(
        paperId,
        title,
        titleZh,
        JSON.stringify(authors),
        year,
        venue,
        arxivId,
        doi,
        abstract,
        impactFactor,
        journalMetrics ? JSON.stringify(journalMetrics) : '',
        topic,
        pdfFilename,
        pdfSizeBytes,
        pdfSha256,
        validPdf ? 1 : 0,
        notesMtime > 0 ? 1 : 0,
        paperMdMtime > 0 ? 1 : 0,
        hasLayoutNow,
        hasOverlayNow,
        pageCount,
        state,
        JSON.stringify(tags),
        marks.length,
        pdfMtime,
        notesMtime,
        paperMdMtime,
        marksStats.maxMtimeMs,
        overlayStats.maxMtimeMs,
        existing?.created_at || nowIso,
        nowIso
      );

    this.papersMutationVersion++;
    this.cachedDuplicates = null;
    return true;
  }

  private resolvePaperRefToId(rawRef: string): string | null {
    const cleaned = rawRef.trim().replace(/^\/+|\/+$/g, '').replace(/\/NOTES\.md$/i, '');
    if (!cleaned) return null;

    const exact = this.db
      .prepare('SELECT paper_id FROM papers WHERE paper_id = ?')
      .get(cleaned) as { paper_id: string } | undefined;
    if (exact) return exact.paper_id;

    const lower = cleaned.toLowerCase();
    const rows = this.db
      .prepare('SELECT paper_id, arxiv_id, title FROM papers')
      .all() as Array<{ paper_id: string; arxiv_id: string; title: string }>;

    for (const r of rows) {
      const leaf = path.posix.basename(r.paper_id).toLowerCase();
      if (
        r.paper_id.toLowerCase() === lower ||
        leaf === lower ||
        (r.arxiv_id && r.arxiv_id.toLowerCase() === lower) ||
        r.title.toLowerCase() === lower
      ) {
        return r.paper_id;
      }
    }
    return null;
  }

  private indexSingleVaultNote(notePath: string, force = false): void {
    const abs = this.safeResolve(notePath);
    if (!fs.existsSync(abs)) return;
    const st = fs.statSync(abs);
    const existing = this.db
      .prepare('SELECT mtime_ms FROM vault_notes WHERE note_path = ?')
      .get(notePath) as { mtime_ms: number } | undefined;
    if (!force && existing && existing.mtime_ms === st.mtimeMs) return;

    const content = fs.readFileSync(abs, 'utf8');
    const headingMatch = content.match(/^#\s+(.+)$/m);
    const fm = parseNotesFrontmatter(content);
    const title =
      fm.title ||
      headingMatch?.[1]?.trim() ||
      path.basename(notePath, path.extname(notePath));
    const kind: NoteKind = fm.kind || inferNoteKindFromPath(notePath);
    const tags = Array.from(new Set((fm.tags || []).map((t) => t.trim()).filter(Boolean)));
    const createdAt = fm.created || new Date(st.birthtimeMs || st.mtimeMs).toISOString().slice(0, 10);

    // Collect explicit frontmatter paper links + body [[wikilink]] paper links + paperread://jump?paper= links
    const linkSources = new Map<string, 'frontmatter' | 'wikilink'>();
    const explicitPaperIds: string[] = [];

    for (const rawPaperRef of fm.papers || []) {
      const resolved = this.resolvePaperRefToId(rawPaperRef);
      const canonical = resolved || rawPaperRef.trim();
      if (canonical) {
        explicitPaperIds.push(canonical);
        linkSources.set(canonical, 'frontmatter');
      }
    }

    const wikiRegex = /\[\[([^\[\]\n]+)\]\]/g;
    let wm: RegExpExecArray | null;
    while ((wm = wikiRegex.exec(content)) !== null) {
      const rawTarget = wm[1].split('|')[0].split('#')[0].trim();
      if (!rawTarget) continue;
      const resolved = this.resolvePaperRefToId(rawTarget);
      if (resolved && !linkSources.has(resolved)) {
        linkSources.set(resolved, 'wikilink');
      }
    }

    const jumpPaperRegex = /paperread:\/\/jump\?[^)\s]*?\bpaper=([^&#)\s]+)/gi;
    let jm: RegExpExecArray | null;
    while ((jm = jumpPaperRegex.exec(content)) !== null) {
      let decoded = jm[1];
      try {
        decoded = decodeURIComponent(jm[1]);
      } catch {
        // keep raw
      }
      const resolved = this.resolvePaperRefToId(decoded);
      if (resolved && !linkSources.has(resolved)) {
        linkSources.set(resolved, 'wikilink');
      }
    }

    const dedupExplicit = Array.from(new Set(explicitPaperIds));

    this.db
      .prepare(
        `INSERT INTO vault_notes (note_path, title, kind, papers_json, tags_json, created_at, mtime_ms, size_bytes, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(note_path) DO UPDATE SET
           title = excluded.title,
           kind = excluded.kind,
           papers_json = excluded.papers_json,
           tags_json = excluded.tags_json,
           created_at = excluded.created_at,
           mtime_ms = excluded.mtime_ms,
           size_bytes = excluded.size_bytes,
           updated_at = excluded.updated_at`
      )
      .run(
        notePath,
        title,
        kind,
        JSON.stringify(dedupExplicit),
        JSON.stringify(tags),
        createdAt,
        st.mtimeMs,
        st.size,
        new Date(st.mtimeMs).toISOString()
      );

    this.db.prepare('DELETE FROM note_paper_links WHERE note_path = ?').run(notePath);
    const insertLink = this.db.prepare(
      'INSERT OR REPLACE INTO note_paper_links (note_path, paper_id, source) VALUES (?, ?, ?)'
    );
    for (const [paperId, source] of linkSources.entries()) {
      insertLink.run(notePath, paperId, source);
    }

    this.db
      .prepare("DELETE FROM fts_chunks WHERE source_type = 'note' AND source_id = ?")
      .run(notePath);
    if (content.trim()) {
      this.db
        .prepare(
          'INSERT INTO fts_chunks (source_type, source_id, title, page_num, mark_id, content) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run('note', notePath, title, 0, '', content);
    }
  }

  private getLinkedNoteCountsMap(): Map<string, number> {
    const map = new Map<string, number>();
    const rows = this.db
      .prepare('SELECT paper_id, COUNT(*) AS cnt FROM note_paper_links GROUP BY paper_id')
      .all() as Array<{ paper_id: string; cnt: number }>;
    for (const r of rows) {
      map.set(r.paper_id, r.cnt);
    }
    return map;
  }

  private rowToPaperRecord(row: PaperRow, linkedNotesCount?: number): PaperRecord {
    const absDir = this.safeResolve(row.paper_id);
    const count =
      typeof linkedNotesCount === 'number'
        ? linkedNotesCount
        : ((
            this.db
              .prepare('SELECT COUNT(*) AS cnt FROM note_paper_links WHERE paper_id = ?')
              .get(row.paper_id) as { cnt: number } | undefined
          )?.cnt ?? 0);
    return {
      paperId: row.paper_id,
      title: row.title,
      titleZh: row.title_zh || '',
      authors: safeJsonParse<string[]>(row.authors_json, []),
      year: row.year,
      venue: row.venue,
      arxivId: row.arxiv_id,
      doi: row.doi,
      abstract: row.abstract,
      impactFactor: typeof row.impact_factor === 'number' ? row.impact_factor : null,
      journalMetrics: row.journal_metrics_json
        ? safeJsonParse<JournalMetrics | null>(row.journal_metrics_json, null)
        : null,
      topic: row.topic,
      pdfFilename: row.pdf_filename,
      pdfAbsPath: row.pdf_filename ? path.join(absDir, row.pdf_filename) : '',
      pdfSizeBytes: row.pdf_size_bytes || 0,
      pdfSha256: row.pdf_sha256 || '',
      notesAbsPath: path.join(absDir, 'NOTES.md'),
      hasPdf: row.has_pdf === 1,
      hasNotes: row.has_notes === 1,
      hasPaperMd: row.has_paper_md === 1,
      hasLayout: row.has_layout === 1,
      hasOverlay: row.has_overlay === 1,
      pageCount: row.page_count,
      state: (row.state as ReadingState) || 'unread',
      tags: safeJsonParse<string[]>(row.tags_json, []),
      marksCount: row.marks_count,
      linkedNotesCount: count,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listPapers(filter?: {
    topic?: string;
    state?: ReadingState;
    tag?: string;
    query?: string;
  }): PaperRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM papers ORDER BY updated_at DESC, title ASC')
      .all() as unknown as PaperRow[];
    const linkCounts = this.getLinkedNoteCountsMap();

    let records = rows.map((r) => this.rowToPaperRecord(r, linkCounts.get(r.paper_id) ?? 0));

    if (filter?.topic !== undefined && filter.topic !== '') {
      const target = sanitizeTopicPath(filter.topic);
      records = records.filter(
        (p) => p.topic === target || p.topic.startsWith(`${target}/`)
      );
    }
    if (filter?.state) {
      records = records.filter((p) => p.state === filter.state);
    }
    if (filter?.tag) {
      const tagLower = filter.tag.toLowerCase();
      records = records.filter((p) =>
        p.tags.some((t) => t.toLowerCase() === tagLower)
      );
    }
    if (filter?.query && filter.query.trim()) {
      const q = filter.query.trim().toLowerCase();
      records = records.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          p.titleZh.toLowerCase().includes(q) ||
          p.authors.some((a) => a.toLowerCase().includes(q)) ||
          p.arxivId.toLowerCase().includes(q) ||
          p.doi.toLowerCase().includes(q) ||
          p.tags.some((t) => t.toLowerCase().includes(q)) ||
          p.topic.toLowerCase().includes(q)
      );
    }
    return records;
  }

  getPaper(paperId: string): PaperRecord | null {
    const row = this.db
      .prepare('SELECT * FROM papers WHERE paper_id = ?')
      .get(paperId) as PaperRow | undefined;
    return row ? this.rowToPaperRecord(row) : null;
  }

  private isPaperDirectory(absDir: string): boolean {
    try {
      const entries = fs.readdirSync(absDir, { withFileTypes: true });
      for (const e of entries) {
        if (
          e.isFile() &&
          (e.name.toLowerCase().endsWith('.pdf') ||
            e.name === 'NOTES.md' ||
            e.name === 'PAPER.md' ||
            e.name === 'metadata.json')
        ) {
          return true;
        }
        if (e.isDirectory() && e.name === 'marks') {
          return true;
        }
        if (e.isDirectory() && e.name === 'source') {
          const srcPath = path.join(absDir, 'source');
          if (
            fs.existsSync(path.join(srcPath, 'layout.json')) ||
            this.getOverlayDirStats(absDir).count > 0
          ) {
            return true;
          }
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  listTopics(): string[] {
    const set = new Set<string>();
    const rows = this.db
      .prepare("SELECT DISTINCT topic FROM papers WHERE topic != '' ORDER BY topic ASC")
      .all() as Array<{ topic: string }>;
    for (const r of rows) {
      if (r.topic) set.add(r.topic);
    }

    // Also include real category folders (including empty folders & folders named `source`) under papers/
    const papersRoot = path.join(this.vaultPath, 'papers');
    if (fs.existsSync(papersRoot)) {
      const walk = (absDir: string) => {
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(absDir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of entries) {
          if (!e.isDirectory()) continue;
          if (
            e.name.startsWith('.') ||
            e.name === 'assets' ||
            e.name === 'attachments'
          ) {
            continue;
          }
          const full = path.join(absDir, e.name);
          if (this.isPaperDirectory(full)) continue;
          const rel = toPosix(path.relative(papersRoot, full));
          if (rel) set.add(rel);
          walk(full);
        }
      };
      walk(papersRoot);
    }

    return [...set].sort((a, b) => a.localeCompare(b));
  }

  createFolder(folderPath: string): { topic: string; topics: string[] } {
    const topic = sanitizeTopicPath(folderPath);
    if (!topic) {
      throw new Error('请输入有效的文件夹名称。');
    }
    const abs = this.safeResolve(`papers/${topic}`);
    if (fs.existsSync(abs) && this.isPaperDirectory(abs)) {
      throw new Error(`路径 papers/${topic} 是一篇论文目录，不能作为分类文件夹。`);
    }
    fs.mkdirSync(abs, { recursive: true });
    return { topic, topics: this.listTopics() };
  }

  async renameFolder(
    oldFolderPath: string,
    newFolderPath: string
  ): Promise<{ oldTopic: string; newTopic: string; movedPapers: number; topics: string[] }> {
    const oldTopic = sanitizeTopicPath(oldFolderPath);
    const newTopic = sanitizeTopicPath(newFolderPath);
    if (!oldTopic || !newTopic) {
      throw new Error('文件夹名称不能为空。');
    }
    if (oldTopic === newTopic) {
      return { oldTopic, newTopic, movedPapers: 0, topics: this.listTopics() };
    }
    if (newTopic.startsWith(`${oldTopic}/`)) {
      throw new Error('不能将文件夹移动到自身的子目录中。');
    }
    const srcAbs = this.safeResolve(`papers/${oldTopic}`);
    const dstAbs = this.safeResolve(`papers/${newTopic}`);
    if (!fs.existsSync(srcAbs) || this.isPaperDirectory(srcAbs)) {
      throw new Error(`文件夹不存在：${oldTopic}`);
    }
    if (fs.existsSync(dstAbs)) {
      throw new Error(`目标文件夹已存在：${newTopic}`);
    }

    const affectedPapers = this.listPapers().filter(
      (p) => p.topic === oldTopic || p.topic.startsWith(`${oldTopic}/`)
    );
    fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
    fs.renameSync(srcAbs, dstAbs);

    for (const p of affectedPapers) {
      const suffix = p.paperId.slice(`papers/${oldTopic}`.length);
      const nextPaperId = `papers/${newTopic}${suffix}`;
      this.rewritePaperIdInVaultNotes(p.paperId, nextPaperId);
      this.chatStore.migrateThread(p.paperId, nextPaperId);
      this.removePaperFromIndex(p.paperId);
    }
    await this.rescan();
    return {
      oldTopic,
      newTopic,
      movedPapers: affectedPapers.length,
      topics: this.listTopics(),
    };
  }

  deleteFolder(folderPath: string): { deletedTopic: string; topics: string[] } {
    const topic = sanitizeTopicPath(folderPath);
    if (!topic) throw new Error('文件夹路径无效。');
    const abs = this.safeResolve(`papers/${topic}`);
    if (!fs.existsSync(abs)) {
      return { deletedTopic: topic, topics: this.listTopics() };
    }
    if (this.isPaperDirectory(abs)) {
      throw new Error(`papers/${topic} 是论文目录，请使用删除论文功能。`);
    }
    const children = fs
      .readdirSync(abs)
      .filter((name) => name !== '.DS_Store');
    if (children.length > 0) {
      throw new Error(
        `文件夹「${topic}」非空（包含 ${children.length} 个条目），请先移出其中论文或子文件夹后再删除。`
      );
    }
    fs.rmSync(abs, { recursive: true, force: true });
    return { deletedTopic: topic, topics: this.listTopics() };
  }

  listAllTags(): string[] {
    const rows = this.db
      .prepare('SELECT tags_json FROM papers')
      .all() as Array<{ tags_json: string }>;
    const set = new Set<string>();
    for (const r of rows) {
      for (const t of safeJsonParse<string[]>(r.tags_json, [])) {
        if (t.trim()) set.add(t.trim());
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  listVaultNotes(filter?: {
    paperId?: string;
    kind?: NoteKind;
    tag?: string;
  }): VaultNoteSummary[] {
    const rows = this.db
      .prepare(
        'SELECT note_path, title, kind, papers_json, tags_json, created_at, size_bytes, updated_at FROM vault_notes ORDER BY updated_at DESC'
      )
      .all() as Array<{
      note_path: string;
      title: string;
      kind: string;
      papers_json: string;
      tags_json: string;
      created_at: string;
      size_bytes: number;
      updated_at: string;
    }>;

    const linksByNote = new Map<string, string[]>();
    const linkRows = this.db
      .prepare('SELECT note_path, paper_id FROM note_paper_links ORDER BY paper_id ASC')
      .all() as Array<{ note_path: string; paper_id: string }>;
    for (const lr of linkRows) {
      const arr = linksByNote.get(lr.note_path) || [];
      arr.push(lr.paper_id);
      linksByNote.set(lr.note_path, arr);
    }

    let items: VaultNoteSummary[] = rows.map((r) => {
      const linked = linksByNote.get(r.note_path) || safeJsonParse<string[]>(r.papers_json, []);
      return {
        notePath: r.note_path,
        title: r.title,
        kind: normalizeNoteKind(r.kind) || inferNoteKindFromPath(r.note_path),
        papers: Array.from(new Set(linked)),
        tags: safeJsonParse<string[]>(r.tags_json, []),
        absPath: this.safeResolve(r.note_path),
        createdAt: r.created_at || undefined,
        sizeBytes: r.size_bytes,
        updatedAt: r.updated_at,
      };
    });

    if (filter?.paperId) {
      items = items.filter((n) => n.papers.includes(filter.paperId!));
    }
    if (filter?.kind) {
      items = items.filter((n) => n.kind === filter.kind);
    }
    if (filter?.tag) {
      const tagLower = filter.tag.toLowerCase();
      items = items.filter((n) => n.tags.some((t) => t.toLowerCase() === tagLower));
    }
    return items;
  }

  private rewritePaperIdInVaultNotes(oldPaperId: string, newPaperId: string): void {
    if (!oldPaperId || !newPaperId || oldPaperId === newPaperId) return;
    const rows = this.db
      .prepare('SELECT DISTINCT note_path FROM note_paper_links WHERE paper_id = ?')
      .all(oldPaperId) as Array<{ note_path: string }>;
    const encodedOld = encodeURIComponent(oldPaperId);
    const encodedNew = encodeURIComponent(newPaperId);

    for (const row of rows) {
      const abs = this.safeResolve(row.note_path);
      if (!fs.existsSync(abs)) continue;
      let md = fs.readFileSync(abs, 'utf8');
      const fm = parseNotesFrontmatter(md);
      let changed = false;

      if (fm.papers?.includes(oldPaperId)) {
        const nextPapers = fm.papers.map((p) => (p === oldPaperId ? newPaperId : p));
        md = upsertVaultNoteFrontmatter(md, { papers: nextPapers });
        changed = true;
      }

      const replacedBody = md
        .split(`[[${oldPaperId}]]`).join(`[[${newPaperId}]]`)
        .split(`[[${oldPaperId}|`).join(`[[${newPaperId}|`)
        .split(`paper=${oldPaperId}`).join(`paper=${newPaperId}`)
        .split(`paper=${encodedOld}`).join(`paper=${encodedNew}`);
      if (replacedBody !== md) {
        md = replacedBody;
        changed = true;
      }

      if (changed) {
        writeFileAtomicSync(abs, md);
        this.indexSingleVaultNote(row.note_path, true);
      }
    }
  }

  search(params: {
    query: string;
    scope?: 'all' | 'papers' | 'notes' | 'marks';
    paperId?: string;
    topic?: string;
    limit?: number;
  }): SearchHit[] {
    const rawQuery = params.query.trim();
    if (!rawQuery) return [];
    const limit = Math.min(Math.max(params.limit ?? 15, 1), 50);
    const scope = params.scope || 'all';

    const whereClauses: string[] = [];
    const bindArgs: Array<string | number> = [];

    if (scope === 'papers') {
      whereClauses.push("source_type IN ('pdf_page', 'paper_md', 'overlay_zh')");
    } else if (scope === 'notes') {
      whereClauses.push("source_type = 'note'");
    } else if (scope === 'marks') {
      whereClauses.push("source_type = 'mark'");
    }

    if (params.paperId) {
      whereClauses.push('source_id = ?');
      bindArgs.push(params.paperId);
    } else if (params.topic) {
      const cleanTopic = sanitizeTopicPath(params.topic);
      whereClauses.push('source_id LIKE ?');
      bindArgs.push(`papers/${cleanTopic}/%`);
    }

    const hits: SearchHit[] = [];
    const seen = new Set<string>();

    const ftsQuery = sanitizeFtsQuery(rawQuery);
    if (ftsQuery) {
      try {
        const extraWhere = whereClauses.length ? `AND ${whereClauses.join(' AND ')}` : '';
        const sql = `
          SELECT source_type, source_id, title, page_num, mark_id,
                 snippet(fts_chunks, 5, '【', '】', '…', 28) AS snip,
                 bm25(fts_chunks) AS score
          FROM fts_chunks
          WHERE fts_chunks MATCH ? ${extraWhere}
          ORDER BY score ASC
          LIMIT ?
        `;
        const rows = this.db
          .prepare(sql)
          .all(ftsQuery, ...bindArgs, limit) as Array<{
          source_type: SearchHit['sourceType'];
          source_id: string;
          title: string;
          page_num: number;
          mark_id: string;
          snip: string;
          score: number;
        }>;
        for (const r of rows) {
          const pageNum = r.page_num > 0 ? r.page_num : null;
          const cite = pageNum ? `${r.source_id}#p${pageNum}` : r.source_id;
          const key = `${r.source_type}:${cite}:${r.mark_id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          hits.push({
            sourceType: r.source_type,
            sourceId: r.source_id,
            title: r.title,
            pageNum,
            markId: r.mark_id || undefined,
            cite,
            snippet: r.snip,
            rank: r.score,
          });
        }
      } catch {
        // Fall through to LIKE fallback
      }
    }

    if (hits.length < limit && (hits.length === 0 || hasCjk(rawQuery))) {
      const extraWhere = whereClauses.length ? `AND ${whereClauses.join(' AND ')}` : '';
      const likePattern = `%${rawQuery}%`;
      const sql = `
        SELECT source_type, source_id, title, page_num, mark_id, content
        FROM fts_chunks
        WHERE (content LIKE ? OR title LIKE ?) ${extraWhere}
        LIMIT ?
      `;
      const rows = this.db
        .prepare(sql)
        .all(likePattern, likePattern, ...bindArgs, limit) as Array<{
        source_type: SearchHit['sourceType'];
        source_id: string;
        title: string;
        page_num: number;
        mark_id: string;
        content: string;
      }>;
      for (const r of rows) {
        if (hits.length >= limit) break;
        const pageNum = r.page_num > 0 ? r.page_num : null;
        const cite = pageNum ? `${r.source_id}#p${pageNum}` : r.source_id;
        const key = `${r.source_type}:${cite}:${r.mark_id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push({
          sourceType: r.source_type,
          sourceId: r.source_id,
          title: r.title,
          pageNum,
          markId: r.mark_id || undefined,
          cite,
          snippet: buildSnippetAround(r.content, rawQuery),
          rank: 0,
        });
      }
    }

    return hits;
  }

  readPaperPages(
    paperId: string,
    pageSpec?: string
  ): {
    paper: PaperRecord;
    pages: Array<{ pageNum: number; cite: string; text: string }>;
  } {
    const paper = this.getPaper(paperId);
    if (!paper) {
      throw new Error(`Paper not found: ${paperId}`);
    }
    const maxPages = Math.max(paper.pageCount, 1);
    const wanted = pageSpec
      ? parsePageSpec(pageSpec, maxPages)
      : [1, 2, 3].filter((p) => p <= maxPages);
    if (wanted.length === 0) {
      throw new Error(
        `Invalid page range "${pageSpec}" (paper has ${paper.pageCount} pages).`
      );
    }

    const placeholders = wanted.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT page_num, text FROM paper_pages WHERE paper_id = ? AND page_num IN (${placeholders}) ORDER BY page_num ASC`
      )
      .all(paperId, ...wanted) as Array<{ page_num: number; text: string }>;

    return {
      paper,
      pages: rows.map((r) => ({
        pageNum: r.page_num,
        cite: `${paperId}#p${r.page_num}`,
        text: r.text,
      })),
    };
  }

  // ---- Trash / Soft-Delete (.paperread/.trash/, backward-compatible with .agentero/.trash/) ----

  trashPaper(paperId: string, reason?: string): TrashItem {
    const paper = this.getPaper(paperId);
    const absDir = this.safeResolve(paperId);
    if (!fs.existsSync(absDir)) {
      this.removePaperFromIndex(paperId);
      throw new Error(`Paper directory not found: ${paperId}`);
    }

    const trashRoot = this.getTrashRoot();
    const trashId = `paper-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const entryDir = path.join(trashRoot, trashId);
    fs.mkdirSync(entryDir, { recursive: true });

    const payloadDir = path.join(entryDir, 'payload');
    fs.renameSync(absDir, payloadDir);

    const item: TrashItem = {
      trashId,
      kind: 'paper',
      originalId: paperId,
      title: paper?.title || path.basename(paperId),
      deletedAt: new Date().toISOString(),
      reason,
    };
    writeFileAtomicSync(
      path.join(entryDir, 'trash.meta.json'),
      JSON.stringify(item, null, 2)
    );

    this.removePaperFromIndex(paperId);
    return item;
  }

  trashNote(notePath: string, reason?: string): TrashItem {
    const normalized = notePath.startsWith('notes/') ? notePath : `notes/${notePath}`;
    const absFile = this.safeResolve(normalized);
    if (!fs.existsSync(absFile)) {
      this.removeNoteFromIndex(normalized);
      throw new Error(`Note not found: ${normalized}`);
    }

    const existing = this.listVaultNotes().find((n) => n.notePath === normalized);
    const trashRoot = this.getTrashRoot();
    const trashId = `note-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const entryDir = path.join(trashRoot, trashId);
    const payloadDir = path.join(entryDir, 'payload');
    fs.mkdirSync(payloadDir, { recursive: true });

    fs.renameSync(absFile, path.join(payloadDir, 'note.md'));

    const item: TrashItem = {
      trashId,
      kind: 'note',
      originalId: normalized,
      title: existing?.title || path.basename(normalized, '.md'),
      deletedAt: new Date().toISOString(),
      reason,
    };
    writeFileAtomicSync(
      path.join(entryDir, 'trash.meta.json'),
      JSON.stringify(item, null, 2)
    );

    this.removeNoteFromIndex(normalized);
    return item;
  }

  listTrash(): TrashItem[] {
    const items: TrashItem[] = [];
    const seen = new Set<string>();
    for (const trashRoot of this.getAllTrashRoots()) {
      if (!fs.existsSync(trashRoot)) continue;
      for (const dirName of fs.readdirSync(trashRoot)) {
        const metaPath = path.join(trashRoot, dirName, 'trash.meta.json');
        if (!fs.existsSync(metaPath)) continue;
        const meta = safeJsonParse<TrashItem | null>(
          fs.readFileSync(metaPath, 'utf8'),
          null
        );
        if (meta && meta.trashId && meta.originalId && !seen.has(meta.trashId)) {
          seen.add(meta.trashId);
          items.push(meta);
        }
      }
    }
    return items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }

  async restoreTrashItem(
    trashId: string
  ): Promise<{ kind: 'paper' | 'note'; restoredId: string; title: string }> {
    const safeId = trashId.replace(/[^a-zA-Z0-9_-]/g, '');
    let entryDir = '';
    for (const root of this.getAllTrashRoots()) {
      const candidate = path.join(root, safeId);
      if (fs.existsSync(path.join(candidate, 'trash.meta.json'))) {
        entryDir = candidate;
        break;
      }
    }
    if (!entryDir) {
      throw new Error(`Trash item not found: ${trashId}`);
    }
    const metaPath = path.join(entryDir, 'trash.meta.json');
    const meta = safeJsonParse<TrashItem | null>(fs.readFileSync(metaPath, 'utf8'), null);
    if (!meta) throw new Error(`Corrupted trash metadata: ${trashId}`);

    if (meta.kind === 'paper') {
      let targetId = meta.originalId;
      let targetAbs = this.safeResolve(targetId);
      let suffix = 2;
      while (fs.existsSync(targetAbs)) {
        targetId = `${meta.originalId}-restored-${suffix++}`;
        targetAbs = this.safeResolve(targetId);
      }
      fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
      fs.renameSync(path.join(entryDir, 'payload'), targetAbs);
      fs.rmSync(entryDir, { recursive: true, force: true });
      if (targetId !== meta.originalId && !this.getPaper(meta.originalId)) {
        this.chatStore.migrateThread(meta.originalId, targetId);
      }
      await this.indexSinglePaper(targetId);
      return { kind: 'paper', restoredId: targetId, title: meta.title };
    } else {
      let targetId = meta.originalId;
      let targetAbs = this.safeResolve(targetId);
      let suffix = 2;
      while (fs.existsSync(targetAbs)) {
        targetId = meta.originalId.replace(/\.md$/i, `-restored-${suffix++}.md`);
        targetAbs = this.safeResolve(targetId);
      }
      fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
      fs.renameSync(path.join(entryDir, 'payload', 'note.md'), targetAbs);
      fs.rmSync(entryDir, { recursive: true, force: true });
      this.indexSingleVaultNote(targetId);
      return { kind: 'note', restoredId: targetId, title: meta.title };
    }
  }

  purgeTrash(trashId?: string): { purgedCount: number } {
    let count = 0;
    const cleanupOrphanChatForEntry = (entryDir: string) => {
      const metaPath = path.join(entryDir, 'trash.meta.json');
      if (!fs.existsSync(metaPath)) return;
      const meta = safeJsonParse<TrashItem | null>(
        fs.readFileSync(metaPath, 'utf8'),
        null
      );
      if (meta?.kind === 'paper' && meta.originalId && !this.getPaper(meta.originalId)) {
        this.chatStore.clearThread(meta.originalId);
      }
    };

    for (const trashRoot of this.getAllTrashRoots()) {
      if (!fs.existsSync(trashRoot)) continue;

      if (trashId) {
        const safeId = trashId.replace(/[^a-zA-Z0-9_-]/g, '');
        const entryDir = path.join(trashRoot, safeId);
        if (fs.existsSync(entryDir)) {
          cleanupOrphanChatForEntry(entryDir);
          fs.rmSync(entryDir, { recursive: true, force: true });
          count++;
        }
        continue;
      }

      for (const name of fs.readdirSync(trashRoot)) {
        const entryDir = path.join(trashRoot, name);
        cleanupOrphanChatForEntry(entryDir);
        fs.rmSync(entryDir, { recursive: true, force: true });
        count++;
      }
    }
    return { purgedCount: count };
  }

  // ---- Duplicate Detection & Merging ----

  findDuplicateMatch(candidate: {
    doi?: string;
    arxivId?: string;
    pdfSha256?: string;
    title?: string;
  }): { existingPaper: PaperRecord; matchReason: 'doi' | 'arxiv' | 'pdf_hash' | 'title' } | null {
    const all = this.listPapers();
    const normDoi = candidate.doi ? normalizeDoi(candidate.doi).toLowerCase() : '';
    const normArxiv = candidate.arxivId
      ? normalizeArxivId(candidate.arxivId).replace(/v\d+$/i, '').toLowerCase()
      : '';
    const hash = candidate.pdfSha256 || '';
    const candTitle = candidate.title?.trim() || '';

    if (normDoi) {
      const hit = all.find((p) => p.doi && normalizeDoi(p.doi).toLowerCase() === normDoi);
      if (hit) return { existingPaper: hit, matchReason: 'doi' };
    }
    if (normArxiv) {
      const hit = all.find(
        (p) =>
          p.arxivId &&
          normalizeArxivId(p.arxivId).replace(/v\d+$/i, '').toLowerCase() === normArxiv
      );
      if (hit) return { existingPaper: hit, matchReason: 'arxiv' };
    }
    if (hash) {
      const hit = all.find((p) => p.pdfSha256 && p.pdfSha256 === hash);
      if (hit) return { existingPaper: hit, matchReason: 'pdf_hash' };
    }
    if (candTitle.length >= 16) {
      const hit = all.find(
        (p) => p.title.length >= 16 && titleSimilarity(p.title, candTitle) >= 0.85
      );
      if (hit) return { existingPaper: hit, matchReason: 'title' };
    }
    return null;
  }

  findDuplicates(): DuplicateGroup[] {
    if (
      this.cachedDuplicates &&
      this.cachedDuplicates.version === this.papersMutationVersion
    ) {
      return this.cachedDuplicates.groups;
    }
    const papers = this.listPapers();
    if (papers.length < 2) {
      this.cachedDuplicates = { version: this.papersMutationVersion, groups: [] };
      return [];
    }

    // Union-Find over paper indices
    const parent = papers.map((_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };
    const groupReason = new Map<number, { reason: DuplicateGroup['reason']; key: string }>();
    const union = (
      i: number,
      j: number,
      reason: DuplicateGroup['reason'],
      key: string
    ) => {
      const ri = find(i);
      const rj = find(j);
      if (ri !== rj) {
        parent[rj] = ri;
      }
      if (!groupReason.has(ri)) {
        groupReason.set(ri, { reason, key });
      }
    };

    const byDoi = new Map<string, number>();
    const byArxiv = new Map<string, number>();
    const byHash = new Map<string, number>();

    for (let i = 0; i < papers.length; i++) {
      const p = papers[i];
      if (p.doi) {
        const k = normalizeDoi(p.doi).toLowerCase();
        if (byDoi.has(k)) union(byDoi.get(k)!, i, 'doi', p.doi);
        else byDoi.set(k, i);
      }
      if (p.arxivId) {
        const k = normalizeArxivId(p.arxivId).replace(/v\d+$/i, '').toLowerCase();
        if (byArxiv.has(k)) union(byArxiv.get(k)!, i, 'arxiv', p.arxivId);
        else byArxiv.set(k, i);
      }
      if (p.pdfSha256) {
        if (byHash.has(p.pdfSha256)) {
          union(byHash.get(p.pdfSha256)!, i, 'pdf_hash', p.pdfSha256.slice(0, 10));
        } else {
          byHash.set(p.pdfSha256, i);
        }
      }
    }

    // High-confidence title similarity check
    for (let i = 0; i < papers.length; i++) {
      if (papers[i].title.length < 16) continue;
      for (let j = i + 1; j < papers.length; j++) {
        if (find(i) === find(j)) continue;
        if (papers[j].title.length < 16) continue;
        if (titleSimilarity(papers[i].title, papers[j].title) >= 0.85) {
          union(i, j, 'title', papers[i].title.slice(0, 50));
        }
      }
    }

    const clusters = new Map<number, PaperRecord[]>();
    for (let i = 0; i < papers.length; i++) {
      const r = find(i);
      const list = clusters.get(r) || [];
      list.push(papers[i]);
      clusters.set(r, list);
    }

    const groups: DuplicateGroup[] = [];
    for (const [rootIdx, list] of clusters.entries()) {
      if (list.length < 2) continue;
      // Sort best candidate first (has valid PDF + richer metadata + more marks)
      const sorted = [...list].sort((a, b) => {
        const score = (x: PaperRecord) =>
          (x.hasPdf ? 10 : 0) +
          (x.authors.length > 0 ? 4 : 0) +
          (x.year ? 2 : 0) +
          (x.abstract ? 2 : 0) +
          x.marksCount;
        return score(b) - score(a);
      });
      const meta = groupReason.get(rootIdx) || { reason: 'title' as const, key: sorted[0].title };
      groups.push({
        groupId: `dup-${sha256Short(sorted.map((p) => p.paperId).join('|'))}`,
        reason: meta.reason,
        matchKey: meta.key,
        papers: sorted,
      });
    }

    this.cachedDuplicates = { version: this.papersMutationVersion, groups };
    return groups;
  }

  async mergePapers(
    keepPaperId: string,
    duplicatePaperIds: string[]
  ): Promise<{ mergedPaper: PaperRecord; trashedItems: TrashItem[] }> {
    const keep = this.getPaper(keepPaperId);
    if (!keep) throw new Error(`Primary paper not found: ${keepPaperId}`);

    const uniqueDupIds = Array.from(new Set(duplicatePaperIds)).filter(
      (id) => id !== keepPaperId
    );
    if (uniqueDupIds.length === 0) {
      throw new Error('Provide at least one duplicate paper_id different from keep_paper_id.');
    }

    const keepAbsDir = this.safeResolve(keepPaperId);
    const keepLeaf = path.posix.basename(keepPaperId);

    let title = keep.title;
    let titleZh = keep.titleZh || '';
    let authors = [...keep.authors];
    let year = keep.year;
    let venue = keep.venue;
    let arxivId = keep.arxivId;
    let doi = keep.doi;
    let state: ReadingState = keep.state;
    const tagSet = new Set(keep.tags);
    let keepHasValidPdf = keep.hasPdf && keep.pdfSizeBytes >= 64;

    const existingMarks = this.listMarks(keepPaperId);
    const markFingerprints = new Set(
      existingMarks.map((m) => `${m.page}:${m.text.trim().toLowerCase()}`)
    );

    const extraNoteSections: string[] = [];
    const trashedItems: TrashItem[] = [];

    for (const dupId of uniqueDupIds) {
      const dup = this.getPaper(dupId);
      if (!dup) continue;

      // 1. Copy valid PDF if keep lacks one
      if (!keepHasValidPdf && dup.hasPdf && dup.pdfAbsPath && fs.existsSync(dup.pdfAbsPath)) {
        const pdfBuf = fs.readFileSync(dup.pdfAbsPath);
        if (isValidPdfBuffer(pdfBuf)) {
          writeFileAtomicSync(path.join(keepAbsDir, `${keepLeaf}.pdf`), pdfBuf);
          keepHasValidPdf = true;
        }
      }

      // 2. Merge metadata (prefer richer values)
      if ((title === keepLeaf || title.length < 10) && dup.title && dup.title !== path.posix.basename(dupId)) {
        title = dup.title;
      }
      if (!titleZh && dup.titleZh) titleZh = dup.titleZh;
      if (authors.length === 0 && dup.authors.length > 0) authors = [...dup.authors];
      if (!year && dup.year) year = dup.year;
      if (!venue && dup.venue) venue = dup.venue;
      if (!arxivId && dup.arxivId) arxivId = dup.arxivId;
      if (!doi && dup.doi) doi = dup.doi;
      if (stateRank(dup.state) > stateRank(state)) state = dup.state;
      for (const t of dup.tags) tagSet.add(t);

      // 3. Merge marks/*.json
      const dupMarks = this.listMarks(dupId);
      for (const mk of dupMarks) {
        const fp = `${mk.page}:${mk.text.trim().toLowerCase()}`;
        if (markFingerprints.has(fp)) continue;
        markFingerprints.add(fp);
        await this.saveMark({
          paperId: keepPaperId,
          kind: mk.kind,
          page: mk.page,
          rects: mk.rects,
          overlayRects: mk.overlayRects,
          text: mk.text,
          color: mk.color,
          note: mk.note,
          translation: mk.translation,
        });
      }

      // 4. Preserve any custom user content from dup NOTES.md
      const dupNotesPath = path.join(this.safeResolve(dupId), 'NOTES.md');
      if (fs.existsSync(dupNotesPath)) {
        const dupMd = fs.readFileSync(dupNotesPath, 'utf8');
        const meaningful = stripFrontmatterAndEmptyTemplate(dupMd);
        if (meaningful.length > 20) {
          const cleanBody = dupMd.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
          extraNoteSections.push(`## 合并自 ${dupId}\n\n${cleanBody}`);
        }
      }

      // 5. Merge per-paper chat history, re-link vault notes referencing duplicate, then soft-delete duplicate
      this.chatStore.mergeThreads(keepPaperId, [dupId]);
      this.rewritePaperIdInVaultNotes(dupId, keepPaperId);
      const trashed = this.trashPaper(dupId, `merged into ${keepPaperId}`);
      trashedItems.push(trashed);
    }

    // Write merged metadata & appended notes to keep/NOTES.md atomically under per-paper lock
    const mergedPaper = await this.writeMutex.runExclusive(
      `paper:${keepPaperId}`,
      async () => {
        const keepNotesPath = path.join(keepAbsDir, 'NOTES.md');
        let keepMd = fs.existsSync(keepNotesPath)
          ? fs.readFileSync(keepNotesPath, 'utf8')
          : `# ${title}\n\n`;
        keepMd = upsertNotesFrontmatter(keepMd, {
          title,
          titleZh,
          authors,
          year,
          venue,
          arxivId,
          doi,
          tags: [...tagSet],
          state,
        });
        if (extraNoteSections.length > 0) {
          keepMd = `${keepMd.trimEnd()}\n\n---\n\n${extraNoteSections.join('\n\n---\n\n')}\n`;
        }
        writeFileAtomicSync(keepNotesPath, keepMd);

        await this.indexSinglePaper(keepPaperId);
        const reloaded = this.getPaper(keepPaperId);
        if (!reloaded) {
          throw new Error(`Failed to reload merged paper: ${keepPaperId}`);
        }
        return reloaded;
      }
    );

    return { mergedPaper, trashedItems };
  }

  // ---- Marks (marks/*.json) ----

  listMarks(paperId: string): PaperMark[] {
    const absDir = this.safeResolve(paperId);
    const marksDir = path.join(absDir, 'marks');
    if (!fs.existsSync(marksDir)) return [];

    const out: PaperMark[] = [];
    const files = fs
      .readdirSync(marksDir)
      .filter((f) => f.toLowerCase().endsWith('.json'))
      .sort();

    for (const file of files) {
      const raw = safeJsonParse<unknown>(
        fs.readFileSync(path.join(marksDir, file), 'utf8'),
        null
      );
      if (!raw) continue;
      const items = Array.isArray(raw) ? raw : [raw];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const m = item as Record<string, unknown>;
        const id =
          typeof m.id === 'string' && m.id
            ? m.id
            : path.basename(file, '.json');
        const page =
          typeof m.page === 'number'
            ? m.page
            : typeof m.pageNum === 'number'
              ? m.pageNum
              : 1;
        const rects: MarkRect[] = Array.isArray(m.rects)
          ? (m.rects as MarkRect[]).filter(
              (r) =>
                r &&
                typeof r.x === 'number' &&
                typeof r.y === 'number' &&
                typeof r.w === 'number' &&
                typeof r.h === 'number'
            )
          : [];
        const overlayRects: MarkRect[] | undefined = Array.isArray(m.overlayRects)
          ? (m.overlayRects as MarkRect[]).filter(
              (r) =>
                r &&
                typeof r.x === 'number' &&
                typeof r.y === 'number' &&
                typeof r.w === 'number' &&
                typeof r.h === 'number'
            )
          : undefined;
        const colorRaw = typeof m.color === 'string' ? m.color : 'yellow';
        const color: HighlightColor = ['yellow', 'green', 'blue', 'pink'].includes(colorRaw)
          ? (colorRaw as HighlightColor)
          : 'yellow';
        const kindRaw = typeof m.kind === 'string' ? m.kind : 'highlight';
        const kind: MarkKind = ['highlight', 'translation', 'note'].includes(kindRaw)
          ? (kindRaw as MarkKind)
          : 'highlight';

        out.push({
          id,
          paperId,
          kind,
          page,
          rects,
          ...(overlayRects && overlayRects.length > 0 ? { overlayRects } : {}),
          text:
            typeof m.text === 'string'
              ? m.text
              : typeof m.quote === 'string'
                ? m.quote
                : '',
          color,
          note: typeof m.note === 'string' ? m.note : undefined,
          translation: typeof m.translation === 'string' ? m.translation : undefined,
          createdAt:
            typeof m.createdAt === 'string' ? m.createdAt : new Date().toISOString(),
          updatedAt:
            typeof m.updatedAt === 'string' ? m.updatedAt : new Date().toISOString(),
        });
      }
    }

    return out.sort((a, b) => a.page - b.page || a.createdAt.localeCompare(b.createdAt));
  }

  async saveMark(input: {
    paperId: string;
    id?: string;
    kind?: MarkKind;
    page: number;
    rects?: MarkRect[];
    overlayRects?: MarkRect[];
    text: string;
    color?: HighlightColor;
    note?: string;
    translation?: string;
  }): Promise<PaperMark> {
    return this.writeMutex.runExclusive(`paper:${input.paperId}`, async () => {
      const absDir = this.safeResolve(input.paperId);
      if (!fs.existsSync(absDir)) {
        throw new Error(`Paper not found: ${input.paperId}`);
      }
      const marksDir = path.join(absDir, 'marks');
      fs.mkdirSync(marksDir, { recursive: true });

      const page = Math.max(1, Math.floor(input.page));
      const normText = (input.text || '')
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
        .trim();

      const boundingBox = (rects: MarkRect[]) => {
        if (!rects || rects.length === 0) return null;
        let x1 = Infinity;
        let y1 = Infinity;
        let x2 = -Infinity;
        let y2 = -Infinity;
        for (const r of rects) {
          x1 = Math.min(x1, r.x);
          y1 = Math.min(y1, r.y);
          x2 = Math.max(x2, r.x + r.w);
          y2 = Math.max(y2, r.y + r.h);
        }
        return { x1, y1, x2, y2, area: Math.max(0, x2 - x1) * Math.max(0, y2 - y1) };
      };

      const rectsOverlapRatio = (a: MarkRect[], b: MarkRect[]): number => {
        const ba = boundingBox(a);
        const bb = boundingBox(b);
        if (!ba || !bb || ba.area <= 0 || bb.area <= 0) return 0;
        const ix = Math.max(0, Math.min(ba.x2, bb.x2) - Math.max(ba.x1, bb.x1));
        const iy = Math.max(0, Math.min(ba.y2, bb.y2) - Math.max(ba.y1, bb.y1));
        const inter = ix * iy;
        const union = ba.area + bb.area - inter;
        return union > 0 ? inter / union : 0;
      };

      let matchedExistingId: string | undefined = input.id;
      if (!matchedExistingId) {
        const pageMarks = this.listMarks(input.paperId).filter((m) => m.page === page);
        for (const m of pageMarks) {
          const mNorm = (m.text || '')
            .toLowerCase()
            .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
            .trim();
          const mTransNorm = (m.translation || '')
            .toLowerCase()
            .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
            .trim();
          const sameText =
            normText.length >= 4 && (mNorm === normText || mTransNorm === normText);
          const highOverlap =
            ((input.rects?.length || 0) > 0 &&
              (m.rects?.length || 0) > 0 &&
              rectsOverlapRatio(input.rects || [], m.rects) >= 0.72) ||
            ((input.overlayRects?.length || 0) > 0 &&
              (m.overlayRects?.length || 0) > 0 &&
              rectsOverlapRatio(input.overlayRects || [], m.overlayRects || []) >= 0.72);
          if (sameText || highOverlap) {
            matchedExistingId = m.id;
            break;
          }
        }
      }

      const now = new Date().toISOString();
      const id =
        matchedExistingId ||
        `mk-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
      const safeFileId = id.replace(/[^a-zA-Z0-9_-]/g, '');
      const filePath = path.join(marksDir, `${safeFileId}.json`);

      let existing: Partial<PaperMark> = {};
      if (fs.existsSync(filePath)) {
        existing = safeJsonParse<Partial<PaperMark>>(fs.readFileSync(filePath, 'utf8'), {});
      }

      const nextOverlayRects =
        input.overlayRects && input.overlayRects.length > 0
          ? input.overlayRects
          : existing.overlayRects;

      const mark: PaperMark = {
        id: safeFileId,
        paperId: input.paperId,
        kind:
          input.kind ?? existing.kind ?? (input.translation ? 'translation' : 'highlight'),
        page,
        rects:
          input.rects && input.rects.length > 0 ? input.rects : existing.rects ?? [],
        ...(nextOverlayRects && nextOverlayRects.length > 0
          ? { overlayRects: nextOverlayRects }
          : {}),
        text: input.text || existing.text || '',
        color: input.color ?? existing.color ?? 'yellow',
        note: input.note !== undefined ? input.note : existing.note,
        translation:
          input.translation !== undefined ? input.translation : existing.translation,
        createdAt: existing.createdAt || now,
        updatedAt: now,
      };

      writeFileAtomicSync(filePath, JSON.stringify(mark, null, 2));
      await this.indexSinglePaper(input.paperId);
      return mark;
    });
  }

  async deleteMark(paperId: string, markId: string): Promise<boolean> {
    return this.writeMutex.runExclusive(`paper:${paperId}`, async () => {
      const absDir = this.safeResolve(paperId);
      const safeFileId = markId.replace(/[^a-zA-Z0-9_-]/g, '');
      const filePath = path.join(absDir, 'marks', `${safeFileId}.json`);
      if (!fs.existsSync(filePath)) return false;
      fs.unlinkSync(filePath);
      await this.indexSinglePaper(paperId);
      return true;
    });
  }

  // ---- Notes & Wikilinks ----

  resolveWikilink(
    rawTarget: string,
    cachedPapers?: PaperRecord[],
    cachedNotes?: VaultNoteSummary[]
  ): WikilinkTarget {
    const [rawPathPart, aliasPart] = rawTarget.split('|');
    const target = rawPathPart.trim().split('#')[0].trim();
    const alias = aliasPart?.trim();
    if (!target) {
      return { raw: rawTarget, alias, resolvedType: 'missing' };
    }

    const targetLower = target.toLowerCase();
    const targetNoExt = targetLower.replace(/\.md$/i, '');

    const papers = cachedPapers ?? this.listPapers();
    const notes = cachedNotes ?? this.listVaultNotes();

    const matches: Array<{ type: 'paper' | 'note'; id: string; title: string }> = [];

    for (const p of papers) {
      const leaf = path.posix.basename(p.paperId).toLowerCase();
      if (
        p.paperId.toLowerCase() === targetLower ||
        leaf === targetNoExt ||
        (p.arxivId && p.arxivId.toLowerCase() === targetNoExt) ||
        p.title.toLowerCase() === targetLower
      ) {
        matches.push({ type: 'paper', id: p.paperId, title: p.title });
      }
    }

    for (const n of notes) {
      const stem = path.posix.basename(n.notePath, '.md').toLowerCase();
      const relNoExt = n.notePath.replace(/\.md$/i, '').toLowerCase();
      if (
        n.notePath.toLowerCase() === targetLower ||
        relNoExt === targetNoExt ||
        stem === targetNoExt ||
        n.title.toLowerCase() === targetLower
      ) {
        matches.push({ type: 'note', id: n.notePath, title: n.title });
      }
    }

    if (matches.length === 1) {
      return {
        raw: rawTarget,
        alias,
        resolvedType: matches[0].type,
        targetId: matches[0].id,
      };
    }
    if (matches.length > 1) {
      return {
        raw: rawTarget,
        alias,
        resolvedType: 'ambiguous',
        candidates: matches,
      };
    }
    return { raw: rawTarget, alias, resolvedType: 'missing' };
  }

  extractWikilinks(markdown: string): WikilinkTarget[] {
    const found = new Map<string, WikilinkTarget>();
    const regex = /\[\[([^\[\]\n]+)\]\]/g;
    const rawTargets: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = regex.exec(markdown)) !== null) {
      const raw = m[1].trim();
      if (!raw || found.has(raw)) continue;
      found.set(raw, { raw, resolvedType: 'missing' });
      rawTargets.push(raw);
    }
    if (rawTargets.length === 0) return [];
    const papers = this.listPapers();
    const notes = this.listVaultNotes();
    for (const raw of rawTargets) {
      found.set(raw, this.resolveWikilink(raw, papers, notes));
    }
    return [...found.values()];
  }

  private buildLinkedPaperBriefs(paperIds: string[]): LinkedPaperBrief[] {
    const seen = new Set<string>();
    const out: LinkedPaperBrief[] = [];
    for (const pid of paperIds) {
      if (!pid || seen.has(pid)) continue;
      seen.add(pid);
      const p = this.getPaper(pid);
      if (p) {
        out.push({
          paperId: p.paperId,
          title: p.title,
          titleZh: p.titleZh || undefined,
          year: p.year,
        });
      }
    }
    return out;
  }

  readNote(params: { paperId?: string; notePath?: string }): NoteDocument {
    if (params.paperId) {
      const paper = this.getPaper(params.paperId);
      if (!paper) throw new Error(`Paper not found: ${params.paperId}`);
      const notesAbs = path.join(this.safeResolve(params.paperId), 'NOTES.md');
      const content = fs.existsSync(notesAbs) ? fs.readFileSync(notesAbs, 'utf8') : '';
      return {
        kind: 'paper_note',
        targetId: params.paperId,
        title: paper.title,
        noteKind: 'general',
        linkedPapers: [
          {
            paperId: paper.paperId,
            title: paper.title,
            titleZh: paper.titleZh || undefined,
            year: paper.year,
          },
        ],
        tags: paper.tags,
        content,
        revision: `rev-${sha256Short(content)}`,
        absPath: notesAbs,
        links: this.extractWikilinks(content),
      };
    }

    if (params.notePath) {
      const normalized = params.notePath.startsWith('notes/')
        ? params.notePath
        : `notes/${params.notePath}`;
      const withExt = normalized.endsWith('.md') ? normalized : `${normalized}.md`;
      const abs = this.safeResolve(withExt);
      const content = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
      const fm = parseNotesFrontmatter(content);
      const heading = content.match(/^#\s+(.+)$/m)?.[1]?.trim();
      const noteKind: NoteKind = fm.kind || inferNoteKindFromPath(withExt);
      const linkRows = this.db
        .prepare('SELECT paper_id FROM note_paper_links WHERE note_path = ? ORDER BY paper_id ASC')
        .all(withExt) as Array<{ paper_id: string }>;
      const linkedIds =
        linkRows.length > 0
          ? linkRows.map((r) => r.paper_id)
          : (fm.papers || [])
              .map((p) => this.resolvePaperRefToId(p) || p)
              .filter(Boolean);
      return {
        kind: 'vault_note',
        targetId: withExt,
        title: fm.title || heading || path.basename(withExt, '.md'),
        noteKind,
        linkedPapers: this.buildLinkedPaperBriefs(linkedIds),
        tags: fm.tags || [],
        content,
        revision: `rev-${sha256Short(content)}`,
        absPath: abs,
        links: this.extractWikilinks(content),
      };
    }

    throw new Error('Specify either paper_id or note_path.');
  }

  async createVaultNote(params: {
    title: string;
    kind?: NoteKind;
    papers?: string[];
    tags?: string[];
    content?: string;
    slug?: string;
  }): Promise<NoteDocument> {
    const title = params.title.trim();
    if (!title) throw new Error('Note title cannot be empty.');
    const kind: NoteKind = normalizeNoteKind(params.kind);
    const subDir = NOTE_KIND_META[kind].dir;
    const baseSlug = slugifyPaperId(params.slug || title);
    const prefix = subDir ? `notes/${subDir}` : 'notes';

    let notePath = `${prefix}/${baseSlug}.md`;
    let abs = this.safeResolve(notePath);
    let suffix = 2;
    while (fs.existsSync(abs)) {
      notePath = `${prefix}/${baseSlug}-${suffix++}.md`;
      abs = this.safeResolve(notePath);
    }

    const canonicalPapers = Array.from(
      new Set(
        (params.papers || [])
          .map((p) => this.resolvePaperRefToId(p) || p.trim())
          .filter(Boolean)
      )
    );
    const tags = Array.from(new Set((params.tags || []).map((t) => t.trim()).filter(Boolean)));
    const today = new Date().toISOString().slice(0, 10);

    let body = (params.content || '').trim();
    if (!body) {
      const paperLines =
        canonicalPapers.length > 0
          ? canonicalPapers.map((pid) => {
              const p = this.getPaper(pid);
              return `- [[${pid}|${p?.title || pid}]]`;
            })
          : ['- '];
      body = `# ${title}\n\n## 关联文献\n\n${paperLines.join('\n')}\n\n## 核心内容\n\n`;
    }

    const finalMarkdown = `${upsertVaultNoteFrontmatter(body, {
      title,
      kind,
      papers: canonicalPapers,
      tags,
      created: today,
      updated: today,
    }).trimEnd()}\n`;

    writeFileAtomicSync(abs, finalMarkdown);
    this.indexSingleVaultNote(notePath, true);
    return this.readNote({ notePath });
  }

  async linkNotePapers(params: {
    notePath: string;
    addPaperIds?: string[];
    removePaperIds?: string[];
    setPaperIds?: string[];
  }): Promise<NoteDocument> {
    const normalized = params.notePath.startsWith('notes/')
      ? params.notePath
      : `notes/${params.notePath}`;
    const withExt = normalized.endsWith('.md') ? normalized : `${normalized}.md`;
    return this.writeMutex.runExclusive(`note:${withExt}`, () => {
      const abs = this.safeResolve(withExt);
      if (!fs.existsSync(abs)) {
        throw new Error(`Note not found: ${withExt}`);
      }

      const raw = fs.readFileSync(abs, 'utf8');
      const fm = parseNotesFrontmatter(raw);
      const currentSet = new Set(
        (fm.papers || []).map((p) => this.resolvePaperRefToId(p) || p.trim()).filter(Boolean)
      );

      if (params.setPaperIds !== undefined) {
        currentSet.clear();
        for (const p of params.setPaperIds) {
          const canonical = this.resolvePaperRefToId(p) || p.trim();
          if (canonical) currentSet.add(canonical);
        }
      } else {
        for (const p of params.addPaperIds || []) {
          const canonical = this.resolvePaperRefToId(p) || p.trim();
          if (canonical) currentSet.add(canonical);
        }
        for (const p of params.removePaperIds || []) {
          const canonical = this.resolvePaperRefToId(p) || p.trim();
          currentSet.delete(canonical);
          currentSet.delete(p.trim());
        }
      }

      const updatedMd = `${upsertVaultNoteFrontmatter(raw, {
        title: fm.title || raw.match(/^#\s+(.+)$/m)?.[1]?.trim() || path.basename(withExt, '.md'),
        kind: fm.kind || inferNoteKindFromPath(withExt),
        papers: [...currentSet],
        tags: fm.tags || [],
        created: fm.created,
        updated: new Date().toISOString().slice(0, 10),
      }).trimEnd()}\n`;

      writeFileAtomicSync(abs, updatedMd);
      this.indexSingleVaultNote(withExt, true);
      return this.readNote({ notePath: withExt });
    });
  }

  async updateNote(params: {
    paperId?: string;
    notePath?: string;
    mode: 'append' | 'replace';
    content: string;
    expectedRevision?: string;
  }): Promise<NoteDocument> {
    const lockKey = params.paperId
      ? `paper:${params.paperId}`
      : params.notePath
        ? `note:${
            (params.notePath.startsWith('notes/')
              ? params.notePath
              : `notes/${params.notePath}`
            ).replace(/(?:\.md)?$/i, '.md')
          }`
        : 'note:unknown';

    return this.writeMutex.runExclusive(lockKey, async () => {
      const doc = this.readNote({ paperId: params.paperId, notePath: params.notePath });

      let nextContent: string;
      if (params.mode === 'append') {
        const sep =
          doc.content.length === 0
            ? ''
            : doc.content.endsWith('\n\n')
              ? ''
              : doc.content.endsWith('\n')
                ? '\n'
                : '\n\n';
        nextContent = `${doc.content}${sep}${params.content.trimEnd()}\n`;
      } else {
        if (params.expectedRevision && params.expectedRevision !== doc.revision) {
          throw new Error(
            `Revision conflict: expected ${params.expectedRevision}, current is ${doc.revision}. Please re-read the note before replacing.`
          );
        }
        nextContent = params.content;
      }

      writeFileAtomicSync(doc.absPath, nextContent);

      if (doc.kind === 'paper_note') {
        await this.indexSinglePaper(doc.targetId);
      } else {
        this.indexSingleVaultNote(doc.targetId, true);
      }

      return this.readNote({ paperId: params.paperId, notePath: params.notePath });
    });
  }

  // ---- Import, Attach PDF & Metadata Refresh ----

  async attachPdfToPaper(
    paperId: string,
    pdfBuf: Buffer,
    options?: {
      enrichMetadata?: {
        title?: string;
        authors?: string[];
        year?: number | null;
        venue?: string;
        arxivId?: string;
        doi?: string;
        tags?: string[];
      };
    }
  ): Promise<PaperRecord> {
    if (!isValidPdfBuffer(pdfBuf)) {
      throw new Error('上传的文件不是有效的 PDF（文件为空或缺少 %PDF 头）。');
    }
    return this.writeMutex.runExclusive(`paper:${paperId}`, async () => {
      const existing = this.getPaper(paperId);
      if (!existing) throw new Error(`Paper not found: ${paperId}`);

      const nextSha256 = sha256Hex(pdfBuf);
      const pdfContentChanged = Boolean(
        (existing.pdfSha256 && existing.pdfSha256 !== nextSha256) ||
          (!existing.pdfSha256 &&
            (existing.hasLayout || existing.hasOverlay || existing.hasPaperMd))
      );

      const absDir = this.safeResolve(paperId);
      const leaf = path.posix.basename(paperId);
      const targetName = existing.pdfFilename || `${leaf}.pdf`;
      const pdfTarget = path.join(absDir, targetName);
      writeFileAtomicSync(pdfTarget, pdfBuf);

      // Blind-spot 4 fix: invalidate stale layout.json, PAPER.md, overlay.*.json, and old cover thumbnail when PDF binary changes
      if (pdfContentChanged) {
        const stalePaths = [
          path.join(absDir, 'source', 'layout.json'),
          path.join(absDir, 'PAPER.md'),
        ];
        for (const sp of stalePaths) {
          if (fs.existsSync(sp)) {
            try {
              fs.unlinkSync(sp);
            } catch {
              // ignore
            }
          }
        }
        const srcDir = path.join(absDir, 'source');
        if (fs.existsSync(srcDir)) {
          for (const f of this.getOverlayDirStats(absDir).files) {
            try {
              fs.unlinkSync(path.join(srcDir, f));
            } catch {
              // ignore
            }
          }
        }
        const oldThumbKey = crypto
          .createHash('sha256')
          .update(`${paperId}::${existing.pdfSha256 || existing.pdfSizeBytes || 0}`)
          .digest('hex')
          .slice(0, 24);
        const oldThumbPath = path.join(this.dataDir, 'thumbs', `${oldThumbKey}.jpg`);
        if (fs.existsSync(oldThumbPath)) {
          try {
            fs.unlinkSync(oldThumbPath);
          } catch {
            // ignore
          }
        }
      }

      if (options?.enrichMetadata) {
        const em = options.enrichMetadata;
        const mergedTags = Array.from(new Set([...existing.tags, ...(em.tags || [])]));
        const notesAbs = path.join(absDir, 'NOTES.md');
        const existingMd = fs.existsSync(notesAbs)
          ? fs.readFileSync(notesAbs, 'utf8')
          : `# ${em.title || existing.title}\n\n`;
        const updatedMd = upsertNotesFrontmatter(existingMd, {
          title: existing.title === leaf && em.title ? em.title : existing.title,
          authors: existing.authors.length > 0 ? existing.authors : em.authors || [],
          year: existing.year ?? em.year ?? null,
          venue: existing.venue || em.venue || '',
          arxivId: existing.arxivId || em.arxivId || '',
          doi: existing.doi || em.doi || '',
          tags: mergedTags,
          state: existing.state,
        });
        writeFileAtomicSync(notesAbs, updatedMd);
      }

      await this.indexSinglePaper(paperId);
      const updated = this.getPaper(paperId);
      if (!updated) throw new Error(`Failed to re-index paper: ${paperId}`);
      return updated;
    });
  }

  async refreshPaperMetadata(
    paperId: string,
    override?: { arxivId?: string; doi?: string; title?: string }
  ): Promise<PaperRecord> {
    const initial = this.getPaper(paperId);
    if (!initial) throw new Error(`Paper not found: ${paperId}`);

    const arxivId = override?.arxivId?.trim() || initial.arxivId;
    const doi = override?.doi?.trim() || initial.doi;
    const titleQuery = override?.title?.trim() || initial.title;

    let fetched = null;
    if (arxivId) {
      fetched = await fetchArxivMetadata(arxivId);
    } else if (doi) {
      fetched = await fetchDoiMetadata(doi);
    } else if (titleQuery) {
      fetched = await searchMetadataByTitle(titleQuery);
    }

    if (!fetched) {
      throw new Error(
        '未能联网匹配到该论文的元数据，请填写准确的 DOI 或 arXiv ID 后重试。'
      );
    }

    return this.writeMutex.runExclusive(`paper:${paperId}`, async () => {
      const existing = this.getPaper(paperId);
      if (!existing) throw new Error(`Paper not found: ${paperId}`);
      const absDir = this.safeResolve(paperId);
      const notesAbs = path.join(absDir, 'NOTES.md');
      const existingMd = fs.existsSync(notesAbs)
        ? fs.readFileSync(notesAbs, 'utf8')
        : `# ${fetched.title}\n\n`;

      const updatedMd = upsertNotesFrontmatter(existingMd, {
        title: fetched.title || existing.title,
        titleZh: existing.titleZh,
        authors: fetched.authors.length > 0 ? fetched.authors : existing.authors,
        year: fetched.year ?? existing.year,
        venue: fetched.venue || existing.venue,
        arxivId: fetched.arxivId || existing.arxivId,
        doi: fetched.doi || existing.doi,
        impactFactor: existing.impactFactor ?? null,
        journalMetrics: existing.journalMetrics ?? null,
        tags: existing.tags,
        state: existing.state,
      });
      writeFileAtomicSync(notesAbs, updatedMd);
      await this.indexSinglePaper(paperId);

      const updated = this.getPaper(paperId);
      if (!updated) throw new Error(`Failed to reload paper after refresh: ${paperId}`);
      return updated;
    });
  }

  async importPaper(params: {
    arxivId?: string;
    doi?: string;
    localPdfPath?: string;
    uploadedPdfBuffer?: Buffer;
    uploadedPdfBase64?: string;
    uploadedFilename?: string;
    topic?: string;
    tags?: string[];
    onDuplicate?: DuplicateResolutionMode;
  }): Promise<ImportResult> {
    const topic = sanitizeTopicPath(params.topic);
    const tags = (params.tags || []).map((t) => t.trim()).filter(Boolean);
    const onDuplicate: DuplicateResolutionMode = params.onDuplicate || 'auto';

    let meta;
    let localBuf: Buffer | null = null;
    let pdfDownloaded = false;

    if (params.arxivId) {
      meta = await fetchArxivMetadata(params.arxivId);
    } else if (params.doi) {
      meta = await fetchDoiMetadata(params.doi);
    } else if (params.localPdfPath) {
      const resolvedSrc = path.resolve(params.localPdfPath);
      if (!fs.existsSync(resolvedSrc)) {
        throw new Error(`Local PDF not found: ${resolvedSrc}`);
      }
      localBuf = fs.readFileSync(resolvedSrc);
      if (!isValidPdfBuffer(localBuf)) {
        throw new Error(`Invalid or empty PDF file: ${resolvedSrc}`);
      }
      meta = await inspectLocalPdfMeta(localBuf, path.basename(resolvedSrc));
    } else if (params.uploadedPdfBuffer || params.uploadedPdfBase64) {
      localBuf = params.uploadedPdfBuffer
        ? Buffer.from(params.uploadedPdfBuffer)
        : Buffer.from(params.uploadedPdfBase64!, 'base64');
      if (!isValidPdfBuffer(localBuf)) {
        throw new Error('上传的文件不是有效的 PDF（文件为空或缺少 %PDF 头）。');
      }
      meta = await inspectLocalPdfMeta(localBuf, params.uploadedFilename || 'paper.pdf');
    } else {
      throw new Error('Provide one of: arxiv_id, doi, local_pdf_path, or uploaded PDF.');
    }

    const localSha = localBuf ? sha256Hex(localBuf) : '';

    // Duplicate detection before creating a new directory
    if (onDuplicate !== 'force_new') {
      const dup = this.findDuplicateMatch({
        doi: meta.doi,
        arxivId: meta.arxivId,
        pdfSha256: localSha,
        title: meta.title,
      });

      if (dup) {
        const existing = dup.existingPaper;
        const existingMissingPdf = !existing.hasPdf || existing.pdfSizeBytes < 64;

        // Auto-attach PDF if existing entry had no PDF and we have a local PDF or downloadable URL
        if (onDuplicate === 'auto' && existingMissingPdf && (localBuf || meta.pdfUrl)) {
          let bufToWrite = localBuf;
          if (!bufToWrite && meta.pdfUrl) {
            const tmpTarget = path.join(
              this.safeResolve(existing.paperId),
              `${path.posix.basename(existing.paperId)}.pdf`
            );
            const ok = await downloadPdfToFile(meta.pdfUrl, tmpTarget);
            if (ok) bufToWrite = fs.readFileSync(tmpTarget);
          }
          if (bufToWrite && isValidPdfBuffer(bufToWrite)) {
            const updated = await this.attachPdfToPaper(existing.paperId, bufToWrite, {
              enrichMetadata: {
                title: meta.title,
                authors: meta.authors,
                year: meta.year,
                venue: meta.venue,
                arxivId: meta.arxivId,
                doi: meta.doi,
                tags,
              },
            });
            return {
              status: 'attached_pdf',
              paper: updated,
              existingPaper: existing,
              matchReason: dup.matchReason,
              pdfDownloaded: true,
              message: `检测到库中已有相同论文「${updated.title}」（此前缺少 PDF），已自动补挂 PDF 并建索引（共 ${updated.pageCount} 页），未产生重复条目。`,
            };
          }
        }

        if (onDuplicate === 'replace') {
          let updated = existing;
          if (localBuf) {
            updated = await this.attachPdfToPaper(existing.paperId, localBuf, {
              enrichMetadata: {
                title: meta.title,
                authors: meta.authors,
                year: meta.year,
                venue: meta.venue,
                arxivId: meta.arxivId,
                doi: meta.doi,
                tags,
              },
            });
            pdfDownloaded = true;
          } else if (meta.pdfUrl) {
            const tmpTarget = path.join(
              this.safeResolve(existing.paperId),
              `.replace-${Date.now()}.pdf.tmp`
            );
            try {
              pdfDownloaded = await downloadPdfToFile(meta.pdfUrl, tmpTarget);
              if (pdfDownloaded && fs.existsSync(tmpTarget)) {
                const downloadedBuf = fs.readFileSync(tmpTarget);
                updated = await this.attachPdfToPaper(existing.paperId, downloadedBuf, {
                  enrichMetadata: {
                    title: meta.title,
                    authors: meta.authors,
                    year: meta.year,
                    venue: meta.venue,
                    arxivId: meta.arxivId,
                    doi: meta.doi,
                    tags,
                  },
                });
              } else {
                updated = await this.updatePaperMetadata({
                  paperId: existing.paperId,
                  title: meta.title || existing.title,
                  authors: meta.authors.length ? meta.authors : existing.authors,
                  year: meta.year ?? existing.year,
                  venue: meta.venue || existing.venue,
                  tags: Array.from(new Set([...existing.tags, ...tags])),
                });
              }
            } finally {
              if (fs.existsSync(tmpTarget)) {
                try {
                  fs.unlinkSync(tmpTarget);
                } catch {
                  // ignore
                }
              }
            }
          } else {
            updated = await this.updatePaperMetadata({
              paperId: existing.paperId,
              title: meta.title || existing.title,
              authors: meta.authors.length ? meta.authors : existing.authors,
              year: meta.year ?? existing.year,
              venue: meta.venue || existing.venue,
              tags: Array.from(new Set([...existing.tags, ...tags])),
            });
          }
          return {
            status: 'replaced_pdf',
            paper: updated,
            existingPaper: existing,
            matchReason: dup.matchReason,
            pdfDownloaded,
            message: `已更新并合并到已有条目「${updated.title}」（${updated.paperId}）。`,
          };
        }

        // Duplicate conflict: let user choose replace / open existing / force new
        return {
          status: 'duplicate_conflict',
          existingPaper: existing,
          matchReason: dup.matchReason,
          pdfDownloaded: false,
          message: `检测到重复论文（按 ${dup.matchReason} 命中已有条目「${existing.title}」）。`,
        };
      }
    }

    // Allocate unique directory slug
    let slug = meta.slug;
    let relDir = topic ? `papers/${topic}/${slug}` : `papers/${slug}`;
    let absDir = this.safeResolve(relDir);
    let suffix = 2;
    while (fs.existsSync(absDir)) {
      slug = `${meta.slug}-${suffix++}`;
      relDir = topic ? `papers/${topic}/${slug}` : `papers/${slug}`;
      absDir = this.safeResolve(relDir);
    }

    fs.mkdirSync(absDir, { recursive: true });

    const pdfTarget = path.join(absDir, `${slug}.pdf`);
    if (localBuf) {
      writeFileAtomicSync(pdfTarget, localBuf);
      pdfDownloaded = true;
    } else if (meta.pdfUrl) {
      pdfDownloaded = await downloadPdfToFile(meta.pdfUrl, pdfTarget);
    }

    const notesPath = path.join(absDir, 'NOTES.md');
    if (!fs.existsSync(notesPath)) {
      const md = buildNotesTemplate({
        title: meta.title,
        authors: meta.authors,
        year: meta.year,
        venue: meta.venue,
        arxivId: meta.arxivId,
        doi: meta.doi,
        abstract: meta.abstract,
        tags,
        state: 'unread',
      });
      writeFileAtomicSync(notesPath, md);
    }

    await this.indexSinglePaper(relDir);
    const paper = this.getPaper(relDir);
    if (!paper) {
      throw new Error(`Failed to index imported paper at ${relDir}`);
    }

    const message = pdfDownloaded
      ? `已导入论文「${paper.title}」到 ${relDir}（共 ${paper.pageCount} 页）。`
      : `已创建论文条目「${paper.title}」（${relDir}），但未能自动下载全文 PDF（可能受限于出版商权限），可直接在阅读器中拖拽补挂本地 PDF。`;

    return { status: 'imported', paper, pdfDownloaded, message };
  }

  async updatePaperMetadata(params: {
    paperId: string;
    title?: string;
    titleZh?: string;
    authors?: string[];
    year?: number | null;
    venue?: string;
    arxivId?: string;
    doi?: string;
    impactFactor?: number | null;
    journalMetrics?: JournalMetrics | null;
    tags?: string[];
    state?: ReadingState;
    topic?: string;
  }): Promise<PaperRecord> {
    return this.writeMutex.runExclusive(`paper:${params.paperId}`, async () => {
      const existing = this.getPaper(params.paperId);
      if (!existing) throw new Error(`Paper not found: ${params.paperId}`);

      let currentPaperId = params.paperId;

      if (params.topic !== undefined) {
        const nextTopic = sanitizeTopicPath(params.topic);
        if (nextTopic !== existing.topic) {
          const leaf = path.posix.basename(currentPaperId);
          const nextPaperId = nextTopic ? `papers/${nextTopic}/${leaf}` : `papers/${leaf}`;
          const srcAbs = this.safeResolve(currentPaperId);
          const dstAbs = this.safeResolve(nextPaperId);
          if (fs.existsSync(dstAbs)) {
            throw new Error(`Target folder already exists: ${nextPaperId}`);
          }
          fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
          fs.renameSync(srcAbs, dstAbs);
          this.rewritePaperIdInVaultNotes(currentPaperId, nextPaperId);
          this.chatStore.migrateThread(currentPaperId, nextPaperId);
          this.removePaperFromIndex(currentPaperId);
          currentPaperId = nextPaperId;
        }
      }

      const absDir = this.safeResolve(currentPaperId);
      const notesAbs = path.join(absDir, 'NOTES.md');
      const existingMd = fs.existsSync(notesAbs)
        ? fs.readFileSync(notesAbs, 'utf8')
        : `# ${params.title || existing.title}\n\n`;

      const updatedMd = upsertNotesFrontmatter(existingMd, {
        title: params.title ?? existing.title,
        titleZh: params.titleZh !== undefined ? params.titleZh : existing.titleZh,
        authors: params.authors ?? existing.authors,
        year: params.year !== undefined ? params.year : existing.year,
        venue: params.venue ?? existing.venue,
        arxivId:
          params.arxivId !== undefined ? normalizeArxivId(params.arxivId) : existing.arxivId,
        doi: params.doi !== undefined ? normalizeDoi(params.doi) : existing.doi,
        impactFactor:
          params.impactFactor !== undefined
            ? params.impactFactor
            : params.journalMetrics?.impactFactor !== undefined
              ? params.journalMetrics.impactFactor
              : existing.impactFactor ?? null,
        journalMetrics:
          params.journalMetrics !== undefined
            ? params.journalMetrics
            : existing.journalMetrics ?? null,
        tags: params.tags ?? existing.tags,
        state: params.state ?? existing.state,
      });
      writeFileAtomicSync(notesAbs, updatedMd);

      await this.indexSinglePaper(currentPaperId);
      const updated = this.getPaper(currentPaperId);
      if (!updated) throw new Error(`Failed to reload updated paper: ${currentPaperId}`);
      return updated;
    });
  }

  getPaperAbsDir(paperId: string): string {
    return this.safeResolve(paperId);
  }

  getPaperLayout(paperId: string): PaperLayout | null {
    const absDir = this.safeResolve(paperId);
    const layoutPath = path.join(absDir, 'source', 'layout.json');
    if (!fs.existsSync(layoutPath)) return null;
    const loaded = safeJsonParse<PaperLayout | null>(
      fs.readFileSync(layoutPath, 'utf8'),
      null
    );
    if (!loaded) return null;
    if ((loaded.version || 1) < 2) {
      const upgraded = normalizePaperLayout(loaded);
      try {
        writeFileAtomicSync(layoutPath, JSON.stringify(upgraded, null, 2));
      } catch {
        // Non-fatal if read-only
      }
      return upgraded;
    }
    return loaded;
  }

  listPaperRegions(
    paperId: string,
    filter?: { kind?: RegionKind; page?: number }
  ): PaperRegion[] {
    const layout = this.getPaperLayout(paperId);
    if (!layout) return [];
    let regions = layout.regions || [];
    if (filter?.kind) {
      regions = regions.filter((r) => r.kind === filter.kind);
    }
    if (filter?.page) {
      regions = regions.filter((r) => r.page === filter.page);
    }
    return regions;
  }

  getPaperRegion(paperId: string, regionId: string): PaperRegion | null {
    const layout = this.getPaperLayout(paperId);
    if (!layout) return null;
    return layout.regions.find((r) => r.id === regionId) || null;
  }

  markPaperHasLayout(paperId: string): void {
    this.db.prepare('UPDATE papers SET has_layout = 1 WHERE paper_id = ?').run(paperId);
  }

  private getOverlayFilePath(absDir: string, targetLang = 'zh-CN'): string {
    const safeLang = (targetLang || 'zh-CN').replace(/[^a-zA-Z0-9_-]/g, '-');
    return path.join(absDir, 'source', `overlay.${safeLang}.json`);
  }

  private getOverlayDirStats(paperAbsDir: string): {
    count: number;
    maxMtimeMs: number;
    files: string[];
  } {
    const srcDir = path.join(paperAbsDir, 'source');
    if (!fs.existsSync(srcDir)) return { count: 0, maxMtimeMs: 0, files: [] };
    try {
      const files = fs
        .readdirSync(srcDir)
        .filter((f) => /^overlay\.[a-zA-Z0-9_-]+\.json$/i.test(f))
        .sort();
      let maxMtime = 0;
      for (const f of files) {
        const st = fs.statSync(path.join(srcDir, f));
        if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
      }
      return { count: files.length, maxMtimeMs: maxMtime, files };
    } catch {
      return { count: 0, maxMtimeMs: 0, files: [] };
    }
  }

  private reindexPaperOverlayChunks(
    paperId: string,
    absDir: string,
    title: string
  ): void {
    this.db
      .prepare("DELETE FROM fts_chunks WHERE source_type = 'overlay_zh' AND source_id = ?")
      .run(paperId);
    const stats = this.getOverlayDirStats(absDir);
    if (stats.count === 0) return;

    const byPage = new Map<number, string[]>();
    for (const filename of stats.files) {
      const doc = safeJsonParse<PaperOverlayDocument | null>(
        fs.readFileSync(path.join(absDir, 'source', filename), 'utf8'),
        null
      );
      if (!doc || !Array.isArray(doc.blocks)) continue;
      for (const blk of doc.blocks) {
        const text = (blk.translation || '').trim();
        if (!text || !Number.isFinite(blk.page) || blk.page < 1) continue;
        const list = byPage.get(blk.page) || [];
        list.push(text);
        byPage.set(blk.page, list);
      }
    }

    const insertFts = this.db.prepare(
      'INSERT INTO fts_chunks (source_type, source_id, title, page_num, mark_id, content) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const sortedPages = [...byPage.keys()].sort((a, b) => a - b);
    for (const pageNum of sortedPages) {
      const combined = (byPage.get(pageNum) || []).join('\n').trim();
      if (combined) {
        insertFts.run('overlay_zh', paperId, title, pageNum, '', combined);
      }
    }
  }

  getPaperOverlay(paperId: string, targetLang = 'zh-CN'): PaperOverlayDocument | null {
    const absDir = this.safeResolve(paperId);
    const filePath = this.getOverlayFilePath(absDir, targetLang);
    if (!fs.existsSync(filePath)) return null;
    const loaded = safeJsonParse<PaperOverlayDocument | null>(
      fs.readFileSync(filePath, 'utf8'),
      null
    );
    if (!loaded || loaded.version !== 1 || !Array.isArray(loaded.blocks)) {
      return null;
    }

    const paper = this.getPaper(paperId);
    // Ensure translationMap is hydrated from all stored blocks for instant layout-upgrade reuse
    const translationMap: Record<string, PaperOverlayTranslationEntry> = {
      ...(loaded.translationMap || {}),
    };
    for (const b of loaded.blocks) {
      if (b.sourceHash && b.translation) {
        translationMap[b.sourceHash] = {
          sourceText: b.sourceText,
          translation: b.translation,
          providerUsed: b.providerUsed || 'cached',
        };
      }
      if (b.fullLogicalSource && b.fullLogicalTranslation) {
        const fullHash = hashOverlaySourceText(b.fullLogicalSource);
        translationMap[fullHash] = {
          sourceText: normalizeOverlaySourceText(b.fullLogicalSource),
          translation: b.fullLogicalTranslation,
          providerUsed: b.providerUsed || 'cached',
        };
      }
    }

    if (paper?.pdfSha256 && loaded.pdfSha256 && loaded.pdfSha256 !== paper.pdfSha256) {
      // PDF file was replaced: clear stale spatial blocks while retaining translationMap
      return {
        ...loaded,
        paperId,
        pdfSha256: paper.pdfSha256,
        translatedPages: [],
        blocks: [],
        translationMap,
      };
    }

    return {
      ...loaded,
      paperId,
      translationMap,
    };
  }

  upsertPaperOverlayBlocks(params: {
    paperId: string;
    targetLang?: string;
    layoutSource: 'local' | 'paddle';
    settingsFingerprint?: string;
    totalPages?: number;
    blocks: PaperOverlayBlock[];
    replacePages?: number[];
    extraTranslations?: Record<string, PaperOverlayTranslationEntry>;
    resetTranslationMap?: boolean;
  }): PaperOverlayDocument {
    const targetLang = params.targetLang || 'zh-CN';
    const absDir = this.safeResolve(params.paperId);
    const paper = this.getPaper(params.paperId);
    if (!paper) {
      throw new Error(`Paper not found: ${params.paperId}`);
    }

    const existing = this.getPaperOverlay(params.paperId, targetLang);
    const nowIso = new Date().toISOString();

    const fingerprintChanged = Boolean(
      params.resetTranslationMap ||
        (existing?.settingsFingerprint &&
          params.settingsFingerprint &&
          existing.settingsFingerprint !== params.settingsFingerprint)
    );

    const translationMap: Record<string, PaperOverlayTranslationEntry> = {
      ...(fingerprintChanged ? {} : existing?.translationMap || {}),
      ...(params.extraTranslations || {}),
    };

    // If upgrading layout source ('local' -> 'paddle') or extractor schema version (v1 -> v2)
    // or changing translation settings fingerprint, drop stale spatial blocks cleanly.
    const layoutChanged = Boolean(
      fingerprintChanged ||
        (existing &&
          (existing.layoutSource !== params.layoutSource ||
            (existing.extractorVersion ?? 1) !== OVERLAY_EXTRACTOR_VERSION))
    );
    const replacePageSet = new Set<number>(params.replacePages || []);
    const incomingById = new Map<string, PaperOverlayBlock>();
    for (const blk of params.blocks) {
      const normSrc = normalizeOverlaySourceText(blk.sourceText);
      const sourceHash = blk.sourceHash || hashOverlaySourceText(normSrc);
      const cleanBlk: PaperOverlayBlock = {
        ...blk,
        sourceText: normSrc,
        sourceHash,
        updatedAt: blk.updatedAt || nowIso,
      };
      incomingById.set(cleanBlk.id, cleanBlk);
      if (cleanBlk.translation) {
        translationMap[sourceHash] = {
          sourceText: normSrc,
          translation: cleanBlk.translation,
          providerUsed: cleanBlk.providerUsed || 'cached',
        };
      }
      if (cleanBlk.fullLogicalSource && cleanBlk.fullLogicalTranslation) {
        const fullNorm = normalizeOverlaySourceText(cleanBlk.fullLogicalSource);
        translationMap[hashOverlaySourceText(fullNorm)] = {
          sourceText: fullNorm,
          translation: cleanBlk.fullLogicalTranslation,
          providerUsed: cleanBlk.providerUsed || 'cached',
        };
      }
    }

    const mergedBlocks: PaperOverlayBlock[] = [];
    if (existing && !layoutChanged) {
      for (const prev of existing.blocks) {
        if (replacePageSet.has(prev.page)) continue;
        if (incomingById.has(prev.id)) continue;
        mergedBlocks.push(prev);
      }
    }
    for (const blk of incomingById.values()) {
      mergedBlocks.push(blk);
    }

    mergedBlocks.sort(
      (a, b) =>
        a.page - b.page ||
        (a.order ?? 0) - (b.order ?? 0) ||
        a.bbox.y - b.bbox.y ||
        a.bbox.x - b.bbox.x
    );

    const translatedPages = Array.from(
      new Set([
        ...(existing && !layoutChanged ? existing.translatedPages || [] : []),
        ...replacePageSet,
        ...mergedBlocks.map((b) => b.page),
      ])
    )
      .filter((p) => Number.isFinite(p) && p >= 1)
      .sort((a, b) => a - b);

    const doc: PaperOverlayDocument = {
      version: 1,
      extractorVersion: OVERLAY_EXTRACTOR_VERSION,
      settingsFingerprint:
        params.settingsFingerprint || existing?.settingsFingerprint,
      paperId: params.paperId,
      pdfSha256: paper.pdfSha256 || existing?.pdfSha256 || '',
      targetLang,
      layoutSource: params.layoutSource,
      translatedPages,
      totalPages: params.totalPages || paper.pageCount || existing?.totalPages || 0,
      updatedAt: nowIso,
      blocks: mergedBlocks,
      translationMap,
    };

    const filePath = this.getOverlayFilePath(absDir, targetLang);
    writeFileAtomicSync(filePath, JSON.stringify(doc, null, 2));

    const stats = this.getOverlayDirStats(absDir);
    this.reindexPaperOverlayChunks(params.paperId, absDir, paper.title);
    this.db
      .prepare(
        'UPDATE papers SET has_overlay = ?, overlay_mtime_ms = ?, updated_at = ? WHERE paper_id = ?'
      )
      .run(stats.count > 0 ? 1 : 0, stats.maxMtimeMs, nowIso, params.paperId);
    this.papersMutationVersion++;

    return doc;
  }

  clearPaperOverlay(
    paperId: string,
    targetLang?: string
  ): { cleared: boolean; remainingCount: number } {
    const absDir = this.safeResolve(paperId);
    const paper = this.getPaper(paperId);
    const srcDir = path.join(absDir, 'source');
    let cleared = false;

    if (fs.existsSync(srcDir)) {
      if (targetLang) {
        const filePath = this.getOverlayFilePath(absDir, targetLang);
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
          cleared = true;
        }
      } else {
        for (const f of this.getOverlayDirStats(absDir).files) {
          fs.unlinkSync(path.join(srcDir, f));
          cleared = true;
        }
      }
    }

    const stats = this.getOverlayDirStats(absDir);
    this.reindexPaperOverlayChunks(paperId, absDir, paper?.title || path.basename(paperId));
    this.db
      .prepare('UPDATE papers SET has_overlay = ?, overlay_mtime_ms = ? WHERE paper_id = ?')
      .run(stats.count > 0 ? 1 : 0, stats.maxMtimeMs, paperId);
    this.papersMutationVersion++;

    return { cleared, remainingCount: stats.count };
  }

  clearAllPaperOverlays(): number {
    let clearedFiles = 0;
    for (const p of this.listPapers()) {
      try {
        const absDir = this.safeResolve(p.paperId);
        const files = this.getOverlayDirStats(absDir).files;
        if (files.length === 0) continue;
        this.clearPaperOverlay(p.paperId);
        clearedFiles += files.length;
      } catch {
        // ignore missing directories
      }
    }
    return clearedFiles;
  }

  saveRegionImage(
    paperId: string,
    regionId: string,
    dataUri: string
  ): { relPath: string } {
    const match = dataUri.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match) {
      throw new Error('Invalid image data URI.');
    }
    const ext = match[1].toLowerCase() === 'png' ? 'png' : 'jpg';
    const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (buf.byteLength < 64 || buf.byteLength > 10 * 1024 * 1024) {
      throw new Error('Region image size out of bounds.');
    }
    const absDir = this.safeResolve(paperId);
    const regionsDir = path.join(absDir, 'assets', 'regions');
    fs.mkdirSync(regionsDir, { recursive: true });
    const safeId = regionId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const relPath = `assets/regions/${safeId}.${ext}`;
    writeFileAtomicSync(path.join(absDir, relPath), buf);

    // Persist imageRelPath into layout.json if missing so standalone views & Obsidian reuse it
    const layoutPath = path.join(absDir, 'source', 'layout.json');
    if (fs.existsSync(layoutPath)) {
      const layout = safeJsonParse<PaperLayout | null>(
        fs.readFileSync(layoutPath, 'utf8'),
        null
      );
      if (layout) {
        const reg = layout.regions.find((r) => r.id === regionId);
        if (reg && !reg.imageRelPath) {
          reg.imageRelPath = relPath;
          try {
            writeFileAtomicSync(layoutPath, JSON.stringify(layout, null, 2));
          } catch {
            // non-fatal
          }
        }
      }
    }
    return { relPath };
  }

  // ---- PDF Binary Chunk Streaming & Assets ----

  getPdfInfo(
    paperId: string,
    chunkSize = 400_000
  ): {
    paperId: string;
    filename: string;
    pdfSha256: string;
    totalBytes: number;
    chunkSize: number;
    totalChunks: number;
    pageCount: number;
  } {
    const paper = this.getPaper(paperId);
    if (!paper || !paper.pdfAbsPath || !fs.existsSync(paper.pdfAbsPath)) {
      throw new Error(`PDF not found for paper: ${paperId}`);
    }
    const stat = fs.statSync(paper.pdfAbsPath);
    if (stat.size < 64) {
      throw new Error(`PDF file is empty or corrupted (${stat.size} bytes): ${paper.pdfFilename}`);
    }
    return {
      paperId,
      filename: paper.pdfFilename,
      pdfSha256: paper.pdfSha256 || '',
      totalBytes: stat.size,
      chunkSize,
      totalChunks: Math.max(1, Math.ceil(stat.size / chunkSize)),
      pageCount: paper.pageCount,
    };
  }

  readPdfChunk(
    paperId: string,
    chunkIndex: number,
    chunkSize = 400_000
  ): { chunkIndex: number; totalChunks: number; dataBase64: string } {
    const info = this.getPdfInfo(paperId, chunkSize);
    if (chunkIndex < 0 || chunkIndex >= info.totalChunks) {
      throw new Error(`Chunk index out of range: ${chunkIndex}`);
    }
    const paper = this.getPaper(paperId)!;
    const offset = chunkIndex * chunkSize;
    const length = Math.min(chunkSize, info.totalBytes - offset);
    const buf = Buffer.alloc(length);
    const fd = fs.openSync(paper.pdfAbsPath, 'r');
    try {
      fs.readSync(fd, buf, 0, length, offset);
    } finally {
      fs.closeSync(fd);
    }
    return {
      chunkIndex,
      totalChunks: info.totalChunks,
      dataBase64: buf.toString('base64'),
    };
  }

  readAssetDataUri(
    baseVaultRelDir: string,
    relAssetPath: string
  ): {
    mimeType: string;
    dataUri: string;
  } {
    let decoded = relAssetPath;
    try {
      decoded = decodeURIComponent(relAssetPath);
    } catch {
      // keep raw
    }
    const cleaned = decoded.replace(/^\/+/, '').replace(/^\.\//, '');
    const candidates: string[] = [
      path.posix.normalize(path.posix.join(baseVaultRelDir, decoded)),
    ];
    if (cleaned.startsWith('papers/') || cleaned.startsWith('notes/')) {
      candidates.push(path.posix.normalize(cleaned));
    }

    let abs = '';
    for (const cand of candidates) {
      try {
        const resolved = this.safeResolve(cand);
        if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
          abs = resolved;
          break;
        }
      } catch {
        // try next candidate
      }
    }
    if (!abs) {
      throw new Error(`Asset not found: ${candidates[0]}`);
    }
    const ext = path.extname(abs).toLowerCase();
    const mimeMap: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.svg': 'image/svg+xml',
    };
    const mimeType = mimeMap[ext] || 'application/octet-stream';
    const b64 = fs.readFileSync(abs).toString('base64');
    return { mimeType, dataUri: `data:${mimeType};base64,${b64}` };
  }
}
