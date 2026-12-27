import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpDown,
  BookOpen,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  CopyCheck,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  Hash,
  Languages,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  PaperRecord,
  ReadingState,
  SearchHit,
  TitleDisplayMode,
  VaultNoteSummary,
} from '../../shared/types';
import type { PaperReadHostBridge } from '../lib/mcp';

interface LibraryViewProps {
  papers: PaperRecord[];
  topics: string[];
  allTags: string[];
  notes: VaultNoteSummary[];
  vaultPath: string;
  agenteroCatalogDetected: boolean;
  trashCount: number;
  duplicateGroupCount: number;
  isWide: boolean;
  titleDisplayMode: TitleDisplayMode;
  translatingTitleIds: Set<string>;
  bridge: PaperReadHostBridge;
  onTitleDisplayModeChange: (mode: TitleDisplayMode) => void;
  onOpenPaper: (paperId: string, page?: number, markId?: string) => void;
  onOpenVaultNote: (notePath: string) => void;
  onOpenImport: () => void;
  onOpenSettings: () => void;
  onOpenTrash: () => void;
  onOpenDuplicates: () => void;
  onEditMetadata: (paper: PaperRecord) => void;
  onTrashPaper: (paper: PaperRecord) => Promise<void>;
  onTrashNote: (note: VaultNoteSummary) => Promise<void>;
  onRescan: () => Promise<void>;
  onCreateVaultNote: (title: string) => Promise<void>;
  onFoldersChanged?: (message: string) => Promise<void>;
}

type SortKey = 'updated' | 'impact_factor' | 'year' | 'title';

const STATE_LABEL: Record<ReadingState, string> = {
  unread: '未读',
  reading: '精读中',
  done: '已读完',
};

export const LibraryView: React.FC<LibraryViewProps> = ({
  papers,
  topics,
  allTags,
  notes,
  vaultPath,
  agenteroCatalogDetected,
  trashCount,
  duplicateGroupCount,
  isWide,
  titleDisplayMode,
  translatingTitleIds,
  bridge,
  onTitleDisplayModeChange,
  onOpenPaper,
  onOpenVaultNote,
  onOpenImport,
  onOpenSettings,
  onOpenTrash,
  onOpenDuplicates,
  onEditMetadata,
  onTrashPaper,
  onTrashNote,
  onRescan,
  onCreateVaultNote,
  onFoldersChanged,
}) => {
  const [selectedTopic, setSelectedTopic] = useState<string>('');
  const [selectedState, setSelectedState] = useState<ReadingState | 'all'>('all');
  const [selectedTag, setSelectedTag] = useState<string>('');
  const [sortBy, setSortBy] = useState<SortKey>('updated');
  const [section, setSection] = useState<'papers' | 'notes'>('papers');
  const [searchText, setSearchText] = useState('');
  const [ftsHits, setFtsHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [creatingNote, setCreatingNote] = useState(false);

  // Folder management state
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  const [renameFolderDraft, setRenameFolderDraft] = useState('');
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);

  // Move paper to folder modal state
  const [movingPaper, setMovingPaper] = useState<PaperRecord | null>(null);
  const [moveTargetFolder, setMoveTargetFolder] = useState('');

  const filteredPapers = useMemo(() => {
    const list = papers.filter((p) => {
      if (
        selectedTopic &&
        p.topic !== selectedTopic &&
        !p.topic.startsWith(`${selectedTopic}/`)
      ) {
        return false;
      }
      if (selectedState !== 'all' && p.state !== selectedState) return false;
      if (selectedTag && !p.tags.includes(selectedTag)) return false;
      if (searchText.trim() && ftsHits === null) {
        const q = searchText.trim().toLowerCase();
        return (
          p.title.toLowerCase().includes(q) ||
          (p.titleZh && p.titleZh.toLowerCase().includes(q)) ||
          p.authors.some((a) => a.toLowerCase().includes(q)) ||
          p.venue.toLowerCase().includes(q) ||
          p.arxivId.toLowerCase().includes(q) ||
          p.doi.toLowerCase().includes(q) ||
          p.tags.some((t) => t.toLowerCase().includes(q))
        );
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'impact_factor') {
        const af = a.impactFactor ?? a.journalMetrics?.impactFactor ?? -1;
        const bf = b.impactFactor ?? b.journalMetrics?.impactFactor ?? -1;
        if (bf !== af) return bf - af;
        return (b.year ?? 0) - (a.year ?? 0);
      }
      if (sortBy === 'year') {
        const ay = a.year ?? 0;
        const by = b.year ?? 0;
        if (by !== ay) return by - ay;
        return b.updatedAt.localeCompare(a.updatedAt);
      }
      if (sortBy === 'title') {
        const at =
          titleDisplayMode !== 'original' && a.titleZh ? a.titleZh : a.title;
        const bt =
          titleDisplayMode !== 'original' && b.titleZh ? b.titleZh : b.title;
        return at.localeCompare(bt);
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [
    papers,
    selectedTopic,
    selectedState,
    selectedTag,
    searchText,
    ftsHits,
    sortBy,
    titleDisplayMode,
  ]);

  const countPapersInFolder = (folder: string) =>
    papers.filter((p) => p.topic === folder || p.topic.startsWith(`${folder}/`)).length;

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newFolderName.trim();
    if (!name) return;
    setFolderBusy(true);
    setFolderError(null);
    try {
      const res = await bridge.callTool<{ topic: string }>('app_manage_folder', {
        action: 'create',
        folder_path: name,
      });
      setNewFolderName('');
      setCreatingFolder(false);
      await onFoldersChanged?.(`已新建文件夹「${res.topic}」`);
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : String(err));
    } finally {
      setFolderBusy(false);
    }
  };

  const handleRenameFolder = async (oldTopic: string) => {
    const next = renameFolderDraft.trim();
    if (!next || next === oldTopic) {
      setRenamingFolder(null);
      return;
    }
    setFolderBusy(true);
    setFolderError(null);
    try {
      const res = await bridge.callTool<{ newTopic: string; movedPapers: number }>(
        'app_manage_folder',
        {
          action: 'rename',
          folder_path: oldTopic,
          new_folder_path: next,
        }
      );
      if (selectedTopic === oldTopic) setSelectedTopic(res.newTopic);
      setRenamingFolder(null);
      await onFoldersChanged?.(
        `已重命名为「${res.newTopic}」${
          res.movedPapers > 0 ? `（含 ${res.movedPapers} 篇论文）` : ''
        }`
      );
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : String(err));
    } finally {
      setFolderBusy(false);
    }
  };

  const handleDeleteFolder = async (topic: string) => {
    setFolderBusy(true);
    setFolderError(null);
    try {
      await bridge.callTool('app_manage_folder', {
        action: 'delete',
        folder_path: topic,
      });
      if (selectedTopic === topic) setSelectedTopic('');
      await onFoldersChanged?.(`已删除空文件夹「${topic}」`);
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : String(err));
    } finally {
      setFolderBusy(false);
    }
  };

  const handleConfirmMovePaper = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!movingPaper) return;
    setFolderBusy(true);
    setFolderError(null);
    try {
      const target = moveTargetFolder.trim();
      await bridge.callTool('app_move_paper', {
        paper_id: movingPaper.paperId,
        topic: target,
      });
      setMovingPaper(null);
      await onFoldersChanged?.(
        `已将论文移动到「${target || '根目录 (papers/)'}」`
      );
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : String(err));
    } finally {
      setFolderBusy(false);
    }
  };

  const runFullTextSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchText.trim()) {
      setFtsHits(null);
      return;
    }
    setSearching(true);
    try {
      const res = await bridge.callTool<{ hits: SearchHit[] }>('search_vault', {
        query: searchText.trim(),
        scope: 'all',
        limit: 30,
      });
      setFtsHits(res.hits || []);
    } catch {
      setFtsHits([]);
    } finally {
      setSearching(false);
    }
  };

  const handleRescanClick = async () => {
    setRescanning(true);
    try {
      await onRescan();
    } finally {
      setRescanning(false);
    }
  };

  const handleCreateNoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNoteTitle.trim()) return;
    await onCreateVaultNote(newNoteTitle.trim());
    setNewNoteTitle('');
    setCreatingNote(false);
  };

  return (
    <div className="library-layout view-enter">
      {isWide && (
        <aside className="library-sidebar">
          <div>
            <div className="sidebar-section-title">文库视图</div>
            <button
              className={`nav-item ${
                section === 'papers' &&
                !selectedTopic &&
                selectedState === 'all' &&
                !selectedTag
                  ? 'active'
                  : ''
              }`}
              onClick={() => {
                setSection('papers');
                setSelectedTopic('');
                setSelectedState('all');
                setSelectedTag('');
                setFtsHits(null);
              }}
            >
              <span className="nav-item-label">
                <BookOpen size={14} /> 全部论文
              </span>
              <span className="badge">{papers.length}</span>
            </button>
            <button
              className={`nav-item ${
                section === 'papers' && selectedState === 'unread' ? 'active' : ''
              }`}
              onClick={() => {
                setSection('papers');
                setSelectedState('unread');
                setFtsHits(null);
              }}
            >
              <span className="nav-item-label">
                <Circle size={13} /> 未读
              </span>
              <span className="badge">
                {papers.filter((p) => p.state === 'unread').length}
              </span>
            </button>
            <button
              className={`nav-item ${
                section === 'papers' && selectedState === 'reading' ? 'active' : ''
              }`}
              onClick={() => {
                setSection('papers');
                setSelectedState('reading');
                setFtsHits(null);
              }}
            >
              <span className="nav-item-label">
                <Clock size={13} /> 精读中
              </span>
              <span className="badge">
                {papers.filter((p) => p.state === 'reading').length}
              </span>
            </button>
            <button
              className={`nav-item ${
                section === 'papers' && selectedState === 'done' ? 'active' : ''
              }`}
              onClick={() => {
                setSection('papers');
                setSelectedState('done');
                setFtsHits(null);
              }}
            >
              <span className="nav-item-label">
                <CheckCircle2 size={13} /> 已读完
              </span>
              <span className="badge">
                {papers.filter((p) => p.state === 'done').length}
              </span>
            </button>
          </div>

          <div>
            <div className="sidebar-section-title">
              <span>分类文件夹 (papers/)</span>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                style={{ width: 20, height: 20 }}
                onClick={() => {
                  setCreatingFolder((v) => !v);
                  setFolderError(null);
                }}
                title="新建分类文件夹（支持子路径如 bio/asthma）"
              >
                <FolderPlus size={12} />
              </button>
            </div>

            {creatingFolder && (
              <form
                onSubmit={handleCreateFolder}
                style={{ display: 'flex', gap: 4, padding: '2px 4px 6px' }}
              >
                <input
                  className="input"
                  style={{ height: 26, fontSize: 11.5 }}
                  placeholder="文件夹名，如 llm/rag"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  autoFocus
                />
                <button
                  type="submit"
                  className="btn btn-primary btn-icon btn-sm"
                  disabled={folderBusy || !newFolderName.trim()}
                  title="确认创建"
                >
                  <Check size={12} />
                </button>
              </form>
            )}

            {folderError && (
              <div
                style={{
                  fontSize: 11,
                  color: 'var(--danger)',
                  padding: '2px 6px 6px',
                  lineHeight: 1.4,
                }}
              >
                {folderError}
              </div>
            )}

            {topics.length === 0 ? (
              <div style={{ fontSize: 11, color: 'var(--text-3)', padding: '2px 8px' }}>
                点击右上角 + 创建分类文件夹
              </div>
            ) : (
              topics.map((t) => {
                const count = countPapersInFolder(t);
                const isRenaming = renamingFolder === t;
                return isRenaming ? (
                  <form
                    key={t}
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleRenameFolder(t);
                    }}
                    style={{ display: 'flex', gap: 4, padding: '2px 4px' }}
                  >
                    <input
                      className="input"
                      style={{ height: 26, fontSize: 11.5 }}
                      value={renameFolderDraft}
                      onChange={(e) => setRenameFolderDraft(e.target.value)}
                      autoFocus
                    />
                    <button
                      type="submit"
                      className="btn btn-primary btn-icon btn-sm"
                      disabled={folderBusy}
                    >
                      <Check size={12} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon btn-sm"
                      onClick={() => setRenamingFolder(null)}
                    >
                      <X size={12} />
                    </button>
                  </form>
                ) : (
                  <div key={t} className="folder-row">
                    <button
                      className={`nav-item ${
                        section === 'papers' && selectedTopic === t ? 'active' : ''
                      }`}
                      onClick={() => {
                        setSection('papers');
                        setSelectedTopic(selectedTopic === t ? '' : t);
                        setFtsHits(null);
                      }}
                    >
                      <span className="nav-item-label" title={t}>
                        <Folder size={13} /> {t}
                      </span>
                      <span className="badge">{count}</span>
                    </button>
                    <div className="folder-row-actions">
                      <button
                        className="btn btn-ghost btn-icon btn-sm"
                        style={{ width: 20, height: 20 }}
                        title="重命名文件夹"
                        onClick={() => {
                          setRenamingFolder(t);
                          setRenameFolderDraft(t);
                          setFolderError(null);
                        }}
                      >
                        <Pencil size={10} />
                      </button>
                      {count === 0 && (
                        <button
                          className="btn btn-ghost btn-icon btn-sm"
                          style={{ width: 20, height: 20, color: 'var(--danger)' }}
                          title="删除空文件夹"
                          disabled={folderBusy}
                          onClick={() => handleDeleteFolder(t)}
                        >
                          <Trash2 size={10} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {allTags.length > 0 && (
            <div>
              <div className="sidebar-section-title">标签</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, padding: '0 6px' }}>
                {allTags.map((tag) => (
                  <button
                    key={tag}
                    className={`badge ${selectedTag === tag ? 'badge-reading' : ''}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      setSection('papers');
                      setSelectedTag(selectedTag === tag ? '' : tag);
                      setFtsHits(null);
                    }}
                  >
                    <Hash size={10} /> {tag}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div>
            <div className="sidebar-section-title">
              <span>跨论文笔记 (notes/)</span>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                style={{ width: 20, height: 20 }}
                onClick={() => {
                  setSection('notes');
                  setCreatingNote(true);
                }}
                title="新建跨论文笔记"
              >
                <Plus size={12} />
              </button>
            </div>
            <button
              className={`nav-item ${section === 'notes' ? 'active' : ''}`}
              onClick={() => {
                setSection('notes');
                setFtsHits(null);
              }}
            >
              <span className="nav-item-label">
                <FileText size={13} /> 全部概念笔记
              </span>
              <span className="badge">{notes.length}</span>
            </button>
          </div>

          <div>
            <div className="sidebar-section-title">维护</div>
            <button className="nav-item" onClick={onOpenDuplicates}>
              <span className="nav-item-label">
                <CopyCheck size={13} /> 查重清理
              </span>
              {duplicateGroupCount > 0 && (
                <span
                  className="badge"
                  style={{
                    color: 'var(--warning)',
                    background: 'color-mix(in srgb, var(--warning) 14%, transparent)',
                    borderColor: 'transparent',
                  }}
                >
                  {duplicateGroupCount}
                </span>
              )}
            </button>
            <button className="nav-item" onClick={onOpenTrash}>
              <span className="nav-item-label">
                <Trash2 size={13} /> 回收站
              </span>
              {trashCount > 0 && <span className="badge">{trashCount}</span>}
            </button>
          </div>

          <div
            style={{
              marginTop: 'auto',
              padding: '8px 8px 2px',
              borderTop: '1px solid var(--border-1)',
              fontSize: 11,
              color: 'var(--text-3)',
              wordBreak: 'break-all',
            }}
          >
            <div>Vault: {vaultPath}</div>
            {agenteroCatalogDetected && (
              <div style={{ color: 'var(--success)', marginTop: 3 }}>
                已兼容读取 Agentero Catalog
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Main Content */}
      <div className="library-content">
        <div className="library-toolbar">
          <form onSubmit={runFullTextSearch} className="search-box">
            <Search size={14} />
            <input
              className="input"
              placeholder="搜标题/作者/DOI，按回车全文检索 PDF、笔记与批注..."
              value={searchText}
              onChange={(e) => {
                setSearchText(e.target.value);
                if (!e.target.value.trim()) setFtsHits(null);
              }}
            />
          </form>

          {!isWide && (
            <div className="segmented">
              <button
                className={section === 'papers' ? 'active' : ''}
                onClick={() => setSection('papers')}
              >
                论文 ({papers.length})
              </button>
              <button
                className={section === 'notes' ? 'active' : ''}
                onClick={() => setSection('notes')}
              >
                笔记 ({notes.length})
              </button>
            </div>
          )}

          {section === 'papers' && ftsHits === null && (
            <>
              <div
                className="segmented title-mode-switch"
                title="切换论文标题显示语言（译文 / 双语会自动后台补齐缺失的中文标题）"
              >
                <button
                  type="button"
                  className={titleDisplayMode === 'original' ? 'active' : ''}
                  onClick={() => onTitleDisplayModeChange('original')}
                >
                  原文
                </button>
                <button
                  type="button"
                  className={titleDisplayMode === 'translated' ? 'active' : ''}
                  onClick={() => onTitleDisplayModeChange('translated')}
                >
                  {titleDisplayMode === 'translated' &&
                  translatingTitleIds.size > 0 ? (
                    <Loader2 size={11} className="spin" />
                  ) : (
                    <Languages size={11} />
                  )}
                  译文
                </button>
                <button
                  type="button"
                  className={titleDisplayMode === 'bilingual' ? 'active' : ''}
                  onClick={() => onTitleDisplayModeChange('bilingual')}
                >
                  {titleDisplayMode === 'bilingual' &&
                  translatingTitleIds.size > 0 ? (
                    <Loader2 size={11} className="spin" />
                  ) : null}
                  双语
                </button>
              </div>

              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <ArrowUpDown size={13} style={{ color: 'var(--text-3)' }} />
                <select
                  className="select"
                  style={{ width: 'auto', height: 28, fontSize: 11.5, padding: '0 8px' }}
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortKey)}
                  title="论文排序方式"
                >
                  <option value="updated">最近更新</option>
                  <option value="impact_factor">影响因子 ↓</option>
                  <option value="year">发表年份 ↓</option>
                  <option value="title">标题 A-Z</option>
                </select>
              </div>
            </>
          )}

          <button className="btn btn-primary" onClick={onOpenImport}>
            <Plus size={14} /> 导入论文
          </button>

          <button
            className="btn btn-ghost btn-sm"
            onClick={onOpenDuplicates}
            title="扫描并合并重复论文"
            style={duplicateGroupCount > 0 ? { color: 'var(--warning)' } : undefined}
          >
            <CopyCheck size={14} />
            {duplicateGroupCount > 0 ? `查重 (${duplicateGroupCount})` : '查重'}
          </button>

          <button
            className="btn btn-ghost btn-sm"
            onClick={onOpenTrash}
            title="回收站（恢复或清空已删除条目）"
          >
            <Trash2 size={14} />
            {trashCount > 0 ? `(${trashCount})` : ''}
          </button>

          <button
            className="btn btn-ghost btn-icon"
            onClick={handleRescanClick}
            disabled={rescanning}
            title="重新扫描 Vault 索引"
          >
            <RefreshCw size={14} />
          </button>
          <button
            className="btn btn-ghost btn-icon"
            onClick={onOpenSettings}
            title="Vault、版面解析与翻译设置"
          >
            <Settings size={14} />
          </button>
        </div>

        {/* Compact reading-state filter strip when sidebar is hidden in narrow side pane */}
        {!isWide && section === 'papers' && ftsHits === null && (
          <div className="narrow-filter-strip">
            {(['all', 'unread', 'reading', 'done'] as const).map((st) => (
              <button
                key={st}
                className={`badge ${selectedState === st ? 'badge-reading' : ''}`}
                style={{ cursor: 'pointer', flexShrink: 0 }}
                onClick={() => setSelectedState(st)}
              >
                {st === 'all' ? `全部 (${papers.length})` : STATE_LABEL[st]}
              </button>
            ))}
            {topics.map((t) => (
              <button
                key={t}
                className={`badge ${selectedTopic === t ? 'badge-reading' : ''}`}
                style={{ cursor: 'pointer', flexShrink: 0 }}
                onClick={() => setSelectedTopic(selectedTopic === t ? '' : t)}
              >
                <Folder size={10} /> {t}
              </button>
            ))}
            <button
              className="badge"
              style={{ cursor: 'pointer', flexShrink: 0 }}
              onClick={() => {
                setCreatingFolder((v) => !v);
                setFolderError(null);
              }}
              title="新建分类文件夹"
            >
              <FolderPlus size={10} /> 新建文件夹
            </button>
          </div>
        )}

        {!isWide && creatingFolder && (
          <form
            onSubmit={handleCreateFolder}
            style={{
              display: 'flex',
              gap: 6,
              padding: '6px 12px',
              borderBottom: '1px solid var(--border-2)',
              background: 'var(--bg-2)',
            }}
          >
            <input
              className="input"
              style={{ height: 28, fontSize: 12 }}
              placeholder="输入新文件夹名（如 bio/asthma）"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              autoFocus
            />
            <button type="submit" className="btn btn-primary btn-sm" disabled={folderBusy}>
              创建
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setCreatingFolder(false)}
            >
              取消
            </button>
          </form>
        )}

        {(selectedTopic ||
          selectedState !== 'all' ||
          selectedTag ||
          ftsHits !== null) && (
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 6,
              padding: '6px 14px',
              borderBottom: '1px solid var(--border-2)',
              background: 'var(--bg-2)',
              fontSize: 11.5,
            }}
          >
            {ftsHits !== null && (
              <span className="badge badge-reading">
                <Sparkles size={11} /> 全文检索「{searchText}」命中 {ftsHits.length} 条
                <button
                  style={{
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    padding: 0,
                    display: 'inline-flex',
                  }}
                  onClick={() => {
                    setFtsHits(null);
                    setSearchText('');
                  }}
                >
                  <X size={11} />
                </button>
              </span>
            )}
            {selectedTopic && (
              <span className="badge">
                目录: {selectedTopic}
                <button
                  style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0 }}
                  onClick={() => setSelectedTopic('')}
                >
                  <X size={10} />
                </button>
              </span>
            )}
            {selectedState !== 'all' && (
              <span className="badge">
                状态: {STATE_LABEL[selectedState]}
                <button
                  style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0 }}
                  onClick={() => setSelectedState('all')}
                >
                  <X size={10} />
                </button>
              </span>
            )}
            {selectedTag && (
              <span className="badge">
                #{selectedTag}
                <button
                  style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0 }}
                  onClick={() => setSelectedTag('')}
                >
                  <X size={10} />
                </button>
              </span>
            )}
          </div>
        )}

        <div className="library-scroll">
          {ftsHits !== null ? (
            searching ? (
              <div className="empty-state">正在全文检索...</div>
            ) : ftsHits.length === 0 ? (
              <div className="empty-state">
                <div>未找到包含「{searchText}」的论文段落、笔记或批注</div>
              </div>
            ) : (
              <div>
                {ftsHits.map((hit, idx) => (
                  <div
                    key={`${hit.cite}-${idx}`}
                    className="search-hit-card"
                    onClick={() => {
                      if (hit.sourceId.startsWith('notes/')) {
                        onOpenVaultNote(hit.sourceId);
                      } else {
                        onOpenPaper(hit.sourceId, hit.pageNum || 1, hit.markId);
                      }
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <span style={{ fontWeight: 600, fontSize: 13 }}>{hit.title}</span>
                      <span className="page-cite-chip">
                        {hit.sourceType === 'pdf_page'
                          ? `PDF · p.${hit.pageNum}`
                          : hit.sourceType === 'mark'
                            ? `批注 · p.${hit.pageNum}`
                            : '笔记'}
                      </span>
                    </div>
                    <div className="search-hit-snippet">{hit.snippet}</div>
                  </div>
                ))}
              </div>
            )
          ) : section === 'notes' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 600 }}>跨论文概念笔记 (notes/)</span>
                <button
                  className="btn btn-sm"
                  onClick={() => setCreatingNote((v) => !v)}
                >
                  <Plus size={12} /> 新建笔记
                </button>
              </div>

              {creatingNote && (
                <form onSubmit={handleCreateNoteSubmit} style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input"
                    placeholder="输入笔记标题，例如：KV-Cache 压缩方法对比"
                    value={newNoteTitle}
                    onChange={(e) => setNewNoteTitle(e.target.value)}
                    autoFocus
                  />
                  <button type="submit" className="btn btn-primary btn-sm">
                    创建
                  </button>
                </form>
              )}

              {notes.length === 0 ? (
                <div className="empty-state">
                  <div>还没有跨论文笔记</div>
                  <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                    你可以新建主题综述笔记，用 [[paper-id]] 关联多篇论文
                  </div>
                </div>
              ) : (
                notes.map((n) => (
                  <div
                    key={n.notePath}
                    className="paper-card"
                    onClick={() => onOpenVaultNote(n.notePath)}
                  >
                    <div className="paper-card-header">
                      <div className="paper-card-title">{n.title}</div>
                      <button
                        className="btn btn-ghost btn-icon btn-sm"
                        title="移入回收站"
                        onClick={(e) => {
                          e.stopPropagation();
                          onTrashNote(n);
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                    <div className="paper-card-meta">
                      <span>{n.notePath}</span>
                      <span>更新于 {new Date(n.updatedAt).toLocaleDateString()}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : filteredPapers.length === 0 ? (
            <div className="empty-state">
              <BookOpen size={30} style={{ opacity: 0.45 }} />
              <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-1)' }}>
                {papers.length === 0
                  ? '你的 PaperRead 论文库还是空的'
                  : '没有符合筛选条件的论文'}
              </div>
              <div style={{ maxWidth: 360, fontSize: 12 }}>
                {papers.length === 0
                  ? '点击「导入论文」粘贴 arXiv ID / DOI 或拖拽本地 PDF，或在设置中指向你现有的 Agentero Vault 目录。'
                  : '尝试清空上方筛选条件或更换关键词。'}
              </div>
              {papers.length === 0 && (
                <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                  <button className="btn btn-primary" onClick={onOpenImport}>
                    <Plus size={14} /> 导入第一篇论文
                  </button>
                  <button className="btn" onClick={onOpenSettings}>
                    <Settings size={14} /> 配置 Vault 路径
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="paper-grid">
              {filteredPapers.map((p) => {
                const isTranslatingTitle = translatingTitleIds.has(p.paperId);
                const hasZh = Boolean(p.titleZh && p.titleZh.trim());
                const primaryTitle =
                  titleDisplayMode !== 'original' && hasZh ? p.titleZh : p.title;
                const showBilingualOriginal =
                  titleDisplayMode === 'bilingual' &&
                  hasZh &&
                  p.titleZh.trim() !== p.title.trim();

                return (
                <div
                  key={p.paperId}
                  className="paper-card"
                  onClick={() => onOpenPaper(p.paperId)}
                >
                  <div className="paper-card-header">
                    <div className="paper-card-title-wrap">
                      <div
                        className="paper-card-title"
                        title={
                          titleDisplayMode === 'translated' && hasZh
                            ? p.title
                            : undefined
                        }
                      >
                        {primaryTitle}
                        {titleDisplayMode !== 'original' &&
                          !hasZh &&
                          isTranslatingTitle && (
                            <span className="title-translating-chip">
                              <Loader2 size={10} className="spin" /> 翻译中
                            </span>
                          )}
                      </div>
                      {showBilingualOriginal && (
                        <div className="paper-card-subtitle">{p.title}</div>
                      )}
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                        flexShrink: 0,
                      }}
                    >
                      {p.hasLayout && (
                        <span
                          className="badge badge-done"
                          title="已完成版面解析（含段落区块与表图索引）"
                        >
                          已解析
                        </span>
                      )}
                      {!p.hasPdf && (
                        <span
                          className="badge"
                          style={{
                            color: 'var(--warning)',
                            background:
                              'color-mix(in srgb, var(--warning) 14%, transparent)',
                            borderColor: 'transparent',
                          }}
                          title="该条目缺少有效 PDF，点进阅读器或编辑元数据即可补挂本地 PDF"
                        >
                          <AlertCircle size={10} /> 缺 PDF
                        </span>
                      )}
                      <span className={`badge badge-${p.state}`}>
                        {STATE_LABEL[p.state]}
                      </span>
                      <button
                        className="btn btn-ghost btn-icon btn-sm"
                        title="移动到文件夹"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMovingPaper(p);
                          setMoveTargetFolder(p.topic || '');
                          setFolderError(null);
                        }}
                      >
                        <FolderInput size={12} />
                      </button>
                      <button
                        className="btn btn-ghost btn-icon btn-sm"
                        title="编辑元数据 / 联网重拉 / 补挂 PDF"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditMetadata(p);
                        }}
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        className="btn btn-ghost btn-icon btn-sm"
                        title="移入回收站"
                        onClick={(e) => {
                          e.stopPropagation();
                          onTrashPaper(p);
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  <div className="paper-card-meta">
                    {p.authors.length > 0 && (
                      <span>
                        {p.authors.slice(0, 3).join(', ')}
                        {p.authors.length > 3 ? ' et al.' : ''}
                      </span>
                    )}
                    {p.year && <span>{p.year}</span>}
                    {p.venue && <span>{p.venue}</span>}
                    {p.arxivId && <span>arXiv:{p.arxivId}</span>}
                    {p.doi && !p.arxivId && <span>DOI:{p.doi}</span>}
                    {p.hasPdf && p.pageCount > 0 && <span>{p.pageCount} 页</span>}
                    {p.marksCount > 0 && <span>{p.marksCount} 条批注</span>}
                  </div>

                  {(p.topic ||
                    p.tags.length > 0 ||
                    typeof p.impactFactor === 'number' ||
                    p.journalMetrics) && (
                    <div className="tag-row">
                      {typeof (p.impactFactor ?? p.journalMetrics?.impactFactor) ===
                        'number' && (
                        <span className="badge metric-badge-if" title="SCI 影响因子 (EasyScholar)">
                          IF {(p.impactFactor ?? p.journalMetrics?.impactFactor)!.toFixed(1)}
                        </span>
                      )}
                      {p.journalMetrics?.casZone && (
                        <span className="badge metric-badge-rank" title="中科院分区">
                          {p.journalMetrics.casZone}
                        </span>
                      )}
                      {p.journalMetrics?.casTop && (
                        <span className="badge metric-badge-top" title="中科院 Top 期刊">
                          Top
                        </span>
                      )}
                      {p.journalMetrics?.jcrZone && (
                        <span className="badge metric-badge-rank" title="JCR 分区">
                          {p.journalMetrics.jcrZone}
                        </span>
                      )}
                      {p.journalMetrics?.ccf && (
                        <span className="badge metric-badge-rank" title="CCF 分级">
                          {p.journalMetrics.ccf}
                        </span>
                      )}
                      {p.journalMetrics?.coreBadges?.map((b) => (
                        <span key={b} className="badge">
                          {b}
                        </span>
                      ))}
                      {p.journalMetrics?.warning && (
                        <span className="badge metric-badge-warn" title="中科院预警期刊">
                          预警: {p.journalMetrics.warning}
                        </span>
                      )}
                      {p.topic && (
                        <span className="badge">
                          <Folder size={10} /> {p.topic}
                        </span>
                      )}
                      {p.tags.map((t) => (
                        <span key={t} className="badge">
                          #{t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Move Paper to Folder Modal */}
      {movingPaper && (
        <div className="modal-backdrop" onClick={() => setMovingPaper(null)}>
          <div
            className="modal-card"
            style={{ width: 'min(420px, calc(100vw - 24px))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <FolderInput size={15} /> 移动论文到文件夹
              </span>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => setMovingPaper(null)}
              >
                <X size={15} />
              </button>
            </div>
            <form className="modal-form" onSubmit={handleConfirmMovePaper}>
              <div className="modal-body">
                <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                  论文：<strong>{movingPaper.title}</strong>
                </div>
                <div>
                  <label className="field-label">目标文件夹（留空移回根目录 papers/）</label>
                  <input
                    className="input"
                    list="paperread-move-folders"
                    value={moveTargetFolder}
                    onChange={(e) => setMoveTargetFolder(e.target.value)}
                    placeholder="如 asthma 或 llm/agents（留空为根目录）"
                    autoFocus
                  />
                  <datalist id="paperread-move-folders">
                    {topics.map((t) => (
                      <option key={t} value={t} />
                    ))}
                  </datalist>
                </div>
                {topics.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    <button
                      type="button"
                      className={`badge ${moveTargetFolder === '' ? 'badge-reading' : ''}`}
                      style={{ cursor: 'pointer' }}
                      onClick={() => setMoveTargetFolder('')}
                    >
                      根目录 (papers/)
                    </button>
                    {topics.map((t) => (
                      <button
                        key={t}
                        type="button"
                        className={`badge ${moveTargetFolder === t ? 'badge-reading' : ''}`}
                        style={{ cursor: 'pointer' }}
                        onClick={() => setMoveTargetFolder(t)}
                      >
                        <Folder size={10} /> {t}
                      </button>
                    ))}
                  </div>
                )}
                {folderError && (
                  <div style={{ fontSize: 12, color: 'var(--danger)' }}>{folderError}</div>
                )}
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setMovingPaper(null)}
                >
                  取消
                </button>
                <button type="submit" className="btn btn-primary" disabled={folderBusy}>
                  确认移动
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
