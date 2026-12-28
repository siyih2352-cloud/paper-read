import React, { useState } from 'react';
import {
  FilePlus2,
  MapPin,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Sparkles,
  Trash2,
  Check,
  X,
} from 'lucide-react';
import type { PaperChatQuote, PaperMark, PaperRecord } from '../../shared/types';
import type { HostCapabilitiesSummary, PaperReadHostBridge } from '../lib/mcp';

interface MarksPanelProps {
  paper: PaperRecord;
  marks: PaperMark[];
  bridge: PaperReadHostBridge;
  caps: HostCapabilitiesSummary;
  onJumpToMark: (page: number, markId: string) => void;
  onMarksChanged: () => void;
  onInsertToNotes: (markdownSnippet: string) => Promise<void>;
  onAskPaperChat?: (question: string, quote?: PaperChatQuote) => void;
  onToast: (msg: string) => void;
}

export const MarksPanel: React.FC<MarksPanelProps> = ({
  paper,
  marks,
  bridge,
  caps,
  onJumpToMark,
  onMarksChanged,
  onInsertToNotes,
  onAskPaperChat,
  onToast,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  const startEdit = (mk: PaperMark) => {
    setEditingId(mk.id);
    setNoteDraft(mk.note || '');
  };

  const saveEdit = async (mk: PaperMark) => {
    try {
      await bridge.callTool('app_save_mark', {
        paper_id: paper.paperId,
        id: mk.id,
        kind: mk.kind,
        page: mk.page,
        rects: mk.rects,
        text: mk.text,
        color: mk.color,
        note: noteDraft.trim() || undefined,
        translation: mk.translation,
      });
      setEditingId(null);
      onMarksChanged();
      onToast('批注已更新');
    } catch (err) {
      onToast(`更新失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const removeMark = async (mk: PaperMark) => {
    try {
      await bridge.callTool('app_delete_mark', {
        paper_id: paper.paperId,
        mark_id: mk.id,
      });
      onMarksChanged();
      onToast('已删除该条高亮/批注');
    } catch (err) {
      onToast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const insertMark = async (mk: PaperMark) => {
    const lines = [
      `> ${mk.text} [p.${mk.page}](paperread://jump?page=${mk.page}&mark=${mk.id})`,
    ];
    if (mk.translation) lines.push(`- 译文：${mk.translation}`);
    if (mk.note) lines.push(`- 批注：${mk.note}`);
    await onInsertToNotes(lines.join('\n'));
    onToast(`已将 p.${mk.page} 批注插入 NOTES.md`);
  };

  const askMark = async (
    mk: PaperMark,
    mode: 'current' | 'new' | 'local' = 'current'
  ) => {
    const prompt = `请结合论文上下文，深入分析我标记的这段内容${
      mk.note ? `（我的批注：${mk.note}）` : ''
    }`;
    if (mode === 'local' || !caps.canSendMessage) {
      onAskPaperChat?.(prompt, { page: mk.page, text: mk.text });
      return;
    }
    try {
      await bridge.sendMessageToChat(
        `请结合论文《${paper.title}》（\`${paper.paperId}#p${mk.page}\`）的上下文，深入分析我标记的这段内容：\n> ${mk.text}${
          mk.note ? `\n\n我的批注：${mk.note}` : ''
        }`,
        { target: mode }
      );
      onToast(mode === 'new' ? '已在新会话发给反重力' : '已发送到反重力对话');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="notes-editor-wrap">
      <div className="panel-header">
        <span style={{ fontWeight: 600, fontSize: 12.5 }}>
          高亮与批注 ({marks.length})
        </span>
        <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
          存放在 marks/*.json
        </span>
      </div>

      {marks.length === 0 ? (
        <div className="empty-state">
          <div>还没有高亮或批注</div>
          <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
            在 PDF 中划选任意文字，可一键高亮、翻译、挂上下文或插入笔记
          </div>
        </div>
      ) : (
        <div className="marks-list">
          {marks.map((mk) => (
            <div key={mk.id} className="mark-card">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
              >
                <button
                  className="page-cite-chip"
                  onClick={() => onJumpToMark(mk.page, mk.id)}
                  title="跳回原文位置"
                >
                  <MapPin size={11} />
                  p.{mk.page}
                </button>
                <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                  <button
                    className="btn btn-ghost btn-icon btn-sm"
                    onClick={() => insertMark(mk)}
                    title="插入到 NOTES.md（带回跳页码）"
                  >
                    <FilePlus2 size={13} />
                  </button>
                  {caps.canSendMessage ? (
                    <>
                      <button
                        className="btn btn-ghost btn-icon btn-sm"
                        onClick={() => askMark(mk, 'current')}
                        title="发给当前反重力对话讨论"
                      >
                        <MessageSquare size={13} />
                      </button>
                      <button
                        className="btn btn-ghost btn-icon btn-sm"
                        onClick={() => askMark(mk, 'new')}
                        title="在新会话发给反重力讨论"
                      >
                        <MessageSquarePlus size={13} />
                      </button>
                    </>
                  ) : (
                    onAskPaperChat && (
                      <button
                        className="btn btn-ghost btn-icon btn-sm"
                        onClick={() => askMark(mk, 'local')}
                        title="在 AI 随读问答中讨论这段标记"
                      >
                        <Sparkles size={13} />
                      </button>
                    )
                  )}
                  <button
                    className="btn btn-ghost btn-icon btn-sm"
                    onClick={() => startEdit(mk)}
                    title="添加/编辑批注"
                  >
                    <Pencil size={13} />
                  </button>
                  <button
                    className="btn btn-ghost btn-icon btn-sm"
                    onClick={() => removeMark(mk)}
                    title="删除"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>

              <div
                className={`mark-card-quote color-${mk.color}`}
                style={{ cursor: 'pointer' }}
                onClick={() => onJumpToMark(mk.page, mk.id)}
              >
                {mk.text}
              </div>

              {mk.translation && (
                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--text-2)',
                    background: 'var(--bg-2)',
                    padding: '6px 8px',
                    borderRadius: 6,
                  }}
                >
                  <strong>译文：</strong>
                  {mk.translation}
                </div>
              )}

              {editingId === mk.id ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <textarea
                    className="textarea"
                    rows={3}
                    placeholder="写下你的批注..."
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    autoFocus
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4 }}>
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() => setEditingId(null)}
                    >
                      <X size={12} /> 取消
                    </button>
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => saveEdit(mk)}
                    >
                      <Check size={12} /> 保存
                    </button>
                  </div>
                </div>
              ) : (
                mk.note && (
                  <div style={{ fontSize: 12, color: 'var(--text-1)' }}>
                    {mk.note}
                  </div>
                )
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
