import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Loader2, RotateCcw, Trash2, X } from 'lucide-react';
import type { TrashItem } from '../../shared/types';
import type { PaperReadHostBridge } from '../lib/mcp';

interface TrashModalProps {
  bridge: PaperReadHostBridge;
  onClose: () => void;
  onChanged: (message: string) => void;
}

export const TrashModal: React.FC<TrashModalProps> = ({
  bridge,
  onClose,
  onChanged,
}) => {
  const [items, setItems] = useState<TrashItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadTrash = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await bridge.callTool<{ items: TrashItem[] }>('list_trash', {});
      setItems(res.items || []);
    } catch (err) {
      setError(`读取回收站失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [bridge]);

  useEffect(() => {
    void loadTrash();
  }, [loadTrash]);

  const handleRestore = async (item: TrashItem) => {
    setBusyId(item.trashId);
    setError(null);
    try {
      const res = await bridge.callTool<{ restoredId: string; title: string }>(
        'restore_trash_item',
        { trash_id: item.trashId }
      );
      await loadTrash();
      onChanged(`已恢复「${res.title}」到 ${res.restoredId}`);
    } catch (err) {
      setError(`恢复失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  const handlePurgeOne = async (item: TrashItem) => {
    setBusyId(item.trashId);
    setError(null);
    try {
      await bridge.callTool('app_purge_trash', { trash_id: item.trashId });
      await loadTrash();
      onChanged(`已彻底删除「${item.title}」`);
    } catch (err) {
      setError(`彻底删除失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleEmptyAll = async () => {
    setBusyId('__all__');
    setError(null);
    try {
      const res = await bridge.callTool<{ purgedCount: number }>('app_purge_trash', {});
      setConfirmEmpty(false);
      await loadTrash();
      onChanged(`已清空回收站（共彻底移除 ${res.purgedCount} 项）`);
    } catch (err) {
      setError(`清空回收站失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ width: 'min(580px, calc(100vw - 24px))' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Trash2 size={15} />
            回收站（.paperread/.trash/）
          </span>
          <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          {error && (
            <div className="skill-validation-err" style={{ marginBottom: 4 }}>
              <AlertCircle size={13} style={{ flexShrink: 0 }} />
              <span>{error}</span>
            </div>
          )}
          {loading ? (
            <div className="empty-state">
              <Loader2 size={20} className="spin" />
              <div>正在加载回收站...</div>
            </div>
          ) : items.length === 0 ? (
            <div className="empty-state">
              <div>回收站为空</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                被删除或合并后清理的论文与笔记都会先安全移入这里，随时可恢复。
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {items.map((item) => (
                <div
                  key={item.trashId}
                  style={{
                    border: '1px solid var(--border-1)',
                    borderRadius: 8,
                    padding: '9px 11px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="badge">
                        {item.kind === 'paper' ? '论文' : '笔记'}
                      </span>
                      <span
                        style={{
                          fontWeight: 600,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {item.title}
                      </span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 3 }}>
                      原路径：{item.originalId}
                      {item.reason ? ` · ${item.reason}` : ''} ·{' '}
                      {new Date(item.deletedAt).toLocaleString()}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                    <button
                      className="btn btn-sm"
                      disabled={busyId !== null}
                      onClick={() => handleRestore(item)}
                      title="恢复到原位置"
                    >
                      <RotateCcw size={12} /> 恢复
                    </button>
                    <button
                      className="btn btn-ghost btn-sm"
                      style={{ color: 'var(--danger)' }}
                      disabled={busyId !== null}
                      onClick={() => handlePurgeOne(item)}
                      title="永久物理删除"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <div>
            {items.length > 0 &&
              (confirmEmpty ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 11.5, color: 'var(--danger)' }}>
                    确认永久删除全部 {items.length} 项？
                  </span>
                  <button
                    className="btn btn-sm"
                    style={{
                      background: 'var(--danger)',
                      borderColor: 'var(--danger)',
                      color: '#fff',
                    }}
                    disabled={busyId !== null}
                    onClick={handleEmptyAll}
                  >
                    确认清空
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => setConfirmEmpty(false)}
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  className="btn btn-ghost btn-sm"
                  style={{ color: 'var(--danger)' }}
                  onClick={() => setConfirmEmpty(true)}
                >
                  <Trash2 size={12} /> 清空回收站
                </button>
              ))}
          </div>
          <button className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};
