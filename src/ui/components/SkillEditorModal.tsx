import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileCode2,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import type {
  AiEngineSummary,
  CustomSkillRecord,
  SkillInterviewAnswer,
  SkillInterviewQuestion,
  SkillValidationResult,
} from '../../shared/types';
import type { PaperReadHostBridge } from '../lib/mcp';

interface SkillEditorModalProps {
  editingSkill?: CustomSkillRecord | null;
  aiEngineSummary: AiEngineSummary | null;
  bridge: PaperReadHostBridge;
  onSkillsChanged: (skills: CustomSkillRecord[], message: string) => void;
  onOpenAiEngineSettings: () => void;
  onClose: () => void;
}

type CreateTab = 'ai_creator' | 'import' | 'template';
type CreatorPhase = 'describe' | 'preparing' | 'interview' | 'generating' | 'review';

const EXAMPLE_GOALS = [
  '从临床试验论文中抽取入排标准、分组样本量、主要终点、效应量与 p 值，输出对照表并标出方法学局限',
  '按论文方法节整理一份可执行的复现核对清单（模型结构、超参、数据预处理、缺失细节与潜在踩坑点）',
  '把单篇论文提炼成适合 5 分钟组会口头汇报的精炼讲稿：研究动机、核心亮点、1–2 张必讲主图与讨论问题',
];

export const SkillEditorModal: React.FC<SkillEditorModalProps> = ({
  editingSkill,
  aiEngineSummary,
  bridge,
  onSkillsChanged,
  onOpenAiEngineSettings,
  onClose,
}) => {
  const isEditMode = Boolean(editingSkill);
  const [createTab, setCreateTab] = useState<CreateTab>('ai_creator');

  // Unified SKILL.md editor + live protocol validation state
  const [rawMarkdown, setRawMarkdown] = useState<string>(
    editingSkill?.rawMarkdown || ''
  );
  const [templateMarkdown, setTemplateMarkdown] = useState<string>('');
  const [validation, setValidation] = useState<SkillValidationResult | null>(null);
  const [validating, setValidating] = useState(false);
  const [showProtocolGuide, setShowProtocolGuide] = useState(false);

  // AI Creator (/grill-me meta-skill) state
  const [creatorPhase, setCreatorPhase] = useState<CreatorPhase>('describe');
  const [goal, setGoal] = useState('');
  const [questions, setQuestions] = useState<SkillInterviewQuestion[]>([]);
  const [selections, setSelections] = useState<Record<string, string[]>>({});
  const [customInputs, setCustomInputs] = useState<Record<string, string>>({});

  // Import file drag state
  const [dragoverFile, setDragoverFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Action busy / error state
  const [adapting, setAdapting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const engineReady = Boolean(aiEngineSummary?.ready);

  // Load protocol template on mount
  useEffect(() => {
    let cancelled = false;
    bridge
      .callTool<{ templateMarkdown?: string }>('app_list_skills', {})
      .then((res) => {
        if (!cancelled && res?.templateMarkdown) {
          setTemplateMarkdown(res.templateMarkdown);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  // Debounced protocol validation whenever rawMarkdown changes
  const showEditorSurface =
    isEditMode ||
    createTab === 'import' ||
    createTab === 'template' ||
    (createTab === 'ai_creator' && creatorPhase === 'review');

  useEffect(() => {
    if (!showEditorSurface) return;
    if (!rawMarkdown.trim()) {
      setValidation(null);
      return;
    }
    let cancelled = false;
    setValidating(true);
    const timer = window.setTimeout(() => {
      bridge
        .callTool<{ validation: SkillValidationResult }>('app_validate_skill', {
          raw_markdown: rawMarkdown,
        })
        .then((res) => {
          if (!cancelled && res?.validation) {
            setValidation(res.validation);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setValidating(false);
        });
    }, 240);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [rawMarkdown, showEditorSurface, bridge]);

  const handleSelectTab = (tab: CreateTab) => {
    setError(null);
    setCreateTab(tab);
    if (tab === 'template' && !rawMarkdown.trim() && templateMarkdown) {
      setRawMarkdown(templateMarkdown);
    }
  };

  const handleReadDroppedFile = async (file: File) => {
    setError(null);
    if (file.size > 512 * 1024) {
      setError('技能文件过大（需小于 512 KB）。');
      return;
    }
    const text = await file.text();
    setRawMarkdown(text);
  };

  const handleStartCreatorInterview = async () => {
    if (!goal.trim()) {
      setError('请先用自然语言描述你想创建的技能目标。');
      return;
    }
    if (!engineReady) {
      onOpenAiEngineSettings();
      return;
    }
    setError(null);
    setCreatorPhase('preparing');
    try {
      const res = await bridge.callTool<{
        questions: SkillInterviewQuestion[];
      }>('app_prepare_skill_creator_interview', {
        goal: goal.trim(),
      });
      const qs = res?.questions || [];
      setQuestions(qs);
      const initSel: Record<string, string[]> = {};
      for (const q of qs) {
        initSel[q.id] = q.options.length > 0 ? [q.options[0]] : [];
      }
      setSelections(initSel);
      setCustomInputs({});
      setCreatorPhase('interview');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setCreatorPhase('describe');
    }
  };

  const handleGenerateSkill = async (withAnswers: boolean) => {
    if (!goal.trim()) {
      setError('请先描述技能需求。');
      return;
    }
    if (!engineReady) {
      onOpenAiEngineSettings();
      return;
    }
    setError(null);
    setCreatorPhase('generating');
    try {
      const answers: SkillInterviewAnswer[] | undefined = withAnswers
        ? questions.map((q) => ({
            questionId: q.id,
            question: q.question,
            selected: selections[q.id] || [],
            customText: customInputs[q.id]?.trim() || undefined,
          }))
        : undefined;

      const res = await bridge.callTool<{
        rawMarkdown: string;
        validation: SkillValidationResult;
      }>('app_generate_custom_skill', {
        goal: goal.trim(),
        answers,
      });
      setRawMarkdown(res.rawMarkdown || '');
      setValidation(res.validation || null);
      setCreatorPhase('review');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setCreatorPhase(withAnswers && questions.length > 0 ? 'interview' : 'describe');
    }
  };

  const handleAdaptWithAi = async () => {
    if (!rawMarkdown.trim()) return;
    if (!engineReady) {
      onOpenAiEngineSettings();
      return;
    }
    setAdapting(true);
    setError(null);
    try {
      const res = await bridge.callTool<{
        rawMarkdown: string;
        validation: SkillValidationResult;
      }>('app_adapt_skill_to_protocol', {
        raw_markdown: rawMarkdown,
      });
      setRawMarkdown(res.rawMarkdown || rawMarkdown);
      setValidation(res.validation || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAdapting(false);
    }
  };

  const handleSave = async () => {
    if (!rawMarkdown.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const res = await bridge.callTool<{
        skill: CustomSkillRecord;
        skills: CustomSkillRecord[];
      }>('app_save_skill', {
        raw_markdown: rawMarkdown,
      });
      onSkillsChanged(
        res.skills,
        `已保存技能「${res.skill.titleZh}」（.paperread/skills/${res.skill.id}/SKILL.md）`
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteOrReset = async () => {
    if (!editingSkill) return;
    setDeleting(true);
    setError(null);
    try {
      const res = await bridge.callTool<{
        action: 'reset' | 'deleted';
        skills: CustomSkillRecord[];
      }>('app_delete_skill', {
        skill_id: editingSkill.id,
      });
      onSkillsChanged(
        res.skills,
        res.action === 'reset'
          ? `已将「${editingSkill.titleZh}」恢复为默认内置版本`
          : `已删除自定义技能「${editingSkill.titleZh}」`
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  const toggleOption = (q: SkillInterviewQuestion, opt: string) => {
    setSelections((prev) => {
      const cur = prev[q.id] || [];
      if (q.multiSelect) {
        const exists = cur.includes(opt);
        return {
          ...prev,
          [q.id]: exists ? cur.filter((x) => x !== opt) : [...cur, opt],
        };
      }
      return { ...prev, [q.id]: [opt] };
    });
  };

  const errorCount =
    validation?.diagnostics.filter((d) => d.severity === 'error').length || 0;
  const warningCount =
    validation?.diagnostics.filter((d) => d.severity === 'warning').length || 0;
  const canSave =
    showEditorSurface &&
    rawMarkdown.trim().length > 0 &&
    Boolean(validation?.valid) &&
    !validating &&
    !saving &&
    !adapting;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card skill-editor-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Sparkles size={15} style={{ color: 'var(--accent)' }} />
            <span>
              {isEditMode
                ? `编辑技能 · ${editingSkill?.titleZh}`
                : '新建 / 导入自定义技能'}
            </span>
            {editingSkill?.source === 'builtin' && (
              <span className="badge">内置默认</span>
            )}
            {editingSkill?.source === 'builtin-overridden' && (
              <span className="badge badge-reading">内置 · 已自定义</span>
            )}
            {editingSkill?.source === 'custom' && (
              <span className="badge badge-done">自定义技能</span>
            )}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>

        {/* Create-mode tab switcher */}
        {!isEditMode && (
          <div className="modal-tabs">
            <div className="segmented">
              <button
                type="button"
                className={createTab === 'ai_creator' ? 'active' : ''}
                onClick={() => handleSelectTab('ai_creator')}
              >
                <Wand2 size={13} /> AI 追问创建
              </button>
              <button
                type="button"
                className={createTab === 'import' ? 'active' : ''}
                onClick={() => handleSelectTab('import')}
              >
                <Upload size={13} /> 导入 SKILL.md
              </button>
              <button
                type="button"
                className={createTab === 'template' ? 'active' : ''}
                onClick={() => handleSelectTab('template')}
              >
                <FileCode2 size={13} /> 模板手写
              </button>
            </div>
          </div>
        )}

        <div className="modal-body" style={{ gap: 12 }}>
          {/* ========= Tab 1: AI Creator (/grill-me Meta-Skill) ========= */}
          {!isEditMode && createTab === 'ai_creator' && creatorPhase === 'describe' && (
            <>
              {!engineReady && (
                <div className="parse-precheck-bar">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Cpu size={14} style={{ color: 'var(--warning)' }} />
                    尚未检测到可用的本地 AI 引擎（CLI / API / Ollama）
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={onOpenAiEngineSettings}
                  >
                    配置 AI 引擎
                  </button>
                </div>
              )}

              <div>
                <label className="field-label">
                  用自然语言描述你想让这个技能做什么
                </label>
                <textarea
                  className="textarea"
                  rows={4}
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  placeholder="例如：帮我针对单篇生物医学论文提取实验设计、样本分组、主要终点指标与统计方法，检查是否存在样本量或对照偏差，生成结构化表格与简评。"
                  autoFocus
                />
              </div>

              <div>
                <div className="field-label">快速参考示例</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {EXAMPLE_GOALS.map((ex) => (
                    <button
                      key={ex}
                      type="button"
                      className="skill-example-chip"
                      onClick={() => setGoal(ex)}
                    >
                      {ex}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {!isEditMode && createTab === 'ai_creator' && creatorPhase === 'preparing' && (
            <div className="empty-state" style={{ padding: '36px 16px' }}>
              <Loader2 size={24} className="spin" style={{ color: 'var(--accent)' }} />
              <div style={{ fontWeight: 600, color: 'var(--text-1)' }}>
                正在为你定制技能设计的 /grill-me 追问题…
              </div>
              <div style={{ color: 'var(--text-3)' }}>
                引擎：{aiEngineSummary?.activeLabel}
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setCreatorPhase('describe')}
              >
                返回修改需求
              </button>
            </div>
          )}

          {!isEditMode && createTab === 'ai_creator' && creatorPhase === 'interview' && (
            <>
              <div className="grill-banner">
                <Sparkles size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                <span>
                  确认以下 {questions.length} 个设计维度后，AI 将按{' '}
                  <code>paperread-skill/v1</code> 协议自动撰写并校验 <code>SKILL.md</code>。
                </span>
              </div>

              {questions.map((q, idx) => {
                const chosen = selections[q.id] || [];
                return (
                  <div key={q.id} className="grill-question-card">
                    <div className="grill-question-title">
                      <span className="grill-q-num">Q{idx + 1}</span>
                      <span>{q.question}</span>
                    </div>
                    <div className="grill-options-list">
                      {q.options.map((opt) => {
                        const active = chosen.includes(opt);
                        return (
                          <button
                            key={opt}
                            type="button"
                            className={`grill-option-btn ${active ? 'active' : ''}`}
                            onClick={() => toggleOption(q, opt)}
                          >
                            <span
                              className={`grill-option-dot ${active ? 'active' : ''}`}
                            >
                              {active ? <Check size={10} /> : null}
                            </span>
                            <span>{opt}</span>
                          </button>
                        );
                      })}
                    </div>
                    {q.allowCustom !== false && (
                      <input
                        className="input"
                        placeholder="补充细节（可选）"
                        value={customInputs[q.id] || ''}
                        onChange={(e) =>
                          setCustomInputs((prev) => ({
                            ...prev,
                            [q.id]: e.target.value,
                          }))
                        }
                      />
                    )}
                  </div>
                );
              })}
            </>
          )}

          {!isEditMode && createTab === 'ai_creator' && creatorPhase === 'generating' && (
            <div className="empty-state" style={{ padding: '36px 16px' }}>
              <Loader2 size={24} className="spin" style={{ color: 'var(--accent)' }} />
              <div style={{ fontWeight: 600, color: 'var(--text-1)' }}>
                AI 正在按 PaperRead 协议撰写 SKILL.md 并进行合规检测…
              </div>
              <div style={{ color: 'var(--text-3)' }}>
                引擎：{aiEngineSummary?.activeLabel}
              </div>
            </div>
          )}

          {/* ========= Unified Editor + Protocol Validator (Edit / Import / Template / AI Review) ========= */}
          {showEditorSurface && (
            <>
              {!isEditMode && createTab === 'ai_creator' && creatorPhase === 'review' && (
                <div className="engine-ready-banner">
                  <CheckCircle2 size={15} style={{ color: 'var(--success)', flexShrink: 0 }} />
                  <span style={{ flex: 1 }}>
                    AI 已生成协议合规草案，你可以在下方微调或直接保存到工作台。
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setCreatorPhase('describe')}
                  >
                    <ArrowLeft size={12} /> 重新生成
                  </button>
                </div>
              )}

              {!isEditMode && createTab === 'import' && (
                <div
                  className={`dropzone skill-import-dropzone ${dragoverFile ? 'dragover' : ''}`}
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragoverFile(true);
                  }}
                  onDragLeave={() => setDragoverFile(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragoverFile(false);
                    const f = e.dataTransfer.files?.[0];
                    if (f) void handleReadDroppedFile(f);
                  }}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".md,.markdown,.txt"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleReadDroppedFile(f);
                      e.target.value = '';
                    }}
                  />
                  <Upload size={16} />
                  <span>点击选择或拖入外部 SKILL.md 文件，或直接在下方粘贴内容</span>
                </div>
              )}

              {/* Protocol Validator Card */}
              <div
                className={`protocol-check-panel ${
                  !validation
                    ? 'neutral'
                    : validation.valid
                      ? warningCount > 0
                        ? 'warn'
                        : 'pass'
                      : 'fail'
                }`}
              >
                <div className="protocol-check-head">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                    {validating ? (
                      <Loader2 size={14} className="spin" />
                    ) : !validation ? (
                      <ShieldCheck size={14} />
                    ) : validation.valid ? (
                      <CheckCircle2 size={14} style={{ color: 'var(--success)' }} />
                    ) : (
                      <AlertCircle size={14} style={{ color: 'var(--danger)' }} />
                    )}
                    <span>
                      {!validation
                        ? 'PaperRead 技能协议 v1 实时校验'
                        : validation.valid
                          ? warningCount > 0
                            ? `协议校验通过（${warningCount} 条优化建议）`
                            : '协议校验通过 · 可直接运行'
                          : `未通过协议校验（${errorCount} 个错误${warningCount > 0 ? `，${warningCount} 条警告` : ''}）`}
                    </span>
                  </span>

                  {rawMarkdown.trim().length > 0 &&
                    (errorCount > 0 || warningCount > 0) && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={adapting}
                        onClick={handleAdaptWithAi}
                        title="调用本地 AI 引擎把当前技能改写为完全符合 PaperRead 协议 v1 的 SKILL.md"
                      >
                        {adapting ? (
                          <Loader2 size={12} className="spin" />
                        ) : (
                          <Sparkles size={12} />
                        )}
                        {adapting ? '正在适配协议…' : 'AI 自动适配协议'}
                      </button>
                    )}
                </div>

                {validation?.parsedSpec && (
                  <div className="protocol-parsed-pills">
                    <span className="badge">ID: {validation.parsedSpec.id}</span>
                    <span className="badge">{validation.parsedSpec.titleZh}</span>
                    <span className="badge">
                      目录: {validation.parsedSpec.outputDir}/
                    </span>
                    <span className="badge">
                      论文数: {validation.parsedSpec.minPapers}
                      {validation.parsedSpec.maxPapers
                        ? `–${validation.parsedSpec.maxPapers}`
                        : '+'}
                    </span>
                    <span className="badge">
                      {validation.parsedSpec.grillEnabled ? '/grill-me 追问' : '直出模式'}
                    </span>
                  </div>
                )}

                {validation && validation.diagnostics.length > 0 && (
                  <div className="protocol-diag-list">
                    {validation.diagnostics.map((d, idx) => (
                      <div
                        key={`${d.code}-${idx}`}
                        className={`protocol-diag-item ${d.severity}`}
                      >
                        {d.severity === 'error' ? (
                          <AlertCircle size={13} style={{ flexShrink: 0, marginTop: 2 }} />
                        ) : (
                          <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 2 }} />
                        )}
                        <span>{d.message}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Collapsible Protocol Specification Reference */}
              <div className="protocol-guide-box">
                <button
                  type="button"
                  className="settings-advanced-toggle"
                  onClick={() => setShowProtocolGuide((v) => !v)}
                >
                  <span>PaperRead 技能协议 v1 编写规范</span>
                  {showProtocolGuide ? (
                    <ChevronDown size={13} />
                  ) : (
                    <ChevronRight size={13} />
                  )}
                </button>
                {showProtocolGuide && (
                  <div className="protocol-guide-content">
                    <div>
                      <strong>必填 Frontmatter：</strong>
                      <code>name</code>（英文小写 slug）、<code>title_zh</code>（中文名）、
                      <code>note_kind</code>（<code>deep-read</code> / <code>critique</code> /{' '}
                      <code>compare</code> / <code>survey</code> / <code>idea</code> /{' '}
                      <code>writing</code> / <code>qa</code> / <code>general</code>）。
                    </div>
                    <div>
                      <strong>可选字段：</strong>
                      <code>subtitle_zh</code>、<code>description</code>、
                      <code>min_papers</code>、<code>max_papers</code>、
                      <code>grill_enabled</code>（true/false）、<code>quick_presets_zh</code>。
                    </div>
                    <div>
                      <strong>运行规则：</strong>
                      插件自动向模型提供论文正文、解析图表与批注，并将输出的 Markdown 自动保存到{' '}
                      <code>notes/&lt;note_kind&gt;/</code>。正文请写明页码引用{' '}
                      <code>[短名, p.N](paperread://jump?paper=&lt;id&gt;&amp;page=N)</code>，避免要求执行外部终端/Python 脚本。
                    </div>
                  </div>
                )}
              </div>

              {/* SKILL.md Code Editor */}
              <div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 4,
                  }}
                >
                  <label className="field-label" style={{ marginBottom: 0 }}>
                    SKILL.md 源码
                  </label>
                  {!isEditMode && templateMarkdown && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setRawMarkdown(templateMarkdown)}
                    >
                      载入协议模板
                    </button>
                  )}
                </div>
                <textarea
                  className="textarea skill-code-editor"
                  rows={14}
                  spellCheck={false}
                  value={rawMarkdown}
                  onChange={(e) => setRawMarkdown(e.target.value)}
                  placeholder="粘贴或编写符合 PaperRead Skill Protocol v1 的 SKILL.md..."
                />
              </div>
            </>
          )}

          {error && (
            <div className="skill-validation-err">
              <AlertCircle size={13} /> {error}
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {editingSkill?.source === 'builtin-overridden' && (
              <button
                type="button"
                className="btn"
                disabled={deleting || saving}
                onClick={handleDeleteOrReset}
              >
                <RotateCcw size={13} /> 恢复内置默认
              </button>
            )}
            {editingSkill?.source === 'custom' && (
              <button
                type="button"
                className="btn"
                style={{ color: 'var(--danger)' }}
                disabled={deleting || saving}
                onClick={handleDeleteOrReset}
              >
                <Trash2 size={13} /> 删除技能
              </button>
            )}
            {!isEditMode &&
              createTab === 'ai_creator' &&
              creatorPhase === 'interview' && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setCreatorPhase('describe')}
                >
                  <ArrowLeft size={13} /> 返回
                </button>
              )}
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              取消
            </button>

            {!isEditMode &&
              createTab === 'ai_creator' &&
              creatorPhase === 'describe' && (
                <>
                  <button
                    type="button"
                    className="btn"
                    disabled={!goal.trim()}
                    onClick={() => handleGenerateSkill(false)}
                  >
                    <Zap size={13} /> 跳过追问直出
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!goal.trim()}
                    onClick={handleStartCreatorInterview}
                  >
                    <Sparkles size={13} /> 开始 AI 追问
                  </button>
                </>
              )}

            {!isEditMode &&
              createTab === 'ai_creator' &&
              creatorPhase === 'interview' && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => handleGenerateSkill(true)}
                >
                  <Sparkles size={13} /> 生成并校验 SKILL.md
                </button>
              )}

            {showEditorSurface && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={!canSave}
                onClick={handleSave}
              >
                {saving ? (
                  <Loader2 size={13} className="spin" />
                ) : (
                  <Check size={13} />
                )}
                {saving ? '保存中…' : '保存到工作台'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
