import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Circle,
  Clock,
  CopyCheck,
  FileText,
  Folder,
  Hash,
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
  bridge: PaperReadHostBridge;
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
}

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
  bridge,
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
}) => {
  const [selectedTopic, setSelectedTopic] = useState<string>('');
  const [selectedState, setSelectedState] = useState<ReadingState | 'all'>('all');
  const [selectedTag, setSelectedTag] = useState<string>('');
  const [section, setSection] = useState<'papers' | 'notes'>('papers');
  const [searchText, setSearchText] = useState('');
  const [ftsHits, setFtsHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [creatingNote, setCreatingNote] = useState(false);

  const filteredPapers = useMemo(() => {
    return papers.filter((p) => {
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
          p.authors.some((a) => a.toLowerCase().includes(q)) ||
          p.arxivId.toLowerCase().includes(q) ||
          p.doi.toLowerCase().includes(q) ||
          p.tags.some((t) => t.toLowerCase().includes(q))
        );
      }
      return true;
    });
  }, [papers, selectedTopic, selectedState, selectedTag, searchText, ftsHits]);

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
    <div className="library-layout">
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

          {topics.length > 0 && (
            <div>
              <div className="sidebar-section-title">主题目录 (papers/)</div>
              {topics.map((t) => (
                <button
                  key={t}
                  className={`nav-item ${
                    section === 'papers' && selectedTopic === t ? 'active' : ''
                  }`}
                  onClick={() => {
                    setSection('papers');
                    setSelectedTopic(selectedTopic === t ? '' : t);
                    setFtsHits(null);
                  }}
                >
                  <span className="nav-item-label">
                    <Folder size={13} /> {t}
                  </span>
                </button>
              ))}
            </div>
          )}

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
          </div>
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
              {filteredPapers.map((p) => (
                <div
                  key={p.paperId}
                  className="paper-card"
                  onClick={() => onOpenPaper(p.paperId)}
                >
                  <div className="paper-card-header">
                    <div className="paper-card-title">{p.title}</div>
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

                  {(p.topic || p.tags.length > 0) && (
                    <div className="tag-row">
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
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
