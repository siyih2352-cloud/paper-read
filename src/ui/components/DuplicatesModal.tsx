import React, { useCallback, useEffect, useState } from 'react';
import { CopyCheck, GitMerge, Loader2, Trash2, X } from 'lucide-react';
import type { DuplicateGroup } from '../../shared/types';
import type { PaperReadHostBridge } from '../lib/mcp';

interface DuplicatesModalProps {
  bridge: PaperReadHostBridge;
  onClose: () => void;
  onChanged: (message: string) => void;
}

const REASON_LABEL: Record<DuplicateGroup['reason'], string> = {
  doi: '相同 DOI',
  arxiv: '相同 arXiv',
  pdf_hash: '相同 PDF 文件',
  title: '高相似标题',
};

export const DuplicatesModal: React.FC<DuplicatesModalProps> = ({
  bridge,
  onClose,
  onChanged,
}) => {
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  const [selectedPrimary, setSelectedPrimary] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyGroup, setBusyGroup] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadDuplicates = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await bridge.callTool<{ groups: DuplicateGroup[] }>(
        'find_duplicates',
        {}
      );
      const list = res.groups || [];
      setGroups(list);
      const defaults: Record<string, string> = {};
      for (const g of list) {
        if (g.papers[0]) defaults[g.groupId] = g.papers[0].paperId;
      }
      setSelectedPrimary(defaults);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [bridge]);

  useEffect(() => {
    loadDuplicates();
  }, [loadDuplicates]);

  const handleMergeGroup = async (group: DuplicateGroup) => {
    const keepId = selectedPrimary[group.groupId] || group.papers[0]?.paperId;
    if (!keepId) return;
    const dupIds = group.papers
      .map((p) => p.paperId)
      .filter((id) => id !== keepId);
    if (dupIds.length === 0) return;

    setBusyGroup(group.groupId);
    setError(null);
    try {
      await bridge.callTool('merge_papers', {
        keep_paper_id: keepId,
        duplicate_paper_ids: dupIds,
      });
      await loadDuplicates();
      onChanged(`已合并 ${dupIds.length} 条重复条目到 ${keepId}，多余条目已移入回收站`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyGroup(null);
    }
  };

  const handleTrashOne = async (paperId: string, title: string) => {
    setBusyGroup(paperId);
    try {
      await bridge.callTool('trash_paper', {
        paper_id: paperId,
        reason: 'duplicate cleanup',
      });
      await loadDuplicates();
      onChanged(`已将重复条目「${title}」移入回收站`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyGroup(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: 'min(640px, calc(100vw - 24px))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <CopyCheck size={15} />
            查重与合并重复条目
          </span>
          <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          {error && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{error}</div>}

          {loading ? (
            <div className="empty-state">
              <Loader2 size={20} className="spin" />
              <div>正在扫描重复论文...</div>
            </div>
          ) : groups.length === 0 ? (
            <div className="empty-state">
              <div style={{ fontWeight: 600, color: 'var(--text-1)' }}>
                未发现重复论文
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                按 DOI、arXiv ID、PDF 文件哈希与标题相似度扫描完成，论文库很干净。
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                选中每组要保留的<strong>主条目</strong>后点击「合并此组」：会自动保留有效
                PDF、合并元数据/标签/高亮批注并保留自定义笔记内容，其余条目安全移入回收站。
              </div>
              {groups.map((g) => {
                const keepId = selectedPrimary[g.groupId] || g.papers[0]?.paperId;
                return (
                  <div
                    key={g.groupId}
                    style={{
                      border: '1px solid var(--border-1)',
                      borderRadius: 9,
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '8px 11px',
                        background: 'var(--bg-2)',
                        borderBottom: '1px solid var(--border-2)',
                      }}
                    >
                      <span style={{ fontSize: 12, fontWeight: 600 }}>
                        <span className="badge badge-reading" style={{ marginRight: 6 }}>
                          {REASON_LABEL[g.reason]}
                        </span>
                        {g.matchKey}
                      </span>
                      <button
                        className="btn btn-primary btn-sm"
                        disabled={busyGroup !== null}
                        onClick={() => handleMergeGroup(g)}
                      >
                        <GitMerge size={12} /> 合并此组
                      </button>
                    </div>

                    <div style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {g.papers.map((p) => (
                        <label
                          key={p.paperId}
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '7px 9px',
                            borderRadius: 6,
                            border:
                              keepId === p.paperId
                                ? '1px solid var(--accent)'
                                : '1px solid var(--border-2)',
                            background:
                              keepId === p.paperId ? 'var(--accent-soft)' : 'var(--bg-1)',
                            cursor: 'pointer',
                          }}
                        >
                          <div style={{ display: 'flex', gap: 8, minWidth: 0, flex: 1 }}>
                            <input
                              type="radio"
                              name={`primary-${g.groupId}`}
                              checked={keepId === p.paperId}
                              onChange={() =>
                                setSelectedPrimary((prev) => ({
                                  ...prev,
                                  [g.groupId]: p.paperId,
                                }))
                              }
                              style={{ marginTop: 3 }}
                            />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                                {p.title}
                              </div>
                              <div
                                style={{
                                  fontSize: 11,
                                  color: 'var(--text-2)',
                                  marginTop: 2,
                                  display: 'flex',
                                  flexWrap: 'wrap',
                                  gap: 8,
                                }}
                              >
                                <span>{p.paperId}</span>
                                <span
                                  style={{
                                    color: p.hasPdf ? 'var(--success)' : 'var(--warning)',
                                    fontWeight: 500,
                                  }}
                                >
                                  {p.hasPdf
                                    ? `PDF 正常 (${p.pageCount}页, ${(
                                        p.pdfSizeBytes /
                                        1024 /
                                        1024
                                      ).toFixed(2)}MB)`
                                    : '缺少/损坏 PDF'}
                                </span>
                                {p.authors.length > 0 && (
                                  <span>{p.authors[0]} 等</span>
                                )}
                                {p.marksCount > 0 && <span>{p.marksCount} 条批注</span>}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon btn-sm"
                            style={{ color: 'var(--danger)' }}
                            disabled={busyGroup !== null}
                            onClick={(e) => {
                              e.preventDefault();
                              handleTrashOne(p.paperId, p.title);
                            }}
                            title="直接移入回收站"
                          >
                            <Trash2 size={13} />
                          </button>
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};
