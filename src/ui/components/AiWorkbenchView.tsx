import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Cpu,
  FilePlus2,
  Loader2,
  MessageSquarePlus,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import type {
  AiEngineSummary,
  CustomSkillRecord,
  PaperChatMessage,
  PaperChatThread,
  PaperRecord,
  ResearchSkillId,
  VaultNoteSummary,
} from '../../shared/types';
import { NOTE_KIND_META } from '../../shared/skills';
import type { HostCapabilitiesSummary, PaperReadHostBridge } from '../lib/mcp';
import {
  handleInteractiveMarkdownClick,
  renderMarkdownWithLinksAndMath,
} from '../lib/markdown';

interface AiWorkbenchViewProps {
  papers: PaperRecord[];
  notes?: VaultNoteSummary[];
  skills: CustomSkillRecord[];
  initialSelectedPaperIds?: string[];
  selectionSyncNonce?: number;
  aiEngineSummary: AiEngineSummary | null;
  bridge: PaperReadHostBridge;
  caps: HostCapabilitiesSummary;
  onOpenPaper: (paperId: string, page?: number, markId?: string) => void;
  onOpenVaultNote?: (notePath: string) => void;
  onLaunchSkill: (skillId: ResearchSkillId, selectedPapers: PaperRecord[]) => void;
  onCreateSkill?: () => void;
  onEditSkill?: (skill: CustomSkillRecord) => void;
  onOpenAiEngineSettings?: () => void;
  onToast: (msg: string) => void;
}

export const AiWorkbenchView: React.FC<AiWorkbenchViewProps> = ({
  papers,
  notes = [],
  skills,
  initialSelectedPaperIds = [],
  selectionSyncNonce = 0,
  aiEngineSummary,
  bridge,
  caps,
  onOpenPaper,
  onOpenVaultNote,
  onLaunchSkill,
  onCreateSkill,
  onEditSkill,
  onOpenAiEngineSettings,
  onToast,
}) => {
  const [messages, setMessages] = useState<PaperChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [attachedPaperIds, setAttachedPaperIds] = useState<string[]>(() =>
    initialSelectedPaperIds.slice(0, 8)
  );
  const [showPaperPicker, setShowPaperPicker] = useState(false);
  const [paperQuery, setPaperQuery] = useState('');
  const [showSkillPicker, setShowSkillPicker] = useState(false);
  const [showManageSkills, setShowManageSkills] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const sessionReqIdRef = useRef(0);

  const lastSyncedNonceRef = useRef(selectionSyncNonce);

  useEffect(() => {
    if (selectionSyncNonce !== lastSyncedNonceRef.current) {
      lastSyncedNonceRef.current = selectionSyncNonce;
      setAttachedPaperIds(initialSelectedPaperIds.slice(0, 8));
      window.setTimeout(() => inputRef.current?.focus(), 40);
      return;
    }
    if (initialSelectedPaperIds.length > 0) {
      setAttachedPaperIds((prev) =>
        prev.length > 0 ? prev : initialSelectedPaperIds.slice(0, 8)
      );
    }
  }, [initialSelectedPaperIds, selectionSyncNonce]);

  const attachedPapers = useMemo(() => {
    const byId = new Map(papers.map((p) => [p.paperId, p]));
    return attachedPaperIds
      .map((id) => byId.get(id))
      .filter((p): p is PaperRecord => Boolean(p));
  }, [papers, attachedPaperIds]);

  const filteredPickerPapers = useMemo(() => {
    const q = paperQuery.trim().toLowerCase();
    const list = q
      ? papers.filter(
          (p) =>
            p.title.toLowerCase().includes(q) ||
            (p.titleZh || '').toLowerCase().includes(q) ||
            p.paperId.toLowerCase().includes(q) ||
            p.tags.some((t) => t.toLowerCase().includes(q))
        )
      : papers;
    return list.slice(0, 30);
  }, [papers, paperQuery]);

  const slashFilter = input.startsWith('/') ? input.slice(1).trim().toLowerCase() : '';
  const visibleSkills = useMemo(() => {
    if (!slashFilter) return skills;
    return skills.filter(
      (s) =>
        s.titleZh.toLowerCase().includes(slashFilter) ||
        s.id.toLowerCase().includes(slashFilter) ||
        s.subtitleZh.toLowerCase().includes(slashFilter)
    );
  }, [skills, slashFilter]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    bridge
      .callTool<{ thread: PaperChatThread }>('app_get_workbench_chat', {})
      .then((res) => {
        if (!cancelled) setMessages(res?.thread?.messages || []);
      })
      .catch(() => {
        if (!cancelled) setMessages([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, sending]);

  const engineReady = Boolean(aiEngineSummary?.ready);

  const handleSend = useCallback(
    async (rawQ: string) => {
      const q = rawQ.trim();
      if (!q || sending) return;
      if (!engineReady) {
        onOpenAiEngineSettings?.();
        return;
      }
      const reqId = ++sessionReqIdRef.current;
      const optimistic: PaperChatMessage = {
        id: `wb-pending-${Date.now()}`,
        role: 'user',
        content: q,
        createdAt: new Date().toISOString(),
      };
      setError(null);
      setInput('');
      setShowSkillPicker(false);
      setSending(true);
      setMessages((prev) => [...prev, optimistic]);
      try {
        const res = await bridge.callTool<{
          thread: PaperChatThread;
          replyMessage: PaperChatMessage;
        }>('app_ask_workbench_chat', {
          question: q,
          paper_ids: attachedPaperIds,
        });
        if (sessionReqIdRef.current !== reqId) return;
        if (res?.thread?.messages) {
          setMessages(res.thread.messages);
        }
      } catch (err) {
        if (sessionReqIdRef.current !== reqId) return;
        setMessages((prev) => prev.filter((m) => m.id !== optimistic.id));
        setInput(q);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (sessionReqIdRef.current === reqId) {
          setSending(false);
        }
      }
    },
    [sending, engineReady, onOpenAiEngineSettings, bridge, attachedPaperIds]
  );

  const handleClear = async () => {
    try {
      sessionReqIdRef.current++;
      setSending(false);
      await bridge.callTool('app_clear_workbench_chat', {});
      setMessages([]);
      setError(null);
      onToast('已开启新的工作台对话');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSelectSkill = (skill: CustomSkillRecord) => {
    setShowSkillPicker(false);
    if (input.startsWith('/')) setInput('');
    onLaunchSkill(
      skill.id,
      skill.maxPapers === 1 ? attachedPapers.slice(0, 1) : attachedPapers
    );
  };

  const toggleAttachPaper = (paperId: string) => {
    setAttachedPaperIds((prev) =>
      prev.includes(paperId)
        ? prev.filter((id) => id !== paperId)
        : [...prev.slice(0, 7), paperId]
    );
  };

  const handleMessageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    void handleInteractiveMarkdownClick(e, {
      allPapers: papers,
      allNotes: notes,
      bridge,
      onOpenPaper,
      onOpenVaultNote,
      onToast,
    });
  };

  return (
    <div className="ai-workbench-chat">
      {/* Header */}
      <div className="ai-workbench-topbar">
        <div className="ai-workbench-title">
          <Wand2 size={15} style={{ color: 'var(--accent)' }} />
          <span>AI 研究工作台</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ height: 24, fontSize: 11 }}
            onClick={() => onOpenAiEngineSettings?.()}
            title="查看或切换 AI 引擎配置"
          >
            <Cpu size={11} />
            {aiEngineSummary?.activeLabel || '配置引擎'}
          </button>
        </div>

        <div className="ai-workbench-topbar-actions">
          <button
            type="button"
            className={`btn btn-sm ${showManageSkills ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => {
              setShowManageSkills((v) => !v);
              setShowPaperPicker(false);
            }}
            title="查看、编辑或新建自定义科研技能"
          >
            <SlidersHorizontal size={12} /> 管理技能 ({skills.length})
          </button>
          {(messages.length > 0 || sending) && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={handleClear}
              title="开启全新对话"
            >
              <RotateCcw size={12} /> 新对话
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Skill Management Drawer */}
      {showManageSkills && (
        <div className="workbench-manage-skills-drawer">
          <div className="workbench-manage-skills-head">
            <span>
              已安装科研技能（可在对话框中输入 `/` 或点击「技能」调用）
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              {onCreateSkill && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    setShowManageSkills(false);
                    onCreateSkill();
                  }}
                >
                  <Plus size={12} /> 新建 / 导入技能
                </button>
              )}
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => setShowManageSkills(false)}
              >
                <X size={13} />
              </button>
            </div>
          </div>
          <div className="workbench-manage-skills-list">
            {skills.map((s) => (
              <div key={s.id} className="workbench-manage-skill-row">
                <div className="workbench-manage-skill-meta">
                  <div className="workbench-manage-skill-title">
                    <span>{s.titleZh}</span>
                    <span className="badge" style={{ fontSize: 10 }}>
                      {(NOTE_KIND_META[s.noteKind] || NOTE_KIND_META.general).labelZh}
                    </span>
                  </div>
                  <div className="workbench-manage-skill-sub" title={s.subtitleZh}>
                    {s.subtitleZh}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setShowManageSkills(false);
                      handleSelectSkill(s);
                    }}
                  >
                    <Sparkles size={11} /> 运行
                  </button>
                  {onEditSkill && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setShowManageSkills(false);
                        onEditSkill(s);
                      }}
                    >
                      <Pencil size={11} /> 编辑
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Attached Papers Context Bar */}
      <div className="workbench-context-bar">
        <button
          type="button"
          className={`btn btn-sm ${showPaperPicker ? 'btn-primary' : 'btn-ghost'}`}
          style={{ height: 24, fontSize: 11.5 }}
          onClick={() => setShowPaperPicker((v) => !v)}
        >
          <Plus size={12} /> 关联论文 ({attachedPapers.length})
        </button>

        {attachedPapers.length === 0 ? (
          <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
            未指定论文时将基于整个文库概览回答，也可关联 1~8 篇论文深聊或运行技能
          </span>
        ) : (
          attachedPapers.map((p) => (
            <span key={p.paperId} className="workbench-paper-chip" title={p.title}>
              <button
                type="button"
                className="workbench-paper-chip-open"
                onClick={() => onOpenPaper(p.paperId)}
                title={`打开论文：${p.title}`}
              >
                <BookOpen size={11} style={{ flexShrink: 0 }} />
                <span>{p.titleZh || p.title}</span>
              </button>
              <button
                type="button"
                className="workbench-paper-chip-x"
                onClick={() => toggleAttachPaper(p.paperId)}
                title="移除论文"
              >
                <X size={10} />
              </button>
            </span>
          ))
        )}
      </div>

      {/* Paper Picker Popover */}
      {showPaperPicker && (
        <div className="workbench-paper-picker">
          <div className="workbench-paper-picker-search">
            <Search size={12} style={{ color: 'var(--text-3)' }} />
            <input
              className="input"
              style={{ height: 26, fontSize: 12 }}
              value={paperQuery}
              onChange={(e) => setPaperQuery(e.target.value)}
              placeholder="搜索标题、中文译题或标签勾选论文…"
              autoFocus
            />
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              onClick={() => setShowPaperPicker(false)}
            >
              <X size={12} />
            </button>
          </div>
          <div className="workbench-paper-picker-list">
            {filteredPickerPapers.map((p) => {
              const checked = attachedPaperIds.includes(p.paperId);
              return (
                <button
                  key={p.paperId}
                  type="button"
                  className={`workbench-paper-picker-item${checked ? ' selected' : ''}`}
                  onClick={() => toggleAttachPaper(p.paperId)}
                >
                  <input type="checkbox" readOnly checked={checked} />
                  <span className="workbench-paper-picker-title">
                    {p.titleZh || p.title}
                  </span>
                  {p.year && <span style={{ fontSize: 10.5, color: 'var(--text-3)' }}>{p.year}</span>}
                </button>
              );
            })}
            {filteredPickerPapers.length === 0 && (
              <div style={{ fontSize: 11.5, color: 'var(--text-3)', padding: '8px 4px' }}>
                未找到匹配论文
              </div>
            )}
          </div>
        </div>
      )}

      {/* Conversation Stream */}
      <div
        ref={listRef}
        className="paper-chat-messages workbench-chat-messages"
        onClick={handleMessageClick}
      >
        {loading ? (
          <div className="empty-state" style={{ padding: 28 }}>
            <Loader2 size={16} className="spin" /> 正在载入对话…
          </div>
        ) : messages.length === 0 ? (
          <div className="workbench-empty-hero">
            <div className="workbench-empty-icon">
              <Sparkles size={20} />
            </div>
            <div style={{ fontWeight: 600, fontSize: 14.5 }}>
              统一 AI 研究对话与技能工作台
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-2)', maxWidth: 420, lineHeight: 1.6 }}>
              直接在此自由提问、跨论文追问，或在下方输入框点击「选择技能」/ 输入 <code>/</code> 一键运行精读、横向对比、审稿批判、文献综述等科研技能。
            </div>
            <div className="workbench-quick-prompts">
              {[
                '梳理我文库中近期论文的核心研究主线与主要分歧',
                '对比关联论文的方法设计、样本规模与关键局限',
                '基于关联文献提炼 3 个值得深入验证的科研 Idea',
              ].map((q) => (
                <button
                  key={q}
                  type="button"
                  className="workbench-quick-prompt-btn"
                  onClick={() => void handleSend(q)}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div key={msg.id} className={`paper-chat-msg ${msg.role}`}>
              <div className={`paper-chat-bubble ${msg.role}`}>
                {msg.role === 'user' ? (
                  <div style={{ whiteSpace: 'pre-wrap' }}>{msg.content}</div>
                ) : (
                  <div
                    className="markdown-body paper-chat-md"
                    dangerouslySetInnerHTML={{
                      __html: renderMarkdownWithLinksAndMath(msg.content, []),
                    }}
                  />
                )}
              </div>
            </div>
          ))
        )}

        {sending && (
          <div className="paper-chat-msg assistant">
            <div className="paper-chat-bubble assistant thinking">
              <Loader2 size={13} className="spin" /> 思考中…
            </div>
          </div>
        )}

        {error && (
          <div style={{ color: 'var(--danger)', fontSize: 12, padding: '4px 8px' }}>
            {error}
          </div>
        )}
      </div>

      {/* Unified Chat Composer with Built-in Skill Picker */}
      <div className="paper-chat-composer workbench-chat-composer">
        {(showSkillPicker || input.startsWith('/')) && (
          <div className="composer-skill-popover">
            <div className="composer-skill-popover-head">
              <span>选择科研技能（当前关联 {attachedPapers.length} 篇论文）</span>
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                style={{ width: 20, height: 20 }}
                onClick={() => {
                  setShowSkillPicker(false);
                  if (input.startsWith('/')) setInput('');
                }}
              >
                <X size={11} />
              </button>
            </div>
            <div className="composer-skill-popover-list">
              {visibleSkills.map((sk) => (
                <button
                  key={sk.id}
                  type="button"
                  className="composer-skill-item"
                  onClick={() => handleSelectSkill(sk)}
                >
                  <Sparkles size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 600, fontSize: 12 }}>{sk.titleZh}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {sk.subtitleZh}
                    </div>
                  </div>
                  <span className="badge" style={{ fontSize: 10 }}>
                    {sk.maxPapers === 1 ? '单篇' : sk.minPapers >= 2 ? '多篇' : '通用'}
                  </span>
                </button>
              ))}
              {visibleSkills.length === 0 && (
                <div style={{ padding: '8px 10px', fontSize: 11.5, color: 'var(--text-3)' }}>
                  无匹配技能
                </div>
              )}
            </div>
          </div>
        )}

        <form
          className="paper-chat-input-row"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSend(input);
          }}
        >
          <button
            type="button"
            className={`btn btn-sm ${showSkillPicker ? 'btn-primary' : 'btn-ghost'}`}
            style={{ alignSelf: 'flex-end', height: 32, flexShrink: 0 }}
            onClick={() => setShowSkillPicker((v) => !v)}
            title="在对话框中选择科研技能（也可直接输入 / 呼出）"
          >
            <Sparkles size={13} /> 技能
          </button>
          <textarea
            ref={inputRef}
            className="textarea paper-chat-textarea"
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSend(input);
              } else if (e.key === 'Escape') {
                setShowSkillPicker(false);
              }
            }}
            placeholder="自由提问，或输入 / 选择科研技能…（Enter 发送，Shift+Enter 换行）"
          />
          <div className="paper-chat-send-col">
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={sending || !input.trim()}
            >
              {sending ? <Loader2 size={13} className="spin" /> : <Send size={13} />}
              发送
            </button>
            {caps.canSendMessage && input.trim() && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                title="改由 Antigravity 新会话回答"
                onClick={async () => {
                  const q = input.trim();
                  const refs = attachedPapers.length
                    ? `\n\n关联论文：\n${attachedPapers.map((p) => `- 《${p.title}》（\`${p.paperId}\`）`).join('\n')}`
                    : '';
                  try {
                    await bridge.sendMessageToChat(`${q}${refs}`, { target: 'new' });
                    setInput('');
                    onToast('已在新会话发给反重力');
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : String(err));
                  }
                }}
              >
                <MessageSquarePlus size={12} /> 新会话
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
