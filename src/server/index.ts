#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import type {
  AiEngineProvider,
  BootstrapPayload,
  CliEngineKind,
  DuplicateResolutionMode,
  NoteKind,
  PaperOverlayBlock,
  PaperOverlayTranslationEntry,
  PaperRecord,
  ParseJobStatus,
  ReadingState,
  RegionKind,
  ResearchSkillId,
  SkillInterviewAnswer,
} from '../shared/types.js';
import { ConfigStore, resolveDataDir } from './config.js';
import {
  CliInstallManager,
  launchCliTerminalLogin,
  summarizeAiEngine,
  testAiEngineConnection,
} from './ai-engine.js';
import { SkillJobManager, prepareSkillInterview } from './skill-runner.js';
import {
  SkillStore,
  adaptExternalSkillWithAi,
  generateSkillFromInterview,
  getSkillProtocolTemplate,
  prepareSkillCreatorInterview,
  validateSkillMarkdown,
} from './skill-store.js';
import {
  PaperChatStore,
  WORKBENCH_CHAT_THREAD_ID,
  askPaperChat,
  askWorkbenchChat,
  saveChatAsQaNote,
} from './paper-chat.js';
import {
  buildAndSaveLayoutFromPaddleJsonl,
  downloadPaddleJsonl,
  pollPaddleOcrJob,
  submitPaddleOcrJob,
} from './paddle-parser.js';
import {
  isPredominantlyChinese,
  translateOverlayText,
  translatePaperTitle,
  translateText,
} from './translator.js';
import {
  hashOverlaySourceText,
  normalizeOverlaySourceText,
  splitTranslationAcrossBoxes,
} from '../shared/overlay-hash.js';
import {
  TranslationCache,
  buildTranslationCacheKey,
  resolveEffectiveModelKey,
} from './translation-cache.js';
import {
  clearUnifiedCache,
  getUnifiedCacheOverview,
  pruneThumbnailCache,
} from './cache-manager.js';
import { EasyScholarClient } from './easyscholar.js';
import { generateAutoTagsForPaper } from './auto-tagger.js';
import { installAcademicFont, listInstallableFonts } from './font-manager.js';
import { PluginUpdater } from './updater.js';
import { VaultEngine } from './vault.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const APP_URI = 'ui://paper-read/app.html';
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';

interface UploadSession {
  uploadId: string;
  filename: string;
  totalBytes: number;
  totalChunks: number;
  chunks: Array<Buffer | null>;
  createdAt: number;
}

function parseCliArgs(argv: string[]): { dataDir?: string; vault?: string } {
  let dataDir: string | undefined;
  let vault: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) dataDir = arg.slice('--data-dir='.length);
    else if (arg.startsWith('--data_dir=')) dataDir = arg.slice('--data_dir='.length);
    else if ((arg === '--data-dir' || arg === '--data_dir') && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (arg.startsWith('--vault=')) {
      vault = arg.slice('--vault='.length);
    } else if (arg === '--vault' && argv[i + 1]) {
      vault = argv[++i];
    }
  }
  return { dataDir, vault };
}

function resolveAppHtmlPath(): string {
  if (process.env.PAPERREAD_APP_HTML) {
    return path.resolve(process.env.PAPERREAD_APP_HTML);
  }
  return path.resolve(__dirname, '../ui/index.html');
}

function okResult(text: string, structured?: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text }],
    ...(structured ? { structuredContent: structured } : {}),
  };
}

function errResult(message: string) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  };
}

export function createPaperReadServer(options?: {
  dataDir?: string;
  vaultPath?: string;
}) {
  const dataDir = resolveDataDir(options?.dataDir);
  const configStore = new ConfigStore(dataDir);
  if (options?.vaultPath) {
    configStore.update({ vaultPath: options.vaultPath });
  }

  const vault = new VaultEngine(dataDir, configStore.get().vaultPath);
  const skillStore = new SkillStore(configStore.get().vaultPath);
  const paperChatStore = new PaperChatStore(configStore.get().vaultPath);
  const translationCache = new TranslationCache(dataDir);
  const easyScholar = new EasyScholarClient(dataDir);
  const updater = new PluginUpdater(configStore);

  const enrichPaperWithEasyScholar = async (
    paper: PaperRecord,
    forceRefresh = false
  ): Promise<PaperRecord> => {
    const key = configStore.get().easyscholar?.secretKey?.trim();
    if (!key || !paper.venue?.trim()) return paper;
    try {
      const { metrics } = await easyScholar.queryVenue(paper.venue, key, forceRefresh);
      if (!metrics) return paper;
      return await vault.updatePaperMetadata({
        paperId: paper.paperId,
        impactFactor: metrics.impactFactor ?? null,
        journalMetrics: metrics,
      });
    } catch {
      return paper;
    }
  };
  const uploadSessions = new Map<string, UploadSession>();
  const parseJobs = new Map<string, ParseJobStatus>();
  const inFlightTitleTranslations = new Map<
    string,
    Promise<{ paper: PaperRecord; translated: boolean; providerUsed?: string }>
  >();
  const inFlightAutoTags = new Map<
    string,
    Promise<{ paper: PaperRecord; tags: string[]; updated: boolean; source: string }>
  >();
  let initialScanPromise: Promise<void> | null = null;

  const translateAndPersistPaperTitle = async (
    paperId: string,
    force = false
  ): Promise<{ paper: PaperRecord; translated: boolean; providerUsed?: string }> => {
    await ensureScanned();
    const existing = vault.getPaper(paperId);
    if (!existing) {
      throw new Error(`Paper not found: ${paperId}`);
    }
    if (!force && existing.titleZh?.trim()) {
      return { paper: existing, translated: false };
    }
    if (isPredominantlyChinese(existing.title)) {
      return { paper: existing, translated: false, providerUsed: 'native' };
    }

    const dedupKey = `${paperId}::${force ? 'force' : 'auto'}`;
    const pending = inFlightTitleTranslations.get(dedupKey);
    if (pending) return pending;

    const job = (async () => {
      const cfg = configStore.get().translation;
      const modelKey = resolveEffectiveModelKey(cfg);
      const cacheKey = buildTranslationCacheKey({
        text: existing.title,
        targetLang: (cfg.targetLang || 'zh-CN').toLowerCase().startsWith('zh')
          ? cfg.targetLang || 'zh-CN'
          : 'zh-CN',
        modelKey: `title:${modelKey}`,
      });
      const res = await translationCache.getOrCompute({
        cacheKey,
        modelKey: `title:${modelKey}`,
        forceRefresh: force,
        compute: () => translatePaperTitle(existing.title, cfg),
      });
      const nextTitleZh = res.translation.trim();
      if (!nextTitleZh || nextTitleZh === existing.title) {
        return { paper: existing, translated: false, providerUsed: res.providerUsed };
      }
      const updated = await vault.updatePaperMetadata({
        paperId: existing.paperId,
        titleZh: nextTitleZh,
      });
      return { paper: updated, translated: true, providerUsed: res.providerUsed };
    })().finally(() => {
      inFlightTitleTranslations.delete(dedupKey);
    });

    inFlightTitleTranslations.set(dedupKey, job);
    return job;
  };

  const autoTagAndPersistPaper = async (
    paperId: string,
    force = false
  ): Promise<{ paper: PaperRecord; tags: string[]; updated: boolean; source: string }> => {
    await ensureScanned();
    const existing = vault.getPaper(paperId);
    if (!existing) {
      throw new Error(`Paper not found: ${paperId}`);
    }
    if (!force && existing.tags.length > 0) {
      return { paper: existing, tags: existing.tags, updated: false, source: 'existing' };
    }

    const dedupKey = `${paperId}::${force ? 'force' : 'auto'}`;
    const pending = inFlightAutoTags.get(dedupKey);
    if (pending) return pending;

    const job = (async () => {
      const res = await generateAutoTagsForPaper({
        vault,
        settings: configStore.get(),
        paper: existing,
      });
      if (res.tags.length === 0) {
        return { paper: existing, tags: existing.tags, updated: false, source: res.source };
      }
      const updated = await vault.updatePaperMetadata({
        paperId: existing.paperId,
        tags: res.tags,
      });
      return { paper: updated, tags: updated.tags, updated: true, source: res.source };
    })().finally(() => {
      inFlightAutoTags.delete(dedupKey);
    });

    inFlightAutoTags.set(dedupKey, job);
    return job;
  };

  const startParseJob = async (
    paperId: string,
    force = false
  ): Promise<{ jobStatus: ParseJobStatus; cachedLayout?: ReturnType<VaultEngine['getPaperLayout']> }> => {
    await ensureScanned();
    const paper = vault.getPaper(paperId);
    if (!paper) throw new Error(`Paper not found: ${paperId}`);
    if (!paper.hasPdf || !paper.pdfAbsPath) {
      throw new Error(`Paper "${paper.title}" does not have a valid PDF to parse.`);
    }

    if (!force) {
      const cached = vault.getPaperLayout(paperId);
      if (cached) {
        const doneStatus: ParseJobStatus = {
          paperId,
          status: 'done',
          model: cached.model,
          extractedPages: cached.pageCount,
          totalPages: cached.pageCount,
          message: '已加载本地缓存版面解析结果。',
        };
        parseJobs.set(paperId, doneStatus);
        return { jobStatus: doneStatus, cachedLayout: cached };
      }
    }

    const existingJob = parseJobs.get(paperId);
    if (
      existingJob &&
      (existingJob.status === 'pending' ||
        existingJob.status === 'running' ||
        existingJob.status === 'saving')
    ) {
      return { jobStatus: existingJob };
    }

    const parserCfg = configStore.get().parser;
    const submitted = await submitPaddleOcrJob(paper.pdfAbsPath, parserCfg);
    const jobStatus: ParseJobStatus = {
      paperId,
      status: 'pending',
      jobId: submitted.jobId,
      model: submitted.model,
      extractedPages: 0,
      totalPages: paper.pageCount || undefined,
      message: `已提交百度 ${submitted.model} 解析任务...`,
    };
    parseJobs.set(paperId, jobStatus);
    return { jobStatus };
  };

  const pollParseJobOnce = async (
    paperId: string
  ): Promise<{ jobStatus: ParseJobStatus; layout?: ReturnType<VaultEngine['getPaperLayout']> }> => {
    const cur = parseJobs.get(paperId);
    if (!cur || !cur.jobId) {
      const cached = vault.getPaperLayout(paperId);
      if (cached) {
        return {
          jobStatus: {
            paperId,
            status: 'done',
            model: cached.model,
            extractedPages: cached.pageCount,
            totalPages: cached.pageCount,
          },
          layout: cached,
        };
      }
      return { jobStatus: { paperId, status: 'idle' } };
    }

    if (cur.status === 'done') {
      return { jobStatus: cur, layout: vault.getPaperLayout(paperId) };
    }
    if (cur.status === 'failed' || cur.status === 'saving') {
      return { jobStatus: cur };
    }

    const token = configStore.get().parser.accessToken;
    const polled = await pollPaddleOcrJob(cur.jobId, token);

    if (polled.state === 'failed') {
      const failed: ParseJobStatus = {
        ...cur,
        status: 'failed',
        error: polled.errorMsg || '百度 PaddleOCR 解析失败',
      };
      parseJobs.set(paperId, failed);
      return { jobStatus: failed };
    }

    if (polled.state === 'success') {
      if (!polled.jsonlUrl) {
        const failed: ParseJobStatus = {
          ...cur,
          status: 'failed',
          error: '解析完成但未返回结果文件链接 (jsonUrl/jsonlUrl)。',
        };
        parseJobs.set(paperId, failed);
        return { jobStatus: failed };
      }
      const savingStatus: ParseJobStatus = {
        ...cur,
        status: 'saving',
        extractedPages: polled.extractedPages ?? cur.totalPages,
        totalPages: polled.totalPages ?? cur.totalPages,
        message: '正在下载解析结果、裁切表图并更新全文索引...',
      };
      parseJobs.set(paperId, savingStatus);

      try {
        const jsonlText = await downloadPaddleJsonl(polled.jsonlUrl);
        const { layout } = await buildAndSaveLayoutFromPaddleJsonl({
          paperId,
          paperAbsDir: vault.getPaperAbsDir(paperId),
          model: cur.model || configStore.get().parser.model,
          jsonlText,
        });
        await vault.indexSinglePaper(paperId);
        const doneStatus: ParseJobStatus = {
          ...cur,
          status: 'done',
          extractedPages: layout.pageCount,
          totalPages: layout.pageCount,
          message: `解析完成：识别 ${layout.summary.figures} 张图、${layout.summary.tables} 张表、${layout.summary.formulas} 个公式、${layout.summary.paragraphs} 个段落。`,
        };
        parseJobs.set(paperId, doneStatus);
        return { jobStatus: doneStatus, layout };
      } catch (err) {
        const failed: ParseJobStatus = {
          ...cur,
          status: 'failed',
          error: err instanceof Error ? err.message : String(err),
        };
        parseJobs.set(paperId, failed);
        return { jobStatus: failed };
      }
    }

    const running: ParseJobStatus = {
      ...cur,
      status: polled.state,
      extractedPages: polled.extractedPages ?? cur.extractedPages,
      totalPages: polled.totalPages ?? cur.totalPages,
      message:
        polled.totalPages && polled.extractedPages !== undefined
          ? `百度解析中（${polled.extractedPages} / ${polled.totalPages} 页）...`
          : '百度解析队列处理中...',
    };
    parseJobs.set(paperId, running);
    return { jobStatus: running };
  };

  const pruneExpiredUploads = () => {
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [id, sess] of uploadSessions.entries()) {
      if (sess.createdAt < cutoff) uploadSessions.delete(id);
    }
  };

  const skillJobs = new SkillJobManager();
  const cliInstaller = new CliInstallManager();

  const thumbsDir = path.join(dataDir, 'thumbs');
  const resolveThumbFilename = (paper: PaperRecord): string => {
    const key = crypto
      .createHash('sha256')
      .update(`${paper.paperId}::${paper.pdfSha256 || paper.pdfSizeBytes || 0}`)
      .digest('hex')
      .slice(0, 24);
    return `${key}.jpg`;
  };
  const resolveThumbPath = (paper: PaperRecord): string =>
    path.join(thumbsDir, resolveThumbFilename(paper));

  const pruneOrphanThumbnails = () => {
    try {
      const valid = new Set(
        vault
          .listPapers()
          .filter((p) => p.hasPdf)
          .map((p) => resolveThumbFilename(p))
      );
      pruneThumbnailCache(thumbsDir, { validFilenames: valid });
    } catch {
      // non-fatal background maintenance
    }
  };

  const ensureScanned = async (opts?: { allowStaleBackground?: boolean }) => {
    if (!initialScanPromise) {
      initialScanPromise = vault
        .rescan()
        .then(() => {
          pruneOrphanThumbnails();
        })
        .catch(() => undefined);
      // Stale-while-revalidate: if SQLite already has indexed papers, paint UI immediately (~5ms)
      // while incremental disk rescan & thumbnail pruning run silently in the background!
      if (opts?.allowStaleBackground && vault.hasIndexedPapers()) {
        return;
      }
    }
    if (opts?.allowStaleBackground && vault.hasIndexedPapers()) {
      return;
    }
    await initialScanPromise;
  };

  const buildBootstrap = async (
    mode: 'library' | 'reader',
    activeCommand?: BootstrapPayload['activeCommand']
  ): Promise<BootstrapPayload> => {
    await ensureScanned({ allowStaleBackground: true });
    const papers = vault.listPapers();
    const trash = vault.listTrash();
    const dupGroups = vault.findDuplicates();
    return {
      mode,
      settings: configStore.getPublic(),
      vaultExists: vault.vaultExists(),
      agenteroCatalogDetected: vault.isAgenteroCatalogDetected(),
      papers,
      topics: vault.listTopics(),
      allTags: vault.listAllTags(),
      notes: vault.listVaultNotes(),
      trashCount: trash.length,
      duplicateGroupCount: dupGroups.length,
      updateStatus: updater.getStatus(),
      aiEngineSummary: summarizeAiEngine(configStore.get(), { probeVersions: false }),
      skills: skillStore.listAllSkills(),
      activeCommand,
    };
  };

  const server = new McpServer({
    name: 'paper-read',
    version: '1.21.0',
  });

  // ---- UI Resource ----
  server.registerResource(
    'PaperRead UI',
    APP_URI,
    {
      description: 'PaperRead interactive PDF reader, notes, and Agentero Vault UI.',
      mimeType: APP_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => {
      const htmlPath = resolveAppHtmlPath();
      if (!fs.existsSync(htmlPath)) {
        throw new Error(`PaperRead UI bundle missing at ${htmlPath}. Run npm run build.`);
      }
      const html = fs.readFileSync(htmlPath, 'utf8');
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: APP_MIME_TYPE,
            text: html,
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
        ],
      };
    }
  );

  // ---- UI Entrypoint Tools ----

  server.registerTool(
    'open_paper_library',
    {
      title: 'PaperRead',
      description:
        'Open the PaperRead full-page research library dashboard (papers, topics, tags, full-text search, cross-paper notes, duplicates, trash, import, and settings).',
      inputSchema: {
        query: z.string().optional().describe('Optional initial search query'),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [{ type: 'global', title: 'PaperRead' }],
        },
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const papersCount = vault.listPapers().length;
        const notesCount = vault.listVaultNotes().length;
        const activeCommand = args?.query
          ? { query: args.query, tab: 'library' as const, nonce: String(Date.now()) }
          : undefined;
        const summary = `PaperRead Vault (${configStore.get().vaultPath}): ${papersCount} papers, ${notesCount} cross-paper notes.`;
        // Keep trajectory CallToolResult ultra-lean (~200 B); UI hydrates full state via app_get_bootstrap.
        return okResult(summary, {
          mode: 'library',
          ...(activeCommand ? { activeCommand } : {}),
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'open_paper_reader',
    {
      title: 'PaperRead',
      description:
        'Open or update the PaperRead side-pane PDF reader & notes workspace. Call with paper_id and optional page/highlight_id to jump the user directly to a cited passage.',
      inputSchema: {
        paper_id: z
          .string()
          .optional()
          .describe('Vault-relative paper ID, e.g. "papers/llm/1706.03762"'),
        note_path: z
          .string()
          .optional()
          .describe('Optional cross-paper note path under notes/, e.g. "notes/survey.md"'),
        page: z.number().int().min(1).optional().describe('1-indexed PDF page to jump to'),
        highlight_id: z.string().optional().describe('Optional mark/highlight ID to pulse'),
        region_id: z
          .string()
          .optional()
          .describe('Optional parsed layout region ID (e.g. "p3-fig-1") to focus'),
        tab: z
          .enum(['pdf', 'notes', 'marks', 'regions', 'chat', 'library'])
          .optional()
          .describe('Optional panel tab to focus'),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            {
              type: 'aux_pane',
              title: 'PaperRead',
              hideFloatingComposer: true,
            },
          ],
        },
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        let targetPage = args?.page;
        if (!targetPage && args?.paper_id && args?.region_id) {
          const reg = vault.getPaperRegion(args.paper_id, args.region_id);
          if (reg) targetPage = reg.page;
        }
        if (args?.paper_id) {
          configStore.update({
            lastOpenedPaperId: args.paper_id,
            lastOpenedPage: targetPage || 1,
          });
        }
        const activeCommand = {
          paperId: args?.paper_id,
          notePath: args?.note_path,
          page: targetPage,
          highlightId: args?.highlight_id,
          regionId: args?.region_id,
          tab: args?.tab,
          nonce: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        };

        let summary = `Opened PaperRead (${vault.listPapers().length} papers in vault).`;
        if (args?.paper_id) {
          const p = vault.getPaper(args.paper_id);
          summary = p
            ? `Opened "${p.title}" (${p.paperId})${args.page ? ` at page ${args.page}` : ''}${args.note_path ? ` with linked note ${args.note_path}` : ''}.`
            : `Paper "${args.paper_id}" was not found in the vault.`;
        } else if (args?.note_path) {
          summary = `Opened vault note "${args.note_path}".`;
        }
        // Keep trajectory CallToolResult ultra-lean; UI hydrates full state via APP_ONLY app_get_bootstrap.
        return okResult(summary, {
          mode: 'reader',
          activeCommand,
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  // ---- Model + App Knowledge Base Tools ----

  server.registerTool(
    'search_vault',
    {
      title: 'Search PaperRead Vault',
      description:
        'Full-text search across all PDF pages, PAPER.md, NOTES.md, highlights/translations (marks), and cross-paper notes. Returns ranked excerpts with exact page citations (paper_id#pN).',
      inputSchema: {
        query: z.string().min(1).describe('Search keywords or phrase'),
        scope: z
          .enum(['all', 'papers', 'notes', 'marks'])
          .optional()
          .describe('Limit search scope (default: all)'),
        paper_id: z.string().optional().describe('Restrict search to one paper_id'),
        topic: z.string().optional().describe('Restrict search to a topic folder'),
        limit: z.number().int().min(1).max(50).optional().describe('Max hits (default: 15)'),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const hits = vault.search({
          query: args.query,
          scope: args.scope,
          paperId: args.paper_id,
          topic: args.topic,
          limit: args.limit,
        });
        const lines =
          hits.length === 0
            ? [`No matches for "${args.query}".`]
            : hits.map(
                (h, i) =>
                  `${i + 1}. [${h.sourceType}] ${h.title} (${h.cite})\n   ${h.snippet}`
              );
        return okResult(lines.join('\n'), { query: args.query, hits });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'list_papers',
    {
      title: 'List Papers',
      description:
        'List papers in the PaperRead Vault with optional topic, reading state, tag, or metadata filter.',
      inputSchema: {
        topic: z.string().optional(),
        state: z.enum(['unread', 'reading', 'done']).optional(),
        tag: z.string().optional(),
        query: z.string().optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const papers = vault.listPapers({
          topic: args?.topic,
          state: args?.state as ReadingState | undefined,
          tag: args?.tag,
          query: args?.query,
        });
        const text =
          papers.length === 0
            ? 'No matching papers found.'
            : papers
                .map(
                  (p) =>
                    `- ${p.paperId} | [${p.state}] ${p.title}${p.year ? ` (${p.year})` : ''}${
                      p.tags.length ? ` | tags: ${p.tags.join(', ')}` : ''
                    } | ${p.hasPdf ? `${p.pageCount}p` : 'NO PDF'}`
                )
                .join('\n');
        return okResult(text, { count: papers.length, papers });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'get_paper',
    {
      title: 'Get Paper Metadata',
      description:
        'Get full metadata, tags, state, PDF status, marks count, and notes path for a specific paper_id.',
      inputSchema: {
        paper_id: z.string().min(1),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const paper = vault.getPaper(args.paper_id);
        if (!paper) return errResult(`Paper not found: ${args.paper_id}`);
        const marks = vault.listMarks(args.paper_id);
        const linkedNotes = vault.listVaultNotes({ paperId: args.paper_id });
        const text = [
          `Title: ${paper.title}`,
          `ID: ${paper.paperId}`,
          `Authors: ${paper.authors.join(', ') || '(unknown)'}`,
          `Year/Venue: ${paper.year || '?'} / ${paper.venue || '-'}`,
          `arXiv: ${paper.arxivId || '-'} | DOI: ${paper.doi || '-'}`,
          `State: ${paper.state} | Tags: ${paper.tags.join(', ') || '-'}`,
          `PDF: ${paper.hasPdf ? `${paper.pdfFilename} (${paper.pageCount}p)` : 'Missing'} | Marks: ${marks.length} | Linked Notes: ${linkedNotes.length}`,
          linkedNotes.length > 0
            ? `Linked Notes:\n${linkedNotes.map((n) => `  - [${n.kind}] ${n.notePath} (${n.title})`).join('\n')}`
            : '',
          paper.abstract ? `\nAbstract:\n${paper.abstract}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        return okResult(text, { paper, marks, linkedNotes });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'read_paper_pages',
    {
      title: 'Read Paper Pages',
      description:
        'Read exact extracted plain text of specific PDF pages (e.g. pages="1-3,8") for grounded citation verification. Always prefer this text-first tool over host read_file PDF page_image loads to avoid multimodal context bloat.',
      inputSchema: {
        paper_id: z.string().min(1).describe('Vault-relative paper_id'),
        pages: z
          .string()
          .optional()
          .describe('Page range expression like "1-3,8" (default: "1-3")'),
        max_chars: z
          .number()
          .int()
          .min(1000)
          .max(200000)
          .optional()
          .describe(
            'Safety cap on returned text characters (default: 28000, ~8-10 pages) to keep conversation context lean.'
          ),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const result = vault.readPaperPages(args.paper_id, args.pages);
        const cap = args.max_chars ?? 28_000;
        const includedBlocks: string[] = [];
        const returnedPages: number[] = [];
        const remainingPages: number[] = [];
        let usedChars = 0;
        let truncated = false;

        for (const p of result.pages) {
          const block = `=== [${p.cite}] ===\n${p.text}`;
          if (includedBlocks.length > 0 && usedChars + block.length > cap) {
            truncated = true;
            remainingPages.push(p.pageNum);
            continue;
          }
          if (includedBlocks.length === 0 && block.length > cap) {
            includedBlocks.push(
              `${block.slice(0, cap)}\n... [Page ${p.pageNum} truncated at ${cap} chars]`
            );
            returnedPages.push(p.pageNum);
            usedChars = cap;
            truncated = true;
            continue;
          }
          includedBlocks.push(block);
          returnedPages.push(p.pageNum);
          usedChars += block.length + 2;
        }

        let text = includedBlocks.join('\n\n');
        if (truncated && remainingPages.length > 0) {
          const firstRem = remainingPages[0];
          const lastRem = remainingPages[remainingPages.length - 1];
          const rangeHint = firstRem === lastRem ? `${firstRem}` : `${firstRem}-${lastRem}`;
          text += `\n\n[Context guard: output capped at ${cap} chars. Remaining requested pages: ${remainingPages.join(', ')}. Call read_paper_pages with pages="${rangeHint}" if needed.]`;
        }

        // Return lean metadata in structuredContent (avoid duplicating full page text twice in trajectory).
        return okResult(text || 'No extracted text on requested pages.', {
          paper_id: args.paper_id,
          title: result.paper.title,
          total_pages: result.paper.pageCount,
          returned_pages: returnedPages,
          truncated,
          remaining_pages: remainingPages,
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'read_note',
    {
      title: 'Read Note',
      description:
        'Read a paper NOTES.md (pass paper_id) or a cross-paper vault note (pass note_path). Returns content, revision token, and resolved [[wikilinks]].',
      inputSchema: {
        paper_id: z.string().optional(),
        note_path: z.string().optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const doc = vault.readNote({
          paperId: args?.paper_id,
          notePath: args?.note_path,
        });
        return okResult(
          `[${doc.targetId}] (revision: ${doc.revision})\n\n${doc.content}`,
          doc as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'update_note',
    {
      title: 'Update Note',
      description:
        'Safely append to or replace a paper NOTES.md or cross-paper notes/*.md file. For mode="replace", pass expected_revision from read_note to prevent clobbering concurrent edits.',
      inputSchema: {
        paper_id: z.string().optional(),
        note_path: z.string().optional(),
        mode: z.enum(['append', 'replace']),
        content: z.string(),
        expected_revision: z
          .string()
          .optional()
          .describe('Required for safe optimistic concurrency on mode="replace"'),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const updated = await vault.updateNote({
          paperId: args.paper_id,
          notePath: args.note_path,
          mode: args.mode,
          content: args.content,
          expectedRevision: args.expected_revision,
        });
        return okResult(
          `Updated ${updated.targetId} (new revision: ${updated.revision}).`,
          updated as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'import_paper',
    {
      title: 'Import Paper',
      description:
        'Import a paper into the Vault by arXiv ID/URL, DOI, or local PDF path. Automatically checks duplicates (attaches PDF if existing entry lacks one, or reports conflict).',
      inputSchema: {
        arxiv_id: z.string().optional().describe('arXiv ID or URL, e.g. "1706.03762"'),
        doi: z.string().optional().describe('DOI or doi.org URL'),
        local_pdf_path: z.string().optional().describe('Absolute path to a local PDF file'),
        topic: z.string().optional().describe('Topic folder under papers/, e.g. "llm/agents"'),
        tags: z.array(z.string()).optional(),
        on_duplicate: z
          .enum(['auto', 'replace', 'force_new'])
          .optional()
          .describe('Duplicate handling policy (default: auto)'),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const res = await vault.importPaper({
          arxivId: args.arxiv_id,
          doi: args.doi,
          localPdfPath: args.local_pdf_path,
          topic: args.topic ?? configStore.get().defaultTopic,
          tags: args.tags,
          onDuplicate: (args.on_duplicate as DuplicateResolutionMode) || 'auto',
        });
        if (res.paper) {
          res.paper = await enrichPaperWithEasyScholar(res.paper);
          void translateAndPersistPaperTitle(res.paper.paperId, false).catch(() => {});
          if (
            configStore.get().autoTagOnImport !== false &&
            (!args.tags || args.tags.length === 0)
          ) {
            void autoTagAndPersistPaper(res.paper.paperId, false).catch(() => {});
          }
        }
        return okResult(res.message, res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'update_paper_metadata',
    {
      title: 'Update Paper Metadata',
      description:
        'Update a paper reading state (unread/reading/done), tags, title, authors, year, venue, arxiv_id, doi, or move it to another topic folder.',
      inputSchema: {
        paper_id: z.string().min(1),
        title: z.string().optional(),
        title_zh: z.string().optional(),
        authors: z.array(z.string()).optional(),
        year: z.number().int().nullable().optional(),
        venue: z.string().optional(),
        arxiv_id: z.string().optional(),
        doi: z.string().optional(),
        impact_factor: z.number().nullable().optional(),
        tags: z.array(z.string()).optional(),
        state: z.enum(['unread', 'reading', 'done']).optional(),
        topic: z.string().optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const paper = await vault.updatePaperMetadata({
          paperId: args.paper_id,
          title: args.title,
          titleZh: args.title_zh,
          authors: args.authors,
          year: args.year,
          venue: args.venue,
          arxivId: args.arxiv_id,
          doi: args.doi,
          impactFactor: args.impact_factor,
          tags: args.tags,
          state: args.state,
          topic: args.topic,
        });
        return okResult(
          `Updated "${paper.title}" (${paper.paperId}) [state=${paper.state}, tags=${paper.tags.join(', ')}].`,
          { paper }
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'refresh_paper_metadata',
    {
      title: 'Refresh Paper Metadata Online',
      description:
        'Re-fetch paper metadata (title, authors, year, venue, DOI/arXiv) online from arXiv, Crossref, or OpenAlex and update NOTES.md frontmatter without altering user notes.',
      inputSchema: {
        paper_id: z.string().min(1),
        arxiv_id: z.string().optional(),
        doi: z.string().optional(),
        title: z.string().optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        let paper = await vault.refreshPaperMetadata(args.paper_id, {
          arxivId: args.arxiv_id,
          doi: args.doi,
          title: args.title,
        });
        paper = await enrichPaperWithEasyScholar(paper, true);
        return okResult(`Refreshed metadata for "${paper.title}" (${paper.paperId}).`, {
          paper,
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'trash_paper',
    {
      title: 'Move Paper to Trash',
      description:
        'Safely soft-delete a paper by moving its folder to .paperread/.trash/ (reversible via restore_trash_item). Never permanently deletes files.',
      inputSchema: {
        paper_id: z.string().min(1),
        reason: z.string().optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const item = vault.trashPaper(args.paper_id, args.reason);
        return okResult(
          `Moved "${item.title}" (${item.originalId}) to trash [${item.trashId}].`,
          { item }
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'trash_note',
    {
      title: 'Move Vault Note to Trash',
      description:
        'Safely soft-delete a cross-paper note under notes/ by moving it to .paperread/.trash/.',
      inputSchema: {
        note_path: z.string().min(1),
        reason: z.string().optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const item = vault.trashNote(args.note_path, args.reason);
        return okResult(
          `Moved note "${item.title}" (${item.originalId}) to trash [${item.trashId}].`,
          { item }
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'list_trash',
    {
      title: 'List Trash Items',
      description: 'List soft-deleted papers and notes currently in .paperread/.trash/.',
      inputSchema: {},
    },
    async () => {
      try {
        await ensureScanned();
        const items = vault.listTrash();
        const text =
          items.length === 0
            ? 'Trash is empty.'
            : items
                .map(
                  (it) =>
                    `- [${it.trashId}] (${it.kind}) ${it.title} ← ${it.originalId}${
                      it.reason ? ` (${it.reason})` : ''
                    }`
                )
                .join('\n');
        return okResult(text, { items });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'restore_trash_item',
    {
      title: 'Restore Trash Item',
      description: 'Restore a soft-deleted paper or note from .paperread/.trash/ back into the Vault.',
      inputSchema: {
        trash_id: z.string().min(1),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const restored = await vault.restoreTrashItem(args.trash_id);
        return okResult(
          `Restored ${restored.kind} "${restored.title}" to ${restored.restoredId}.`,
          restored as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'find_duplicates',
    {
      title: 'Find Duplicate Papers',
      description:
        'Scan the Vault for duplicate paper groups matched by DOI, arXiv ID, PDF SHA-256 hash, or high title similarity.',
      inputSchema: {},
    },
    async () => {
      try {
        await ensureScanned();
        const groups = vault.findDuplicates();
        const text =
          groups.length === 0
            ? 'No duplicate papers detected.'
            : groups
                .map(
                  (g, i) =>
                    `${i + 1}. [${g.reason}: ${g.matchKey}]\n` +
                    g.papers
                      .map(
                        (p) =>
                          `   - ${p.paperId} | ${p.title} | ${p.hasPdf ? `${p.pageCount}p` : 'NO PDF'} | ${p.marksCount} marks`
                      )
                      .join('\n')
                )
                .join('\n');
        return okResult(text, { count: groups.length, groups });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'merge_papers',
    {
      title: 'Merge Duplicate Papers',
      description:
        'Merge one or more duplicate papers into keep_paper_id (combining PDF, metadata, tags, marks/*.json, and preserving custom NOTES.md content) and move merged duplicates safely to .paperread/.trash/.',
      inputSchema: {
        keep_paper_id: z.string().min(1),
        duplicate_paper_ids: z.array(z.string().min(1)).min(1),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const res = await vault.mergePapers(
          args.keep_paper_id,
          args.duplicate_paper_ids
        );
        return okResult(
          `Merged ${res.trashedItems.length} duplicate(s) into "${res.mergedPaper.title}" (${res.mergedPaper.paperId}).`,
          res as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'list_marks',
    {
      title: 'List Paper Highlights & Marks',
      description:
        'List all saved highlights, annotations, and translations from marks/*.json for a paper.',
      inputSchema: {
        paper_id: z.string().min(1),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const marks = vault.listMarks(args.paper_id);
        const text =
          marks.length === 0
            ? `No marks saved for ${args.paper_id}.`
            : marks
                .map(
                  (m) =>
                    `- [${m.id}] p.${m.page} (${m.kind}/${m.color}): "${m.text.slice(0, 120)}"${
                      m.translation ? ` | 译: ${m.translation.slice(0, 100)}` : ''
                    }${m.note ? ` | 注: ${m.note}` : ''}`
                )
                .join('\n');
        return okResult(text, { paper_id: args.paper_id, marks });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'add_mark',
    {
      title: 'Add Paper Annotation Mark',
      description: 'Save a highlight, note, or translation mark to {paper}/marks/*.json.',
      inputSchema: {
        paper_id: z.string().min(1),
        page: z.number().int().min(1),
        text: z.string().min(1),
        kind: z.enum(['highlight', 'translation', 'note']).optional(),
        color: z.enum(['yellow', 'green', 'blue', 'pink']).optional(),
        note: z.string().optional(),
        translation: z.string().optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const mark = await vault.saveMark({
          paperId: args.paper_id,
          page: args.page,
          text: args.text,
          kind: args.kind,
          color: args.color,
          note: args.note,
          translation: args.translation,
        });
        return okResult(`Saved mark ${mark.id} on ${args.paper_id}#p${mark.page}.`, { mark });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'list_notes',
    {
      title: 'List Vault Notes',
      description:
        'List Markdown notes under notes/ with optional filtering by linked paper_id, note kind (deep-read, critique, compare, survey, idea, writing, qa, general), or tag.',
      inputSchema: {
        paper_id: z
          .string()
          .optional()
          .describe('Only return notes linked to this paper_id'),
        kind: z
          .enum([
            'deep-read',
            'critique',
            'compare',
            'survey',
            'idea',
            'writing',
            'qa',
            'general',
          ])
          .optional()
          .describe('Filter by note kind'),
        tag: z.string().optional().describe('Filter by tag'),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const notes = vault.listVaultNotes({
          paperId: args?.paper_id,
          kind: args?.kind as NoteKind | undefined,
          tag: args?.tag,
        });
        const text =
          notes.length === 0
            ? 'No matching vault notes yet.'
            : notes
                .map(
                  (n) =>
                    `- [${n.kind}] ${n.notePath} | ${n.title}${
                      n.papers.length ? ` | papers: ${n.papers.join(', ')}` : ''
                    }`
                )
                .join('\n');
        return okResult(text, { count: notes.length, notes });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'create_note',
    {
      title: 'Create Categorized Markdown Note',
      description:
        'Create a new Markdown note under notes/<kind>/ (e.g. notes/deep-read/, notes/compare/, notes/survey/, notes/critique/, notes/idea/, notes/writing/, notes/qa/) with YAML frontmatter linking one or more paper_ids. Returns the created NoteDocument with note_path (targetId) and revision.',
      inputSchema: {
        title: z.string().min(1).describe('Human-readable note title'),
        kind: z
          .enum([
            'deep-read',
            'critique',
            'compare',
            'survey',
            'idea',
            'writing',
            'qa',
            'general',
          ])
          .optional()
          .describe('Note category determining subfolder under notes/ (default: general)'),
        papers: z
          .array(z.string().min(1))
          .optional()
          .describe('Vault-relative paper_id(s) to link in YAML frontmatter'),
        tags: z.array(z.string()).optional().describe('Optional tags'),
        content: z
          .string()
          .optional()
          .describe('Full Markdown body (frontmatter is added/updated automatically)'),
        slug: z
          .string()
          .optional()
          .describe('Optional filename slug (defaults to slugified title)'),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const doc = await vault.createVaultNote({
          title: args.title,
          kind: args.kind as NoteKind | undefined,
          papers: args.papers,
          tags: args.tags,
          content: args.content,
          slug: args.slug,
        });
        return okResult(
          `Created ${doc.noteKind || 'general'} note "${doc.title}" at ${doc.targetId} (linked papers: ${doc.linkedPapers?.length ?? 0}, revision: ${doc.revision}).`,
          doc as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'link_note_papers',
    {
      title: 'Link or Unlink Papers on a Note',
      description:
        'Attach, detach, or replace linked paper_id(s) in a notes/**/*.md file YAML frontmatter and refresh the bidirectional paper-note index.',
      inputSchema: {
        note_path: z.string().min(1).describe('Vault-relative note path under notes/'),
        add_paper_ids: z.array(z.string().min(1)).optional(),
        remove_paper_ids: z.array(z.string().min(1)).optional(),
        set_paper_ids: z.array(z.string().min(1)).optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const doc = await vault.linkNotePapers({
          notePath: args.note_path,
          addPaperIds: args.add_paper_ids,
          removePaperIds: args.remove_paper_ids,
          setPaperIds: args.set_paper_ids,
        });
        return okResult(
          `Updated linked papers for ${doc.targetId}: ${(doc.linkedPapers || []).map((p) => p.paperId).join(', ') || '(none)'}.`,
          doc as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'resolve_wikilink',
    {
      title: 'Resolve Wikilink',
      description: 'Resolve an Obsidian/Agentero [[wikilink]] target to a paper_id or note_path.',
      inputSchema: {
        target: z.string().min(1),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const resolved = vault.resolveWikilink(args.target);
        return okResult(
          JSON.stringify(resolved),
          resolved as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'parse_paper',
    {
      title: 'Parse Paper Layout (Baidu PaddleOCR)',
      description:
        'Run Baidu AI Studio PaddleOCR layout parsing on a paper PDF to extract paragraphs, figures, tables, formulas, and PAPER.md into {paper}/source/layout.json. Uses cached results unless force=true.',
      inputSchema: {
        paper_id: z.string().min(1),
        force: z.boolean().optional().describe('Re-parse even if layout.json already exists'),
      },
    },
    async (args) => {
      try {
        const started = await startParseJob(args.paper_id, Boolean(args.force));
        if (started.cachedLayout) {
          const l = started.cachedLayout;
          return okResult(
            `Paper already parsed (${l.model}): ${l.summary.figures} figures, ${l.summary.tables} tables, ${l.summary.formulas} formulas, ${l.summary.paragraphs} paragraphs.`,
            { layout: l, cached: true }
          );
        }
        // Poll up to 4 minutes for AI tool invocation
        const deadline = Date.now() + 240_000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 2500));
          const polled = await pollParseJobOnce(args.paper_id);
          if (polled.jobStatus.status === 'done' && polled.layout) {
            const l = polled.layout;
            return okResult(
              `Parsed "${args.paper_id}" (${l.model}): ${l.summary.figures} figures, ${l.summary.tables} tables, ${l.summary.formulas} formulas, ${l.summary.paragraphs} paragraphs. Saved source/layout.json & PAPER.md.`,
              { layout: l, cached: false }
            );
          }
          if (polled.jobStatus.status === 'failed') {
            return errResult(polled.jobStatus.error || 'PaddleOCR parsing failed.');
          }
        }
        return errResult('PaddleOCR parsing is still running in background; poll again shortly.');
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'list_paper_regions',
    {
      title: 'List Parsed Paper Regions (Figures, Tables, Formulas, Sections)',
      description:
        'List structured layout regions from {paper}/source/layout.json, optionally filtered by kind (figure, table, formula, heading, paragraph, caption) or page number.',
      inputSchema: {
        paper_id: z.string().min(1),
        kind: z
          .enum(['figure', 'table', 'formula', 'heading', 'paragraph', 'caption', 'other'])
          .optional(),
        page: z.number().int().min(1).optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const layout = vault.getPaperLayout(args.paper_id);
        if (!layout) {
          return okResult(
            `Paper "${args.paper_id}" has not been layout-parsed yet. Call parse_paper or click「解析版面」in PaperRead first.`,
            { parsed: false, regions: [] }
          );
        }
        const regions = vault.listPaperRegions(args.paper_id, {
          kind: args.kind as RegionKind | undefined,
          page: args.page,
        });
        const text =
          regions.length === 0
            ? 'No matching regions.'
            : regions
                .map(
                  (r) =>
                    `- [${r.id}] p.${r.page} (${r.kind})${r.label ? ` ${r.label}` : ''}${
                      r.caption
                        ? ` — ${r.caption.slice(0, 140)}`
                        : r.content
                          ? ` — ${r.content.replace(/\s+/g, ' ').slice(0, 120)}`
                          : ''
                    }`
                )
                .join('\n');
        return okResult(text, {
          parsed: true,
          summary: layout.summary,
          count: regions.length,
          regions,
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'get_paper_region',
    {
      title: 'Get Paper Region Details',
      description:
        'Read the full parsed Markdown/LaTeX/table content, caption, and coordinates of a specific region_id from {paper}/source/layout.json.',
      inputSchema: {
        paper_id: z.string().min(1),
        region_id: z.string().min(1),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const region = vault.getPaperRegion(args.paper_id, args.region_id);
        if (!region) {
          return errResult(`Region "${args.region_id}" not found in ${args.paper_id}.`);
        }
        const text = [
          `[${region.id}] (${region.kind}) ${region.label || ''} — ${args.paper_id}#p${region.page}`,
          region.caption ? `Caption: ${region.caption}` : '',
          region.content ? `\n${region.content}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        return okResult(text, { region });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'rescan_vault',
    {
      title: 'Rescan Vault',
      description:
        'Incrementally rescan the Vault directory to pick up newly added PDFs, edited notes, marks, or Agentero catalog updates.',
      inputSchema: {},
    },
    async () => {
      try {
        const res = await vault.rescan();
        return okResult(
          `Rescanned vault: ${res.papersTotal} papers (${res.papersIndexed} updated), ${res.notesTotal} cross-paper notes.`,
          res
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  // ---- App-Only Tools (Hidden from Model) ----
  const APP_ONLY = { ui: { visibility: ['app'] } };

  server.registerTool(
    'app_get_bootstrap',
    {
      title: 'Get App Bootstrap',
      description: 'Fetch current vault dashboard state for the PaperRead UI.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      try {
        const payload = await buildBootstrap('library');
        return okResult('ok', payload as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_purge_trash',
    {
      title: 'Purge Trash Permanently',
      description: 'Permanently delete a specific trash item or empty the entire trash folder (UI-only).',
      inputSchema: {
        trash_id: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = vault.purgeTrash(args?.trash_id);
        return okResult(`Permanently removed ${res.purgedCount} item(s).`, res);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_read_pdf_info',
    {
      title: 'Read PDF Info',
      description: 'Get PDF file size and chunk count for streaming into the UI.',
      inputSchema: {
        paper_id: z.string().min(1),
        chunk_size: z.number().int().min(50_000).max(600_000).optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const info = vault.getPdfInfo(args.paper_id, args.chunk_size);
        return okResult('ok', info as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_read_pdf_chunk',
    {
      title: 'Read PDF Chunk',
      description: 'Read one base64-encoded chunk of a paper PDF.',
      inputSchema: {
        paper_id: z.string().min(1),
        chunk_index: z.number().int().min(0),
        chunk_size: z.number().int().min(50_000).max(600_000).optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const chunk = vault.readPdfChunk(
          args.paper_id,
          args.chunk_index,
          args.chunk_size
        );
        return okResult('ok', chunk as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_read_asset',
    {
      title: 'Read Note Asset',
      description: 'Read a relative image asset referenced inside a Vault Markdown note.',
      inputSchema: {
        base_dir: z.string().min(1),
        rel_path: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const asset = vault.readAssetDataUri(args.base_dir, args.rel_path);
        return okResult('ok', asset as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_save_mark',
    {
      title: 'Save Highlight Mark',
      description: 'Create or update a highlight/translation/annotation in marks/*.json.',
      inputSchema: {
        paper_id: z.string().min(1),
        id: z.string().optional(),
        kind: z.enum(['highlight', 'translation', 'note']).optional(),
        page: z.number().int().min(1),
        rects: z
          .array(
            z.object({
              x: z.number(),
              y: z.number(),
              w: z.number(),
              h: z.number(),
            })
          )
          .optional(),
        text: z.string(),
        color: z.enum(['yellow', 'green', 'blue', 'pink']).optional(),
        note: z.string().optional(),
        translation: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const mark = await vault.saveMark({
          paperId: args.paper_id,
          id: args.id,
          kind: args.kind,
          page: args.page,
          rects: args.rects,
          text: args.text,
          color: args.color,
          note: args.note,
          translation: args.translation,
        });
        return okResult('ok', { mark });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_delete_mark',
    {
      title: 'Delete Mark',
      description: 'Delete a highlight/annotation mark from marks/*.json.',
      inputSchema: {
        paper_id: z.string().min(1),
        mark_id: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const deleted = await vault.deleteMark(args.paper_id, args.mark_id);
        return okResult('ok', { deleted });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_translate',
    {
      title: 'Translate Excerpt',
      description:
        'Translate a selected academic excerpt using the configured translation engine with bounded L2 SQLite LRU caching and in-flight deduplication.',
      inputSchema: {
        text: z.string().min(1),
        context: z.string().optional(),
        bilibili_model: z
          .enum(['Index-Translate-2B', 'Index-Translate-9B', 'Index-Translate-35B-A3B'])
          .optional(),
        force_refresh: z.boolean().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const cfg = configStore.get().translation;
        const modelKey = resolveEffectiveModelKey(cfg, args.bilibili_model);
        const cacheKey = buildTranslationCacheKey({
          text: args.text,
          targetLang: cfg.targetLang || 'zh-CN',
          modelKey,
          context: args.context,
        });
        const result = await translationCache.getOrCompute({
          cacheKey,
          modelKey,
          forceRefresh: Boolean(args.force_refresh),
          compute: () =>
            translateText(args.text, cfg, args.context, args.bilibili_model),
        });
        return okResult(result.translation, result as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_translate_paper_title',
    {
      title: 'Translate Paper Title',
      description:
        'Translate a paper title into Chinese using the configured translation engine and persist title_zh in NOTES.md frontmatter and SQLite index.',
      inputSchema: {
        paper_id: z.string().min(1),
        force: z.boolean().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = await translateAndPersistPaperTitle(
          args.paper_id,
          Boolean(args.force)
        );
        return okResult(res.paper.titleZh || res.paper.title, {
          paper: res.paper,
          translated: res.translated,
          providerUsed: res.providerUsed,
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_get_paper_overlay',
    {
      title: 'Get Persisted Paper Full-Text Overlay',
      description:
        'Load persisted full-text PDF overlay translations from source/overlay.<lang>.json for instant offline rendering.',
      inputSchema: {
        paper_id: z.string().min(1),
        target_lang: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const targetLang =
          args.target_lang || configStore.get().translation.targetLang || 'zh-CN';
        const overlay = vault.getPaperOverlay(args.paper_id, targetLang);
        return okResult('ok', { overlay });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_translate_overlay_batch',
    {
      title: 'Translate Paper Overlay Blocks Batch',
      description:
        'Batch-translate extracted PDF layout blocks into compact academic overlay text with per-paper translationMap reuse, L2 SQLite caching, proportional cross-column splitting, atomic Vault persistence, and FTS5 indexing.',
      inputSchema: {
        paper_id: z.string().min(1),
        layout_source: z.enum(['local', 'paddle']),
        total_pages: z.number().int().min(1).optional(),
        target_lang: z.string().optional(),
        bilibili_model: z
          .enum(['Index-Translate-2B', 'Index-Translate-9B', 'Index-Translate-35B-A3B'])
          .optional(),
        force_refresh: z.boolean().optional(),
        preserve_citations: z.boolean().optional(),
        replace_pages: z.array(z.number().int().min(1)).optional(),
        items: z
          .array(
            z.object({
              logical_id: z.string().min(1),
              text: z.string().min(1),
              kind: z.enum(['heading', 'paragraph', 'caption']),
              heading_level: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
              is_bold: z.boolean().optional(),
              is_italic: z.boolean().optional(),
              slices: z
                .array(
                  z.object({
                    id: z.string().min(1),
                    page: z.number().int().min(1),
                    order: z.number().int().optional(),
                    heading_level: z
                      .union([z.literal(1), z.literal(2), z.literal(3)])
                      .optional(),
                    is_bold: z.boolean().optional(),
                    is_italic: z.boolean().optional(),
                    bbox: z.object({
                      x: z.number(),
                      y: z.number(),
                      w: z.number(),
                      h: z.number(),
                    }),
                    avg_line_height: z.number().optional(),
                    source_font_size: z.number().optional(),
                    first_line_indent: z.number().optional(),
                    text_align: z.enum(['start', 'center', 'end']).optional(),
                    column_x1: z.number().optional(),
                    column_x2: z.number().optional(),
                    source_text: z.string().min(1),
                    region_id: z.string().optional(),
                  })
                )
                .min(1),
            })
          )
          .min(1)
          .max(24),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const baseCfg = configStore.get().translation;
        const targetLang = args.target_lang || baseCfg.targetLang || 'zh-CN';
        const cfg = { ...baseCfg, targetLang };
        const forceRefresh = Boolean(args.force_refresh);
        const preserveCitations =
          args.preserve_citations ?? Boolean(configStore.get().overlayPreserveCitations);
        const modelKey = `overlay:${preserveCitations ? 'cites:' : ''}${resolveEffectiveModelKey(
          cfg,
          args.bilibili_model
        )}`;

        const existingDoc = vault.getPaperOverlay(args.paper_id, targetLang);
        const persistedMap = existingDoc?.translationMap || {};

        const producedBlocks: PaperOverlayBlock[] = [];
        const extraTranslations: Record<string, PaperOverlayTranslationEntry> = {};
        const errors: Array<{ logicalId: string; error: string }> = [];
        const failedPages = new Set<number>();
        const nowIso = new Date().toISOString();

        // Bounded gentle concurrency (2 workers) so upstream free/LLM APIs are never flooded
        const CONCURRENCY = 2;
        let nextIdx = 0;

        const processOne = async (item: (typeof args.items)[number]) => {
          const normFull = normalizeOverlaySourceText(item.text);
          if (!normFull) return;
          const fullHash = hashOverlaySourceText(normFull);

          let translationText = '';
          let providerUsed = 'cached';

          const persistedHit = !forceRefresh ? persistedMap[fullHash] : undefined;
          if (persistedHit && persistedHit.translation) {
            translationText = persistedHit.translation;
            providerUsed = persistedHit.providerUsed || 'vault-cache';
          } else {
            const cacheKey = buildTranslationCacheKey({
              text: normFull,
              targetLang,
              modelKey,
            });
            const res = await translationCache.getOrCompute({
              cacheKey,
              modelKey,
              forceRefresh,
              compute: () =>
                translateOverlayText(normFull, cfg, args.bilibili_model, {
                  preserveCitations,
                }),
            });
            translationText = res.translation.trim();
            providerUsed = res.providerUsed;
          }

          if (!translationText) {
            throw new Error('Empty overlay translation returned.');
          }

          extraTranslations[fullHash] = {
            sourceText: normFull,
            translation: translationText,
            providerUsed,
          };

          if (item.slices.length === 1) {
            const sl = item.slices[0];
            const normSlice = normalizeOverlaySourceText(sl.source_text);
            producedBlocks.push({
              id: sl.id,
              page: sl.page,
              order: sl.order,
              kind: item.kind,
              headingLevel: sl.heading_level ?? item.heading_level,
              isBold: sl.is_bold ?? item.is_bold,
              isItalic: sl.is_italic ?? item.is_italic,
              bbox: sl.bbox,
              avgLineHeight: sl.avg_line_height,
              sourceFontSize: sl.source_font_size,
              firstLineIndent: sl.first_line_indent,
              textAlign: sl.text_align,
              columnX1: sl.column_x1,
              columnX2: sl.column_x2,
              sourceText: normSlice,
              sourceHash: hashOverlaySourceText(normSlice),
              translation: translationText,
              regionId: sl.region_id,
              providerUsed,
              updatedAt: nowIso,
            });
          } else {
            // Weight each slice by its actual English source character count (falling back to bbox area)
            // so cross-column/cross-page splits match real text distribution instead of pushing tail sentences into the next box.
            const weights = item.slices.map((s) => {
              const srcLen = normalizeOverlaySourceText(s.source_text).length;
              if (srcLen >= 8) return srcLen;
              return Math.max(
                10,
                Math.round(Math.max(0.01, s.bbox.w) * Math.max(0.005, s.bbox.h) * 4000)
              );
            });
            const parts = splitTranslationAcrossBoxes(translationText, weights);
            item.slices.forEach((sl, sIdx) => {
              const normSlice = normalizeOverlaySourceText(sl.source_text);
              producedBlocks.push({
                id: sl.id,
                page: sl.page,
                order: sl.order,
                kind: item.kind,
                headingLevel: sl.heading_level ?? item.heading_level,
                isBold: sl.is_bold ?? item.is_bold,
                isItalic: sl.is_italic ?? item.is_italic,
                bbox: sl.bbox,
                avgLineHeight: sl.avg_line_height,
                sourceFontSize: sl.source_font_size,
                firstLineIndent: sl.first_line_indent,
                textAlign: sl.text_align,
                columnX1: sl.column_x1,
                columnX2: sl.column_x2,
                sourceText: normSlice,
                sourceHash: hashOverlaySourceText(normSlice),
                translation: parts[sIdx] ?? '',
                fullLogicalSource: normFull,
                fullLogicalTranslation: translationText,
                logicalGroupId: item.logical_id,
                regionId: sl.region_id,
                providerUsed,
                updatedAt: nowIso,
              });
            });
          }
        };

        const workers = Array.from(
          { length: Math.min(CONCURRENCY, args.items.length) },
          async () => {
            while (nextIdx < args.items.length) {
              const curIdx = nextIdx++;
              const item = args.items[curIdx];
              try {
                await processOne(item);
              } catch (err) {
                errors.push({
                  logicalId: item.logical_id,
                  error: err instanceof Error ? err.message : String(err),
                });
                for (const sl of item.slices) {
                  failedPages.add(sl.page);
                }
              }
            }
          }
        );

        await Promise.all(workers);

        const safeReplacePages = (args.replace_pages || []).filter(
          (p) => !failedPages.has(p)
        );

        let doc = existingDoc;
        if (producedBlocks.length > 0 || safeReplacePages.length > 0) {
          doc = vault.upsertPaperOverlayBlocks({
            paperId: args.paper_id,
            targetLang,
            layoutSource: args.layout_source,
            totalPages: args.total_pages,
            blocks: producedBlocks,
            replacePages: safeReplacePages,
            extraTranslations,
          });
        }

        if (producedBlocks.length === 0 && errors.length > 0) {
          return errResult(errors[0].error);
        }

        return okResult('ok', {
          blocks: producedBlocks,
          translatedPages: doc?.translatedPages || [],
          layoutSource: doc?.layoutSource || args.layout_source,
          hasOverlay: Boolean(doc && doc.blocks.length > 0),
          errors,
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_clear_paper_overlay',
    {
      title: 'Clear Persisted Paper Full-Text Overlay',
      description:
        'Delete persisted source/overlay.<lang>.json for a paper and remove its overlay chunks from SQLite FTS5.',
      inputSchema: {
        paper_id: z.string().min(1),
        target_lang: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const res = vault.clearPaperOverlay(args.paper_id, args.target_lang);
        return okResult('ok', res);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_list_fonts',
    {
      title: 'List Installable Academic CJK Fonts',
      description:
        'List curated OFL open-source CJK academic fonts and whether each is installed in the local OS Fonts folder.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      try {
        const fonts = listInstallableFonts();
        return okResult('ok', { fonts });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_install_font',
    {
      title: 'Download and Install Academic CJK Font',
      description:
        'Download an OFL open-source academic CJK font (using optional GitHub proxy) and install it into the local OS Fonts folder for native CSP-safe rendering.',
      inputSchema: {
        font_id: z.enum(['lxgw', 'source-serif', 'source-sans']),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const proxy = configStore.get().update?.githubProxy || '';
        const res = await installAcademicFont({
          fontId: args.font_id,
          githubProxy: proxy,
        });
        return okResult(`已安装字体「${res.font.labelZh}」至 ${res.installedPath}`, res);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_get_cache_overview',
    {
      title: 'Get Unified Cache Overview',
      description:
        'Inspect unified local cache sizes and entry counts across translation cache, PDF cover thumbnails, and EasyScholar journal metrics.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      try {
        const overview = getUnifiedCacheOverview({
          dataDir,
          thumbsDir,
          translationCache,
        });
        return okResult('ok', { overview });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_clear_cache',
    {
      title: 'Clear Unified Cache Scope',
      description:
        'Clear all or a specific local cache bucket (translation, thumbnails, easyscholar, or all).',
      inputSchema: {
        scope: z.enum(['all', 'translation', 'thumbnails', 'easyscholar']).default('all'),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = clearUnifiedCache({
          scope: args.scope || 'all',
          dataDir,
          thumbsDir,
          translationCache,
        });
        return okResult(`Cleared ${res.clearedCount} cached item(s).`, {
          clearedCount: res.clearedCount,
          overview: res.overview,
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_get_translation_cache_stats',
    {
      title: 'Get Translation Cache Stats',
      description: 'Inspect local L2 SQLite translation cache entry count, size, and hit stats.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      try {
        const stats = translationCache.getStats();
        return okResult('ok', { stats });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_clear_translation_cache',
    {
      title: 'Clear Translation Cache',
      description: 'Clear all entries in the local L2 SQLite translation cache.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      try {
        const res = translationCache.clear();
        const stats = translationCache.getStats();
        return okResult(`Cleared ${res.clearedCount} cached translation(s).`, {
          ...res,
          stats,
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  // ---- Chunked PDF Upload Tools (supports arbitrarily large local PDFs) ----

  server.registerTool(
    'app_upload_pdf_start',
    {
      title: 'Start Chunked PDF Upload',
      description: 'Initialize a chunked PDF upload session from the UI.',
      inputSchema: {
        filename: z.string().min(1),
        total_bytes: z.number().int().min(64),
        total_chunks: z.number().int().min(1).max(2000),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      pruneExpiredUploads();
      const uploadId = `up-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
      uploadSessions.set(uploadId, {
        uploadId,
        filename: args.filename,
        totalBytes: args.total_bytes,
        totalChunks: args.total_chunks,
        chunks: new Array(args.total_chunks).fill(null),
        createdAt: Date.now(),
      });
      return okResult('ok', { upload_id: uploadId });
    }
  );

  server.registerTool(
    'app_upload_pdf_chunk',
    {
      title: 'Upload PDF Chunk',
      description: 'Receive one base64-encoded chunk for an active PDF upload session.',
      inputSchema: {
        upload_id: z.string().min(1),
        chunk_index: z.number().int().min(0),
        data_base64: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      const sess = uploadSessions.get(args.upload_id);
      if (!sess) return errResult(`Upload session not found or expired: ${args.upload_id}`);
      if (args.chunk_index >= sess.totalChunks) {
        return errResult(`Chunk index ${args.chunk_index} out of range (${sess.totalChunks}).`);
      }
      sess.chunks[args.chunk_index] = Buffer.from(args.data_base64, 'base64');
      return okResult('ok', { received: args.chunk_index });
    }
  );

  server.registerTool(
    'app_upload_pdf_finish',
    {
      title: 'Finish Chunked PDF Upload',
      description:
        'Assemble uploaded PDF chunks and either attach to target_paper_id or import as a new/deduplicated paper.',
      inputSchema: {
        upload_id: z.string().min(1),
        target_paper_id: z
          .string()
          .optional()
          .describe('If provided, directly attach/replace PDF on this existing paper'),
        topic: z.string().optional(),
        tags: z.array(z.string()).optional(),
        on_duplicate: z.enum(['auto', 'replace', 'force_new']).optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const sess = uploadSessions.get(args.upload_id);
        if (!sess) return errResult(`Upload session not found or expired: ${args.upload_id}`);
        if (sess.chunks.some((c) => c === null)) {
          return errResult('Some PDF upload chunks are missing. Please retry upload.');
        }

        const fullBuf = Buffer.concat(sess.chunks as Buffer[]);

        if (args.target_paper_id) {
          const paper = await vault.attachPdfToPaper(args.target_paper_id, fullBuf);
          uploadSessions.delete(args.upload_id);
          return okResult(`已成功补挂 PDF 到「${paper.title}」（共 ${paper.pageCount} 页）。`, {
            status: 'attached_pdf',
            paper,
            pdfDownloaded: true,
            message: `已成功补挂 PDF 到「${paper.title}」（共 ${paper.pageCount} 页）。`,
          });
        }

        const res = await vault.importPaper({
          uploadedPdfBuffer: fullBuf,
          uploadedFilename: sess.filename,
          topic: args.topic ?? configStore.get().defaultTopic,
          tags: args.tags,
          onDuplicate: (args.on_duplicate as DuplicateResolutionMode) || 'auto',
        });
        if (res.paper) {
          res.paper = await enrichPaperWithEasyScholar(res.paper);
          void translateAndPersistPaperTitle(res.paper.paperId, false).catch(() => {});
          if (
            configStore.get().autoTagOnImport !== false &&
            (!args.tags || args.tags.length === 0)
          ) {
            void autoTagAndPersistPaper(res.paper.paperId, false).catch(() => {});
          }
        }

        // Keep upload session alive on duplicate_conflict so user can click Replace/Force without re-uploading
        if (res.status !== 'duplicate_conflict') {
          uploadSessions.delete(args.upload_id);
        }

        return okResult(res.message, {
          ...res,
          uploadId: res.status === 'duplicate_conflict' ? args.upload_id : undefined,
        } as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  // Legacy single-shot upload (kept for small PDFs & compatibility)
  server.registerTool(
    'app_upload_pdf',
    {
      title: 'Upload Local PDF',
      description: 'Import a small PDF uploaded from the UI as base64.',
      inputSchema: {
        filename: z.string().min(1),
        pdf_base64: z.string().min(1),
        topic: z.string().optional(),
        tags: z.array(z.string()).optional(),
        on_duplicate: z.enum(['auto', 'replace', 'force_new']).optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const res = await vault.importPaper({
          uploadedPdfBase64: args.pdf_base64,
          uploadedFilename: args.filename,
          topic: args.topic ?? configStore.get().defaultTopic,
          tags: args.tags,
          onDuplicate: (args.on_duplicate as DuplicateResolutionMode) || 'auto',
        });
        if (res.paper) {
          res.paper = await enrichPaperWithEasyScholar(res.paper);
          void translateAndPersistPaperTitle(res.paper.paperId, false).catch(() => {});
          if (
            configStore.get().autoTagOnImport !== false &&
            (!args.tags || args.tags.length === 0)
          ) {
            void autoTagAndPersistPaper(res.paper.paperId, false).catch(() => {});
          }
        }
        return okResult(res.message, res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_get_paper_layout',
    {
      title: 'Get Paper Layout Cache',
      description: 'Read cached source/layout.json and active parse job status for the UI.',
      inputSchema: {
        paper_id: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const layout = vault.getPaperLayout(args.paper_id);
        const jobStatus = parseJobs.get(args.paper_id) || {
          paperId: args.paper_id,
          status: layout ? 'done' : 'idle',
        };
        return okResult('ok', { layout, jobStatus });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_start_parse_paper',
    {
      title: 'Start Async Paper Layout Parse',
      description: 'Submit an async Baidu AI Studio PaddleOCR parsing job for a paper.',
      inputSchema: {
        paper_id: z.string().min(1),
        force: z.boolean().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = await startParseJob(args.paper_id, Boolean(args.force));
        return okResult(res.jobStatus.message || 'ok', {
          jobStatus: res.jobStatus,
          layout: res.cachedLayout || null,
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_poll_parse_paper',
    {
      title: 'Poll Async Paper Layout Parse',
      description: 'Poll an active Baidu PaddleOCR parsing job and finalize layout.json when complete.',
      inputSchema: {
        paper_id: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = await pollParseJobOnce(args.paper_id);
        return okResult(res.jobStatus.message || 'ok', {
          jobStatus: res.jobStatus,
          layout: res.layout || null,
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_get_settings',
    {
      title: 'Get Settings',
      description: 'Get public PaperRead settings.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      return okResult('ok', { settings: configStore.getPublic() });
    }
  );

  server.registerTool(
    'app_update_settings',
    {
      title: 'Update Settings',
      description: 'Update PaperRead Vault path, default topic, or translation configuration.',
      inputSchema: {
        vaultPath: z.string().optional(),
        defaultTopic: z.string().optional(),
        autoTagOnImport: z.boolean().optional(),
        translationFontSize: z.number().int().min(12).max(22).optional(),
        uiFontSize: z.number().int().min(12).max(18).optional(),
        libraryViewMode: z.enum(['cards', 'table']).optional(),
        titleDisplayMode: z.enum(['original', 'translated', 'bilingual']).optional(),
        themePreset: z.enum(['default', 'claude', 'codex', 'linear']).optional(),
        pdfPaperTheme: z.enum(['auto', 'white', 'beige', 'green', 'dark']).optional(),
        overlayFontFamily: z
          .enum(['sans', 'serif', 'kaiti', 'fangsong', 'lxgw', 'source-serif', 'source-sans'])
          .optional(),
        overlayFontScale: z.number().min(0.75).max(1.3).optional(),
        overlayPreserveCitations: z.boolean().optional(),
        lastOpenedPaperId: z.string().optional(),
        lastOpenedPage: z.number().int().min(1).optional(),
        translation: z
          .object({
            provider: z.enum(['auto', 'bilibili', 'free', 'openai', 'ollama']).optional(),
            targetLang: z.string().optional(),
            bilibiliModel: z
              .enum(['Index-Translate-2B', 'Index-Translate-9B', 'Index-Translate-35B-A3B'])
              .optional(),
            customPrompt: z.string().max(4000).optional(),
            openai: z
              .object({
                baseUrl: z.string().optional(),
                apiKey: z.string().optional(),
                model: z.string().optional(),
              })
              .optional(),
            ollama: z
              .object({
                baseUrl: z.string().optional(),
                model: z.string().optional(),
              })
              .optional(),
          })
          .optional(),
        aiEngine: z
          .object({
            provider: z
              .enum(['auto', 'agy', 'claude', 'codex', 'gemini', 'openai', 'ollama'])
              .optional(),
            cliPaths: z
              .object({
                agy: z.string().optional(),
                claude: z.string().optional(),
                codex: z.string().optional(),
                gemini: z.string().optional(),
              })
              .optional(),
            cliModels: z
              .object({
                agy: z.string().optional(),
                claude: z.string().optional(),
                codex: z.string().optional(),
                gemini: z.string().optional(),
              })
              .optional(),
            timeoutSec: z.number().int().min(30).max(900).optional(),
            autoOpenGeneratedNote: z.boolean().optional(),
            useTranslationApiFallback: z.boolean().optional(),
            openai: z
              .object({
                baseUrl: z.string().optional(),
                apiKey: z.string().optional(),
                model: z.string().optional(),
              })
              .optional(),
            ollama: z
              .object({
                baseUrl: z.string().optional(),
                model: z.string().optional(),
              })
              .optional(),
          })
          .optional(),
        parser: z
          .object({
            accessToken: z.string().optional(),
            model: z.string().optional(),
            useChartRecognition: z.boolean().optional(),
          })
          .optional(),
        easyscholar: z
          .object({
            secretKey: z.string().optional(),
          })
          .optional(),
        update: z
          .object({
            autoUpdate: z.boolean().optional(),
            githubProxy: z.string().optional(),
          })
          .optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const prevVault = configStore.get().vaultPath;
        const next = configStore.update(args);
        if (next.vaultPath !== prevVault) {
          vault.switchVault(next.vaultPath);
          skillStore.switchVault(next.vaultPath);
          paperChatStore.switchVault(next.vaultPath);
          initialScanPromise = vault.rescan().then(() => undefined);
          await initialScanPromise;
        }
        return okResult('Settings updated.', {
          settings: configStore.getPublic(),
          aiEngineSummary: summarizeAiEngine(configStore.get(), { probeVersions: false }),
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_get_paper_thumbnails',
    {
      title: 'Get Cached Paper Thumbnails',
      description:
        'Batch-fetch cached JPEG page-1 cover thumbnails for up to 40 papers in one call.',
      inputSchema: {
        paper_ids: z.array(z.string().min(1)).max(60),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const thumbnails: Record<string, string> = {};
        let totalBytes = 0;
        const maxTotalBytes = 720 * 1024; // keep well below 1 MiB MCP result cap
        for (const id of args.paper_ids) {
          const paper = vault.getPaper(id);
          if (!paper || !paper.hasPdf) continue;
          const filePath = resolveThumbPath(paper);
          if (!fs.existsSync(filePath)) continue;
          try {
            const buf = fs.readFileSync(filePath);
            if (buf.byteLength === 0 || buf.byteLength > 260 * 1024) continue;
            if (totalBytes + buf.byteLength > maxTotalBytes) break;
            totalBytes += buf.byteLength;
            thumbnails[id] = `data:image/jpeg;base64,${buf.toString('base64')}`;
          } catch {
            // ignore corrupted thumb
          }
        }
        return okResult('ok', { thumbnails });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_save_paper_thumbnail',
    {
      title: 'Save Cached Paper Thumbnail',
      description:
        'Persist a rendered PDF page-1 JPEG thumbnail into plugin data cache for instant reloads.',
      inputSchema: {
        paper_id: z.string().min(1),
        data_url: z.string().min(32),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const paper = vault.getPaper(args.paper_id);
        if (!paper || !paper.hasPdf) {
          return okResult('skipped', { saved: false });
        }
        const match = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(
          args.data_url.trim()
        );
        if (!match) {
          return errResult('Invalid thumbnail data URL.');
        }
        const buf = Buffer.from(match[2], 'base64');
        if (buf.byteLength === 0 || buf.byteLength > 350 * 1024) {
          return errResult('Thumbnail size out of bounds.');
        }
        fs.mkdirSync(thumbsDir, { recursive: true });
        fs.writeFileSync(resolveThumbPath(paper), buf);
        pruneThumbnailCache(thumbsDir);
        return okResult('saved', { saved: true, bytes: buf.byteLength });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_auto_tag_papers',
    {
      title: 'Auto-Tag Papers',
      description:
        'Generate and persist 2-4 concise, Vault-aligned tags for one paper or batch-tag untagged papers.',
      inputSchema: {
        paper_id: z.string().optional(),
        force: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        if (args.paper_id) {
          const res = await autoTagAndPersistPaper(
            args.paper_id,
            args.force !== false
          );
          return okResult(
            res.updated
              ? `已生成标签：${res.tags.join(', ')}`
              : '未能提取到新标签',
            res as unknown as Record<string, unknown>
          );
        }

        const cap = args.limit ?? 30;
        const targets = vault
          .listPapers()
          .filter((p) => (args.force ? true : p.tags.length === 0))
          .slice(0, cap);

        const updatedPaperIds: string[] = [];
        const concurrency = 2;
        let cursor = 0;
        const worker = async () => {
          while (cursor < targets.length) {
            const p = targets[cursor++];
            try {
              const r = await autoTagAndPersistPaper(p.paperId, Boolean(args.force));
              if (r.updated) updatedPaperIds.push(p.paperId);
            } catch {
              // continue with remaining papers
            }
          }
        };
        await Promise.all(
          Array.from({ length: Math.min(concurrency, targets.length) }, () => worker())
        );

        return okResult(
          `已为 ${updatedPaperIds.length}/${targets.length} 篇论文补齐标签。`,
          {
            totalTargeted: targets.length,
            updatedCount: updatedPaperIds.length,
            updatedPaperIds,
          }
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_manage_folder',
    {
      title: 'Manage Library Folder',
      description:
        'Create, rename, or delete an empty category folder under papers/ for organizing papers.',
      inputSchema: {
        action: z.enum(['create', 'rename', 'delete']),
        folder_path: z.string().min(1),
        new_folder_path: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        if (args.action === 'create') {
          const res = vault.createFolder(args.folder_path);
          return okResult(`Created folder "${res.topic}".`, res);
        }
        if (args.action === 'rename') {
          if (!args.new_folder_path?.trim()) {
            return errResult('new_folder_path is required for rename.');
          }
          const res = await vault.renameFolder(args.folder_path, args.new_folder_path);
          return okResult(
            `Renamed folder "${res.oldTopic}" to "${res.newTopic}" (${res.movedPapers} papers moved).`,
            res
          );
        }
        const res = vault.deleteFolder(args.folder_path);
        return okResult(`Deleted empty folder "${res.deletedTopic}".`, res);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_move_paper',
    {
      title: 'Move Paper to Folder',
      description:
        'Move a paper into another category folder under papers/ (pass empty string to move to root papers/).',
      inputSchema: {
        paper_id: z.string().min(1),
        topic: z.string(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const paper = await vault.updatePaperMetadata({
          paperId: args.paper_id,
          topic: args.topic,
        });
        return okResult(
          `Moved "${paper.title}" to ${paper.topic || '根目录'}.`,
          { paper, topics: vault.listTopics() }
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_move_papers_batch',
    {
      title: 'Batch Move Papers to Folder',
      description:
        'Move multiple papers into a target folder under papers/ (empty string moves to root papers/).',
      inputSchema: {
        paper_ids: z.array(z.string().min(1)).min(1).max(200),
        topic: z.string(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const targetTopic = args.topic.trim();
        let movedCount = 0;
        const movedIds: string[] = [];
        for (const paperId of args.paper_ids) {
          const existing = vault.getPaper(paperId);
          if (!existing) continue;
          if ((existing.topic || '') === targetTopic) continue;
          const updated = await vault.updatePaperMetadata({
            paperId,
            topic: targetTopic,
          });
          movedCount++;
          movedIds.push(updated.paperId);
        }
        return okResult(
          `Moved ${movedCount} papers to "${targetTopic || 'papers/'}".`,
          { movedCount, movedIds, topic: targetTopic, topics: vault.listTopics() }
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_test_easyscholar',
    {
      title: 'Query EasyScholar Journal Rank',
      description:
        'Query EasyScholar Open API for a journal impact factor and partition ranks (used for testing key or refreshing journal metrics).',
      inputSchema: {
        venue: z.string().min(1),
        secret_key: z.string().optional(),
        force_refresh: z.boolean().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const key = (args.secret_key || configStore.get().easyscholar?.secretKey || '').trim();
        if (!key) {
          return errResult('请先填写或保存 EasyScholar SecretKey。');
        }
        const res = await easyScholar.queryVenue(
          args.venue,
          key,
          Boolean(args.force_refresh)
        );
        return okResult(
          res.metrics
            ? `查询成功：${args.venue}`
            : `未在 EasyScholar 收录中找到「${args.venue}」。`,
          res as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_get_update_status',
    {
      title: 'Get Plugin Update Status',
      description: 'Return current PaperRead version, auto-update toggle, and latest check status.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      return okResult('ok', { status: updater.getStatus() });
    }
  );

  server.registerTool(
    'app_check_update',
    {
      title: 'Check GitHub for PaperRead Updates',
      description:
        'Check latest GitHub Release of siyih2352-cloud/paper-read and optionally install automatically.',
      inputSchema: {
        auto_install: z.boolean().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      const status = await updater.checkForUpdate({
        manual: true,
        autoInstall: Boolean(args?.auto_install),
      });
      return okResult(status.message || 'ok', { status });
    }
  );

  server.registerTool(
    'app_install_update',
    {
      title: 'Install Latest PaperRead Update',
      description:
        'Download, SHA-256 verify, and atomically install the latest GitHub Release bundle into the plugin directory.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      const status = await updater.installLatestUpdate();
      return okResult(status.message || 'ok', { status });
    }
  );

  server.registerTool(
    'app_detect_ai_engines',
    {
      title: 'Detect Local Subscription CLIs & AI Engines',
      description:
        'Detect installed local subscription CLIs (agy, claude, codex, gemini) and report active AI engine summary.',
      inputSchema: {
        probe_versions: z.boolean().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const summary = summarizeAiEngine(configStore.get(), {
          probeVersions: args?.probe_versions !== false,
        });
        return okResult(summary.activeLabel, { summary });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_save_region_image',
    {
      title: 'Save Cropped Region Image',
      description:
        'Persist a canvas-cropped Figure/Table JPEG into {paper}/assets/regions/ so standalone notes and Obsidian can display it directly.',
      inputSchema: {
        paper_id: z.string().min(1),
        region_id: z.string().min(1),
        data_uri: z.string().min(64),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = vault.saveRegionImage(args.paper_id, args.region_id, args.data_uri);
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_start_cli_install',
    {
      title: 'Install Subscription CLI in Background',
      description:
        'Run the official installer for agy, claude, codex, or gemini asynchronously with progress tracking.',
      inputSchema: {
        kind: z.enum(['agy', 'claude', 'codex', 'gemini']),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const job = cliInstaller.startInstall(args.kind as CliEngineKind);
        return okResult(job.stageMessage, { job });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_poll_cli_install',
    {
      title: 'Poll Subscription CLI Install Progress',
      description:
        'Poll background install progress for subscription CLIs and return updated engine summary when finished.',
      inputSchema: {
        kind: z.enum(['agy', 'claude', 'codex', 'gemini']).optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const statuses = cliInstaller.listStatuses();
        const job = args?.kind ? statuses[args.kind as CliEngineKind] : undefined;
        const summary =
          job?.status === 'done'
            ? summarizeAiEngine(configStore.get(), { probeVersions: true })
            : undefined;
        return okResult('ok', { job, statuses, summary });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_cancel_cli_install',
    {
      title: 'Cancel Subscription CLI Install',
      description: 'Cancel an active background CLI installation.',
      inputSchema: {
        kind: z.enum(['agy', 'claude', 'codex', 'gemini']),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const job = cliInstaller.cancelInstall(args.kind as CliEngineKind);
        return okResult(job.stageMessage, { job });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_open_cli_login',
    {
      title: 'Open System Terminal for Subscription CLI Login',
      description:
        'Launch the OS terminal running the subscription CLI login flow so the user can complete OAuth authorization in browser without copying commands.',
      inputSchema: {
        kind: z.enum(['agy', 'claude', 'codex', 'gemini']),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const customPath = configStore.get().aiEngine?.cliPaths?.[args.kind as CliEngineKind];
        const res = launchCliTerminalLogin(args.kind as CliEngineKind, customPath);
        return okResult(res.message, res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_test_ai_engine',
    {
      title: 'Test Local AI Engine Connectivity',
      description:
        'Send a lightweight connectivity test to the configured or specified subscription CLI / OpenAI / Ollama provider.',
      inputSchema: {
        provider: z
          .enum(['auto', 'agy', 'claude', 'codex', 'gemini', 'openai', 'ollama'])
          .optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const result = await testAiEngineConnection(
          configStore.get(),
          args?.provider as AiEngineProvider | undefined
        );
        return okResult(
          `${result.providerLabel} 连接成功 (${result.elapsedMs}ms): ${result.reply}`,
          result as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_prepare_skill_interview',
    {
      title: 'Prepare Dynamic /grill-me Interview Questions',
      description:
        'Read previews of the selected paper(s) and generate 2-3 paper-specific /grill-me clarifying questions using the local AI engine.',
      inputSchema: {
        skill_id: z.string().min(1),
        paper_ids: z.array(z.string()).default([]),
        user_input: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const skillSpec = skillStore.getSkill(args.skill_id as ResearchSkillId);
        const result = await prepareSkillInterview({
          vault,
          settings: configStore.get(),
          skillId: args.skill_id as ResearchSkillId,
          skillSpec,
          paperIds: args.paper_ids || [],
          userInput: args.user_input,
        });
        return okResult('ok', result as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_start_skill_job',
    {
      title: 'Start Async Skill Note Generation Job',
      description:
        'Launch an asynchronous background skill job using the local subscription CLI / API engine to generate and save a categorized Markdown note.',
      inputSchema: {
        skill_id: z.string().min(1),
        paper_ids: z.array(z.string()).default([]),
        user_input: z.string().optional(),
        answers: z
          .array(
            z.object({
              questionId: z.string(),
              question: z.string(),
              selected: z.array(z.string()),
              customText: z.string().optional(),
            })
          )
          .optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const skillSpec = skillStore.getSkill(args.skill_id as ResearchSkillId);
        const job = skillJobs.startJob({
          vault,
          settings: configStore.get(),
          skillId: args.skill_id as ResearchSkillId,
          skillSpec,
          paperIds: args.paper_ids || [],
          userInput: args.user_input,
          answers: args.answers as SkillInterviewAnswer[] | undefined,
        });
        return okResult(job.stageMessage, { job });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  // ---- Custom Skill Registry, Protocol Validator & AI Skill Creator ----
  server.registerTool(
    'app_list_skills',
    {
      title: 'List All Skills',
      description:
        'List built-in, overridden, and custom skills stored in Vault .paperread/skills/ along with the PaperRead Skill Protocol v1 template.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      return okResult('ok', {
        skills: skillStore.listAllSkills(),
        templateMarkdown: getSkillProtocolTemplate(),
      });
    }
  );

  server.registerTool(
    'app_validate_skill',
    {
      title: 'Validate Skill Against PaperRead Protocol v1',
      description:
        'Validate a raw SKILL.md document against PaperRead Skill Protocol v1 and return structured errors and warnings.',
      inputSchema: {
        raw_markdown: z.string(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      const validation = validateSkillMarkdown(args.raw_markdown);
      return okResult(validation.valid ? 'valid' : 'invalid', {
        validation,
      });
    }
  );

  server.registerTool(
    'app_save_skill',
    {
      title: 'Save Custom or Overridden Skill',
      description:
        'Validate and persist a SKILL.md into Vault .paperread/skills/<name>/SKILL.md.',
      inputSchema: {
        raw_markdown: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = skillStore.saveSkill(args.raw_markdown);
        return okResult(`Saved skill "${res.skill.titleZh}" (${res.skill.id}).`, {
          skill: res.skill,
          validation: res.validation,
          skills: skillStore.listAllSkills(),
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_delete_skill',
    {
      title: 'Delete Custom Skill or Reset Built-in Override',
      description:
        'Delete a custom skill or revert an edited built-in skill back to its bundled default.',
      inputSchema: {
        skill_id: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = skillStore.deleteOrResetSkill(args.skill_id);
        return okResult(
          res.action === 'reset'
            ? `已将内置技能「${args.skill_id}」恢复为默认版本。`
            : `已删除自定义技能「${args.skill_id}」。`,
          {
            ...res,
            skills: skillStore.listAllSkills(),
          }
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_prepare_skill_creator_interview',
    {
      title: 'Prepare /grill-me Interview for AI Skill Creator',
      description:
        'Generate 2-3 clarifying /grill-me questions from a natural-language skill goal.',
      inputSchema: {
        goal: z.string().min(2),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = await prepareSkillCreatorInterview({
          settings: configStore.get(),
          goal: args.goal,
          existingSkills: skillStore.listAllSkills(),
        });
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_generate_custom_skill',
    {
      title: 'Generate Protocol-Compliant Skill via AI',
      description:
        'Author a PaperRead Skill Protocol v1 SKILL.md from the user goal and /grill-me answers and validate it.',
      inputSchema: {
        goal: z.string().min(2),
        answers: z
          .array(
            z.object({
              questionId: z.string(),
              question: z.string(),
              selected: z.array(z.string()),
              customText: z.string().optional(),
            })
          )
          .optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const res = await generateSkillFromInterview({
          settings: configStore.get(),
          goal: args.goal,
          answers: args.answers as SkillInterviewAnswer[] | undefined,
          existingSkills: skillStore.listAllSkills(),
        });
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_adapt_skill_to_protocol',
    {
      title: 'Auto-Adapt External SKILL.md to PaperRead Protocol v1',
      description:
        'Use the configured AI engine to rewrite an imported external SKILL.md so it strictly complies with PaperRead Skill Protocol v1.',
      inputSchema: {
        raw_markdown: z.string().min(10),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const currentValidation = validateSkillMarkdown(args.raw_markdown);
        const res = await adaptExternalSkillWithAi({
          settings: configStore.get(),
          rawMarkdown: args.raw_markdown,
          validation: currentValidation,
          existingSkills: skillStore.listAllSkills(),
        });
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  // ---- Per-Paper Persistent Native AI Chat Tools ----
  server.registerTool(
    'app_get_paper_chat',
    {
      title: 'Get Paper Chat Thread',
      description: 'Read persisted inline AI chat history for a paper.',
      inputSchema: {
        paper_id: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const thread = paperChatStore.getThread(args.paper_id);
        return okResult('ok', { thread });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_ask_paper_chat',
    {
      title: 'Ask Inline AI Assistant About Paper',
      description:
        'Ask a contextual question grounded in the paper, current page, and optional selected quote/region using the built-in local AI engine.',
      inputSchema: {
        paper_id: z.string().min(1),
        question: z.string().min(1),
        current_page: z.number().int().min(1).optional(),
        quote: z
          .object({
            page: z.number().int().min(1),
            text: z.string(),
            regionId: z.string().optional(),
            regionLabel: z.string().optional(),
            isWord: z.boolean().optional(),
          })
          .optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const res = await askPaperChat({
          vault,
          settings: configStore.get(),
          chatStore: paperChatStore,
          paperId: args.paper_id,
          question: args.question,
          currentPage: args.current_page,
          quote: args.quote,
        });
        return okResult(res.replyMessage.content, res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_clear_paper_chat',
    {
      title: 'Clear Paper Chat History',
      description: 'Start a fresh inline AI chat thread for a paper.',
      inputSchema: {
        paper_id: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const thread = paperChatStore.clearThread(args.paper_id);
        return okResult('cleared', { thread });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_get_workbench_chat',
    {
      title: 'Get AI Workbench Chat Thread',
      description: 'Load the persisted multi-paper AI Workbench conversation thread.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      try {
        const thread = paperChatStore.getThread(WORKBENCH_CHAT_THREAD_ID);
        return okResult('ok', { thread });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_ask_workbench_chat',
    {
      title: 'Ask AI Workbench Multi-Paper Chat',
      description:
        'Ask a free-form research question in the AI Workbench with optional 0/1/multi-paper Vault context.',
      inputSchema: {
        question: z.string().min(1),
        paper_ids: z.array(z.string().min(1)).max(8).optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const res = await askWorkbenchChat({
          vault,
          settings: configStore.get(),
          chatStore: paperChatStore,
          question: args.question,
          paperIds: args.paper_ids,
        });
        return okResult(res.replyMessage.content, res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_clear_workbench_chat',
    {
      title: 'Clear AI Workbench Chat History',
      description: 'Start a fresh conversation in the AI Workbench.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      try {
        const thread = paperChatStore.clearThread(WORKBENCH_CHAT_THREAD_ID);
        return okResult('cleared', { thread });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_save_chat_as_note',
    {
      title: 'Save Paper Chat as Q&A Note',
      description:
        'Convert the paper inline AI chat thread into a structured Markdown note under notes/qa/.',
      inputSchema: {
        paper_id: z.string().min(1),
        title: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const note = await saveChatAsQaNote({
          vault,
          chatStore: paperChatStore,
          paperId: args.paper_id,
          title: args.title,
        });
        return okResult(`Saved Q&A note ${note.targetId}`, { note });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'app_poll_skill_job',
    {
      title: 'Poll Async Skill Job Status',
      description: 'Check current progress, status, or created note of a background skill job.',
      inputSchema: {
        job_id: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      const job = skillJobs.getJob(args.job_id);
      if (!job) return errResult(`Skill job not found: ${args.job_id}`);
      return okResult(job.stageMessage, { job });
    }
  );

  server.registerTool(
    'app_list_skill_jobs',
    {
      title: 'List Active and Recent Skill Jobs',
      description: 'Return all active and recently completed background skill jobs.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      return okResult('ok', { jobs: skillJobs.listJobs() });
    }
  );

  server.registerTool(
    'app_cancel_skill_job',
    {
      title: 'Cancel Running Skill Job',
      description: 'Abort a running background skill job and terminate its subprocess.',
      inputSchema: {
        job_id: z.string().min(1),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      const job = skillJobs.cancelJob(args.job_id);
      if (!job) return errResult(`Skill job not found: ${args.job_id}`);
      return okResult(job.stageMessage, { job });
    }
  );

  server.registerTool(
    'app_create_note',
    {
      title: 'Create Vault Note',
      description:
        'Create a new categorized Markdown note under notes/ optionally linked to one or more papers.',
      inputSchema: {
        title: z.string().min(1),
        kind: z
          .enum([
            'deep-read',
            'critique',
            'compare',
            'survey',
            'idea',
            'writing',
            'qa',
            'general',
          ])
          .optional(),
        paper_ids: z.array(z.string().min(1)).optional(),
        tags: z.array(z.string()).optional(),
        initial_content: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        const doc = await vault.createVaultNote({
          title: args.title,
          kind: args.kind as NoteKind | undefined,
          papers: args.paper_ids,
          tags: args.tags,
          content: args.initial_content,
        });
        return okResult(
          `Created note ${doc.targetId}`,
          doc as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  return { server, vault, configStore, updater };
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  const { server, updater } = createPaperReadServer({
    dataDir: cli.dataDir,
    vaultPath: cli.vault,
  });
  updater.startBackgroundScheduler();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(__filename);
  }
})();
if (isMain) {
  main().catch((err) => {
    console.error('[paper-read] fatal error:', err);
    process.exit(1);
  });
}
