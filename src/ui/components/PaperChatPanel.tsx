import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookMarked,
  Cpu,
  FilePlus2,
  Loader2,
  MessageSquarePlus,
  Quote,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AiEngineSummary,
  CustomSkillRecord,
  NoteDocument,
  PaperChatMessage,
  PaperChatQuote,
  PaperChatThread,
  PaperRecord,
  ResearchSkillId,
  VaultNoteSummary,
} from '../../shared/types';
import type { HostCapabilitiesSummary, PaperReadHostBridge } from '../lib/mcp';
import {
  handleInteractiveMarkdownClick,
  renderMarkdownWithLinksAndMath,
} from '../lib/markdown';

interface PaperChatPanelProps {
  paper: PaperRecord;
  allPapers?: PaperRecord[];
  allNotes?: VaultNoteSummary[];
  currentPage: number;
  activeQuote: PaperChatQuote | null;
  focusNonce?: number;
  skills?: CustomSkillRecord[];
  pendingRequest?: {
    question: string;
    quote?: PaperChatQuote;
    nonce: string;
  } | null;
  onPendingRequestHandled?: (nonce: string) => void;
  aiEngineSummary: AiEngineSummary | null;
  bridge: PaperReadHostBridge;
  caps: HostCapabilitiesSummary;
  onClearActiveQuote: () => void;
  onJumpToPage: (page: number, markId?: string) => void;
  onOpenPaper?: (paperId: string, page?: number, markId?: string) => void;
  onOpenVaultNote?: (notePath: string) => void;
  onInsertToNotes: (markdown: string) => Promise<void>;
  onSavedQaNote: (notePath: string) => void;
  onLaunchSkill?: (skillId: ResearchSkillId, papers: PaperRecord[]) => void;
  onOpenAiEngineSettings: () => void;
  onToast: (msg: string) => void;
}

export const PaperChatPanel: React.FC<PaperChatPanelProps> = ({
  paper,
  allPapers,
  allNotes,
  currentPage,
  activeQuote,
  focusNonce,
  skills = [],
  pendingRequest,
  onPendingRequestHandled,
  aiEngineSummary,
  bridge,
  caps,
  onClearActiveQuote,
  onJumpToPage,
  onOpenPaper,
  onOpenVaultNote,
  onInsertToNotes,
  onSavedQaNote,
  onLaunchSkill,
  onOpenAiEngineSettings,
  onToast,
}) => {
  const [messages, setMessages] = useState<PaperChatMessage[]>([]);
  const [loadingThread, setLoadingThread] = useState(true);
  const [input, setInput] = useState('');
  const [showSkillPicker, setShowSkillPicker] = useState(false);
  const [sending, setSending] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const handledNonceRef = useRef<string | null>(null);
  const sessionReqIdRef = useRef(0);

  useEffect(() => {
    if (!focusNonce) return;
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  }, [focusNonce]);

  const engineReady = Boolean(aiEngineSummary?.ready);

  useEffect(() => {
    let cancelled = false;
    setLoadingThread(true);
    setError(null);
    bridge
      .callTool<{ thread: PaperChatThread }>('app_get_paper_chat', {
        paper_id: paper.paperId,
      })
      .then((res) => {
        if (!cancelled) {
          setMessages(res?.thread?.messages || []);
        }
      })
      .catch(() => {
        if (!cancelled) setMessages([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingThread(false);
      });
    return () => {
      cancelled = true;
    };
  }, [paper.paperId, bridge]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, sending]);

  const sendQuestion = useCallback(
    async (rawQ: string, explicitQuote?: PaperChatQuote | null) => {
      const q = rawQ.trim();
      if (!q || sending) return;
      if (!engineReady) {
        onOpenAiEngineSettings();
        return;
      }

      const reqId = ++sessionReqIdRef.current;
      const quoteToSend = explicitQuote !== undefined ? explicitQuote : activeQuote;
      const optimisticUser: PaperChatMessage = {
        id: `pending-${Date.now()}`,
        role: 'user',
        content: q,
        ...(quoteToSend ? { quote: quoteToSend } : {}),
        createdAt: new Date().toISOString(),
      };

      setError(null);
      setInput('');
      setSending(true);
      setMessages((prev) => [...prev, optimisticUser]);

      try {
        const res = await bridge.callTool<{
          thread: PaperChatThread;
          replyMessage: PaperChatMessage;
        }>('app_ask_paper_chat', {
          paper_id: paper.paperId,
          question: q,
          current_page: quoteToSend?.page || currentPage,
          ...(quoteToSend ? { quote: quoteToSend } : {}),
        });
        if (sessionReqIdRef.current !== reqId) return;
        if (res?.thread?.messages) {
          setMessages(res.thread.messages);
        }
      } catch (err) {
        if (sessionReqIdRef.current !== reqId) return;
        setMessages((prev) => prev.filter((m) => m.id !== optimisticUser.id));
        setInput(q);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (sessionReqIdRef.current === reqId) {
          setSending(false);
        }
      }
    },
    [
      sending,
      engineReady,
      activeQuote,
      bridge,
      paper.paperId,
      currentPage,
      onOpenAiEngineSettings,
    ]
  );

  // Auto-fire question sent from PdfReader bottom dock, MarksPanel, or RegionsPanel
  useEffect(() => {
    if (!pendingRequest || pendingRequest.nonce === handledNonceRef.current) return;
    handledNonceRef.current = pendingRequest.nonce;
    onPendingRequestHandled?.(pendingRequest.nonce);
    void sendQuestion(pendingRequest.question, pendingRequest.quote || null);
  }, [pendingRequest, sendQuestion, onPendingRequestHandled]);

  const handleClearChat = async () => {
    try {
      sessionReqIdRef.current++;
      setSending(false);
      await bridge.callTool('app_clear_paper_chat', { paper_id: paper.paperId });
      setMessages([]);
      setError(null);
      onToast('已开启新的随读对话');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveAsQaNote = async () => {
    if (messages.length === 0 || savingNote) return;
    setSavingNote(true);
    try {
      const res = await bridge.callTool<{ note: NoteDocument }>(
        'app_save_chat_as_note',
        { paper_id: paper.paperId }
      );
      if (res?.note?.targetId) {
        onSavedQaNote(res.note.targetId);
        onToast(`已将对话沉淀为笔记：${res.note.targetId}`);
      }
    } catch (err) {
      onToast(`保存笔记失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingNote(false);
    }
  };

  const handleInsertReplyToNotes = async (idx: number) => {
    const reply = messages[idx];
    if (!reply || reply.role !== 'assistant') return;
    const prevUser = idx > 0 && messages[idx - 1].role === 'user' ? messages[idx - 1] : null;
    const lines: string[] = [];
    if (prevUser) {
      lines.push(`### Q: ${prevUser.content.replace(/\s+/g, ' ').slice(0, 100)}`);
      if (prevUser.quote) {
        lines.push(
          `> ${prevUser.quote.text.replace(/\s+/g, ' ').slice(0, 260)} [p.${prevUser.quote.page}](paperread://jump?page=${prevUser.quote.page})`
        );
      }
    }
    lines.push(reply.content);
    await onInsertToNotes(lines.join('\n\n'));
    onToast('已将这条问答存入 NOTES.md');
  };

  const handleMarkdownClick = (e: React.MouseEvent<HTMLDivElement>) => {
    void handleInteractiveMarkdownClick(e, {
      currentPaperId: paper.paperId,
      allPapers,
      allNotes,
      bridge,
      onJumpToPage,
      onOpenPaper,
      onOpenVaultNote,
      onToast,
    });
  };

  const starterPrompts = [
    `用 3 句话概括本文核心问题、方法和最关键结论`,
    `结合上下文解释当前第 ${currentPage} 页的逻辑主线`,
    `这篇论文的方法假设、实验设置有哪些局限或漏洞？`,
    `如果要复现或改进这项工作，最值得关注的切入点是什么？`,
  ];

  return (
    <div className="paper-chat-panel">
      <div className="panel-header" style={{ gap: 6 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
          <Sparkles size={14} style={{ color: 'var(--accent)' }} />
          AI 随读问答
          {engineReady && aiEngineSummary?.activeLabel && (
            <span className="badge" style={{ fontWeight: 400 }}>
              {aiEngineSummary.activeLabel}
            </span>
          )}
        </span>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {(messages.length > 0 || sending) && (
            <>
              {messages.length > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={savingNote || sending}
                  onClick={handleSaveAsQaNote}
                  title="将整段对话沉淀为 notes/qa/ 永久 Markdown 笔记"
                >
                  {savingNote ? (
                    <Loader2 size={12} className="spin" />
                  ) : (
                    <BookMarked size={12} />
                  )}
                  沉淀笔记
                </button>
              )}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={handleClearChat}
                title="清空当前对话重新开始"
              >
                <RotateCcw size={12} /> 新对话
              </button>
            </>
          )}
        </div>
      </div>

      {!engineReady && (
        <div className="paper-chat-notice">
          <Cpu size={14} style={{ color: 'var(--warning)', flexShrink: 0 }} />
          <span style={{ flex: 1 }}>
            连接本机订阅 CLI（Claude / Codex / Gemini / Agy）或 API 后即可在此直接随读问答。
          </span>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onOpenAiEngineSettings}
          >
            配置引擎
          </button>
        </div>
      )}

      <div ref={listRef} className="paper-chat-messages" onClick={handleMarkdownClick}>
        {loadingThread ? (
          <div className="empty-state">
            <Loader2 size={18} className="spin" />
          </div>
        ) : messages.length === 0 ? (
          <div className="paper-chat-empty">
            <div className="paper-chat-empty-title">看到哪里，随时在这里问</div>
            <div className="paper-chat-empty-sub">
              自动携带当前页（p.{currentPage}）、选中句子/图表与全文上下文，回复附带可点击跳页引用。
            </div>
            <div className="paper-chat-starters">
              {starterPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="paper-chat-starter-btn"
                  disabled={sending}
                  onClick={() => void sendQuestion(prompt, null)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg, idx) => (
            <div key={msg.id} className={`paper-chat-msg ${msg.role}`}>
              {msg.quote && (
                <button
                  type="button"
                  className="paper-chat-msg-quote"
                  onClick={() => onJumpToPage(msg.quote!.page)}
                  title="点击跳回原文位置"
                >
                  <Quote size={11} style={{ flexShrink: 0, opacity: 0.7 }} />
                  <span>
                    p.{msg.quote.page}
                    {msg.quote.regionLabel ? ` · ${msg.quote.regionLabel}` : ''}：
                    {msg.quote.text.slice(0, 110)}
                    {msg.quote.text.length > 110 ? '…' : ''}
                  </span>
                </button>
              )}

              {msg.role === 'user' ? (
                <div className="paper-chat-bubble user">{msg.content}</div>
              ) : (
                <div className="paper-chat-bubble assistant">
                  <div
                    className="markdown-body paper-chat-md"
                    dangerouslySetInnerHTML={{
                      __html: renderMarkdownWithLinksAndMath(msg.content, []),
                    }}
                  />
                  <div className="paper-chat-bubble-foot">
                    <span className="paper-chat-provider">
                      {msg.providerUsed || ''}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => void handleInsertReplyToNotes(idx)}
                      title="将这条问答追加到本篇论文的 NOTES.md"
                    >
                      <FilePlus2 size={12} /> 存入笔记
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))
        )}

        {sending && (
          <div className="paper-chat-msg assistant">
            <div className="paper-chat-bubble assistant thinking">
              <Loader2 size={13} className="spin" />
              <span>正在结合 p.{activeQuote?.page || currentPage} 原文思考…</span>
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="paper-chat-error">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => setError(null)}
          >
            <X size={12} />
          </button>
        </div>
      )}

      <div className="paper-chat-composer">
        {activeQuote && (
          <div className="paper-chat-active-quote">
            <Quote size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            <span className="paper-chat-active-quote-text" title={activeQuote.text}>
              引用 p.{activeQuote.page}
              {activeQuote.regionLabel ? ` · ${activeQuote.regionLabel}` : ''}：
              {activeQuote.text.slice(0, 80)}
              {activeQuote.text.length > 80 ? '…' : ''}
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              style={{ width: 20, height: 20 }}
              onClick={onClearActiveQuote}
              title="取消引用"
            >
              <X size={11} />
            </button>
          </div>
        )}

        {(showSkillPicker || input.startsWith('/')) && skills.length > 0 && onLaunchSkill && (
          <div className="composer-skill-popover">
            <div className="composer-skill-popover-head">
              <span>对当前论文运行科研技能</span>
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
              {skills
                .filter((sk) => sk.minPapers <= 1)
                .filter((sk) => {
                  const q = input.startsWith('/') ? input.slice(1).trim().toLowerCase() : '';
                  if (!q) return true;
                  return (
                    sk.titleZh.toLowerCase().includes(q) ||
                    sk.id.toLowerCase().includes(q) ||
                    sk.subtitleZh.toLowerCase().includes(q)
                  );
                })
                .map((sk) => (
                  <button
                    key={sk.id}
                    type="button"
                    className="composer-skill-item"
                    onClick={() => {
                      setShowSkillPicker(false);
                      if (input.startsWith('/')) setInput('');
                      onLaunchSkill(sk.id, [paper]);
                    }}
                  >
                    <Sparkles size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: 12 }}>{sk.titleZh}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {sk.subtitleZh}
                      </div>
                    </div>
                  </button>
                ))}
            </div>
          </div>
        )}

        <form
          className="paper-chat-input-row"
          onSubmit={(e) => {
            e.preventDefault();
            void sendQuestion(input);
          }}
        >
          {skills.length > 0 && onLaunchSkill && (
            <button
              type="button"
              className={`btn btn-sm ${showSkillPicker ? 'btn-primary' : 'btn-ghost'}`}
              style={{ alignSelf: 'flex-end', height: 30, flexShrink: 0 }}
              onClick={() => setShowSkillPicker((v) => !v)}
              title="选择技能对当前论文执行（或输入 / 呼出）"
            >
              <Sparkles size={12} /> 技能
            </button>
          )}
          <textarea
            ref={textareaRef}
            className="textarea paper-chat-textarea"
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void sendQuestion(input);
              } else if (e.key === 'Escape') {
                setShowSkillPicker(false);
              }
            }}
            placeholder={
              activeQuote
                ? `围绕 p.${activeQuote.page} 选中内容提问，或输入 / 选技能…`
                : `围绕第 ${currentPage} 页提问，或输入 / 选技能…`
            }
          />
          <div className="paper-chat-send-col">
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={sending || !input.trim()}
              title="发送提问（使用内置本地 AI 引擎）"
            >
              {sending ? <Loader2 size={13} className="spin" /> : <Send size={13} />}
              发送
            </button>
            {caps.canSendMessage && input.trim() && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                title="改由 Antigravity 新会话回答（不污染当前旧长对话）"
                onClick={async () => {
                  const q = input.trim();
                  const quoteText = activeQuote
                    ? `\n\n引用（\`${paper.paperId}#p${activeQuote.page}\`）：\n> ${activeQuote.text}`
                    : `\n\n论文：《${paper.title}》（\`${paper.paperId}#p${currentPage}\`）`;
                  try {
                    await bridge.sendMessageToChat(`${q}${quoteText}`, { target: 'new' });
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
