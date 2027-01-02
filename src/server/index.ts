#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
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
import { PAPERREAD_VERSION } from '../shared/version.js';
import { ConfigStore, resolveDataDir } from './config.js';
import { writeFileAtomicSync } from './fs-atomic.js';
import { CliInstallManager, summarizeAiEngine } from './ai-engine.js';
import { SkillJobManager } from './skill-runner.js';
import { SkillStore } from './skill-store.js';
import {
  APP_ONLY,
  errResult,
  okResult,
  type PaperReadToolContext,
} from './tools/context.js';
import { registerPublicVaultTools } from './tools/public-vault-tools.js';
import { registerAiWorkbenchTools } from './tools/ai-workbench-tools.js';
import {
  buildAndSaveLayoutFromPaddleJsonl,
  downloadPaddleJsonl,
  pollPaddleOcrJob,
  submitPaddleOcrJob,
} from './paddle-parser.js';
import { extractPdfPageDimensions } from './pdf-extract.js';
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
  buildOverlaySettingsFingerprint,
  buildTranslationCacheKey,
  doesOverlayFingerprintMatch,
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

export const MAX_UPLOAD_PDF_BYTES = 150 * 1024 * 1024; // 150 MiB safety cap

interface UploadSession {
  uploadId: string;
  filename: string;
  totalBytes: number;
  totalChunks: number;
  receivedChunks: Set<number>;
  receivedBytes: number;
  stageDir: string;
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
  const paperChatStore = vault.getChatStore();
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
  const inFlightParsePolls = new Map<
    string,
    Promise<{ jobStatus: ParseJobStatus; layout?: ReturnType<VaultEngine['getPaperLayout']> }>
  >();
  const backgroundParseTimers = new Map<string, ReturnType<typeof setTimeout>>();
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
      const targetPaperId = paperChatStore.resolveCurrentId(existing.paperId);
      const latestBeforeWrite = vault.getPaper(targetPaperId);
      if (!latestBeforeWrite) {
        return { paper: existing, translated: false, providerUsed: res.providerUsed };
      }
      if (!force && latestBeforeWrite.titleZh?.trim()) {
        return {
          paper: latestBeforeWrite,
          translated: false,
          providerUsed: res.providerUsed,
        };
      }
      const updated = await vault.updatePaperMetadata({
        paperId: targetPaperId,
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
      const targetPaperId = paperChatStore.resolveCurrentId(existing.paperId);
      const latestBeforeWrite = vault.getPaper(targetPaperId);
      if (!latestBeforeWrite) {
        return { paper: existing, tags: existing.tags, updated: false, source: res.source };
      }
      if (!force && latestBeforeWrite.tags.length > 0) {
        return {
          paper: latestBeforeWrite,
          tags: latestBeforeWrite.tags,
          updated: false,
          source: 'existing',
        };
      }
      const updated = await vault.updatePaperMetadata({
        paperId: targetPaperId,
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
    scheduleBackgroundParsePoll(paperId, 2500);
    return { jobStatus };
  };

  const scheduleBackgroundParsePoll = (paperId: string, delayMs = 2800) => {
    if (backgroundParseTimers.has(paperId)) return;
    const timer = setTimeout(async () => {
      backgroundParseTimers.delete(paperId);
      try {
        const res = await pollParseJobOnce(paperId);
        const st = res.jobStatus.status;
        if (st === 'pending' || st === 'running' || st === 'saving') {
          scheduleBackgroundParsePoll(paperId, 3000);
        }
      } catch {
        // Transient network hiccup: retry if job is still active
        const cur = parseJobs.get(paperId);
        if (cur && (cur.status === 'pending' || cur.status === 'running')) {
          scheduleBackgroundParsePoll(paperId, 5000);
        }
      }
    }, delayMs);
    timer.unref?.();
    backgroundParseTimers.set(paperId, timer);
  };

  const pollParseJobOnce = async (
    paperId: string
  ): Promise<{ jobStatus: ParseJobStatus; layout?: ReturnType<VaultEngine['getPaperLayout']> }> => {
    const existingPoll = inFlightParsePolls.get(paperId);
    if (existingPoll) return existingPoll;

    const work = (async () => {
      const resolvedId = paperChatStore.resolveCurrentId(paperId);
      const cur = parseJobs.get(paperId) || parseJobs.get(resolvedId);
      if (!cur || !cur.jobId) {
        const cached = vault.getPaperLayout(resolvedId);
        if (cached) {
          return {
            jobStatus: {
              paperId: resolvedId,
              status: 'done' as const,
              model: cached.model,
              extractedPages: cached.pageCount,
              totalPages: cached.pageCount,
            },
            layout: cached,
          };
        }
        return { jobStatus: { paperId: resolvedId, status: 'idle' as const } };
      }

      if (cur.status === 'done') {
        return { jobStatus: cur, layout: vault.getPaperLayout(resolvedId) };
      }
      if (cur.status === 'failed' || cur.status === 'saving') {
        return { jobStatus: cur };
      }

      const token = configStore.get().parser.accessToken;
      const polled = await pollPaddleOcrJob(cur.jobId, token);

      if (polled.state === 'failed') {
        const failed: ParseJobStatus = {
          ...cur,
          paperId: resolvedId,
          status: 'failed',
          error: polled.errorMsg || '百度 PaddleOCR 解析失败',
        };
        parseJobs.set(resolvedId, failed);
        if (resolvedId !== paperId) parseJobs.set(paperId, failed);
        return { jobStatus: failed };
      }

      if (polled.state === 'success') {
        if (!polled.jsonlUrl) {
          const failed: ParseJobStatus = {
            ...cur,
            paperId: resolvedId,
            status: 'failed',
            error: '解析完成但未返回结果文件链接 (jsonUrl/jsonlUrl)。',
          };
          parseJobs.set(resolvedId, failed);
          if (resolvedId !== paperId) parseJobs.set(paperId, failed);
          return { jobStatus: failed };
        }
        const savingStatus: ParseJobStatus = {
          ...cur,
          paperId: resolvedId,
          status: 'saving',
          extractedPages: polled.extractedPages ?? cur.totalPages,
          totalPages: polled.totalPages ?? cur.totalPages,
          message: '正在下载解析结果、裁切表图并更新全文索引...',
        };
        parseJobs.set(resolvedId, savingStatus);

        try {
          const targetPaper = vault.getPaper(resolvedId);
          let pageDimensions: Array<{ width: number; height: number }> | undefined;
          if (targetPaper?.pdfAbsPath && fs.existsSync(targetPaper.pdfAbsPath)) {
            try {
              pageDimensions = await extractPdfPageDimensions(targetPaper.pdfAbsPath);
            } catch {
              // non-fatal; falls back to heuristic dimensions
            }
          }

          const jsonlText = await downloadPaddleJsonl(polled.jsonlUrl);
          const { layout } = await buildAndSaveLayoutFromPaddleJsonl({
            paperId: resolvedId,
            paperAbsDir: vault.getPaperAbsDir(resolvedId),
            model: cur.model || configStore.get().parser.model,
            jsonlText,
            pageDimensions,
          });
          await vault.indexSinglePaper(resolvedId);
          const doneStatus: ParseJobStatus = {
            ...cur,
            paperId: resolvedId,
            status: 'done',
            extractedPages: layout.pageCount,
            totalPages: layout.pageCount,
            message: `解析完成：识别 ${layout.summary.figures} 张图、${layout.summary.tables} 张表、${layout.summary.formulas} 个公式、${layout.summary.paragraphs} 个段落。`,
          };
          parseJobs.set(resolvedId, doneStatus);
          if (resolvedId !== paperId) parseJobs.delete(paperId);
          pruneFinishedParseJobs();
          return { jobStatus: doneStatus, layout };
        } catch (err) {
          const failed: ParseJobStatus = {
            ...cur,
            paperId: resolvedId,
            status: 'failed',
            error: err instanceof Error ? err.message : String(err),
          };
          parseJobs.set(resolvedId, failed);
          if (resolvedId !== paperId) parseJobs.delete(paperId);
          pruneFinishedParseJobs();
          return { jobStatus: failed };
        }
      }

      const running: ParseJobStatus = {
        ...cur,
        paperId: resolvedId,
        status: polled.state,
        extractedPages: polled.extractedPages ?? cur.extractedPages,
        totalPages: polled.totalPages ?? cur.totalPages,
        message:
          polled.totalPages && polled.extractedPages !== undefined
            ? `百度解析中（${polled.extractedPages} / ${polled.totalPages} 页）...`
            : '百度解析队列处理中...',
      };
      parseJobs.set(resolvedId, running);
      if (resolvedId !== paperId) parseJobs.set(paperId, running);
      return { jobStatus: running };
    })().finally(() => {
      inFlightParsePolls.delete(paperId);
    });

    inFlightParsePolls.set(paperId, work);
    return work;
  };

  const MAX_FINISHED_PARSE_JOBS = 100;

  const pruneFinishedParseJobs = () => {
    const finishedKeys: string[] = [];
    for (const [pid, job] of parseJobs.entries()) {
      if (job.status === 'done' || job.status === 'failed' || job.status === 'idle') {
        finishedKeys.push(pid);
      }
    }
    if (finishedKeys.length > MAX_FINISHED_PARSE_JOBS) {
      const excess = finishedKeys.length - MAX_FINISHED_PARSE_JOBS;
      for (let i = 0; i < excess; i++) {
        parseJobs.delete(finishedKeys[i]);
      }
    }
  };

  const purgePaperRuntimeState = (paperId: string) => {
    const timer = backgroundParseTimers.get(paperId);
    if (timer) {
      clearTimeout(timer);
      backgroundParseTimers.delete(paperId);
    }
    inFlightParsePolls.delete(paperId);
    parseJobs.delete(paperId);
  };

  const migratePaperRuntimeState = (oldPaperId: string, newPaperId: string) => {
    if (!oldPaperId || !newPaperId || oldPaperId === newPaperId) return;
    const job = parseJobs.get(oldPaperId);
    if (job) {
      parseJobs.delete(oldPaperId);
      parseJobs.set(newPaperId, { ...job, paperId: newPaperId });
    }
    const timer = backgroundParseTimers.get(oldPaperId);
    if (timer) {
      clearTimeout(timer);
      backgroundParseTimers.delete(oldPaperId);
      if (job && (job.status === 'pending' || job.status === 'running')) {
        scheduleBackgroundParsePoll(newPaperId);
      }
    }
  };

  const migrateFolderRuntimeState = (oldTopic: string, newTopic: string) => {
    const oldPrefix = oldTopic ? `papers/${oldTopic}/` : 'papers/';
    const newPrefix = newTopic ? `papers/${newTopic}/` : 'papers/';
    if (oldPrefix === newPrefix) return;
    for (const pid of [...parseJobs.keys()]) {
      if (pid.startsWith(oldPrefix)) {
        const nextId = `${newPrefix}${pid.slice(oldPrefix.length)}`;
        migratePaperRuntimeState(pid, nextId);
      }
    }
  };

  const destroyUploadSession = (uploadId: string) => {
    const sess = uploadSessions.get(uploadId);
    if (!sess) return;
    uploadSessions.delete(uploadId);
    try {
      if (sess.stageDir && fs.existsSync(sess.stageDir)) {
        fs.rmSync(sess.stageDir, { recursive: true, force: true });
      }
    } catch {
      // ignore
    }
  };

  const pruneExpiredUploads = () => {
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [id, sess] of uploadSessions.entries()) {
      if (sess.createdAt < cutoff) destroyUploadSession(id);
    }
  };

  setInterval(pruneExpiredUploads, 10 * 60 * 1000).unref();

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
    const activeParseJobs = Array.from(parseJobs.values()).filter(
      (j) =>
        j.status === 'pending' ||
        j.status === 'running' ||
        j.status === 'saving'
    );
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
      activeSkillJobs: skillJobs.listJobs(),
      activeParseJobs,
      activeCommand,
    };
  };

  const server = new McpServer({
    name: 'paper-read',
    version: PAPERREAD_VERSION,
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

  const toolContext: PaperReadToolContext = {
    server,
    appUri: APP_URI,
    vault,
    configStore,
    skillStore,
    paperChatStore,
    skillJobs,
    cliInstaller,
    ensureScanned,
    enrichPaperWithEasyScholar,
    translateAndPersistPaperTitle,
    autoTagAndPersistPaper,
    startParseJob,
    pollParseJobOnce,
    purgePaperRuntimeState,
    migratePaperRuntimeState,
  };

  // ---- Public UI Entrypoints & Agentero-Compatible Vault MCP Tools ----
  registerPublicVaultTools(toolContext);

  // ---- App-Only UI Tools (Hidden from Model) ----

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
        overlay_rects: z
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
          overlayRects: args.overlay_rects,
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
        'Translate a paper title into Chinese using the configured translation engine (optionally previewing without mutating NOTES.md until Save).',
      inputSchema: {
        paper_id: z.string().min(1),
        force: z.boolean().optional(),
        preview_only: z.boolean().optional(),
        title_override: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        if (args.preview_only) {
          await ensureScanned();
          const existing = vault.getPaper(args.paper_id);
          const sourceTitle = (args.title_override ?? existing?.title ?? '').trim();
          if (!sourceTitle) {
            return errResult('论文标题为空，无法翻译。');
          }
          if (isPredominantlyChinese(sourceTitle)) {
            return okResult(sourceTitle, {
              paper: existing,
              titleZh: sourceTitle,
              translated: false,
              providerUsed: 'native',
            });
          }
          const cfg = configStore.get().translation;
          const modelKey = resolveEffectiveModelKey(cfg);
          const cacheKey = buildTranslationCacheKey({
            text: sourceTitle,
            targetLang: (cfg.targetLang || 'zh-CN').toLowerCase().startsWith('zh')
              ? cfg.targetLang || 'zh-CN'
              : 'zh-CN',
            modelKey: `title:${modelKey}`,
          });
          const res = await translationCache.getOrCompute({
            cacheKey,
            modelKey: `title:${modelKey}`,
            forceRefresh: Boolean(args.force),
            compute: () => translatePaperTitle(sourceTitle, cfg),
          });
          const nextTitleZh = res.translation.trim();
          return okResult(nextTitleZh || sourceTitle, {
            paper: existing,
            titleZh: nextTitleZh,
            translated: Boolean(nextTitleZh && nextTitleZh !== sourceTitle),
            providerUsed: res.providerUsed,
          });
        }

        const res = await translateAndPersistPaperTitle(
          args.paper_id,
          Boolean(args.force)
        );
        return okResult(res.paper.titleZh || res.paper.title, {
          paper: res.paper,
          titleZh: res.paper.titleZh,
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
        const baseCfg = configStore.get().translation;
        const targetLang = args.target_lang || baseCfg.targetLang || 'zh-CN';
        const cfg = { ...baseCfg, targetLang };
        const preserveCitations = Boolean(configStore.get().overlayPreserveCitations);
        const expectedFingerprint = buildOverlaySettingsFingerprint(
          cfg,
          preserveCitations
        );
        const overlay = vault.getPaperOverlay(args.paper_id, targetLang);
        const settingsMatch = overlay
          ? doesOverlayFingerprintMatch({
              storedFingerprint: overlay.settingsFingerprint,
              expectedFingerprint,
              config: cfg,
              preserveCitations,
            })
          : true;
        return okResult('ok', { overlay, expectedFingerprint, settingsMatch });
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
                    source_line_height: z.number().optional(),
                    first_line_indent: z.number().optional(),
                    text_align: z.enum(['start', 'center', 'end', 'justify']).optional(),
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
        const modelKey = buildOverlaySettingsFingerprint(
          cfg,
          preserveCitations,
          args.bilibili_model
        );

        const existingDoc = vault.getPaperOverlay(args.paper_id, targetLang);
        const fingerprintMatches = existingDoc
          ? doesOverlayFingerprintMatch({
              storedFingerprint: existingDoc.settingsFingerprint,
              expectedFingerprint: modelKey,
              config: cfg,
              preserveCitations,
            })
          : true;
        const persistedMap =
          !forceRefresh && fingerprintMatches
            ? existingDoc?.translationMap || {}
            : {};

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
              sourceLineHeight: sl.source_line_height,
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
                sourceLineHeight: sl.source_line_height,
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
            settingsFingerprint: modelKey,
            totalPages: args.total_pages,
            blocks: producedBlocks,
            replacePages: safeReplacePages,
            extraTranslations,
            resetTranslationMap: !fingerprintMatches,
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
          easyScholar,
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
        await ensureScanned();
        const res = clearUnifiedCache({
          scope: args.scope || 'all',
          dataDir,
          thumbsDir,
          translationCache,
          easyScholar,
          vault,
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
      if (args.total_bytes > MAX_UPLOAD_PDF_BYTES) {
        const mb = (args.total_bytes / (1024 * 1024)).toFixed(1);
        return errResult(
          `PDF 文件过大（${mb} MB，上限 150 MB），请先压缩或拆分后再导入。`
        );
      }
      const uploadId = `up-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
      const stageDir = fs.mkdtempSync(
        path.join(os.tmpdir(), `paperread-upload-${uploadId}-`)
      );
      uploadSessions.set(uploadId, {
        uploadId,
        filename: args.filename,
        totalBytes: args.total_bytes,
        totalChunks: args.total_chunks,
        receivedChunks: new Set<number>(),
        receivedBytes: 0,
        stageDir,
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
      const buf = Buffer.from(args.data_base64, 'base64');
      if (sess.receivedBytes + buf.byteLength > MAX_UPLOAD_PDF_BYTES + 1024 * 1024) {
        destroyUploadSession(args.upload_id);
        return errResult('上传的 PDF 数据总体积超出 150 MB 安全限制，已中止上传。');
      }
      const partPath = path.join(sess.stageDir, `${args.chunk_index}.part`);
      if (!sess.receivedChunks.has(args.chunk_index)) {
        sess.receivedBytes += buf.byteLength;
        sess.receivedChunks.add(args.chunk_index);
      }
      fs.writeFileSync(partPath, buf);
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
        if (sess.receivedChunks.size < sess.totalChunks) {
          return errResult('Some PDF upload chunks are missing. Please retry upload.');
        }

        const partBuffers: Buffer[] = [];
        for (let i = 0; i < sess.totalChunks; i++) {
          const partPath = path.join(sess.stageDir, `${i}.part`);
          if (!fs.existsSync(partPath)) {
            return errResult(`Missing upload chunk ${i}. Please retry upload.`);
          }
          partBuffers.push(fs.readFileSync(partPath));
        }
        const fullBuf = Buffer.concat(partBuffers);
        partBuffers.length = 0;

        if (args.target_paper_id) {
          const paper = await vault.attachPdfToPaper(args.target_paper_id, fullBuf);
          destroyUploadSession(args.upload_id);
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
          destroyUploadSession(args.upload_id);
        }

        return okResult(res.message, {
          ...res,
          uploadId: res.status === 'duplicate_conflict' ? args.upload_id : undefined,
        } as unknown as Record<string, unknown>);
      } catch (err) {
        destroyUploadSession(args.upload_id);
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
        writeFileAtomicSync(resolveThumbPath(paper), buf);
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
        preview_only: z.boolean().optional(),
        title_override: z.string().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        await ensureScanned();
        if (args.paper_id) {
          if (args.preview_only) {
            const existing = vault.getPaper(args.paper_id);
            if (!existing) {
              return errResult(`Paper not found: ${args.paper_id}`);
            }
            const effectivePaper: PaperRecord =
              args.title_override && args.title_override.trim()
                ? { ...existing, title: args.title_override.trim() }
                : existing;
            const res = await generateAutoTagsForPaper({
              vault,
              settings: configStore.get(),
              paper: effectivePaper,
            });
            return okResult(
              res.tags.length > 0
                ? `已生成标签：${res.tags.join(', ')}`
                : '未能提取到新标签',
              {
                paper: existing,
                tags: res.tags,
                updated: false,
                source: res.source,
              }
            );
          }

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
          migrateFolderRuntimeState(res.oldTopic, res.newTopic);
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
        migratePaperRuntimeState(args.paper_id, paper.paperId);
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
          migratePaperRuntimeState(paperId, updated.paperId);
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

  // ---- AI Engine, Custom Skill Protocol v1, PaperChat & AI Workbench Tools ----
  registerAiWorkbenchTools(toolContext);

  return { server, vault, configStore, updater };
}

let mainStarted = false;

export async function main() {
  if (mainStarted) return;
  mainStarted = true;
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
