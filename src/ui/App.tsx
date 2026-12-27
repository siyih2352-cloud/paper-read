import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import {
  ArrowLeft,
  BookOpen,
  Columns2,
  Download,
  ExternalLink,
  FileText,
  Highlighter,
  Image,
  Pencil,
  Plus,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BootstrapPayload,
  NoteDocument,
  PaperLayout,
  PaperMark,
  PaperRecord,
  ParseJobStatus,
  PublicPluginSettings,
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
import { ImportModal } from './components/ImportModal';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import { TrashModal } from './components/TrashModal';
import { DuplicatesModal } from './components/DuplicatesModal';
import { MetadataModal } from './components/MetadataModal';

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
  const [dismissedUpdateBanner, setDismissedUpdateBanner] = useState(false);
  const [installingFromBanner, setInstallingFromBanner] = useState(false);
  const [booting, setBooting] = useState(true);

  // Navigation state
  const [view, setView] = useState<'library' | 'paper' | 'vault_note'>('library');
  const [activePaperId, setActivePaperId] = useState<string | null>(null);
  const [activeNotePath, setActiveNotePath] = useState<string | null>(null);
  const [narrowTab, setNarrowTab] = useState<'pdf' | 'notes' | 'regions' | 'marks'>('pdf');
  const [splitRightTab, setSplitRightTab] = useState<'notes' | 'regions' | 'marks'>('notes');
  const [splitEnabled, setSplitEnabled] = useState<boolean>(true);
  const [jumpRequest, setJumpRequest] = useState<
    { page: number; highlightId?: string; regionId?: string; nonce: string } | undefined
  >();

  // Per-paper marks, layout, loaded pdfDoc & parse job state
  const [marks, setMarks] = useState<PaperMark[]>([]);
  const [layout, setLayout] = useState<PaperLayout | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [parseJob, setParseJob] = useState<ParseJobStatus | null>(null);
  const [noteRefreshVersion, setNoteRefreshVersion] = useState(0);

  // Modals & toast
  const [showImport, setShowImport] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general');
  const [showTrash, setShowTrash] = useState(false);
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [editingMetaPaper, setEditingMetaPaper] = useState<PaperRecord | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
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

  // Sync preset theme attribute whenever settings load or change
  useEffect(() => {
    applyThemePreset(settings?.themePreset);
  }, [settings?.themePreset]);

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
    setBooting(false);
  }, []);

  const applyBootstrap = useCallback(
    (payload: BootstrapPayload) => {
      hydratePayload(payload);

      const cmd = payload.activeCommand;
      if (cmd?.paperId) {
        setActivePaperId(cmd.paperId);
        setActiveNotePath(null);
        setView('paper');
        if (cmd.tab === 'notes') {
          setNarrowTab('notes');
          setSplitRightTab('notes');
        } else if (cmd.tab === 'marks') {
          setNarrowTab('marks');
          setSplitRightTab('marks');
        } else if (cmd.tab === 'regions') {
          setNarrowTab('regions');
          setSplitRightTab('regions');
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
        const sc = res?.structuredContent as BootstrapPayload | undefined;
        if (sc && sc.settings && Array.isArray(sc.papers)) {
          receivedToolResult = true;
          applyBootstrap(sc);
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

    const timer = window.setInterval(async () => {
      try {
        const res = await bridge.callTool<{
          jobStatus: ParseJobStatus;
          layout?: PaperLayout | null;
        }>('app_poll_parse_paper', { paper_id: activePaperId });
        setParseJob(res.jobStatus);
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
        if (res.jobStatus.message) {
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
    [activePaperId, settings, bridge, showToast]
  );

  const openPaper = useCallback(
    (paperId: string, page?: number, markId?: string, regionId?: string) => {
      setActivePaperId(paperId);
      setActiveNotePath(null);
      setView('paper');
      setNarrowTab('pdf');
      if (page || markId || regionId) {
        setJumpRequest({
          page: page || 1,
          highlightId: markId,
          regionId,
          nonce: `${Date.now()}-${Math.random()}`,
        });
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
    setView('vault_note');
  }, []);

  const handleInsertToNotes = useCallback(
    async (markdownSnippet: string) => {
      if (!activePaperId) return;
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
    async (title: string) => {
      try {
        const created = await bridge.callTool<NoteDocument>('app_create_note', {
          title,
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
        <header className="topbar view-fade-in">
          <div className="topbar-left">
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setView('library');
                refreshBootstrap(true);
              }}
              title="返回论文库"
            >
              <ArrowLeft size={14} />
              文库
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
            {view === 'paper' && activePaper && (
              <>
                <button
                  className="btn btn-ghost btn-icon btn-sm"
                  onClick={() => setEditingMetaPaper(activePaper)}
                  title="编辑元数据 / 中文标题 / 补挂 PDF"
                >
                  <Pencil size={13} />
                </button>
                <button
                  className="btn btn-ghost btn-icon btn-sm"
                  onClick={() => handleTrashPaper(activePaper)}
                  title="移入回收站"
                >
                  <Trash2 size={13} />
                </button>
              </>
            )}
            {view === 'paper' && isWide && (
              <button
                className={`btn btn-sm ${splitEnabled ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setSplitEnabled((v) => !v)}
                title="切换 PDF + 侧栏左右双栏"
              >
                <Columns2 size={13} />
                {splitEnabled ? '双栏' : '单栏'}
              </button>
            )}
            <button
              className="btn btn-ghost btn-icon btn-sm"
              onClick={() => setShowImport(true)}
              title="导入论文"
            >
              <Plus size={14} />
            </button>
            <button
              className="btn btn-ghost btn-icon btn-sm"
              onClick={() => {
                setSettingsTab('general');
                setShowSettings(true);
              }}
              title="设置"
            >
              <Settings size={14} />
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
            vaultPath={settings?.vaultPath || '~/PaperRead'}
            agenteroCatalogDetected={agenteroCatalogDetected}
            trashCount={trashCount}
            duplicateGroupCount={duplicateGroupCount}
            isWide={width >= 720}
            titleDisplayMode={titleDisplayMode}
            translatingTitleIds={translatingTitleIds}
            bridge={bridge}
            onTitleDisplayModeChange={handleTitleDisplayModeChange}
            onOpenPaper={openPaper}
            onOpenVaultNote={openVaultNote}
            onOpenImport={() => setShowImport(true)}
            onOpenSettings={() => {
              setSettingsTab('general');
              setShowSettings(true);
            }}
            onOpenTrash={() => setShowTrash(true)}
            onOpenDuplicates={() => setShowDuplicates(true)}
            onEditMetadata={(p) => setEditingMetaPaper(p)}
            onTrashPaper={handleTrashPaper}
            onTrashNote={handleTrashNote}
            onRescan={handleRescan}
            onCreateVaultNote={handleCreateVaultNote}
            onFoldersChanged={async (msg) => {
              await refreshBootstrap(true);
              showToast(msg);
            }}
          />
        ) : view === 'vault_note' && activeNotePath ? (
          <div key={activeNotePath} className="side-pane full-width view-enter">
            <NotesPanel
              notePath={activeNotePath}
              bridge={bridge}
              caps={caps}
              externalVersion={noteRefreshVersion}
              onOpenPaper={(pid) => openPaper(pid)}
              onOpenVaultNote={openVaultNote}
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
              bilibiliModel={
                settings?.translation?.bilibiliModel || 'Index-Translate-35B-A3B'
              }
              translationFontSize={settings?.translationFontSize ?? 14}
              hidden={!showSplit && narrowTab !== 'pdf'}
              bridge={bridge}
              caps={caps}
              jumpRequest={jumpRequest}
              onPdfDocChange={setPdfDoc}
              onBilibiliModelChange={(nextModel) => {
                setSettings((prev) =>
                  prev
                    ? {
                        ...prev,
                        translation: { ...prev.translation, bilibiliModel: nextModel },
                      }
                    : prev
                );
              }}
              onTranslationFontSizeChange={(nextSize) => {
                setSettings((prev) =>
                  prev ? { ...prev, translationFontSize: nextSize } : prev
                );
              }}
              onPageChange={(page) => {
                bridge
                  .callTool('app_update_settings', {
                    lastOpenedPaperId: activePaper.paperId,
                    lastOpenedPage: page,
                  })
                  .catch(() => {});
              }}
              onMarksChanged={() => {
                loadMarks(activePaper.paperId);
                refreshBootstrap(true);
              }}
              onPaperAttached={async (updated, msg) => {
                await refreshBootstrap(true);
                setActivePaperId(updated.paperId);
                showToast(msg);
              }}
              onStartParse={handleStartParse}
              onInsertToNotes={handleInsertToNotes}
              onToast={showToast}
            />

            {(showSplit ||
              narrowTab === 'notes' ||
              narrowTab === 'regions' ||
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
                        <FileText size={12} /> NOTES.md
                      </button>
                      <button
                        className={splitRightTab === 'regions' ? 'active' : ''}
                        onClick={() => setSplitRightTab('regions')}
                      >
                        <Image size={12} /> 表图
                        {visualsCount > 0 ? ` (${visualsCount})` : ''}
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
                      onOpenPaper={(pid) => openPaper(pid)}
                      onOpenVaultNote={openVaultNote}
                      onPaperUpdated={(updated) => {
                        setPapers((prev) =>
                          prev.map((p) => (p.paperId === updated.paperId ? updated : p))
                        );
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
            showToast(message);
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
          onTitleDisplayModeChange={handleTitleDisplayModeChange}
          onTranslationFontSizeChange={handleTranslationFontSizeChange}
          onUpdateStatusChange={(st) => {
            setUpdateStatus(st);
            if (st.state === 'updated_pending_reload') setDismissedUpdateBanner(false);
          }}
          onSaved={async (next) => {
            setSettings(next);
            applyThemePreset(next.themePreset);
            setShowSettings(false);
            await refreshBootstrap(false);
            showToast(`设置已保存（Vault: ${next.vaultPath}）`);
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

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
};
