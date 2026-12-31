import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Columns2,
  Download,
  ExternalLink,
  FileText,
  Highlighter,
  Image,
  Loader2,
  MessageSquare,
  Plus,
  Settings,
  Square,
  X,
} from 'lucide-react';
import type {
  AiEngineSummary,
  BootstrapPayload,
  CustomSkillRecord,
  LibraryViewMode,
  NoteDocument,
  NoteKind,
  OverlayFontFamily,
  PaperChatQuote,
  PaperLayout,
  PaperMark,
  PaperRecord,
  ParseJobStatus,
  PdfPaperTheme,
  PublicPluginSettings,
  ResearchSkillId,
  SkillJobStatus,
  ThemePreset,
  TitleDisplayMode,
  UpdateStatus,
  VaultNoteSummary,
} from '../shared/types';
import {
  PaperReadHostBridge,
  type HostCapabilitiesSummary,
  type ToolResultEnvelope,
} from './lib/mcp';
import { applyThemePreset } from './lib/themes';
import { LibraryView } from './components/LibraryView';
import { PdfReader } from './components/PdfReader';
import { NotesPanel } from './components/NotesPanel';
import { MarksPanel } from './components/MarksPanel';
import { RegionsPanel } from './components/RegionsPanel';
import { PaperChatPanel } from './components/PaperChatPanel';
import { ImportModal } from './components/ImportModal';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import { TrashModal } from './components/TrashModal';
import { DuplicatesModal } from './components/DuplicatesModal';
import { MetadataModal } from './components/MetadataModal';
import { SkillLauncherModal } from './components/SkillLauncherModal';
import { SkillEditorModal } from './components/SkillEditorModal';

const cloudParsePrivacyNotifiedPapers = new Set<string>();

export const App: React.FC = () => {
  const bridge = useMemo(() => new PaperReadHostBridge(), []);
  const shellRef = useRef<HTMLDivElement>(null);

  const [caps, setCaps] = useState<HostCapabilitiesSummary>({
    canSendMessage: false,
    canUpdateContext: false,
    canOpenLinks: false,
    connected: false,
  });

  const [width, setWidth] = useState<number>(() => window.innerWidth);
  const isWide = width >= 860;

  // Vault state
  const [settings, setSettings] = useState<PublicPluginSettings | null>(null);
  const [papers, setPapers] = useState<PaperRecord[]>([]);
  const [topics, setTopics] = useState<string[]>([]);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [notes, setNotes] = useState<VaultNoteSummary[]>([]);
  const [trashCount, setTrashCount] = useState(0);
  const [duplicateGroupCount, setDuplicateGroupCount] = useState(0);
  const [agenteroCatalogDetected, setAgenteroCatalogDetected] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [aiEngineSummary, setAiEngineSummary] = useState<AiEngineSummary | null>(null);
  const [skills, setSkills] = useState<CustomSkillRecord[]>([]);
  const [skillJobs, setSkillJobs] = useState<SkillJobStatus[]>([]);
  const [dismissedJobIds, setDismissedJobIds] = useState<Set<string>>(() => new Set());
  const handledDoneJobsRef = useRef<Set<string>>(new Set());
  const [dismissedUpdateBanner, setDismissedUpdateBanner] = useState(false);
  const [installingFromBanner, setInstallingFromBanner] = useState(false);
  const [booting, setBooting] = useState(true);

  // Navigation state
  const [view, setView] = useState<'library' | 'paper' | 'vault_note'>('library');
  const [activePaperId, setActivePaperId] = useState<string | null>(null);
  const [activeNotePath, setActiveNotePath] = useState<string | null>(null);
  const [activeLinkedNotePath, setActiveLinkedNotePath] = useState<string | null>(null);
  const [narrowTab, setNarrowTab] = useState<'pdf' | 'notes' | 'regions' | 'chat' | 'marks'>('pdf');
  const [splitRightTab, setSplitRightTab] = useState<'notes' | 'regions' | 'chat' | 'marks'>('notes');
  const [splitEnabled, setSplitEnabled] = useState<boolean>(false);
  const splitBeforeCompareRef = useRef<boolean | null>(null);
  const [activeReaderPage, setActiveReaderPage] = useState<number>(1);
  const [activeReaderQuote, setActiveReaderQuote] = useState<PaperChatQuote | null>(null);
  const [chatFocusNonce, setChatFocusNonce] = useState(0);
  const [importParsePrompt, setImportParsePrompt] = useState<{
    paperId: string;
    title: string;
  } | null>(null);
  const [pendingChatRequest, setPendingChatRequest] = useState<{
    question: string;
    quote?: PaperChatQuote;
    nonce: string;
  } | null>(null);
  const [jumpRequest, setJumpRequest] = useState<
    { page: number; highlightId?: string; regionId?: string; nonce: string } | undefined
  >();

  // Per-paper marks, layout, loaded pdfDoc & parse job state
  const [marks, setMarks] = useState<PaperMark[]>([]);
  const [layout, setLayout] = useState<PaperLayout | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [parseJob, setParseJob] = useState<ParseJobStatus | null>(null);
  const [noteRefreshVersion, setNoteRefreshVersion] = useState(0);

  // Modals, skill menu & toast
  const [showImport, setShowImport] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general');
  const [showTrash, setShowTrash] = useState(false);
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [editingMetaPaper, setEditingMetaPaper] = useState<PaperRecord | null>(null);
  const [skillModal, setSkillModal] = useState<{
    skillId: ResearchSkillId;
    papers: PaperRecord[];
  } | null>(null);
  const [skillEditorModal, setSkillEditorModal] = useState<{
    open: boolean;
    skill?: CustomSkillRecord | null;
  }>({ open: false, skill: null });
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const pagePersistTimerRef = useRef<number | null>(null);
  const [translatingTitleIds, setTranslatingTitleIds] = useState<Set<string>>(
    () => new Set()
  );
  const titleAttemptedRef = useRef<Set<string>>(new Set());
  const titleQueueRunningRef = useRef(false);

  const titleDisplayMode: TitleDisplayMode =
    settings?.titleDisplayMode === 'translated' ||
    settings?.titleDisplayMode === 'bilingual'
      ? settings.titleDisplayMode
      : 'original';

  const libraryViewMode: LibraryViewMode =
    settings?.libraryViewMode === 'table' ? 'table' : 'cards';

  const uiFontSize: number =
    typeof settings?.uiFontSize === 'number'
      ? Math.max(12, Math.min(18, Math.round(settings.uiFontSize)))
      : 14;

  const handleTitleDisplayModeChange = useCallback(
    (nextMode: TitleDisplayMode) => {
      setSettings((prev) =>
        prev ? { ...prev, titleDisplayMode: nextMode } : prev
      );
      bridge
        .callTool('app_update_settings', { titleDisplayMode: nextMode })
        .catch(() => {});
    },
    [bridge]
  );

  const handleLibraryViewModeChange = useCallback(
    (nextMode: LibraryViewMode) => {
      setSettings((prev) =>
        prev ? { ...prev, libraryViewMode: nextMode } : prev
      );
      bridge
        .callTool('app_update_settings', { libraryViewMode: nextMode })
        .catch(() => {});
    },
    [bridge]
  );

  const handleUiFontSizeChange = useCallback(
    (nextSize: number) => {
      const clamped = Math.max(12, Math.min(18, Math.round(nextSize)));
      document.documentElement.style.setProperty('--ui-font-size', `${clamped}px`);
      setSettings((prev) =>
        prev ? { ...prev, uiFontSize: clamped } : prev
      );
      bridge
        .callTool('app_update_settings', { uiFontSize: clamped })
        .catch(() => {});
    },
    [bridge]
  );

  const handleThemePresetChange = useCallback(
    (nextPreset: ThemePreset) => {
      applyThemePreset(nextPreset);
      setSettings((prev) =>
        prev ? { ...prev, themePreset: nextPreset } : prev
      );
      bridge
        .callTool('app_update_settings', { themePreset: nextPreset })
        .catch(() => {});
    },
    [bridge]
  );

  const handlePdfPaperThemeChange = useCallback(
    (nextPaperTheme: PdfPaperTheme) => {
      setSettings((prev) =>
        prev ? { ...prev, pdfPaperTheme: nextPaperTheme } : prev
      );
      bridge
        .callTool('app_update_settings', { pdfPaperTheme: nextPaperTheme })
        .catch(() => {});
    },
    [bridge]
  );

  const handleOverlayFontFamilyChange = useCallback(
    (nextFamily: OverlayFontFamily) => {
      setSettings((prev) =>
        prev ? { ...prev, overlayFontFamily: nextFamily } : prev
      );
      bridge
        .callTool('app_update_settings', { overlayFontFamily: nextFamily })
        .catch(() => {});
    },
    [bridge]
  );

  const handleOverlayFontScaleChange = useCallback(
    (nextScale: number) => {
      const clamped = Number(Math.max(0.75, Math.min(1.3, nextScale)).toFixed(2));
      setSettings((prev) =>
        prev ? { ...prev, overlayFontScale: clamped } : prev
      );
      bridge
        .callTool('app_update_settings', { overlayFontScale: clamped })
        .catch(() => {});
    },
    [bridge]
  );

  const handleOverlayPreserveCitationsChange = useCallback(
    (nextVal: boolean) => {
      setSettings((prev) =>
        prev ? { ...prev, overlayPreserveCitations: nextVal } : prev
      );
      bridge
        .callTool('app_update_settings', { overlayPreserveCitations: nextVal })
        .catch(() => {});
    },
    [bridge]
  );

  const handleCompareModeChange = useCallback((isCompare: boolean) => {
    if (isCompare) {
      setSplitEnabled((prev) => {
        if (splitBeforeCompareRef.current === null) {
          splitBeforeCompareRef.current = prev;
        }
        return false;
      });
    } else if (splitBeforeCompareRef.current !== null) {
      const restore = splitBeforeCompareRef.current;
      splitBeforeCompareRef.current = null;
      setSplitEnabled(restore);
    }
  }, []);

  const handleTranslationFontSizeChange = useCallback(
    (nextSize: number) => {
      const clamped = Math.max(12, Math.min(22, Math.round(nextSize)));
      setSettings((prev) =>
        prev ? { ...prev, translationFontSize: clamped } : prev
      );
      bridge
        .callTool('app_update_settings', { translationFontSize: clamped })
        .catch(() => {});
    },
    [bridge]
  );

  // Sync preset theme attribute & UI font size whenever settings load or change
  useEffect(() => {
    applyThemePreset(settings?.themePreset);
  }, [settings?.themePreset]);

  useEffect(() => {
    document.documentElement.style.setProperty('--ui-font-size', `${uiFontSize}px`);
  }, [uiFontSize]);

  // Silently backfill missing Chinese paper titles in background when user selects translated/bilingual mode
  useEffect(() => {
    if (titleDisplayMode === 'original' || papers.length === 0) return;
    if (titleQueueRunningRef.current) return;

    const isMostlyZh = (text: string) => {
      const stripped = text.replace(/[\s\d\p{P}\p{S}]+/gu, '');
      if (!stripped) return false;
      const cjk = stripped.match(/[\u4e00-\u9fff]/g)?.length || 0;
      return cjk / stripped.length >= 0.4;
    };

    const missing = papers.filter(
      (p) =>
        !p.titleZh?.trim() &&
        !isMostlyZh(p.title) &&
        !titleAttemptedRef.current.has(p.paperId)
    );
    if (missing.length === 0) return;

    let cancelled = false;
    titleQueueRunningRef.current = true;

    const runQueue = async () => {
      const CONCURRENCY = 2;
      let cursor = 0;

      const worker = async () => {
        while (!cancelled) {
          const idx = cursor++;
          if (idx >= missing.length) break;
          const target = missing[idx];
          if (titleAttemptedRef.current.has(target.paperId)) continue;
          titleAttemptedRef.current.add(target.paperId);

          setTranslatingTitleIds((prev) => {
            const next = new Set(prev);
            next.add(target.paperId);
            return next;
          });

          try {
            const res = await bridge.callTool<{ paper?: PaperRecord }>(
              'app_translate_paper_title',
              { paper_id: target.paperId }
            );
            if (!cancelled && res?.paper) {
              setPapers((prev) =>
                prev.map((p) => (p.paperId === res.paper!.paperId ? res.paper! : p))
              );
            }
          } catch {
            // Silently skip individual failures; user can retry via MetadataModal
          } finally {
            setTranslatingTitleIds((prev) => {
              if (!prev.has(target.paperId)) return prev;
              const next = new Set(prev);
              next.delete(target.paperId);
              return next;
            });
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, missing.length) }, () => worker())
      );
      titleQueueRunningRef.current = false;
    };

    void runQueue();
    return () => {
      cancelled = true;
      titleQueueRunningRef.current = false;
    };
  }, [titleDisplayMode, papers, bridge]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3400);
  }, []);

  const activePaper = useMemo(
    () => papers.find((p) => p.paperId === activePaperId) || null,
    [papers, activePaperId]
  );

  useEffect(() => {
    const el = shellRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (typeof w === 'number' && w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const loadMarks = useCallback(
    async (paperId: string) => {
      try {
        const res = await bridge.callTool<{ marks: PaperMark[] }>('list_marks', {
          paper_id: paperId,
        });
        setMarks(res.marks || []);
      } catch {
        setMarks([]);
      }
    },
    [bridge]
  );

  const loadLayout = useCallback(
    async (paperId: string) => {
      try {
        const res = await bridge.callTool<{
          layout: PaperLayout | null;
          jobStatus: ParseJobStatus;
        }>('app_get_paper_layout', { paper_id: paperId });
        setLayout(res.layout || null);
        setParseJob(res.jobStatus || null);
      } catch {
        setLayout(null);
        setParseJob(null);
      }
    },
    [bridge]
  );

  const hydratePayload = useCallback((payload: BootstrapPayload) => {
    setSettings(payload.settings);
    setPapers(payload.papers || []);
    setTopics(payload.topics || []);
    setAllTags(payload.allTags || []);
    setNotes(payload.notes || []);
    setTrashCount(payload.trashCount || 0);
    setDuplicateGroupCount(payload.duplicateGroupCount || 0);
    setAgenteroCatalogDetected(Boolean(payload.agenteroCatalogDetected));
    if (payload.updateStatus) {
      setUpdateStatus(payload.updateStatus);
    }
    if (payload.aiEngineSummary) {
      setAiEngineSummary(payload.aiEngineSummary);
    }
    if (Array.isArray(payload.skills)) {
      setSkills(payload.skills);
    }
    if (Array.isArray(payload.activeSkillJobs)) {
      // Mark already-finished jobs at bootstrap time as seen so reopening side pane
      // restores live progress pills without re-popping old completion toasts
      for (const j of payload.activeSkillJobs) {
        if (j.status === 'done' || j.status === 'failed' || j.status === 'cancelled') {
          handledDoneJobsRef.current.add(j.jobId);
        }
      }
      setSkillJobs(payload.activeSkillJobs);
    }
    setBooting(false);
  }, []);

  const applyBootstrap = useCallback(
    (payload: BootstrapPayload) => {
      hydratePayload(payload);

      const cmd = payload.activeCommand;
      if (cmd?.paperId) {
        setActivePaperId(cmd.paperId);
        setActiveNotePath(null);
        setActiveLinkedNotePath(cmd.notePath || null);
        setView('paper');
        if (cmd.tab === 'notes' || cmd.notePath) {
          setNarrowTab('notes');
          setSplitRightTab('notes');
        } else if (cmd.tab === 'marks') {
          setNarrowTab('marks');
          setSplitRightTab('marks');
        } else if (cmd.tab === 'regions') {
          setNarrowTab('regions');
          setSplitRightTab('regions');
        } else if (cmd.tab === 'chat') {
          setNarrowTab('chat');
          setSplitRightTab('chat');
        } else {
          setNarrowTab('pdf');
        }
        if (cmd.page || cmd.highlightId || cmd.regionId) {
          setJumpRequest({
            page: cmd.page || 1,
            highlightId: cmd.highlightId,
            regionId: cmd.regionId,
            nonce: cmd.nonce || String(Date.now()),
          });
        }
        return;
      }

      if (cmd?.notePath) {
        setActiveNotePath(cmd.notePath);
        setActiveLinkedNotePath(null);
        setView('vault_note');
        return;
      }

      if (payload.mode === 'reader') {
        const lastId = payload.settings.lastOpenedPaperId;
        const exists = lastId && payload.papers.some((p) => p.paperId === lastId);
        if (exists && lastId) {
          setActivePaperId(lastId);
          setView('paper');
          if (payload.settings.lastOpenedPage) {
            setJumpRequest({
              page: payload.settings.lastOpenedPage,
              nonce: String(Date.now()),
            });
          }
          return;
        }
      }

      setView('library');
    },
    [hydratePayload]
  );

  const refreshBootstrap = useCallback(
    async (keepCurrentView = true) => {
      try {
        const payload = await bridge.callTool<BootstrapPayload>(
          'app_get_bootstrap',
          {}
        );
        if (keepCurrentView) {
          hydratePayload(payload);
        } else {
          applyBootstrap(payload);
        }
      } catch (err) {
        setBooting(false);
        showToast(`加载文库失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [bridge, hydratePayload, applyBootstrap, showToast]
  );

  useEffect(() => {
    let receivedToolResult = false;
    bridge.setHandlers({
      onToolResult: (res: ToolResultEnvelope) => {
        const sc = res?.structuredContent as Partial<BootstrapPayload> | undefined;
        if (!sc) return;
        if (sc.settings && Array.isArray(sc.papers)) {
          receivedToolResult = true;
          applyBootstrap(sc as BootstrapPayload);
        } else if (sc.mode || sc.activeCommand) {
          // Lean entrypoint directive (v1.17.0+): hydrate full Vault state via APP_ONLY tool
          receivedToolResult = true;
          bridge
            .callTool<BootstrapPayload>('app_get_bootstrap', {})
            .then((full) => {
              applyBootstrap({
                ...full,
                mode: sc.mode || full.mode,
                activeCommand: sc.activeCommand || full.activeCommand,
              });
            })
            .catch(() => {
              setBooting(false);
            });
        }
      },
    });

    bridge.connect().then(async (hostCaps) => {
      setCaps(hostCaps);
      setTimeout(() => {
        if (!receivedToolResult) {
          refreshBootstrap(false);
        }
      }, 450);
    });
  }, [bridge, applyBootstrap, refreshBootstrap]);

  useEffect(() => {
    if (view === 'paper' && activePaperId) {
      loadMarks(activePaperId);
      loadLayout(activePaperId);
    }
  }, [view, activePaperId, loadMarks, loadLayout]);

  // Poll active PaddleOCR parse job cleanly without blocking the UI
  useEffect(() => {
    if (!activePaperId || !parseJob) return;
    if (
      parseJob.status !== 'pending' &&
      parseJob.status !== 'running' &&
      parseJob.status !== 'saving'
    ) {
      return;
    }

    const targetPaperId = activePaperId;
    const timer = window.setInterval(async () => {
      try {
        const res = await bridge.callTool<{
          jobStatus: ParseJobStatus;
          layout?: PaperLayout | null;
        }>('app_poll_parse_paper', { paper_id: targetPaperId });
        setParseJob((prev) =>
          prev && prev.paperId !== targetPaperId ? prev : res.jobStatus
        );
        if (res.jobStatus.status === 'done' && res.layout) {
          setLayout(res.layout);
          refreshBootstrap(true);
          showToast(res.jobStatus.message || '版面解析完成！');
        } else if (res.jobStatus.status === 'failed') {
          showToast(`解析失败：${res.jobStatus.error || '请检查百度 Token 与网络'}`);
        }
      } catch (err) {
        showToast(`轮询解析状态失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }, 2500);

    return () => window.clearInterval(timer);
  }, [activePaperId, parseJob, bridge, refreshBootstrap, showToast]);

  const handleStartParse = useCallback(
    async (force = false) => {
      if (!activePaperId) return;
      if (!settings?.parser?.hasAccessToken) {
        setSettingsTab('services');
        setShowSettings(true);
        showToast('请先在「百度版面解析」标签页填入 AI Studio Access Token');
        return;
      }
      const targetPaper = papers.find((p) => p.paperId === activePaperId);
      let showedPrivacyNotice = false;
      if (
        targetPaper &&
        !targetPaper.doi?.trim() &&
        !targetPaper.arxivId?.trim() &&
        !cloudParsePrivacyNotifiedPapers.has(targetPaper.paperId)
      ) {
        cloudParsePrivacyNotifiedPapers.add(targetPaper.paperId);
        showedPrivacyNotice = true;
        showToast(
          '提示：版面解析会将未含 DOI/arXiv 的本地 PDF 上传至百度 AI Studio；涉密初稿建议直接使用本地划选 + Ollama 离线翻译'
        );
      }
      setParseJob({
        paperId: activePaperId,
        status: 'submitting',
        message: '正在上传 PDF 到百度 PaddleOCR...',
      });
      try {
        const res = await bridge.callTool<{
          jobStatus: ParseJobStatus;
          layout?: PaperLayout | null;
        }>('app_start_parse_paper', { paper_id: activePaperId, force });
        setParseJob(res.jobStatus);
        if (res.layout) {
          setLayout(res.layout);
        }
        if (res.jobStatus.message && (!showedPrivacyNotice || res.jobStatus.status === 'done')) {
          showToast(res.jobStatus.message);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setParseJob({
          paperId: activePaperId,
          status: 'failed',
          error: msg,
        });
        showToast(`启动解析失败：${msg}`);
      }
    },
    [activePaperId, papers, settings, bridge, showToast]
  );

  useEffect(() => {
    window.scrollTo(0, 0);
    if (document.documentElement) document.documentElement.scrollTop = 0;
    if (document.body) document.body.scrollTop = 0;
  }, [view, activePaperId, activeNotePath]);

  const openPaper = useCallback(
    (paperId: string, page?: number, markId?: string, regionId?: string) => {
      setActivePaperId(paperId);
      setActiveNotePath(null);
      setActiveLinkedNotePath(null);
      setActiveReaderPage(page || 1);
      setActiveReaderQuote(null);
      setPendingChatRequest(null);
      setView('paper');
      setNarrowTab('pdf');
      if (page || markId || regionId) {
        setJumpRequest({
          page: page || 1,
          highlightId: markId,
          regionId,
          nonce: `${Date.now()}-${Math.random()}`,
        });
      } else {
        setJumpRequest(undefined);
      }
      bridge
        .callTool('app_update_settings', {
          lastOpenedPaperId: paperId,
          lastOpenedPage: page || 1,
        })
        .catch(() => {});
    },
    [bridge]
  );

  const openVaultNote = useCallback((notePath: string) => {
    setActiveNotePath(notePath);
    setActiveLinkedNotePath(null);
    setView('vault_note');
  }, []);

  const openGeneratedNote = useCallback(
    (paperId: string | undefined, notePath: string) => {
      if (paperId) {
        setActivePaperId(paperId);
        setActiveNotePath(null);
        setActiveLinkedNotePath(notePath);
        setView('paper');
        setNarrowTab('notes');
        setSplitRightTab('notes');
        setNoteRefreshVersion((v) => v + 1);
      } else {
        setActiveNotePath(notePath);
        setActiveLinkedNotePath(null);
        setView('vault_note');
        setNoteRefreshVersion((v) => v + 1);
      }
    },
    []
  );

  // Poll active background skill jobs & auto-refresh / auto-open generated notes
  const hasRunningSkillJob = useMemo(
    () =>
      skillJobs.some(
        (j) =>
          j.status === 'preparing' ||
          j.status === 'generating' ||
          j.status === 'saving'
      ),
    [skillJobs]
  );

  useEffect(() => {
    if (!hasRunningSkillJob) return;
    const timer = window.setInterval(async () => {
      try {
        const res = await bridge.callTool<{ jobs: SkillJobStatus[] }>(
          'app_list_skill_jobs',
          {}
        );
        const list = res?.jobs || [];
        setSkillJobs(list);
        for (const job of list) {
          if (job.status === 'done' && !handledDoneJobsRef.current.has(job.jobId)) {
            handledDoneJobsRef.current.add(job.jobId);
            await refreshBootstrap(true);
            setNoteRefreshVersion((v) => v + 1);
            showToast(
              `「${job.createdNoteTitle || job.skillTitleZh}」已生成并保存到 ${job.createdNotePath}`
            );
            if (
              job.createdNotePath &&
              settings?.aiEngine?.autoOpenGeneratedNote !== false
            ) {
              openGeneratedNote(job.paperIds[0], job.createdNotePath);
            }
          } else if (
            job.status === 'failed' &&
            !handledDoneJobsRef.current.has(job.jobId)
          ) {
            handledDoneJobsRef.current.add(job.jobId);
            showToast(`技能「${job.skillTitleZh}」生成失败：${job.error || '请检查 AI 引擎配置'}`);
          }
        }
      } catch {
        // retry on next tick
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [hasRunningSkillJob, bridge, refreshBootstrap, showToast, openGeneratedNote, settings]);

  const handleJobStarted = useCallback((job: SkillJobStatus) => {
    setSkillJobs((prev) => [job, ...prev.filter((j) => j.jobId !== job.jobId)]);
    setDismissedJobIds((prev) => {
      const next = new Set(prev);
      next.delete(job.jobId);
      return next;
    });
  }, []);

  const handleCancelSkillJob = useCallback(
    async (jobId: string) => {
      try {
        const res = await bridge.callTool<{ job: SkillJobStatus }>(
          'app_cancel_skill_job',
          { job_id: jobId }
        );
        if (res?.job) {
          setSkillJobs((prev) =>
            prev.map((j) => (j.jobId === jobId ? res.job : j))
          );
          showToast('已取消后台生成任务');
        }
      } catch (err) {
        showToast(`取消失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [bridge, showToast]
  );

  const visibleBackgroundJobs = useMemo(
    () =>
      skillJobs.filter(
        (j) =>
          !dismissedJobIds.has(j.jobId) &&
          (j.status === 'preparing' ||
            j.status === 'generating' ||
            j.status === 'saving' ||
            j.status === 'done' ||
            j.status === 'failed')
      ),
    [skillJobs, dismissedJobIds]
  );

  const handleLaunchSkill = useCallback(
    (skillId: ResearchSkillId, selectedPapers: PaperRecord[]) => {
      setSkillModal({ skillId, papers: selectedPapers });
    },
    []
  );

  const handleAskPaperChat = useCallback(
    (question: string, quote?: PaperChatQuote) => {
      if (quote) setActiveReaderQuote(quote);
      if (isWide) {
        setSplitEnabled(true);
        setSplitRightTab('chat');
      } else {
        setNarrowTab('chat');
      }
      setPendingChatRequest({
        question,
        quote,
        nonce: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      });
    },
    [isWide]
  );

  const handleFocusPaperChat = useCallback(
    (quote?: PaperChatQuote) => {
      if (quote) setActiveReaderQuote(quote);
      if (isWide) {
        setSplitEnabled(true);
        setSplitRightTab('chat');
      } else {
        setNarrowTab('chat');
      }
      setChatFocusNonce((n) => n + 1);
    },
    [isWide]
  );

  const handleJumpHandled = useCallback((nonce: string) => {
    setJumpRequest((prev) => (prev?.nonce === nonce ? undefined : prev));
  }, []);

  const handlePendingChatHandled = useCallback((nonce: string) => {
    setPendingChatRequest((prev) => (prev?.nonce === nonce ? null : prev));
  }, []);

  const handleReaderPageChange = useCallback(
    (page: number) => {
      setActiveReaderPage(page);
      if (!activePaperId) return;
      if (pagePersistTimerRef.current) {
        window.clearTimeout(pagePersistTimerRef.current);
      }
      const paperIdForSave = activePaperId;
      pagePersistTimerRef.current = window.setTimeout(() => {
        pagePersistTimerRef.current = null;
        bridge
          .callTool('app_update_settings', {
            lastOpenedPaperId: paperIdForSave,
            lastOpenedPage: page,
          })
          .catch(() => {});
      }, 450);
    },
    [activePaperId, bridge]
  );

  useEffect(() => {
    return () => {
      if (pagePersistTimerRef.current) {
        window.clearTimeout(pagePersistTimerRef.current);
      }
    };
  }, []);

  const handleAttachPapersContext = useCallback(
    async (selectedPapers: PaperRecord[]) => {
      if (selectedPapers.length === 0) return;
      try {
        const items = selectedPapers.map((p) => ({
          label: (p.titleZh || p.title).slice(0, 28),
          description: `${p.paperId}${p.year ? ` (${p.year})` : ''}`,
          text: [
            `[PaperRead Paper]`,
            `paper_id: ${p.paperId}`,
            `title: ${p.title}`,
            p.titleZh && p.titleZh !== p.title ? `title_zh: ${p.titleZh}` : '',
            p.year ? `year: ${p.year}` : '',
            p.venue ? `venue: ${p.venue}` : '',
            p.tags.length ? `tags: ${p.tags.slice(0, 5).join(', ')}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
        }));
        await bridge.attachContextPills(
          items,
          `PaperRead · ${selectedPapers.length} 篇论文`
        );
        showToast(
          `已将 ${selectedPapers.length} 篇论文挂载到对话上下文，可直接向 AI 提问`
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [bridge, showToast]
  );

  const notesFlushRef = useRef<(() => Promise<void>) | null>(null);

  const handleInsertToNotes = useCallback(
    async (markdownSnippet: string) => {
      if (!activePaperId) return;
      // Flush any in-progress unsaved edits in NotesPanel BEFORE appending to NOTES.md on disk
      if (notesFlushRef.current) {
        try {
          await notesFlushRef.current();
        } catch {
          // Best-effort flush; proceed with append
        }
      }
      await bridge.callTool('update_note', {
        paper_id: activePaperId,
        mode: 'append',
        content: markdownSnippet,
      });
      setNoteRefreshVersion((v) => v + 1);
    },
    [activePaperId, bridge]
  );

  const handleTrashPaper = useCallback(
    async (paper: PaperRecord) => {
      try {
        await bridge.callTool('trash_paper', { paper_id: paper.paperId });
        if (activePaperId === paper.paperId) {
          setActivePaperId(null);
          setView('library');
        }
        await refreshBootstrap(true);
        showToast(`已将「${paper.title}」移入回收站（可随时恢复）`);
      } catch (err) {
        showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [bridge, activePaperId, refreshBootstrap, showToast]
  );

  const handleTrashNote = useCallback(
    async (note: VaultNoteSummary) => {
      try {
        await bridge.callTool('trash_note', { note_path: note.notePath });
        if (activeNotePath === note.notePath) {
          setActiveNotePath(null);
          setView('library');
        }
        await refreshBootstrap(true);
        showToast(`已将笔记「${note.title}」移入回收站`);
      } catch (err) {
        showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [bridge, activeNotePath, refreshBootstrap, showToast]
  );

  const handleRescan = useCallback(async () => {
    try {
      const res = await bridge.callTool<{
        papersTotal: number;
        papersIndexed: number;
        notesTotal: number;
      }>('rescan_vault', {});
      await refreshBootstrap(true);
      showToast(
        `扫描完成：共 ${res.papersTotal} 篇论文（增量更新 ${res.papersIndexed} 篇），${res.notesTotal} 篇概念笔记`
      );
    } catch (err) {
      showToast(`扫描失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [bridge, refreshBootstrap, showToast]);

  const handleCreateVaultNote = useCallback(
    async (title: string, kind: NoteKind = 'general') => {
      try {
        const created = await bridge.callTool<NoteDocument>('app_create_note', {
          title,
          kind,
        });
        await refreshBootstrap(true);
        openVaultNote(created.targetId);
        showToast(`已创建笔记：${created.title}`);
      } catch (err) {
        showToast(`创建笔记失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [bridge, refreshBootstrap, openVaultNote, showToast]
  );

  const showSplit = isWide && splitEnabled;
  const visualsCount = layout ? layout.summary.figures + layout.summary.tables : 0;
  const activePaperLinkedNotesCount = useMemo(
    () =>
      activePaper
        ? notes.filter((n) => n.papers.includes(activePaper.paperId)).length
        : 0,
    [notes, activePaper]
  );

  const activePaperCrumbTitle = useMemo(() => {
    if (!activePaper) return '';
    if (titleDisplayMode === 'translated' && activePaper.titleZh) {
      return activePaper.titleZh;
    }
    if (
      titleDisplayMode === 'bilingual' &&
      activePaper.titleZh &&
      activePaper.titleZh !== activePaper.title
    ) {
      return `${activePaper.titleZh} · ${activePaper.title}`;
    }
    return activePaper.title;
  }, [activePaper, titleDisplayMode]);

  return (
    <div ref={shellRef} className="app-shell">
      {view !== 'library' && (
        <header className="topbar">
          <div className="topbar-left">
            <button
              className={`btn btn-ghost btn-sm${isWide ? '' : ' btn-icon'}`}
              onClick={() => {
                setView('library');
                refreshBootstrap(true);
              }}
              title="返回论文库"
              style={{ flexShrink: 0 }}
            >
              <ArrowLeft size={14} />
              {isWide && '文库'}
            </button>

            {view === 'paper' && activePaper && (
              <span
                className="paper-crumb"
                title={
                  activePaper.titleZh && activePaper.titleZh !== activePaper.title
                    ? `${activePaper.titleZh}\n${activePaper.title}`
                    : activePaper.title
                }
              >
                {activePaperCrumbTitle}
              </span>
            )}
            {view === 'vault_note' && activeNotePath && (
              <span className="paper-crumb" title={activeNotePath}>
                {activeNotePath}
              </span>
            )}
          </div>

          <div className="topbar-right">
            {view === 'paper' && activePaper && isWide && (
              <button
                className={`btn btn-sm ${splitEnabled ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setSplitEnabled((v) => !v)}
                title="切换单栏沉浸阅读与左右双栏（笔记 / 表图 / AI 对话）"
              >
                <Columns2 size={13} />
                {splitEnabled ? '双栏' : '单栏'}
              </button>
            )}
            {view !== 'paper' && (
              <button
                className={`btn btn-ghost btn-sm${isWide ? '' : ' btn-icon'}`}
                onClick={() => setShowImport(true)}
                title="导入论文"
              >
                <Plus size={14} />
                {isWide && '导入'}
              </button>
            )}
            <button
              className={`btn btn-ghost btn-sm${isWide ? '' : ' btn-icon'}`}
              onClick={() => {
                setSettingsTab('general');
                setShowSettings(true);
              }}
              title="设置"
            >
              <Settings size={14} />
              {isWide && '设置'}
            </button>
          </div>
        </header>
      )}

      {/* Subtle dismissible auto-update banner */}
      {!dismissedUpdateBanner &&
        updateStatus &&
        (updateStatus.state === 'updated_pending_reload' ||
          (updateStatus.state === 'available' && updateStatus.autoUpdate)) && (
          <div className="update-banner">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Download size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
              {updateStatus.state === 'updated_pending_reload'
                ? `PaperRead 已自动更新至 v${updateStatus.installedVersion || updateStatus.latestVersion}，刷新 MCP 服务或重开 Antigravity 后生效`
                : `发现 PaperRead 新版本 v${updateStatus.latestVersion}`}
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              {updateStatus.state === 'available' &&
                updateStatus.canSelfUpdate &&
                updateStatus.bundleUrl && (
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={installingFromBanner}
                    onClick={async () => {
                      setInstallingFromBanner(true);
                      try {
                        const res = await bridge.callTool<{ status: UpdateStatus }>(
                          'app_install_update',
                          {}
                        );
                        if (res?.status) setUpdateStatus(res.status);
                      } catch (err) {
                        showToast(
                          `更新失败：${err instanceof Error ? err.message : String(err)}`
                        );
                      } finally {
                        setInstallingFromBanner(false);
                      }
                    }}
                  >
                    {installingFromBanner ? '更新中…' : '立即更新'}
                  </button>
                )}
              {updateStatus.releaseUrl && (
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => bridge.openExternalLink(updateStatus.releaseUrl!)}
                >
                  <ExternalLink size={11} /> 更新说明
                </button>
              )}
              <button
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => setDismissedUpdateBanner(true)}
                title="关闭提示"
              >
                <X size={13} />
              </button>
            </div>
          </div>
        )}

      {/* Clean second row in narrow side-pane mode so title & tabs never crowd or clip */}
      {view === 'paper' && activePaper && !showSplit && (
        <div className="narrow-subbar">
          <div className="segmented">
            <button
              className={narrowTab === 'pdf' ? 'active' : ''}
              onClick={() => setNarrowTab('pdf')}
            >
              <BookOpen size={12} /> PDF
            </button>
            <button
              className={narrowTab === 'regions' ? 'active' : ''}
              onClick={() => setNarrowTab('regions')}
            >
              <Image size={12} /> 表图
              {visualsCount > 0 ? ` (${visualsCount})` : ''}
            </button>
            <button
              className={narrowTab === 'notes' ? 'active' : ''}
              onClick={() => setNarrowTab('notes')}
            >
              <FileText size={12} /> 笔记
              {activePaperLinkedNotesCount > 0
                ? ` (${activePaperLinkedNotesCount + 1})`
                : ''}
            </button>
            <button
              className={narrowTab === 'chat' ? 'active' : ''}
              onClick={() => setNarrowTab('chat')}
            >
              <MessageSquare size={12} /> AI 对话
            </button>
            <button
              className={narrowTab === 'marks' ? 'active' : ''}
              onClick={() => setNarrowTab('marks')}
            >
              <Highlighter size={12} /> 批注
              {marks.length > 0 ? ` (${marks.length})` : ''}
            </button>
          </div>
        </div>
      )}

      <main className="main-body">
        {booting ? (
          <div className="boot-skeleton" aria-label="正在加载论文库">
            {width >= 720 && (
              <aside className="boot-skeleton-sidebar">
                <div className="skeleton-bar" style={{ width: '48%', height: 10 }} />
                <div className="skeleton-bar" style={{ width: '100%', height: 28 }} />
                <div className="skeleton-bar" style={{ width: '88%', height: 28 }} />
                <div className="skeleton-bar" style={{ width: '92%', height: 28 }} />
                <div className="skeleton-bar" style={{ width: '56%', height: 10, marginTop: 12 }} />
                <div className="skeleton-bar" style={{ width: '84%', height: 26 }} />
                <div className="skeleton-bar" style={{ width: '76%', height: 26 }} />
              </aside>
            )}
            <div className="boot-skeleton-main">
              <div className="boot-skeleton-toolbar">
                <div className="skeleton-bar" style={{ flex: 1, height: 30 }} />
                <div className="skeleton-bar" style={{ width: 120, height: 30 }} />
                <div className="skeleton-bar" style={{ width: 84, height: 30 }} />
              </div>
              <div className="boot-skeleton-list">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="skeleton-card">
                    <div className="skeleton-bar" style={{ width: `${72 - i * 6}%`, height: 15 }} />
                    <div className="skeleton-bar" style={{ width: '48%', height: 11 }} />
                    <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                      <div className="skeleton-bar" style={{ width: 52, height: 18, borderRadius: 999 }} />
                      <div className="skeleton-bar" style={{ width: 64, height: 18, borderRadius: 999 }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : view === 'library' ? (
          <LibraryView
            papers={papers}
            topics={topics}
            allTags={allTags}
            notes={notes}
            skills={skills}
            aiEngineSummary={aiEngineSummary}
            vaultPath={settings?.vaultPath || '~/PaperRead'}
            agenteroCatalogDetected={agenteroCatalogDetected}
            trashCount={trashCount}
            duplicateGroupCount={duplicateGroupCount}
            isWide={width >= 720}
            titleDisplayMode={titleDisplayMode}
            libraryViewMode={libraryViewMode}
            translatingTitleIds={translatingTitleIds}
            bridge={bridge}
            caps={caps}
            onTitleDisplayModeChange={handleTitleDisplayModeChange}
            onLibraryViewModeChange={handleLibraryViewModeChange}
            onOpenPaper={openPaper}
            onOpenVaultNote={openVaultNote}
            onOpenImport={() => setShowImport(true)}
            onOpenSettings={() => {
              setSettingsTab('general');
              setShowSettings(true);
            }}
            onOpenAiEngineSettings={() => {
              setSettingsTab('ai_engine');
              setShowSettings(true);
            }}
            onOpenTrash={() => setShowTrash(true)}
            onOpenDuplicates={() => setShowDuplicates(true)}
            onEditMetadata={(p) => setEditingMetaPaper(p)}
            onTrashPaper={handleTrashPaper}
            onTrashNote={handleTrashNote}
            onRescan={handleRescan}
            onCreateVaultNote={handleCreateVaultNote}
            onLaunchSkill={handleLaunchSkill}
            onCreateSkill={() => setSkillEditorModal({ open: true, skill: null })}
            onEditSkill={(sk) => setSkillEditorModal({ open: true, skill: sk })}
            onAttachPapersContext={handleAttachPapersContext}
            onFoldersChanged={async (msg) => {
              await refreshBootstrap(true);
              showToast(msg);
            }}
            onToast={showToast}
          />
        ) : view === 'vault_note' && activeNotePath ? (
          <div key={activeNotePath} className="side-pane full-width view-enter">
            <NotesPanel
              notePath={activeNotePath}
              allPapers={papers}
              allNotes={notes}
              bridge={bridge}
              caps={caps}
              externalVersion={noteRefreshVersion}
              onOpenPaper={(pid, page, markId) => openPaper(pid, page, markId)}
              onOpenVaultNote={openVaultNote}
              onNotesChanged={() => refreshBootstrap(true)}
              onToast={showToast}
            />
          </div>
        ) : activePaper ? (
          <div key={activePaper.paperId} className="reader-workspace view-enter">
            {/* Keep PdfReader mounted in narrow mode (display:none when on other tabs) so pdfDoc stays alive for instant tab switching and crisp Figures/Tables canvas crops! */}
            <PdfReader
              paper={activePaper}
              marks={marks}
              layout={layout}
              parseJob={parseJob}
              hasParserToken={Boolean(settings?.parser?.hasAccessToken)}
              justImported={importParsePrompt?.paperId === activePaper.paperId}
              bilibiliModel={
                settings?.translation?.bilibiliModel || 'Index-Translate-35B-A3B'
              }
              translationProvider={settings?.translation?.provider || 'bilibili_index'}
              translationSettingsKey={`${settings?.translation?.provider || ''}|${
                settings?.translation?.bilibiliModel || ''
              }|${settings?.translation?.openai?.model || ''}|${
                settings?.translation?.customPrompt || ''
              }`}
              pdfPaperTheme={settings?.pdfPaperTheme || 'auto'}
              onPdfPaperThemeChange={handlePdfPaperThemeChange}
              overlayFontFamily={settings?.overlayFontFamily || 'serif'}
              overlayFontScale={settings?.overlayFontScale ?? 1.0}
              overlayPreserveCitations={Boolean(settings?.overlayPreserveCitations)}
              onOverlayFontFamilyChange={handleOverlayFontFamilyChange}
              onOverlayFontScaleChange={handleOverlayFontScaleChange}
              onOverlayPreserveCitationsChange={handleOverlayPreserveCitationsChange}
              onCompareModeChange={handleCompareModeChange}
              translationFontSize={settings?.translationFontSize ?? 14}
              hidden={!showSplit && narrowTab !== 'pdf'}
              bridge={bridge}
              caps={caps}
              jumpRequest={jumpRequest}
              onJumpHandled={handleJumpHandled}
              onPdfDocChange={setPdfDoc}
              onTranslationFontSizeChange={handleTranslationFontSizeChange}
              onPageChange={handleReaderPageChange}
              onMarksChanged={() => {
                loadMarks(activePaper.paperId);
                refreshBootstrap(true);
              }}
              onPaperAttached={async (updated, msg) => {
                await refreshBootstrap(true);
                setActivePaperId(updated.paperId);
                if (updated.hasPdf && !updated.hasLayout) {
                  setImportParsePrompt({ paperId: updated.paperId, title: updated.title });
                }
                showToast(msg);
              }}
              onStartParse={(force) => {
                setImportParsePrompt(null);
                void handleStartParse(force);
              }}
              onOpenParserSettings={() => {
                setSettingsTab('services');
                setShowSettings(true);
              }}
              onDismissImportPrompt={() => setImportParsePrompt(null)}
              onInsertToNotes={handleInsertToNotes}
              onActiveQuoteChange={setActiveReaderQuote}
              onFocusPaperChat={handleFocusPaperChat}
              onAskPaperChat={handleAskPaperChat}
              onToast={showToast}
            />

            {(showSplit ||
              narrowTab === 'notes' ||
              narrowTab === 'regions' ||
              narrowTab === 'chat' ||
              narrowTab === 'marks') && (
              <aside className={`side-pane ${showSplit ? '' : 'full-width'}`}>
                {showSplit && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      padding: '6px 10px',
                      borderBottom: '1px solid var(--border-2)',
                      background: 'var(--bg-1)',
                    }}
                  >
                    <div className="segmented">
                      <button
                        className={splitRightTab === 'notes' ? 'active' : ''}
                        onClick={() => setSplitRightTab('notes')}
                      >
                        <FileText size={12} /> 笔记
                        {activePaperLinkedNotesCount > 0
                          ? ` (${activePaperLinkedNotesCount + 1})`
                          : ''}
                      </button>
                      <button
                        className={splitRightTab === 'regions' ? 'active' : ''}
                        onClick={() => setSplitRightTab('regions')}
                      >
                        <Image size={12} /> 表图
                        {visualsCount > 0 ? ` (${visualsCount})` : ''}
                      </button>
                      <button
                        className={splitRightTab === 'chat' ? 'active' : ''}
                        onClick={() => setSplitRightTab('chat')}
                      >
                        <MessageSquare size={12} /> AI 对话
                      </button>
                      <button
                        className={splitRightTab === 'marks' ? 'active' : ''}
                        onClick={() => setSplitRightTab('marks')}
                      >
                        <Highlighter size={12} /> 批注 ({marks.length})
                      </button>
                    </div>
                  </div>
                )}

                <div
                  key={showSplit ? splitRightTab : narrowTab}
                  className="side-pane-tab-body view-fade-in"
                >
                  {(showSplit ? splitRightTab : narrowTab) === 'notes' ? (
                    <NotesPanel
                      paper={activePaper}
                      currentPage={activeReaderPage}
                      pdfDoc={pdfDoc}
                      layout={layout}
                      initialLinkedNotePath={activeLinkedNotePath}
                      allPapers={papers}
                      allNotes={notes}
                      bridge={bridge}
                      caps={caps}
                      externalVersion={noteRefreshVersion}
                      onJumpToPage={(page, markId) => {
                        if (!showSplit) setNarrowTab('pdf');
                        setJumpRequest({
                          page,
                          highlightId: markId,
                          nonce: `${Date.now()}-${Math.random()}`,
                        });
                      }}
                      onOpenPaper={(pid, page, markId) => openPaper(pid, page, markId)}
                      onOpenVaultNote={openVaultNote}
                      onPaperUpdated={(updated) => {
                        setPapers((prev) =>
                          prev.map((p) => (p.paperId === updated.paperId ? updated : p))
                        );
                      }}
                      onNotesChanged={() => refreshBootstrap(true)}
                      onRegisterFlush={(fn) => {
                        notesFlushRef.current = fn;
                      }}
                      onToast={showToast}
                    />
                  ) : (showSplit ? splitRightTab : narrowTab) === 'regions' ? (
                    <RegionsPanel
                      paper={activePaper}
                      pdfDoc={pdfDoc}
                      layout={layout}
                      parseJob={parseJob}
                      bridge={bridge}
                      caps={caps}
                      onStartParse={handleStartParse}
                      onJumpToRegion={(page, regionId) => {
                        if (!showSplit) setNarrowTab('pdf');
                        setJumpRequest({
                          page,
                          regionId,
                          nonce: `${Date.now()}-${Math.random()}`,
                        });
                      }}
                      onInsertToNotes={handleInsertToNotes}
                      onAskPaperChat={handleAskPaperChat}
                      onToast={showToast}
                    />
                  ) : (showSplit ? splitRightTab : narrowTab) === 'chat' ? (
                    <PaperChatPanel
                      paper={activePaper}
                      allPapers={papers}
                      allNotes={notes}
                      currentPage={activeReaderPage}
                      activeQuote={activeReaderQuote}
                      focusNonce={chatFocusNonce}
                      pendingRequest={pendingChatRequest}
                      onPendingRequestHandled={handlePendingChatHandled}
                      aiEngineSummary={aiEngineSummary}
                      skills={skills}
                      bridge={bridge}
                      caps={caps}
                      onLaunchSkill={handleLaunchSkill}
                      onClearActiveQuote={() => setActiveReaderQuote(null)}
                      onJumpToPage={(page, markId) => {
                        if (!showSplit) setNarrowTab('pdf');
                        setJumpRequest({
                          page,
                          highlightId: markId,
                          nonce: `${Date.now()}-${Math.random()}`,
                        });
                      }}
                      onOpenPaper={(pid, page, markId) => openPaper(pid, page, markId)}
                      onOpenVaultNote={openVaultNote}
                      onInsertToNotes={handleInsertToNotes}
                      onSavedQaNote={async (notePath) => {
                        await refreshBootstrap(true);
                        openGeneratedNote(activePaper.paperId, notePath);
                      }}
                      onOpenAiEngineSettings={() => {
                        setSettingsTab('ai_engine');
                        setShowSettings(true);
                      }}
                      onToast={showToast}
                    />
                  ) : (
                    <MarksPanel
                      paper={activePaper}
                      marks={marks}
                      bridge={bridge}
                      caps={caps}
                      onJumpToMark={(page, markId) => {
                        if (!showSplit) setNarrowTab('pdf');
                        setJumpRequest({
                          page,
                          highlightId: markId,
                          nonce: `${Date.now()}-${Math.random()}`,
                        });
                      }}
                      onMarksChanged={() => {
                        loadMarks(activePaper.paperId);
                        refreshBootstrap(true);
                      }}
                      onInsertToNotes={handleInsertToNotes}
                      onAskPaperChat={handleAskPaperChat}
                      onToast={showToast}
                    />
                  )}
                </div>
              </aside>
            )}
          </div>
        ) : (
          <div className="empty-state" style={{ width: '100%' }}>
            <div>未找到该论文</div>
            <button className="btn" onClick={() => setView('library')}>
              返回文库
            </button>
          </div>
        )}
      </main>

      {showImport && settings && (
        <ImportModal
          topics={topics}
          defaultTopic={settings.defaultTopic}
          bridge={bridge}
          onClose={() => setShowImport(false)}
          onImported={async (paper, message) => {
            setShowImport(false);
            await refreshBootstrap(true);
            openPaper(paper.paperId, 1);
            if (paper.hasPdf && !paper.hasLayout) {
              setImportParsePrompt({ paperId: paper.paperId, title: paper.title });
              if (!settings?.parser?.hasAccessToken) {
                showToast(`${message} · 请先设置 PaddleOCR Key 并解析版面`);
              } else {
                showToast(`${message} · 请点击顶部「立即解析」完成版面解析`);
              }
            } else {
              showToast(message);
            }
          }}
        />
      )}

      {showSettings && settings && (
        <SettingsModal
          settings={settings}
          initialTab={settingsTab}
          bridge={bridge}
          onClose={() => setShowSettings(false)}
          onThemePresetChange={handleThemePresetChange}
          onOverlayFontFamilyChange={handleOverlayFontFamilyChange}
          onTitleDisplayModeChange={handleTitleDisplayModeChange}
          onUiFontSizeChange={handleUiFontSizeChange}
          onUpdateStatusChange={(st) => {
            setUpdateStatus(st);
            if (st.state === 'updated_pending_reload') setDismissedUpdateBanner(false);
          }}
          onSaved={async (next, nextEngineSummary) => {
            const vaultChanged = next.vaultPath !== settings.vaultPath;
            setSettings(next);
            if (nextEngineSummary) setAiEngineSummary(nextEngineSummary);
            applyThemePreset(next.themePreset);
            setShowSettings(false);
            await refreshBootstrap(!vaultChanged);
            showToast(
              vaultChanged
                ? `已切换文献库（Vault: ${next.vaultPath}）`
                : '设置已保存'
            );
          }}
        />
      )}

      {showTrash && (
        <TrashModal
          bridge={bridge}
          onClose={() => setShowTrash(false)}
          onChanged={async (msg) => {
            await refreshBootstrap(true);
            showToast(msg);
          }}
        />
      )}

      {showDuplicates && (
        <DuplicatesModal
          bridge={bridge}
          onClose={() => setShowDuplicates(false)}
          onChanged={async (msg) => {
            await refreshBootstrap(true);
            showToast(msg);
          }}
        />
      )}

      {editingMetaPaper && (
        <MetadataModal
          paper={editingMetaPaper}
          topics={topics}
          bridge={bridge}
          onClose={() => setEditingMetaPaper(null)}
          onUpdated={async (updated, msg) => {
            setEditingMetaPaper(null);
            await refreshBootstrap(true);
            if (activePaperId && activePaperId === editingMetaPaper.paperId) {
              setActivePaperId(updated.paperId);
              setNoteRefreshVersion((v) => v + 1);
            }
            showToast(msg);
          }}
        />
      )}

      {skillModal && (
        <SkillLauncherModal
          initialSkillId={skillModal.skillId}
          initialPapers={skillModal.papers}
          allPapers={papers}
          skills={skills}
          aiEngineSummary={aiEngineSummary}
          hasParserToken={Boolean(settings?.parser?.hasAccessToken)}
          activeSkillJobs={skillJobs}
          bridge={bridge}
          caps={caps}
          onJobStarted={handleJobStarted}
          onCancelJob={handleCancelSkillJob}
          onOpenGeneratedNote={openGeneratedNote}
          onOpenAiEngineSettings={() => {
            setSkillModal(null);
            setSettingsTab('ai_engine');
            setShowSettings(true);
          }}
          onOpenParserSettings={() => {
            setSkillModal(null);
            setSettingsTab('services');
            setShowSettings(true);
          }}
          onPapersRefreshed={() => refreshBootstrap(true)}
          onClose={() => setSkillModal(null)}
          onToast={showToast}
        />
      )}

      {skillEditorModal.open && (
        <SkillEditorModal
          editingSkill={skillEditorModal.skill}
          aiEngineSummary={aiEngineSummary}
          bridge={bridge}
          onSkillsChanged={(nextSkills, msg) => {
            setSkills(nextSkills);
            showToast(msg);
          }}
          onOpenAiEngineSettings={() => {
            setSkillEditorModal({ open: false, skill: null });
            setSettingsTab('ai_engine');
            setShowSettings(true);
          }}
          onClose={() => setSkillEditorModal({ open: false, skill: null })}
        />
      )}

      {/* Non-blocking Floating Background Skill Jobs Pill */}
      {visibleBackgroundJobs.length > 0 && !skillModal && (
        <div className="bg-jobs-dock" aria-live="polite">
          {visibleBackgroundJobs.slice(0, 3).map((job) => {
            const running =
              job.status === 'preparing' ||
              job.status === 'generating' ||
              job.status === 'saving';
            return (
              <div key={job.jobId} className={`bg-job-pill status-${job.status}`}>
                {running ? (
                  <Loader2 size={13} className="spin" style={{ color: 'var(--accent)', flexShrink: 0 }} />
                ) : job.status === 'done' ? (
                  <CheckCircle2 size={13} style={{ color: 'var(--success)', flexShrink: 0 }} />
                ) : (
                  <AlertCircle size={13} style={{ color: 'var(--danger)', flexShrink: 0 }} />
                )}
                <div className="bg-job-pill-text">
                  <div className="bg-job-pill-title">{job.skillTitleZh}</div>
                  <div className="bg-job-pill-sub">
                    {job.status === 'done'
                      ? job.createdNoteTitle || job.createdNotePath
                      : job.status === 'failed'
                        ? job.error || '生成失败'
                        : job.stageMessage}
                  </div>
                </div>
                {running ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    title="取消任务"
                    onClick={() => handleCancelSkillJob(job.jobId)}
                  >
                    <Square size={11} />
                  </button>
                ) : job.status === 'done' && job.createdNotePath ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      openGeneratedNote(job.paperIds[0], job.createdNotePath!);
                      setDismissedJobIds((prev) => new Set(prev).add(job.jobId));
                    }}
                  >
                    查看笔记
                  </button>
                ) : null}
                {!running && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    title="关闭提示"
                    onClick={() =>
                      setDismissedJobIds((prev) => new Set(prev).add(job.jobId))
                    }
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
};
