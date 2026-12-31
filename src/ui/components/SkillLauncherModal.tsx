import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  ExternalLink,
  Loader2,
  MessageSquarePlus,
  Minimize2,
  Paperclip,
  Plus,
  Send,
  Settings,
  Sparkles,
  Square,
  X,
  Zap,
} from 'lucide-react';
import type {
  AiEngineSummary,
  CustomSkillRecord,
  PaperRecord,
  ParseJobStatus,
  ResearchSkillId,
  SkillInterviewAnswer,
  SkillInterviewQuestion,
  SkillJobStatus,
} from '../../shared/types';
import {
  RESEARCH_SKILLS,
  buildSkillPrompt,
  getSkillSpec,
} from '../../shared/skills';
import type { HostCapabilitiesSummary, PaperReadHostBridge } from '../lib/mcp';

interface SkillLauncherModalProps {
  initialSkillId: ResearchSkillId;
  initialPapers: PaperRecord[];
  allPapers: PaperRecord[];
  skills?: CustomSkillRecord[];
  aiEngineSummary: AiEngineSummary | null;
  hasParserToken: boolean;
  activeSkillJobs: SkillJobStatus[];
  bridge: PaperReadHostBridge;
  caps: HostCapabilitiesSummary;
  onJobStarted: (job: SkillJobStatus) => void;
  onCancelJob: (jobId: string) => Promise<void>;
  onOpenGeneratedNote: (paperId: string | undefined, notePath: string) => void;
  onOpenAiEngineSettings: () => void;
  onOpenParserSettings: () => void;
  onPapersRefreshed: () => Promise<void>;
  onClose: () => void;
  onToast: (msg: string) => void;
}

type EngineMode = 'antigravity' | 'builtin';
type AntigravityTarget = 'current' | 'new' | 'context';
type BuiltinPhase = 'configure' | 'preparing_interview' | 'interview' | 'running';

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
  skills,
  aiEngineSummary,
  hasParserToken,
  activeSkillJobs,
  bridge,
  caps,
  onJobStarted,
  onCancelJob,
  onOpenGeneratedNote,
  onOpenAiEngineSettings,
  onOpenParserSettings,
  onPapersRefreshed,
  onClose,
  onToast,
}) => {
  const [skillId, setSkillId] = useState<ResearchSkillId>(initialSkillId);
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    initialPapers.map((p) => p.paperId)
  );
  const [userInput, setUserInput] = useState('');

  // Adaptive default: side-pane -> Antigravity Agent; full-page -> Built-in CLI/API Engine
  const [engineMode, setEngineMode] = useState<EngineMode>(() =>
    caps.canSendMessage ? 'antigravity' : 'builtin'
  );
  const [agTarget, setAgTarget] = useState<AntigravityTarget>('current');

  // Built-in engine multi-step state
  const [phase, setPhase] = useState<BuiltinPhase>('configure');
  const [interviewQuestions, setInterviewQuestions] = useState<SkillInterviewQuestion[]>([]);
  const [interviewSelections, setInterviewSelections] = useState<Record<string, string[]>>({});
  const [interviewCustoms, setInterviewCustoms] = useState<Record<string, string>>({});
  const [interviewError, setInterviewError] = useState<string | null>(null);
  const [runningJobId, setRunningJobId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const interviewReqIdRef = useRef(0);

  const [showPaperPicker, setShowPaperPicker] = useState(false);
  const [paperSearch, setPaperSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [parsingUnparsed, setParsingUnparsed] = useState(false);
  const [parseProgressText, setParseProgressText] = useState<string | null>(null);
  const [dismissedParsePrompt, setDismissedParsePrompt] = useState(false);

  const availableSkills = useMemo(
    () => (skills && skills.length > 0 ? skills : RESEARCH_SKILLS),
    [skills]
  );

  const skill = useMemo(
    () => getSkillSpec(skillId, availableSkills),
    [skillId, availableSkills]
  );

  const runningJob = useMemo(
    () =>
      runningJobId
        ? activeSkillJobs.find((j) => j.jobId === runningJobId) || null
        : null,
    [activeSkillJobs, runningJobId]
  );

  // Tick elapsed timer smoothly while waiting in modal
  useEffect(() => {
    if (phase !== 'running' || !runningJob) return;
    if (
      runningJob.status === 'done' ||
      runningJob.status === 'failed' ||
      runningJob.status === 'cancelled'
    ) {
      return;
    }
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [phase, runningJob]);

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
      onToast('已复制技能指令');
      setTimeout(() => setCopied(false), 2000);
    } else {
      onToast('当前视图拦截剪贴板，请直接点击「配置订阅 CLI / API」在插件内运行');
    }
  };

  const unparsedPapers = useMemo(() => {
    const needsVisuals =
      skillId === 'paper-deep-read' ||
      skillId === 'paper-critique' ||
      skillId === 'paper-compare' ||
      skillId === 'paper-qa';
    if (!needsVisuals) return [];
    return selectedPapers.filter((p) => p.hasPdf && !p.hasLayout);
  }, [skillId, selectedPapers]);

  const handleBatchParseUnparsed = async () => {
    if (unparsedPapers.length === 0) return;
    if (!hasParserToken) {
      onOpenParserSettings();
      return;
    }
    setParsingUnparsed(true);
    try {
      for (let i = 0; i < unparsedPapers.length; i++) {
        const targetPaper = unparsedPapers[i];
        setParseProgressText(
          `正在解析 (${i + 1}/${unparsedPapers.length})：${(
            targetPaper.titleZh || targetPaper.title
          ).slice(0, 26)}…`
        );
        const startRes = await bridge.callTool<{ jobStatus: ParseJobStatus }>(
          'app_start_parse_paper',
          { paper_id: targetPaper.paperId, force: false }
        );
        let st = startRes.jobStatus;
        while (
          st.status === 'submitting' ||
          st.status === 'pending' ||
          st.status === 'running' ||
          st.status === 'saving'
        ) {
          await new Promise((r) => setTimeout(r, 2500));
          const polled = await bridge.callTool<{ jobStatus: ParseJobStatus }>(
            'app_poll_parse_paper',
            { paper_id: targetPaper.paperId }
          );
          st = polled.jobStatus;
          if (st.message) setParseProgressText(st.message);
        }
        if (st.status === 'failed') {
          onToast(`解析失败：${st.error || '请检查百度 Token'}`);
          break;
        }
      }
      await onPapersRefreshed();
      setParseProgressText(null);
      onToast('版面解析完成，现在可直接生成带高清图表的笔记');
    } catch (err) {
      onToast(`解析失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setParsingUnparsed(false);
    }
  };

  const handleRunAntigravity = async () => {
    if (validationError) return;
    setBusy(true);
    try {
      if (agTarget === 'context') {
        if (!caps.canUpdateContext) {
          await handleCopyPrompt();
          return;
        }
        const directivePill = {
          label: `技能 · ${skill.shortLabelZh}`,
          description: userInput.trim()
            ? `${skill.titleZh} · ${userInput.trim().replace(/\s+/g, ' ').slice(0, 36)}`
            : skill.titleZh,
          text: promptText,
        };
        if (selectedPapers.length === 0) {
          await bridge.attachContextPill(directivePill);
        } else {
          const paperItems = selectedPapers.map((p) => ({
            label: (p.titleZh || p.title).slice(0, 28),
            description: `${p.paperId}${p.year ? ` (${p.year})` : ''}`,
            text: [
              `[PaperRead Paper]`,
              `paper_id: ${p.paperId}`,
              `title: ${p.title}`,
              p.titleZh && p.titleZh !== p.title ? `title_zh: ${p.titleZh}` : '',
              p.year ? `year: ${p.year}` : '',
              p.venue ? `venue: ${p.venue}` : '',
              p.tags.length ? `tags: ${p.tags.slice(0, 5).join(', ')}` : '',
            ]
              .filter(Boolean)
              .join('\n'),
          }));
          await bridge.attachContextPills(
            [directivePill, ...paperItems],
            `PaperRead · ${skill.shortLabelZh} (${selectedPapers.length} 篇)`
          );
        }
        onToast(
          selectedPapers.length > 0
            ? `已挂载「${skill.titleZh}」指令与 ${selectedPapers.length} 篇论文到对话上下文`
            : `已将「${skill.titleZh}」挂载到对话上下文`
        );
        onClose();
        return;
      }

      const res = await bridge.sendMessageToChat(promptText, {
        target: agTarget === 'new' ? 'new' : 'current',
      });
      if (agTarget === 'new') {
        onToast(
          `已在新对话中启动「${skill.titleZh}」${
            res.conversationId ? `（ID: ${res.conversationId.slice(0, 8)}）` : ''
          }`
        );
      } else {
        onToast(
          skill.grillEnabled === false
            ? `已在当前对话启动「${skill.titleZh}」（直出模式）`
            : `已在当前对话启动「${skill.titleZh}」，Agent 将先读原文再向你追问对齐`
        );
      }
      onClose();
    } catch (err) {
      onToast(`触发失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleStartDynamicInterview = async () => {
    if (validationError) return;
    if (!aiEngineSummary?.ready) {
      onOpenAiEngineSettings();
      return;
    }
    const reqId = ++interviewReqIdRef.current;
    setInterviewError(null);
    setPhase('preparing_interview');
    try {
      const res = await bridge.callTool<{
        questions: SkillInterviewQuestion[];
        providerLabel: string;
      }>('app_prepare_skill_interview', {
        skill_id: skillId,
        paper_ids: selectedIds,
        user_input: userInput.trim() || undefined,
      });
      if (interviewReqIdRef.current !== reqId) return;
      const qs = res.questions || [];
      setInterviewQuestions(qs);
      const defaults: Record<string, string[]> = {};
      for (const q of qs) {
        defaults[q.id] = q.options.length > 0 ? [q.options[0]] : [];
      }
      setInterviewSelections(defaults);
      setInterviewCustoms({});
      setPhase('interview');
    } catch (err) {
      if (interviewReqIdRef.current !== reqId) return;
      setInterviewError(err instanceof Error ? err.message : String(err));
      setPhase('configure');
    }
  };

  const handleLaunchBuiltinJob = async (withInterviewAnswers: boolean) => {
    if (validationError) return;
    if (!aiEngineSummary?.ready) {
      onOpenAiEngineSettings();
      return;
    }
    // Cancel/ignore any still-in-flight interview preparation request so it never snaps UI back to 'interview'
    interviewReqIdRef.current++;
    setInterviewError(null);
    setBusy(true);
    try {
      const answers: SkillInterviewAnswer[] | undefined = withInterviewAnswers
        ? interviewQuestions.map((q) => ({
            questionId: q.id,
            question: q.question,
            selected: interviewSelections[q.id] || [],
            customText: interviewCustoms[q.id]?.trim() || undefined,
          }))
        : undefined;

      const res = await bridge.callTool<{ job: SkillJobStatus }>('app_start_skill_job', {
        skill_id: skillId,
        paper_ids: selectedIds,
        user_input: userInput.trim() || undefined,
        answers,
      });
      if (res?.job) {
        onJobStarted(res.job);
        setRunningJobId(res.job.jobId);
        setNowMs(Date.now());
        setPhase('running');
      }
    } catch (err) {
      setInterviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleInterviewOption = (q: SkillInterviewQuestion, opt: string) => {
    setInterviewSelections((prev) => {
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

  const engineReady = Boolean(aiEngineSummary?.ready);
  const elapsedSec = runningJob
    ? Math.max(
        0,
        Math.round(
          ((runningJob.completedAt ? Date.parse(runningJob.completedAt) : nowMs) -
            Date.parse(runningJob.startedAt)) /
            1000
        )
      )
    : 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card skill-launcher-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Sparkles size={15} style={{ color: 'var(--accent)' }} />
            <span>
              {phase === 'interview'
                ? `/grill-me 追问确认 · ${skill.titleZh}`
                : phase === 'running'
                  ? `AI 正在生成笔记 · ${skill.titleZh}`
                  : 'AI 科研技能启动器'}
            </span>
          </span>
          <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        {/* PHASE: Preparing dynamic /grill-me interview */}
        {phase === 'preparing_interview' ? (
          <div className="modal-body" style={{ padding: '28px 20px', alignItems: 'center', textAlign: 'center', gap: 12 }}>
            <Loader2 size={26} className="spin" style={{ color: 'var(--accent)' }} />
            <div style={{ fontSize: 14, fontWeight: 600 }}>
              正在读取论文原文并为你定制 /grill-me 追问题…
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-2)', maxWidth: 420, lineHeight: 1.55 }}>
              使用引擎：<strong>{aiEngineSummary?.activeLabel}</strong>。AI 会先快速浏览选中论文的摘要、导言与表图结构，再生成 2–3 道贴合本文的针对性选项。
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  interviewReqIdRef.current++;
                  setPhase('configure');
                }}
              >
                返回
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => handleLaunchBuiltinJob(false)}
              >
                <Zap size={12} /> 跳过追问，直接生成笔记
              </button>
            </div>
          </div>
        ) : phase === 'interview' ? (
          /* PHASE: Interactive /grill-me Cards inside PaperRead */
          <>
            <div className="modal-body" style={{ gap: 12 }}>
              <div className="grill-banner">
                <Sparkles size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                <span>
                  AI 已预读选定论文，请快速确认以下 <strong>{interviewQuestions.length}</strong> 个关键维度（默认已勾选推荐项），确认后立即在后台生成 Markdown 笔记并存入 <code>{skill.outputDir}/</code>。
                </span>
              </div>

              {interviewQuestions.map((q, idx) => {
                const chosen = interviewSelections[q.id] || [];
                return (
                  <div key={q.id} className="grill-question-card">
                    <div className="grill-question-title">
                      <span className="grill-q-num">Q{idx + 1}</span>
                      <span>{q.question}</span>
                      {q.multiSelect && <span className="badge">可多选</span>}
                    </div>
                    <div className="grill-options-list">
                      {q.options.map((opt) => {
                        const active = chosen.includes(opt);
                        return (
                          <button
                            key={opt}
                            type="button"
                            className={`grill-option-btn ${active ? 'active' : ''}`}
                            onClick={() => toggleInterviewOption(q, opt)}
                          >
                            <span className={`grill-option-dot ${active ? 'active' : ''}`}>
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
                        style={{ height: 28, fontSize: 12, marginTop: 6 }}
                        placeholder="补充要求（可选，如指定关注某个章节或公式）"
                        value={interviewCustoms[q.id] || ''}
                        onChange={(e) =>
                          setInterviewCustoms((prev) => ({
                            ...prev,
                            [q.id]: e.target.value,
                          }))
                        }
                      />
                    )}
                  </div>
                );
              })}

              {interviewError && (
                <div className="skill-validation-err">
                  <AlertCircle size={13} /> {interviewError}
                </div>
              )}
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setPhase('configure')}
              >
                <ArrowLeft size={13} /> 返回配置
              </button>
              <div style={{ flex: 1 }} />
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => handleLaunchBuiltinJob(true)}
              >
                {busy ? (
                  <Loader2 size={13} className="spin" />
                ) : (
                  <Sparkles size={13} />
                )}
                确认并生成 Markdown 笔记
              </button>
            </div>
          </>
        ) : phase === 'running' && runningJob ? (
          /* PHASE: Live Async Generation Progress */
          <>
            <div className="modal-body" style={{ padding: '20px 18px', gap: 14 }}>
              <div className="skill-job-stage-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    {runningJob.status === 'done' ? (
                      <CheckCircle2 size={18} style={{ color: 'var(--success)' }} />
                    ) : runningJob.status === 'failed' || runningJob.status === 'cancelled' ? (
                      <AlertCircle size={18} style={{ color: 'var(--danger)' }} />
                    ) : (
                      <Loader2 size={18} className="spin" style={{ color: 'var(--accent)' }} />
                    )}
                    <strong style={{ fontSize: 14 }}>
                      {runningJob.status === 'done'
                        ? '笔记生成完成！'
                        : runningJob.status === 'failed'
                          ? '生成失败'
                          : runningJob.status === 'cancelled'
                            ? '任务已取消'
                            : runningJob.stageMessage}
                    </strong>
                  </div>
                  <span className="badge">已耗时 {elapsedSec}s</span>
                </div>

                {/* Progress Steps */}
                <div className="skill-stage-steps">
                  {[
                    { key: 'preparing', label: '1. 读取原文与表图' },
                    { key: 'generating', label: '2. AI 深度撰写' },
                    { key: 'saving', label: '3. 写入并关联笔记' },
                  ].map((st, idx) => {
                    const order = ['preparing', 'generating', 'saving', 'done'];
                    const curIdx = order.indexOf(runningJob.status);
                    const isDone = curIdx > idx || runningJob.status === 'done';
                    const isCurrent = curIdx === idx;
                    return (
                      <div
                        key={st.key}
                        className={`skill-stage-step ${
                          isDone ? 'done' : isCurrent ? 'active' : ''
                        }`}
                      >
                        {isDone ? <Check size={11} /> : null}
                        <span>{st.label}</span>
                      </div>
                    );
                  })}
                </div>

                <div style={{ fontSize: 12, color: 'var(--text-2)', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                  <span>
                    执行引擎：{runningJob.providerUsed || aiEngineSummary?.activeLabel || '本地引擎'}
                  </span>
                  <span>输出目录：{skill.outputDir}/</span>
                </div>

                {runningJob.status === 'done' && runningJob.createdNotePath && (
                  <div className="skill-job-done-box">
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>
                        {runningJob.createdNoteTitle || runningJob.createdNotePath}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                        {runningJob.createdNotePath}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        onOpenGeneratedNote(
                          runningJob.paperIds[0],
                          runningJob.createdNotePath!
                        );
                        onClose();
                      }}
                    >
                      <ExternalLink size={12} /> 立即查看笔记
                    </button>
                  </div>
                )}

                {runningJob.error && (
                  <div className="skill-validation-err" style={{ alignItems: 'flex-start' }}>
                    <AlertCircle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
                    <span>{runningJob.error}</span>
                  </div>
                )}
              </div>

              {runningJob.status !== 'done' &&
                runningJob.status !== 'failed' &&
                runningJob.status !== 'cancelled' && (
                  <div style={{ fontSize: 12, color: 'var(--text-3)', lineHeight: 1.55 }}>
                    提示：点击下方「后台运行」可关闭弹窗继续浏览论文或阅读 PDF，右下角会保留实时进度胶囊，生成完毕后自动提醒并打开新笔记。
                  </div>
                )}
            </div>

            <div className="modal-footer">
              {runningJob.status === 'preparing' ||
              runningJob.status === 'generating' ||
              runningJob.status === 'saving' ? (
                <>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ color: 'var(--danger)' }}
                    onClick={() => onCancelJob(runningJob.jobId)}
                  >
                    <Square size={11} /> 取消任务
                  </button>
                  <div style={{ flex: 1 }} />
                  <button type="button" className="btn btn-primary" onClick={onClose}>
                    <Minimize2 size={12} /> 放到后台继续看论文
                  </button>
                </>
              ) : runningJob.status === 'failed' || runningJob.status === 'cancelled' ? (
                <>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={onOpenAiEngineSettings}
                  >
                    <Settings size={12} /> 检查 AI 引擎设置
                  </button>
                  <div style={{ flex: 1 }} />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setRunningJobId(null);
                      setPhase('configure');
                    }}
                  >
                    返回重试
                  </button>
                </>
              ) : (
                <>
                  <div style={{ flex: 1 }} />
                  <button type="button" className="btn" onClick={onClose}>
                    关闭
                  </button>
                </>
              )}
            </div>
          </>
        ) : (
          /* PHASE: Configure Skill, Papers & Execution Engine */
          <>
            <div className="modal-body" style={{ gap: 11 }}>
              {/* Skill Switcher Pills */}
              <div className="skill-pill-bar">
                {availableSkills.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`skill-pill ${s.id === skillId ? 'active' : ''}`}
                    onClick={() => {
                      setSkillId(s.id);
                      setDismissedParsePrompt(false);
                      if (s.maxPapers === 1 && selectedIds.length > 1) {
                        setSelectedIds((prev) => prev.slice(0, 1));
                      }
                    }}
                  >
                    {s.shortLabelZh}
                  </button>
                ))}
              </div>

              {/* Pre-run Layout Parse Notice when selected papers lack layout.json */}
              {unparsedPapers.length > 0 && !dismissedParsePrompt && (
                <div className="parse-precheck-bar">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flex: 1 }}>
                    {parsingUnparsed ? (
                      <Loader2 size={13} className="spin" style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    ) : (
                      <AlertCircle size={13} style={{ color: 'var(--warning)', flexShrink: 0 }} />
                    )}
                    <span style={{ fontSize: 12, color: 'var(--text-1)' }}>
                      {parsingUnparsed
                        ? parseProgressText || '正在解析版面…'
                        : `${unparsedPapers.length} 篇论文尚未版面解析，建议先解析以便内嵌高清图表`}
                    </span>
                  </div>
                  {!parsingUnparsed && (
                    <div style={{ display: 'inline-flex', gap: 4, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={handleBatchParseUnparsed}
                      >
                        {hasParserToken ? '一键解析' : '去配解析'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setDismissedParsePrompt(true)}
                      >
                        跳过
                      </button>
                    </div>
                  )}
                </div>
              )}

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
                      ? '可直接输入主题/Idea，后台引擎会结合你的文库概览生成'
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

              {/* Execution Engine Mode Switcher */}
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
                    运行方式
                  </label>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ height: 22, fontSize: 11 }}
                    onClick={onOpenAiEngineSettings}
                  >
                    <Settings size={11} /> 配置订阅 CLI / API
                  </button>
                </div>

                {caps.canSendMessage && (
                  <div className="segmented" style={{ width: '100%', marginBottom: 8 }}>
                    <button
                      type="button"
                      style={{ flex: 1, justifyContent: 'center' }}
                      className={engineMode === 'antigravity' ? 'active' : ''}
                      onClick={() => setEngineMode('antigravity')}
                    >
                      <Send size={11} /> Antigravity 对话 Agent
                    </button>
                    <button
                      type="button"
                      style={{ flex: 1, justifyContent: 'center' }}
                      className={engineMode === 'builtin' ? 'active' : ''}
                      onClick={() => setEngineMode('builtin')}
                    >
                      <Cpu size={11} /> 插件内直跑（订阅 CLI / API）
                    </button>
                  </div>
                )}

                {engineMode === 'antigravity' && caps.canSendMessage ? (
                  <div className="segmented" style={{ width: '100%' }}>
                    <button
                      type="button"
                      style={{ flex: 1, justifyContent: 'center' }}
                      className={agTarget === 'current' ? 'active' : ''}
                      onClick={() => setAgTarget('current')}
                    >
                      <Send size={11} /> 发往当前对话
                    </button>
                    <button
                      type="button"
                      style={{ flex: 1, justifyContent: 'center' }}
                      className={agTarget === 'new' ? 'active' : ''}
                      onClick={() => setAgTarget('new')}
                    >
                      <MessageSquarePlus size={11} /> 新开后台对话
                    </button>
                    {caps.canUpdateContext && (
                      <button
                        type="button"
                        style={{ flex: 1, justifyContent: 'center' }}
                        className={agTarget === 'context' ? 'active' : ''}
                        onClick={() => setAgTarget('context')}
                      >
                        <Paperclip size={11} /> 仅挂载上下文
                      </button>
                    )}
                  </div>
                ) : engineReady ? (
                  <div className="engine-ready-banner">
                    <Cpu size={13} style={{ color: 'var(--success)', flexShrink: 0 }} />
                    <span>引擎就绪 · <strong>{aiEngineSummary?.activeLabel}</strong></span>
                  </div>
                ) : (
                  <div className="skill-global-notice" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <Cpu size={13} /> 尚未配置本地订阅 CLI 或 API
                    </span>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={onOpenAiEngineSettings}
                    >
                      <Settings size={11} /> 去安装 / 配置
                    </button>
                  </div>
                )}
              </div>

              {interviewError && (
                <div className="skill-validation-err">
                  <AlertCircle size={13} /> {interviewError}
                </div>
              )}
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

              {engineMode === 'antigravity' && caps.canSendMessage ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || Boolean(validationError)}
                  onClick={handleRunAntigravity}
                >
                  {agTarget === 'context' ? (
                    <>
                      <Paperclip size={13} /> 挂载到对话框
                    </>
                  ) : agTarget === 'new' ? (
                    <>
                      <MessageSquarePlus size={13} /> 新开对话执行
                    </>
                  ) : skill.grillEnabled === false ? (
                    <>
                      <Zap size={13} /> 发送并直接执行
                    </>
                  ) : (
                    <>
                      <Send size={13} /> 发送并开始追问
                    </>
                  )}
                </button>
              ) : skill.grillEnabled === false ? (
                <>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || Boolean(validationError) || !engineReady}
                    onClick={handleStartDynamicInterview}
                    title="可选：先由 AI 生成 2–3 道追问题对齐细节后再生成笔记"
                  >
                    <Sparkles size={12} /> 先 AI 追问
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy || Boolean(validationError) || !engineReady}
                    onClick={() => handleLaunchBuiltinJob(false)}
                  >
                    <Zap size={13} /> 直接生成笔记
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || Boolean(validationError) || !engineReady}
                    onClick={() => handleLaunchBuiltinJob(false)}
                    title="跳过追问，直接按推荐默认在后台生成 Markdown 笔记"
                  >
                    <Zap size={12} /> 跳过追问直出
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy || Boolean(validationError) || !engineReady}
                    onClick={handleStartDynamicInterview}
                  >
                    <Sparkles size={13} /> 开始 AI 追问
                  </button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
