import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  Copy,
  FolderOpen,
  MessageSquarePlus,
  Paperclip,
  Plus,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import type { PaperRecord, ResearchSkillId } from '../../shared/types';
import {
  NOTE_KIND_META,
  RESEARCH_SKILLS,
  buildSkillPrompt,
  getSkillSpec,
} from '../../shared/skills';
import type { HostCapabilitiesSummary, PaperReadHostBridge } from '../lib/mcp';

interface SkillLauncherModalProps {
  initialSkillId: ResearchSkillId;
  initialPapers: PaperRecord[];
  allPapers: PaperRecord[];
  bridge: PaperReadHostBridge;
  caps: HostCapabilitiesSummary;
  onClose: () => void;
  onToast: (msg: string) => void;
}

type ExecutionTarget = 'current' | 'new' | 'context';

async function copyTextReliable(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for sandboxed iframe
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export const SkillLauncherModal: React.FC<SkillLauncherModalProps> = ({
  initialSkillId,
  initialPapers,
  allPapers,
  bridge,
  caps,
  onClose,
  onToast,
}) => {
  const [skillId, setSkillId] = useState<ResearchSkillId>(initialSkillId);
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    initialPapers.map((p) => p.paperId)
  );
  const [userInput, setUserInput] = useState('');
  const [target, setTarget] = useState<ExecutionTarget>('current');
  const [showPaperPicker, setShowPaperPicker] = useState(false);
  const [paperSearch, setPaperSearch] = useState('');
  const [showPromptPreview, setShowPromptPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const skill = useMemo(() => getSkillSpec(skillId), [skillId]);

  const selectedPapers = useMemo(() => {
    const byId = new Map(allPapers.map((p) => [p.paperId, p]));
    return selectedIds
      .map((id) => byId.get(id))
      .filter((p): p is PaperRecord => Boolean(p));
  }, [selectedIds, allPapers]);

  const availablePapers = useMemo(() => {
    const chosen = new Set(selectedIds);
    const q = paperSearch.trim().toLowerCase();
    return allPapers.filter(
      (p) =>
        !chosen.has(p.paperId) &&
        (!q ||
          p.title.toLowerCase().includes(q) ||
          (p.titleZh && p.titleZh.toLowerCase().includes(q)) ||
          p.arxivId.toLowerCase().includes(q) ||
          p.tags.some((t) => t.toLowerCase().includes(q)))
    );
  }, [allPapers, selectedIds, paperSearch]);

  const validationError = useMemo(() => {
    if (selectedPapers.length < skill.minPapers) {
      return `「${skill.titleZh}」至少需要选择 ${skill.minPapers} 篇论文（当前已选 ${selectedPapers.length} 篇）。`;
    }
    if (skill.maxPapers && selectedPapers.length > skill.maxPapers) {
      return `「${skill.titleZh}」为单篇技能，请保留 1 篇论文（当前已选 ${selectedPapers.length} 篇）。`;
    }
    return null;
  }, [skill, selectedPapers.length]);

  const promptText = useMemo(
    () =>
      buildSkillPrompt({
        skill,
        papers: selectedPapers,
        userInput,
      }),
    [skill, selectedPapers, userInput]
  );

  const handleTogglePaper = (paperId: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(paperId)) return prev.filter((id) => id !== paperId);
      if (skill.maxPapers === 1) return [paperId];
      return [...prev, paperId];
    });
  };

  const handleCopyPrompt = async () => {
    const ok = await copyTextReliable(promptText);
    if (ok) {
      setCopied(true);
      onToast('已复制结构化技能指令，粘贴到任意 Antigravity 对话即可执行');
      setTimeout(() => setCopied(false), 2200);
    } else {
      onToast('复制失败，请展开下方指令预览手动复制');
      setShowPromptPreview(true);
    }
  };

  const handleExecute = async () => {
    if (validationError) return;

    if (!caps.canSendMessage && target !== 'context') {
      await handleCopyPrompt();
      return;
    }

    setBusy(true);
    try {
      if (target === 'context') {
        if (!caps.canUpdateContext) {
          await handleCopyPrompt();
          return;
        }
        if (selectedPapers.length === 0) {
          await bridge.attachContextPill({
            label: `技能 · ${skill.shortLabelZh}`,
            description: skill.titleZh,
            text: promptText,
          });
        } else {
          const items = selectedPapers.map((p) => ({
            label: (p.titleZh || p.title).slice(0, 28),
            description: `${p.paperId}${p.year ? ` (${p.year})` : ''}`,
            text: [
              `[PaperRead Paper]`,
              `paper_id: ${p.paperId}`,
              `title: ${p.title}`,
              p.titleZh ? `title_zh: ${p.titleZh}` : '',
              p.authors.length ? `authors: ${p.authors.join(', ')}` : '',
              p.year ? `year: ${p.year}` : '',
              p.venue ? `venue: ${p.venue}` : '',
              p.abstract ? `abstract: ${p.abstract.slice(0, 600)}` : '',
            ]
              .filter(Boolean)
              .join('\n'),
          }));
          await bridge.attachContextPills(
            items,
            `PaperRead · ${selectedPapers.length} 篇论文`
          );
        }
        onToast(
          selectedPapers.length > 0
            ? `已将 ${selectedPapers.length} 篇论文挂载到对话上下文，可直接输入问题`
            : `已将「${skill.titleZh}」挂载到对话上下文`
        );
        onClose();
        return;
      }

      const res = await bridge.sendMessageToChat(promptText, {
        target: target === 'new' ? 'new' : 'current',
      });
      if (target === 'new') {
        onToast(
          `已在新对话中启动「${skill.titleZh}」${
            res.conversationId ? `（ID: ${res.conversationId.slice(0, 8)}）` : ''
          }`
        );
      } else {
        onToast(`已在当前对话启动「${skill.titleZh}」，Agent 将先读原文再向你追问对齐`);
      }
      onClose();
    } catch (err) {
      onToast(`触发失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const kindMeta = NOTE_KIND_META[skill.noteKind];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card skill-launcher-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Sparkles size={15} style={{ color: 'var(--accent)' }} />
            <span>AI 科研技能启动器</span>
          </span>
          <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ gap: 12 }}>
          {/* Skill Switcher Pills */}
          <div className="skill-pill-bar">
            {RESEARCH_SKILLS.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`skill-pill ${s.id === skillId ? 'active' : ''}`}
                onClick={() => {
                  setSkillId(s.id);
                  if (s.maxPapers === 1 && selectedIds.length > 1) {
                    setSelectedIds((prev) => prev.slice(0, 1));
                  }
                }}
              >
                {s.shortLabelZh}
              </button>
            ))}
          </div>

          {/* Active Skill Summary Card */}
          <div className="skill-summary-box">
            <div className="skill-summary-head">
              <strong style={{ fontSize: 13.5 }}>{skill.titleZh}</strong>
              <div style={{ display: 'inline-flex', gap: 5, flexWrap: 'wrap' }}>
                <span className={`badge ${kindMeta.badgeClass}`}>
                  输出：{skill.outputDir}/
                </span>
                <span className="badge badge-reading">
                  /grill-me · {skill.grillRoundsHintZh}
                </span>
              </div>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-2)', lineHeight: 1.55 }}>
              {skill.descriptionZh}
            </div>
          </div>

          {/* Selected Papers Section */}
          <div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 6,
              }}
            >
              <label className="field-label" style={{ marginBottom: 0 }}>
                选定文献 ({selectedPapers.length}
                {skill.maxPapers === 1
                  ? ' / 限 1 篇'
                  : skill.minPapers > 0
                    ? ` / 至少 ${skill.minPapers} 篇`
                    : ' / 可选'}
                )
              </label>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowPaperPicker((v) => !v)}
              >
                <Plus size={12} /> {showPaperPicker ? '收起列表' : '添加文献'}
              </button>
            </div>

            {selectedPapers.length === 0 ? (
              <div className="skill-empty-papers">
                未选定具体论文（
                {skill.minPapers === 0
                  ? '可直接输入主题/Idea，Agent 也会按需检索你的文库'
                  : '请点击右上角「添加文献」选择论文'}
                ）
              </div>
            ) : (
              <div className="skill-selected-chips">
                {selectedPapers.map((p) => (
                  <span key={p.paperId} className="linked-paper-chip">
                    <span
                      className="linked-paper-chip-btn"
                      style={{ cursor: 'default' }}
                      title={p.title}
                    >
                      <BookOpen size={10} />
                      <span>{p.titleZh || p.title}</span>
                    </span>
                    <button
                      type="button"
                      className="linked-paper-chip-x"
                      title="移除"
                      onClick={() => handleTogglePaper(p.paperId)}
                    >
                      <X size={10} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {showPaperPicker && (
              <div className="inline-link-picker" style={{ marginTop: 6 }}>
                <input
                  className="input"
                  style={{ height: 28, fontSize: 12 }}
                  placeholder="输入标题、中文名、arXiv ID 或标签筛选文库..."
                  value={paperSearch}
                  onChange={(e) => setPaperSearch(e.target.value)}
                  autoFocus
                />
                <div className="inline-link-picker-list">
                  {availablePapers.length === 0 ? (
                    <div style={{ fontSize: 11.5, color: 'var(--text-3)', padding: 6 }}>
                      没有更多匹配的论文
                    </div>
                  ) : (
                    availablePapers.slice(0, 20).map((p) => (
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
                          {p.year ? ` (${p.year})` : ''}
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => handleTogglePaper(p.paperId)}
                        >
                          <Plus size={11} /> 选入
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {validationError && (
              <div className="skill-validation-err">
                <AlertCircle size={13} /> {validationError}
              </div>
            )}
          </div>

          {/* Optional Focus / Question Input + Quick Presets */}
          <div>
            <label className="field-label">{skill.inputLabelZh}</label>
            <textarea
              className="textarea"
              rows={3}
              placeholder={skill.inputPlaceholderZh}
              value={userInput}
              onChange={(e) => setUserInput(e.target.value)}
            />
            {skill.quickPresetsZh.length > 0 && (
              <div className="skill-preset-row">
                {skill.quickPresetsZh.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="badge skill-preset-chip"
                    onClick={() =>
                      setUserInput((prev) =>
                        prev.trim() ? `${prev.trim()}\n${preset}` : preset
                      )
                    }
                  >
                    + {preset}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Execution Target / Global View Guidance */}
          {caps.canSendMessage ? (
            <div>
              <label className="field-label">执行通道</label>
              <div className="segmented" style={{ width: '100%' }}>
                <button
                  type="button"
                  style={{ flex: 1, justifyContent: 'center' }}
                  className={target === 'current' ? 'active' : ''}
                  onClick={() => setTarget('current')}
                >
                  <Send size={11} /> 发往当前对话
                </button>
                <button
                  type="button"
                  style={{ flex: 1, justifyContent: 'center' }}
                  className={target === 'new' ? 'active' : ''}
                  onClick={() => setTarget('new')}
                >
                  <MessageSquarePlus size={11} /> 新开后台对话
                </button>
                {caps.canUpdateContext && (
                  <button
                    type="button"
                    style={{ flex: 1, justifyContent: 'center' }}
                    className={target === 'context' ? 'active' : ''}
                    onClick={() => setTarget('context')}
                  >
                    <Paperclip size={11} /> 仅挂载上下文
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="skill-global-notice">
              <FolderOpen size={14} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>
                当前全屏文库视图未绑定对话窗口（Antigravity 宿主限制）。点击下方按钮可<strong>一键复制完整技能指令</strong>粘贴到对话中执行；或在任意对话右侧边栏「+」打开 PaperRead 即可直接一键触发。
              </span>
            </div>
          )}

          {/* Collapsible Prompt Preview */}
          <div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ padding: '2px 6px', fontSize: 11.5, color: 'var(--text-3)' }}
              onClick={() => setShowPromptPreview((v) => !v)}
            >
              {showPromptPreview ? '▾ 隐藏即将发送的指令预览' : '▸ 预览即将发送的技能指令'}
            </button>
            {showPromptPreview && (
              <pre className="skill-prompt-preview">{promptText}</pre>
            )}
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={handleCopyPrompt}>
            {copied ? <Check size={13} /> : <Copy size={13} />}
            {copied ? '已复制指令' : '复制指令'}
          </button>
          <div style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || Boolean(validationError)}
            onClick={handleExecute}
          >
            {!caps.canSendMessage ? (
              <>
                <Copy size={13} /> 复制技能指令
              </>
            ) : target === 'context' ? (
              <>
                <Paperclip size={13} /> 挂载到对话框
              </>
            ) : target === 'new' ? (
              <>
                <MessageSquarePlus size={13} /> 新开对话执行
              </>
            ) : (
              <>
                <Send size={13} /> 发送并开始追问
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
