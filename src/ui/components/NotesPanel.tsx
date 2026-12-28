import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import {
  BookOpen,
  Check,
  ExternalLink,
  FileCode2,
  FilePlus2,
  Link2,
  MapPin,
  Paperclip,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Unlink,
  X,
} from 'lucide-react';
import type {
  NoteDocument,
  NoteKind,
  PaperLayout,
  PaperRecord,
  PaperRegion,
  ReadingState,
  ResearchSkillId,
  VaultNoteSummary,
} from '../../shared/types';
import { NOTE_KIND_META, NOTE_KIND_ORDER } from '../../shared/skills';
import type { HostCapabilitiesSummary, PaperReadHostBridge } from '../lib/mcp';
import { renderMarkdownWithLinksAndMath } from '../lib/markdown';
import { renderPdfRegionCrop } from '../lib/pdfCrop';

interface NotesPanelProps {
  paper?: PaperRecord;
  pdfDoc?: pdfjsLib.PDFDocumentProxy | null;
  layout?: PaperLayout | null;
  notePath?: string; // Standalone vault note path
  initialLinkedNotePath?: string | null; // Optional linked note to focus when viewing a paper
  allPapers: PaperRecord[];
  allNotes: VaultNoteSummary[];
  bridge: PaperReadHostBridge;
  caps: HostCapabilitiesSummary;
  externalVersion: number;
  onJumpToPage?: (page: number, markId?: string) => void;
  onOpenPaper: (paperId: string, page?: number, markId?: string) => void;
  onOpenVaultNote: (notePath: string) => void;
  onPaperUpdated?: (paper: PaperRecord) => void;
  onNotesChanged?: () => Promise<void> | void;
  onLaunchSkill?: (skillId: ResearchSkillId, papers: PaperRecord[]) => void;
  onToast: (msg: string) => void;
}

function isEmptyTemplateNote(md: string): boolean {
  const cleaned = md
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
    .replace(/^#\s+.*$/m, '')
    .replace(/##\s*(摘要|核心问题与贡献|方法要点|实验与结论|阅读批注)/g, '')
    .replace(/^\s*-\s*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length < 15;
}

export const NotesPanel: React.FC<NotesPanelProps> = ({
  paper,
  pdfDoc,
  layout,
  notePath,
  initialLinkedNotePath,
  allPapers,
  allNotes,
  bridge,
  caps,
  externalVersion,
  onJumpToPage,
  onOpenPaper,
  onOpenVaultNote,
  onPaperUpdated,
  onNotesChanged,
  onLaunchSkill,
  onToast,
}) => {
  const [selectedSubNotePath, setSelectedSubNotePath] = useState<string | null>(
    initialLinkedNotePath || null
  );
  const [doc, setDoc] = useState<NoteDocument | null>(null);
  const [draft, setDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [viewMode, setViewMode] = useState<'preview' | 'edit' | 'split'>('preview');
  const [tagInput, setTagInput] = useState('');
  const [addingTag, setAddingTag] = useState(false);
  const [panelWidth, setPanelWidth] = useState(520);
  const [lightboxImg, setLightboxImg] = useState<{
    src: string;
    caption: string;
    paperId?: string;
    page?: number;
  } | null>(null);

  // Multi-note creation / linking inline popovers
  const [showCreateLinked, setShowCreateLinked] = useState(false);
  const [newLinkedTitle, setNewLinkedTitle] = useState('');
  const [newLinkedKind, setNewLinkedKind] = useState<NoteKind>('general');
  const [creatingLinked, setCreatingLinked] = useState(false);

  const [showLinkExisting, setShowLinkExisting] = useState(false);
  const [linkFilter, setLinkFilter] = useState('');

  const [showLinkPaperPicker, setShowLinkPaperPicker] = useState(false);
  const [paperLinkFilter, setPaperLinkFilter] = useState('');

  const wrapRef = useRef<HTMLDivElement>(null);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const revisionRef = useRef<string>('');
  revisionRef.current = doc?.revision || '';

  // Sync external initialLinkedNotePath (e.g. from open_paper_reader after skill finishes)
  useEffect(() => {
    if (paper) {
      setSelectedSubNotePath(initialLinkedNotePath || null);
    }
  }, [paper?.paperId, initialLinkedNotePath]);

  const linkedNotesForPaper = useMemo(() => {
    if (!paper) return [];
    return allNotes.filter((n) => n.papers.includes(paper.paperId));
  }, [allNotes, paper]);

  // Effective note target: standalone vault notePath, or selected linked note inside paper view, or paper's NOTES.md
  const effectiveVaultNotePath = paper ? selectedSubNotePath : notePath || null;
  const isViewingPrimaryPaperNote = Boolean(paper && !selectedSubNotePath);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (typeof w === 'number' && w > 0) setPanelWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const loadNote = useCallback(
    async (silent = false) => {
      try {
        const args = effectiveVaultNotePath
          ? { note_path: effectiveVaultNotePath }
          : paper
            ? { paper_id: paper.paperId }
            : null;
        if (!args) return;
        const loaded = await bridge.callTool<NoteDocument>('read_note', args);
        if (silent && dirtyRef.current) {
          return;
        }
        if (!silent || loaded.revision !== revisionRef.current) {
          setDoc(loaded);
          setDraft(loaded.content);
          setDirty(false);
        }
      } catch (err) {
        if (!silent) {
          onToast(`读取笔记失败：${err instanceof Error ? err.message : String(err)}`);
        }
      }
    },
    [paper, effectiveVaultNotePath, bridge, onToast]
  );

  useEffect(() => {
    setDirty(false);
    loadNote(false);
  }, [paper?.paperId, effectiveVaultNotePath, externalVersion, loadNote]);

  // Visibility-aware gentle polling for AI-initiated edits when user is not editing
  useEffect(() => {
    const timer = setInterval(() => {
      if (!dirtyRef.current && !document.hidden) {
        loadNote(true);
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [loadNote]);

  const saveNote = useCallback(
    async (contentToSave: string) => {
      if (!doc) return;
      setSaving(true);
      try {
        const args: Record<string, unknown> = {
          mode: 'replace',
          content: contentToSave,
          expected_revision: doc.revision,
        };
        if (effectiveVaultNotePath) args.note_path = effectiveVaultNotePath;
        else if (paper) args.paper_id = paper.paperId;

        const updated = await bridge.callTool<NoteDocument>('update_note', args);
        setDoc(updated);
        setDirty(false);
        await onNotesChanged?.();
      } catch (err) {
        onToast(`保存笔记失败：${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setSaving(false);
      }
    },
    [doc, paper, effectiveVaultNotePath, bridge, onToast, onNotesChanged]
  );

  // Debounced auto-save when typing
  useEffect(() => {
    if (!dirty || !doc) return;
    const t = setTimeout(() => {
      saveNote(draft);
    }, 900);
    return () => clearTimeout(t);
  }, [dirty, draft, doc, saveNote]);

  const previewRef = useRef<HTMLDivElement>(null);

  const renderedHtml = useMemo(() => {
    if (!doc) return '';
    return renderMarkdownWithLinksAndMath(draft, doc.links || []);
  }, [draft, doc]);

  // Hydrate both paperread://region inline crops and relative Markdown images under CSP
  useEffect(() => {
    const container = previewRef.current;
    if (!container || !doc) return;
    let cancelled = false;

    const baseDir =
      doc.kind === 'paper_note'
        ? doc.targetId
        : doc.targetId.split('/').slice(0, -1).join('/') || 'notes';

    const imgs = container.querySelectorAll<HTMLImageElement>('img');
    imgs.forEach((img) => {
      const regionId = img.getAttribute('data-region-id') || '';
      const regionPaper =
        img.getAttribute('data-region-paper') || paper?.paperId || '';

      if (regionId && regionPaper) {
        const hydrateRegion = async () => {
          // 1. Live high-res crop from loaded pdfDoc if same paper & layout available
          if (
            paper &&
            regionPaper === paper.paperId &&
            pdfDoc &&
            layout
          ) {
            const reg = layout.regions.find((r) => r.id === regionId);
            if (reg && reg.bbox.w > 0.01 && reg.bbox.h > 0.01) {
              img.setAttribute('data-region-page', String(reg.page));
              try {
                const cropped = await renderPdfRegionCrop({
                  pdfDoc,
                  cacheNamespace: regionPaper,
                  pageNum: reg.page,
                  bbox: reg.bbox,
                  targetWidth: 880,
                });
                if (!cancelled && cropped) {
                  img.src = cropped;
                  img.classList.add('loaded');
                  if (!reg.imageRelPath) {
                    bridge
                      .callTool('app_save_region_image', {
                        paper_id: regionPaper,
                        region_id: regionId,
                        data_uri: cropped,
                      })
                      .catch(() => {});
                  }
                  return;
                }
              } catch {
                // fall through to saved asset lookup
              }
            }
          }

          // 2. Fetch region metadata from server & load persisted imageRelPath
          try {
            const res = await bridge.callTool<{ region: PaperRegion }>(
              'get_paper_region',
              { paper_id: regionPaper, region_id: regionId }
            );
            const reg = res?.region;
            if (!reg || cancelled) return;
            img.setAttribute('data-region-page', String(reg.page));
            if (reg.imageRelPath) {
              const asset = await bridge.callTool<{ dataUri: string }>(
                'app_read_asset',
                { base_dir: regionPaper, rel_path: reg.imageRelPath }
              );
              if (!cancelled && asset?.dataUri) {
                img.src = asset.dataUri;
                img.classList.add('loaded');
              }
            }
          } catch {
            // ignore missing region
          }
        };
        void hydrateRegion();
        return;
      }

      const rawSrc = img.getAttribute('src') || '';
      if (
        !rawSrc ||
        rawSrc.startsWith('data:') ||
        rawSrc.startsWith('http://') ||
        rawSrc.startsWith('https://')
      ) {
        return;
      }
      bridge
        .callTool<{ dataUri: string }>('app_read_asset', {
          base_dir: baseDir,
          rel_path: rawSrc,
        })
        .then((res) => {
          if (!cancelled && res?.dataUri) {
            img.src = res.dataUri;
            img.classList.add('loaded');
          }
        })
        .catch(() => {});
    });

    return () => {
      cancelled = true;
    };
  }, [renderedHtml, doc, bridge, paper, pdfDoc, layout]);

  const handlePreviewClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    const imgEl = (e.target as HTMLElement).closest('img');
    if (imgEl && imgEl.getAttribute('src')) {
      e.preventDefault();
      const pageRaw = imgEl.getAttribute('data-region-page');
      const regPaper = imgEl.getAttribute('data-region-paper') || paper?.paperId;
      const pageNum = pageRaw ? Number.parseInt(pageRaw, 10) : undefined;
      setLightboxImg({
        src: imgEl.src,
        caption: imgEl.alt || '论文插图',
        paperId: regPaper || undefined,
        page: pageNum && !Number.isNaN(pageNum) ? pageNum : undefined,
      });
      return;
    }

    const target = (e.target as HTMLElement).closest('a');
    if (!target) return;

    const jumpPage = target.getAttribute('data-jump-page');
    if (jumpPage) {
      e.preventDefault();
      const pageNum = Number.parseInt(jumpPage, 10);
      const jumpPaper = target.getAttribute('data-jump-paper') || '';
      const markId = target.getAttribute('data-jump-mark') || undefined;
      if (!Number.isNaN(pageNum)) {
        if (jumpPaper && (!paper || jumpPaper !== paper.paperId)) {
          onOpenPaper(jumpPaper, pageNum, markId);
        } else {
          onJumpToPage?.(pageNum, markId);
        }
      }
      return;
    }

    const wikiRaw = target.getAttribute('data-wikilink-raw');
    if (wikiRaw) {
      e.preventDefault();
      const wikiType = target.getAttribute('data-wikilink-type');
      const wikiTarget = target.getAttribute('data-wikilink-target');
      if (wikiType === 'paper' && wikiTarget) {
        onOpenPaper(wikiTarget);
      } else if (wikiType === 'note' && wikiTarget) {
        if (paper) {
          setSelectedSubNotePath(wikiTarget);
        } else {
          onOpenVaultNote(wikiTarget);
        }
      } else {
        const name = wikiRaw.split('|')[0].trim();
        try {
          const created = await bridge.callTool<NoteDocument>('app_create_note', {
            title: name,
            paper_ids: paper ? [paper.paperId] : undefined,
          });
          await onNotesChanged?.();
          onToast(`已新建双链笔记：${created.targetId}`);
          if (paper) setSelectedSubNotePath(created.targetId);
          else onOpenVaultNote(created.targetId);
        } catch (err) {
          onToast(`无法跳转双链：${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return;
    }

    const href = target.getAttribute('href');
    if (href && /^https?:\/\//i.test(href)) {
      e.preventDefault();
      bridge.openExternalLink(href);
    }
  };

  const handleStateChange = async (nextState: ReadingState) => {
    if (!paper) return;
    try {
      const res = await bridge.callTool<{ paper: PaperRecord }>(
        'update_paper_metadata',
        { paper_id: paper.paperId, state: nextState }
      );
      if (res.paper) onPaperUpdated?.(res.paper);
      if (isViewingPrimaryPaperNote) await loadNote(false);
    } catch (err) {
      onToast(`更新状态失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleAddTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paper || !tagInput.trim()) return;
    const nextTags = Array.from(new Set([...paper.tags, tagInput.trim()]));
    try {
      const res = await bridge.callTool<{ paper: PaperRecord }>(
        'update_paper_metadata',
        { paper_id: paper.paperId, tags: nextTags }
      );
      if (res.paper) onPaperUpdated?.(res.paper);
      setTagInput('');
      setAddingTag(false);
      if (isViewingPrimaryPaperNote) await loadNote(false);
    } catch (err) {
      onToast(`添加标签失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRemoveTag = async (tag: string) => {
    if (!paper) return;
    const nextTags = paper.tags.filter((t) => t !== tag);
    try {
      const res = await bridge.callTool<{ paper: PaperRecord }>(
        'update_paper_metadata',
        { paper_id: paper.paperId, tags: nextTags }
      );
      if (res.paper) onPaperUpdated?.(res.paper);
      if (isViewingPrimaryPaperNote) await loadNote(false);
    } catch (err) {
      onToast(`移除标签失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleCreateLinkedNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paper || !newLinkedTitle.trim()) return;
    setCreatingLinked(true);
    try {
      const created = await bridge.callTool<NoteDocument>('create_note', {
        title: newLinkedTitle.trim(),
        kind: newLinkedKind,
        papers: [paper.paperId],
      });
      await onNotesChanged?.();
      setSelectedSubNotePath(created.targetId);
      setNewLinkedTitle('');
      setShowCreateLinked(false);
      onToast(`已新建关联笔记：${created.title}`);
    } catch (err) {
      onToast(`创建笔记失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCreatingLinked(false);
    }
  };

  const handleTogglePaperNoteLink = async (targetNotePath: string, linked: boolean) => {
    if (!paper) return;
    try {
      await bridge.callTool('link_note_papers', {
        note_path: targetNotePath,
        ...(linked
          ? { remove_paper_ids: [paper.paperId] }
          : { add_paper_ids: [paper.paperId] }),
      });
      await onNotesChanged?.();
      if (linked && selectedSubNotePath === targetNotePath) {
        setSelectedSubNotePath(null);
      } else if (!linked) {
        setSelectedSubNotePath(targetNotePath);
      }
      onToast(linked ? '已解除该笔记与本文的关联' : '已将笔记关联到本文');
    } catch (err) {
      onToast(`更新关联失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleTogglePaperOnActiveVaultNote = async (
    targetPaperId: string,
    alreadyLinked: boolean
  ) => {
    if (!effectiveVaultNotePath) return;
    try {
      const updated = await bridge.callTool<NoteDocument>('link_note_papers', {
        note_path: effectiveVaultNotePath,
        ...(alreadyLinked
          ? { remove_paper_ids: [targetPaperId] }
          : { add_paper_ids: [targetPaperId] }),
      });
      setDoc(updated);
      setDraft(updated.content);
      setDirty(false);
      await onNotesChanged?.();
      onToast(alreadyLinked ? '已解除文献关联' : '已关联文献到当前笔记');
    } catch (err) {
      onToast(`更新文献关联失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleOpenInHost = async () => {
    if (!doc?.absPath) return;
    const opened = await bridge.openFileInHost(doc.absPath);
    if (!opened) {
      onToast(`文件路径：${doc.absPath}`);
    }
  };

  const handleAttachNoteContext = async () => {
    if (!doc) return;
    try {
      await bridge.attachContextPill({
        label: `笔记 · ${doc.title.slice(0, 22)}`,
        description: doc.targetId,
        text: `[PaperRead Note]\nTarget: ${doc.targetId}\n\n${draft}`,
      });
      onToast('已将当前笔记挂载到对话上下文');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  };

  const filteredExistingNotes = useMemo(() => {
    const q = linkFilter.trim().toLowerCase();
    return allNotes.filter(
      (n) =>
        !q ||
        n.title.toLowerCase().includes(q) ||
        n.notePath.toLowerCase().includes(q)
    );
  }, [allNotes, linkFilter]);

  const activeLinkedPaperIds = useMemo(
    () => new Set((doc?.linkedPapers || []).map((p) => p.paperId)),
    [doc]
  );

  const filteredPapersToLink = useMemo(() => {
    const q = paperLinkFilter.trim().toLowerCase();
    return allPapers.filter(
      (p) =>
        !q ||
        p.title.toLowerCase().includes(q) ||
        (p.titleZh && p.titleZh.toLowerCase().includes(q)) ||
        p.paperId.toLowerCase().includes(q)
    );
  }, [allPapers, paperLinkFilter]);

  const showEmptyDeepReadCta =
    isViewingPrimaryPaperNote &&
    paper &&
    linkedNotesForPaper.length === 0 &&
    doc &&
    isEmptyTemplateNote(draft) &&
    onLaunchSkill;

  return (
    <div ref={wrapRef} className="notes-editor-wrap">
      {/* Multi-Note Switcher Bar (when viewing a paper) */}
      {paper && (
        <div className="paper-notes-strip">
          <div className="paper-notes-pills">
            <button
              type="button"
              className={`note-switch-pill ${selectedSubNotePath === null ? 'active' : ''}`}
              onClick={() => setSelectedSubNotePath(null)}
              title="论文自带主笔记 ({paper}/NOTES.md)"
            >
              主笔记
            </button>

            {linkedNotesForPaper.map((n) => {
              const kindMeta = NOTE_KIND_META[n.kind || 'general'];
              const isActive = selectedSubNotePath === n.notePath;
              return (
                <button
                  key={n.notePath}
                  type="button"
                  className={`note-switch-pill ${isActive ? 'active' : ''}`}
                  onClick={() => setSelectedSubNotePath(n.notePath)}
                  title={`${kindMeta.labelZh} · ${n.notePath}`}
                >
                  <span className={`note-kind-dot ${kindMeta.badgeClass}`}>
                    {kindMeta.labelZh}
                  </span>
                  <span className="note-switch-pill-title">{n.title}</span>
                </button>
              );
            })}
          </div>

          <div className="paper-notes-strip-actions">
            <button
              type="button"
              className={`btn btn-ghost btn-sm ${showCreateLinked ? 'active' : ''}`}
              onClick={() => {
                setShowCreateLinked((v) => !v);
                setShowLinkExisting(false);
              }}
              title="为当前论文新建一篇关联 Markdown 笔记"
            >
              <FilePlus2 size={12} /> 新建
            </button>
            <button
              type="button"
              className={`btn btn-ghost btn-sm ${showLinkExisting ? 'active' : ''}`}
              onClick={() => {
                setShowLinkExisting((v) => !v);
                setShowCreateLinked(false);
              }}
              title="关联或解绑已有笔记"
            >
              <Link2 size={12} /> 关联
            </button>
          </div>
        </div>
      )}

      {/* Inline Create Linked Note Popover */}
      {paper && showCreateLinked && (
        <form onSubmit={handleCreateLinkedNote} className="inline-note-popover">
          <select
            className="select"
            style={{ width: 'auto', height: 28, fontSize: 11.5 }}
            value={newLinkedKind}
            onChange={(e) => setNewLinkedKind(e.target.value as NoteKind)}
          >
            {NOTE_KIND_ORDER.map((k) => (
              <option key={k} value={k}>
                {NOTE_KIND_META[k].labelZh}
              </option>
            ))}
          </select>
          <input
            className="input"
            style={{ height: 28, fontSize: 12, flex: 1 }}
            placeholder="输入新笔记标题（自动关联到本文）"
            value={newLinkedTitle}
            onChange={(e) => setNewLinkedTitle(e.target.value)}
            autoFocus
          />
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={creatingLinked || !newLinkedTitle.trim()}
          >
            创建
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => setShowCreateLinked(false)}
          >
            <X size={13} />
          </button>
        </form>
      )}

      {/* Inline Link Existing Notes Popover */}
      {paper && showLinkExisting && (
        <div className="inline-link-picker">
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              className="input"
              style={{ height: 26, fontSize: 11.5, flex: 1 }}
              placeholder="搜索文库已有笔记以关联或解绑..."
              value={linkFilter}
              onChange={(e) => setLinkFilter(e.target.value)}
              autoFocus
            />
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              onClick={() => setShowLinkExisting(false)}
            >
              <X size={13} />
            </button>
          </div>
          <div className="inline-link-picker-list">
            {filteredExistingNotes.length === 0 ? (
              <div style={{ fontSize: 11.5, color: 'var(--text-3)', padding: '6px 4px' }}>
                暂无可关联的笔记，可点「新建」或运行 AI 技能生成。
              </div>
            ) : (
              filteredExistingNotes.slice(0, 20).map((n) => {
                const isLinked = n.papers.includes(paper.paperId);
                const meta = NOTE_KIND_META[n.kind || 'general'];
                return (
                  <div key={n.notePath} className="inline-link-picker-row">
                    <span className={`badge ${meta.badgeClass}`}>{meta.labelZh}</span>
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        fontSize: 12,
                      }}
                      title={n.notePath}
                    >
                      {n.title}
                    </span>
                    <button
                      type="button"
                      className={`btn btn-sm ${isLinked ? 'btn-ghost' : 'btn-primary'}`}
                      onClick={() => handleTogglePaperNoteLink(n.notePath, isLinked)}
                    >
                      {isLinked ? (
                        <>
                          <Unlink size={11} /> 解绑
                        </>
                      ) : (
                        <>
                          <Link2 size={11} /> 关联
                        </>
                      )}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Header */}
      <div className="panel-header" style={{ flexWrap: 'wrap' }}>
        <div className="segmented">
          <button
            className={viewMode === 'preview' ? 'active' : ''}
            onClick={() => setViewMode('preview')}
          >
            预览
          </button>
          <button
            className={viewMode === 'edit' ? 'active' : ''}
            onClick={() => setViewMode('edit')}
          >
            编辑
          </button>
          <button
            className={viewMode === 'split' ? 'active' : ''}
            onClick={() => setViewMode('split')}
          >
            双栏
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
            {saving ? '保存中…' : dirty ? '未保存' : '已同步'}
          </span>
          {dirty && (
            <button
              className="btn btn-primary btn-sm"
              onClick={() => saveNote(draft)}
              title="立即保存"
            >
              <Save size={12} />
            </button>
          )}
          <button
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => loadNote(false)}
            title="刷新笔记（同步 AI 修改）"
          >
            <RefreshCw size={13} />
          </button>
          {caps.canUpdateContext && (
            <button
              className="btn btn-ghost btn-icon btn-sm"
              onClick={handleAttachNoteContext}
              title="挂载整篇笔记到对话上下文"
            >
              <Paperclip size={13} />
            </button>
          )}
          <button
            className="btn btn-ghost btn-sm"
            onClick={handleOpenInHost}
            title="在反重力原生编辑器中打开 Markdown"
          >
            <FileCode2 size={13} />
            <ExternalLink size={11} />
          </button>
        </div>
      </div>

      {/* Metadata Bar: Paper state/tags when viewing primary NOTES.md */}
      {isViewingPrimaryPaperNote && paper && (
        <div className="notes-meta-bar">
          <select
            className="select"
            value={paper.state}
            onChange={(e) => handleStateChange(e.target.value as ReadingState)}
            style={{ width: 'auto', height: 24, padding: '0 8px', fontSize: 11.5 }}
          >
            <option value="unread">未读</option>
            <option value="reading">精读中</option>
            <option value="done">已读完</option>
          </select>

          {paper.tags.map((tag) => (
            <span key={tag} className="badge">
              #{tag}
              <button
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  cursor: 'pointer',
                  color: 'var(--text-3)',
                  display: 'inline-flex',
                }}
                onClick={() => handleRemoveTag(tag)}
              >
                <X size={10} />
              </button>
            </span>
          ))}

          {addingTag ? (
            <form
              onSubmit={handleAddTag}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <input
                className="input"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                placeholder="标签名"
                style={{ width: 86, height: 22, padding: '0 6px', fontSize: 11.5 }}
                autoFocus
                onBlur={() => {
                  if (!tagInput.trim()) setAddingTag(false);
                }}
              />
              <button
                type="submit"
                className="btn btn-primary btn-icon btn-sm"
                style={{ width: 22, height: 22 }}
              >
                <Check size={11} />
              </button>
            </form>
          ) : (
            <button
              className="btn btn-ghost btn-sm"
              style={{ height: 22, fontSize: 11 }}
              onClick={() => setAddingTag(true)}
            >
              <Plus size={11} /> 标签
            </button>
          )}
        </div>
      )}

      {/* Metadata Bar: Kind & Linked Papers Chips when viewing any vault note */}
      {effectiveVaultNotePath && doc && (
        <div className="notes-meta-bar">
          <span
            className={`badge ${NOTE_KIND_META[doc.noteKind || 'general'].badgeClass}`}
          >
            {NOTE_KIND_META[doc.noteKind || 'general'].labelZh}
          </span>
          {(doc.linkedPapers || []).map((lp) => {
            const isCurrent = paper?.paperId === lp.paperId;
            return (
              <span
                key={lp.paperId}
                className={`linked-paper-chip ${isCurrent ? 'current' : ''}`}
              >
                <button
                  type="button"
                  className="linked-paper-chip-btn"
                  onClick={() => onOpenPaper(lp.paperId)}
                  title={`打开论文：${lp.title} (${lp.paperId})`}
                >
                  <BookOpen size={10} />
                  <span>{lp.titleZh || lp.title}</span>
                </button>
                <button
                  type="button"
                  className="linked-paper-chip-x"
                  title="解除此文献关联"
                  onClick={() => handleTogglePaperOnActiveVaultNote(lp.paperId, true)}
                >
                  <X size={10} />
                </button>
              </span>
            );
          })}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ height: 22, fontSize: 11 }}
            onClick={() => setShowLinkPaperPicker((v) => !v)}
          >
            <Plus size={11} /> 关联文献
          </button>
        </div>
      )}

      {effectiveVaultNotePath && showLinkPaperPicker && (
        <div className="inline-link-picker">
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              className="input"
              style={{ height: 26, fontSize: 11.5, flex: 1 }}
              placeholder="搜索文库论文并关联到当前笔记..."
              value={paperLinkFilter}
              onChange={(e) => setPaperLinkFilter(e.target.value)}
              autoFocus
            />
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              onClick={() => setShowLinkPaperPicker(false)}
            >
              <X size={13} />
            </button>
          </div>
          <div className="inline-link-picker-list">
            {filteredPapersToLink.slice(0, 18).map((p) => {
              const linked = activeLinkedPaperIds.has(p.paperId);
              return (
                <div key={p.paperId} className="inline-link-picker-row">
                  <span
                    style={{
                      flex: 1,
                      minWidth: 0,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      fontSize: 12,
                    }}
                    title={p.title}
                  >
                    {p.titleZh || p.title}
                  </span>
                  <button
                    type="button"
                    className={`btn btn-sm ${linked ? 'btn-ghost' : 'btn-primary'}`}
                    onClick={() => handleTogglePaperOnActiveVaultNote(p.paperId, linked)}
                  >
                    {linked ? '已关联' : '关联'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Editor / Preview Body */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: viewMode === 'split' && panelWidth >= 520 ? 'row' : 'column',
          overflow: 'hidden',
        }}
      >
        {(viewMode === 'edit' || viewMode === 'split') && (
          <textarea
            className="notes-textarea"
            style={
              viewMode === 'split'
                ? panelWidth >= 520
                  ? { width: '50%', borderRight: '1px solid var(--border-2)' }
                  : { height: '48%', flex: 'none', borderBottom: '1px solid var(--border-2)' }
                : undefined
            }
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setDirty(true);
            }}
            placeholder="使用 Markdown 记笔记，支持 LaTeX 公式（$...$ / $$...$$）、[[双链]] 与页码引用..."
          />
        )}

        {(viewMode === 'preview' || viewMode === 'split') && (
          <div
            ref={previewRef}
            className="markdown-preview"
            style={
              viewMode === 'split' && panelWidth >= 520
                ? { width: '50%' }
                : undefined
            }
            onClick={handlePreviewClick}
          >
            {showEmptyDeepReadCta && paper && onLaunchSkill && (
              <div className="empty-note-skill-cta">
                <div className="empty-note-skill-cta-title">
                  <Sparkles size={14} style={{ color: 'var(--accent)' }} />
                  <span>开始整理这篇论文的笔记</span>
                </div>
                <div className="empty-note-skill-cta-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => onLaunchSkill('paper-deep-read', [paper])}
                  >
                    <Sparkles size={12} /> 深度精读
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onLaunchSkill('paper-critique', [paper])}
                  >
                    审稿批判
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onLaunchSkill('paper-qa', [paper])}
                  >
                    文献提问
                  </button>
                </div>
              </div>
            )}

            <div
              className="markdown-reading-column"
              dangerouslySetInnerHTML={{
                __html:
                  renderedHtml ||
                  '<p style="color:var(--text-3)">暂无笔记内容。</p>',
              }}
            />
          </div>
        )}
      </div>

      {/* HD Image Lightbox Zoom */}
      {lightboxImg && (
        <div className="modal-backdrop" onClick={() => setLightboxImg(null)}>
          <div
            className="modal-card note-img-lightbox"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <span
                style={{
                  fontSize: 13,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {lightboxImg.caption}
              </span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {lightboxImg.page && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const targetPaper = lightboxImg.paperId;
                      const targetPage = lightboxImg.page!;
                      setLightboxImg(null);
                      if (targetPaper && (!paper || targetPaper !== paper.paperId)) {
                        onOpenPaper(targetPaper, targetPage);
                      } else {
                        onJumpToPage?.(targetPage);
                      }
                    }}
                  >
                    <MapPin size={12} /> 跳到第 {lightboxImg.page} 页
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  onClick={() => setLightboxImg(null)}
                >
                  <X size={15} />
                </button>
              </div>
            </div>
            <div className="note-img-lightbox-body">
              <img src={lightboxImg.src} alt={lightboxImg.caption} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
