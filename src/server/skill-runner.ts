import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  CustomSkillRecord,
  PluginSettings,
  ResearchSkillId,
  SkillInterviewAnswer,
  SkillInterviewQuestion,
  SkillJobStatus,
} from '../shared/types.js';
import { getSkillSpec } from '../shared/skills.js';
import { runAiCompletion } from './ai-engine.js';
import type { VaultEngine } from './vault.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function loadBundledSkillInstructions(skillName: string): string {
  const candidates = [
    path.resolve(__dirname, '..', '..', 'skills', skillName, 'SKILL.md'),
    path.resolve(__dirname, '..', '..', 'plugin', 'skills', skillName, 'SKILL.md'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const raw = fs.readFileSync(p, 'utf8');
      return raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
    }
  }
  return '';
}

function formatPaperHeader(vault: VaultEngine, paperId: string): string {
  const p = vault.getPaper(paperId);
  if (!p) return `- ${paperId}`;
  return [
    `Paper ID: ${p.paperId}`,
    `Title: ${p.title}`,
    p.titleZh ? `Title (ZH): ${p.titleZh}` : '',
    p.authors.length ? `Authors: ${p.authors.join(', ')}` : '',
    p.year ? `Year: ${p.year}` : '',
    p.venue ? `Venue: ${p.venue}` : '',
    p.arxivId ? `arXiv: ${p.arxivId}` : '',
    p.doi ? `DOI: ${p.doi}` : '',
    p.tags.length ? `Tags: ${p.tags.join(', ')}` : '',
    p.hasPdf ? `Pages: ${p.pageCount}` : 'PDF: Missing',
    p.abstract ? `Abstract:\n${p.abstract}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildPaperContextBundle(
  vault: VaultEngine,
  paperIds: string[],
  mode: 'preview' | 'full'
): string {
  if (paperIds.length === 0) {
    const topPapers = vault.listPapers().slice(0, 20);
    if (topPapers.length === 0) return 'Vault currently has no imported papers.';
    return [
      'Local PaperRead Vault Overview (top 20 papers):',
      ...topPapers.map(
        (p) =>
          `- ${p.paperId} | ${p.title}${p.year ? ` (${p.year})` : ''}${p.venue ? ` | ${p.venue}` : ''}`
      ),
    ].join('\n');
  }

  const totalBudget = mode === 'preview' ? 14_000 : 88_000;
  const perPaperBudget = Math.max(4_000, Math.floor(totalBudget / paperIds.length));

  const sections: string[] = [];

  for (const paperId of paperIds) {
    const p = vault.getPaper(paperId);
    if (!p) continue;
    const parts: string[] = [`===== PAPER: ${p.paperId} =====`, formatPaperHeader(vault, paperId)];
    let used = parts.join('\n').length;

    // Include parsed figures/tables/headings summary from layout.json if present
    const layout = vault.getPaperLayout(paperId);
    if (layout && layout.regions.length > 0) {
      const interesting = layout.regions.filter(
        (r) => r.kind === 'heading' || r.kind === 'figure' || r.kind === 'table' || r.kind === 'formula'
      );
      if (interesting.length > 0) {
        const regLines = interesting
          .slice(0, mode === 'preview' ? 25 : 60)
          .map((r) => {
            const isVisual = r.kind === 'figure' || r.kind === 'table';
            const embedHint = isVisual
              ? ` | embed: ![${r.label || r.id}](paperread://region?paper=${encodeURIComponent(paperId)}&id=${encodeURIComponent(r.id)})`
              : '';
            const cap = r.caption
              ? ` — ${r.caption.replace(/\s+/g, ' ').slice(0, 220)}`
              : r.content
                ? ` — ${r.content.replace(/\s+/g, ' ').slice(0, 180)}`
                : '';
            return `- [${r.id}] p.${r.page} (${r.kind})${r.label ? ` ${r.label}` : ''}${embedHint}${cap}`;
          });
        const regBlock = `\nParsed Layout Outline & Visuals:\n${regLines.join('\n')}`;
        parts.push(regBlock);
        used += regBlock.length;
      }
    }

    // Include user's highlights/annotations/translations
    const marks = vault.listMarks(paperId);
    if (marks.length > 0) {
      const markLines = marks.slice(0, mode === 'preview' ? 10 : 40).map(
        (m) =>
          `- [p.${m.page}] (${m.kind}): "${m.text.slice(0, 220)}"${
            m.note ? ` | Note: ${m.note}` : ''
          }${m.translation ? ` | Translation: ${m.translation.slice(0, 180)}` : ''}`
      );
      const markBlock = `\nUser Highlights & Marks:\n${markLines.join('\n')}`;
      parts.push(markBlock);
      used += markBlock.length;
    }

    // Include extracted PDF pages with exact [paperId#pN] anchors
    if (p.hasPdf && p.pageCount > 0) {
      const pageSpec =
        mode === 'preview'
          ? p.pageCount <= 3
            ? `1-${p.pageCount}`
            : `1-2,${p.pageCount}`
          : `1-${p.pageCount}`;
      try {
        const pageRes = vault.readPaperPages(paperId, pageSpec);
        const pageChunks: string[] = [];
        for (const pg of pageRes.pages) {
          if (used >= perPaperBudget) break;
          const remaining = perPaperBudget - used;
          const textSlice = pg.text.slice(0, Math.min(pg.text.length, remaining));
          const block = `\n--- [${pg.cite}] ---\n${textSlice}`;
          pageChunks.push(block);
          used += block.length;
        }
        if (pageChunks.length > 0) {
          parts.push(`\nExtracted PDF Pages:${pageChunks.join('\n')}`);
        }
      } catch {
        // Non-fatal if PDF has no text layer
      }
    }

    sections.push(parts.join('\n'));
  }

  return sections.join('\n\n');
}

async function fetchExternalScholarlyContext(query: string): Promise<string> {
  const q = query.trim();
  if (!q) return '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const url = `https://api.openalex.org/works?search=${encodeURIComponent(
      q.slice(0, 160)
    )}&per-page=8&sort=relevance_score:desc`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'PaperRead-MCP/1.14 (Academic Research Workspace)' },
      signal: controller.signal,
    });
    if (!res.ok) return '';
    const data = (await res.json()) as {
      results?: Array<{
        title?: string;
        publication_year?: number;
        cited_by_count?: number;
        doi?: string;
        primary_location?: { source?: { display_name?: string } };
        authorships?: Array<{ author?: { display_name?: string } }>;
      }>;
    };
    const items = (data.results || []).filter((w) => w.title);
    if (items.length === 0) return '';
    return [
      'Verified External Scholarly Metadata (OpenAlex live retrieval — metadata only, do not fabricate full-text numbers):',
      ...items.map((w, idx) => {
        const authors = (w.authorships || [])
          .slice(0, 3)
          .map((a) => a.author?.display_name)
          .filter(Boolean)
          .join(', ');
        const venue = w.primary_location?.source?.display_name || '';
        const link = w.doi || '';
        return `${idx + 1}. ${w.title} (${w.publication_year || '?'}, ${authors || 'Unknown'}${
          venue ? `, ${venue}` : ''
        }, cited ${w.cited_by_count ?? 0}${link ? `, ${link}` : ''})`;
      }),
    ].join('\n');
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

export function buildFallbackInterviewQuestions(
  skillId: ResearchSkillId
): SkillInterviewQuestion[] {
  if (skillId === 'paper-deep-read') {
    return [
      {
        id: 'q1',
        question: '这篇论文的精读重点与深度希望如何安排？',
        options: [
          '(推荐) 标准讲义：动机 + 主图/方法逐模块拆解 + 实验消融 + 局限',
          '深挖数学公式推导与核心算法机制',
          '侧重实验设置、基线对比与可复现细节',
          '精简速览版：快速把握核心创新与结论',
        ],
        allowCustom: true,
      },
      {
        id: 'q2',
        question: '笔记语言与术语风格偏好？',
        options: [
          '(推荐) 中文讲解 + 英文核心术语（与论文保持一致）',
          '全英文学术笔记',
        ],
        allowCustom: true,
      },
    ];
  }
  if (skillId === 'paper-compare') {
    return [
      {
        id: 'q1',
        question: '本次多篇横向对比的核心目标是什么？',
        options: [
          '(推荐) 全面对比方法机制、假设边界、开销与实验表现并给选型建议',
          '为自己论文的 Related Work 提炼分类脉络与差异点',
          '聚焦效率 / 成本 / 可扩展性工程权衡',
        ],
        allowCustom: true,
      },
      {
        id: 'q2',
        question: '对比矩阵表格最希望突出哪些维度？（可多选）',
        options: [
          '(推荐) 问题设定、核心机制、数据集与关键指标、主要局限',
          '计算复杂度 / 延迟 / 显存开销',
          '复现难度与开源生态',
        ],
        multiSelect: true,
        allowCustom: true,
      },
    ];
  }
  if (skillId === 'paper-critique') {
    return [
      {
        id: 'q1',
        question: '审稿人批判审查希望侧重哪个视角？',
        options: [
          '(推荐) 完整顶会审稿视角（优点 + 严重度分级弱点 + 证据对齐 + 复现核查）',
          '聚焦可改进的研究机会挖掘（隐含假设与失效边界）',
          '聚焦实验公平性、消融完整性与统计严谨度',
        ],
        allowCustom: true,
      },
    ];
  }
  if (skillId === 'literature-survey') {
    return [
      {
        id: 'q1',
        question: '综述的语料覆盖范围希望如何界定？',
        options: [
          '(推荐) 以本地已选文献为核心 + 附带 OpenAlex 公开文献线索补充脉络',
          '严格仅基于本地 PaperRead 文库已选论文，不引入外部文献',
        ],
        allowCustom: true,
      },
      {
        id: 'q2',
        question: '分类体系（MECE Taxonomy）的主轴偏好？',
        options: [
          '(推荐) 按技术机制与方法流派分类',
          '按解决的核心瓶颈与问题阶段分类',
          '按应用场景与评估范式分类',
        ],
        allowCustom: true,
      },
    ];
  }
  if (skillId === 'idea-evaluator') {
    return [
      {
        id: 'q1',
        question: '这个研究 Idea 的目标定位与方法范式是？',
        options: [
          '(推荐) 顶会实证方法创新（Novel Method，实验与消融驱动）',
          '新问题设定或新基准（Novel Problem / Benchmark）',
          '理论分析或跨学科应用落地',
        ],
        allowCustom: true,
      },
      {
        id: 'q2',
        question: '你当前的算力、数据与时间窗口约束大概是？',
        options: [
          '(推荐) 中等算力 + 公开数据集，周期 2–4 个月',
          '资源受限 / 需低成本快速验证（1–2 个月内出 MVP）',
          '算力与团队较充足，可支撑 4–6 个月系统性工作',
        ],
        allowCustom: true,
      },
    ];
  }
  if (skillId === 'academic-writing') {
    return [
      {
        id: 'q1',
        question: '这次学术写作任务的具体交付目标？',
        options: [
          '(推荐) 基于所选论文起草 Related Work（附 Claim-Evidence 映射与自审清单）',
          '草拟 Abstract / Introduction 动机与贡献定位',
          '润色已有草稿的段落逻辑流与审稿人自查',
        ],
        allowCustom: true,
      },
      {
        id: 'q2',
        question: '正文写作语言与引用格式？',
        options: [
          '(推荐) 英文顶会学术风格（正文用 \\cite{key}，附表给精确页码映射）',
          '中文核心/学位论文学术风格',
        ],
        allowCustom: true,
      },
    ];
  }
  return [
    {
      id: 'q1',
      question: '回答你的问题时，期望的详细程度？',
      options: [
        '(推荐) 结论先行 + 分步证据解析（附精确页码跳转与关键公式/表格）',
        '简明扼要直击要点',
        '极致深入：拆解推导细节、超参数与边界条件',
      ],
      allowCustom: true,
    },
  ];
}

export function parseInterviewQuestionsJson(
  rawText: string,
  fallbackSkillId: ResearchSkillId
): SkillInterviewQuestion[] {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();

  const tryParse = (candidate: string): unknown => {
    try {
      return JSON.parse(candidate);
    } catch {
      return null;
    }
  };

  let parsed = tryParse(cleaned);
  if (!parsed) {
    const arrMatch = cleaned.match(/\[[\s\S]*\]/);
    if (arrMatch) parsed = tryParse(arrMatch[0]);
  }
  if (!parsed) {
    const objMatch = cleaned.match(/\{[\s\S]*\}/);
    if (objMatch) parsed = tryParse(objMatch[0]);
  }

  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { questions?: unknown }).questions)
      ? (parsed as { questions: unknown[] }).questions
      : [];

  const valid: SkillInterviewQuestion[] = [];
  for (let i = 0; i < list.length && valid.length < 3; i++) {
    const item = list[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') continue;
    const question = typeof item.question === 'string' ? item.question.trim() : '';
    const options = Array.isArray(item.options)
      ? item.options.map((o) => String(o).trim()).filter(Boolean)
      : [];
    if (!question || options.length < 2) continue;
    valid.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `q${valid.length + 1}`,
      question,
      options: options.slice(0, 5),
      multiSelect: Boolean(item.multiSelect),
      allowCustom: item.allowCustom !== false,
    });
  }

  return valid.length > 0 ? valid : buildFallbackInterviewQuestions(fallbackSkillId);
}

export async function prepareSkillInterview(params: {
  vault: VaultEngine;
  settings: PluginSettings;
  skillId: ResearchSkillId;
  skillSpec?: CustomSkillRecord;
  paperIds: string[];
  userInput?: string;
}): Promise<{
  questions: SkillInterviewQuestion[];
  providerUsed: string;
  providerLabel: string;
}> {
  const skill = params.skillSpec || getSkillSpec(params.skillId);
  const previewContext = buildPaperContextBundle(params.vault, params.paperIds, 'preview');

  const systemPrompt = [
    'You are running the pre-generation `/grill-me` clarifying interview for PaperRead.',
    'You have already read the preview of the selected paper(s) below.',
    'Generate 2 to 3 concise, high-leverage clarifying questions in Chinese that are SPECIFIC to the actual paper content (mention real method/module names, datasets, or tensions you observed — avoid generic filler!).',
    'Return STRICT JSON ONLY with this exact schema (no markdown fences, no commentary):',
    '{"questions":[{"id":"q1","question":"...","options":["(推荐) ...","...","..."],"multiSelect":false,"allowCustom":true}]}',
    'Rules:',
    '- Always put the best default option FIRST prefixed with "(推荐) ".',
    '- Keep each question crisp and each option under 36 Chinese characters.',
    '- For single-paper deep-read, critique, or Q&A, return 2 questions. For multi-paper compare, survey, idea-eval, or writing, return 2-3 questions.',
  ].join('\n');

  const userPrompt = [
    `Target Skill: ${skill.skillName} (${skill.titleZh} — ${skill.subtitleZh})`,
    params.userInput?.trim() ? `User's initial note/focus:\n${params.userInput.trim()}` : '',
    '',
    'Selected Paper Preview Context:',
    previewContext,
  ]
    .filter(Boolean)
    .join('\n');

  const res = await runAiCompletion({
    settings: params.settings,
    systemPrompt,
    userPrompt,
    shortDirective:
      'Read the PaperRead context provided on stdin and output ONLY the strict JSON object with 2-3 tailored Chinese /grill-me clarifying questions.',
    timeoutMs: 60_000,
  });

  const questions = parseInterviewQuestionsJson(res.text, params.skillId);
  return {
    questions,
    providerUsed: res.providerUsed,
    providerLabel: res.providerLabel,
  };
}

export function cleanGeneratedMarkdown(raw: string): string {
  let text = raw.trim();
  // Strip outer ```markdown ... ``` fence if model wrapped entire document
  const wrapped = text.match(/^```(?:markdown|md)?\r?\n([\s\S]*?)\r?\n```\s*$/i);
  if (wrapped) {
    text = wrapped[1].trim();
  }
  // Strip any YAML frontmatter generated by model (PaperRead writes canonical frontmatter cleanly)
  text = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
  return text;
}

export function extractNoteTitle(
  markdown: string,
  fallbackTitle: string
): string {
  const h1 = markdown.match(/^#\s+(.+)$/m);
  if (h1 && h1[1].trim()) {
    return h1[1].trim().replace(/[*`#]+/g, '').slice(0, 90);
  }
  return fallbackTitle.slice(0, 90);
}

interface InternalSkillJob {
  status: SkillJobStatus;
  controller: AbortController;
}

const MAX_FINISHED_SKILL_JOBS = 100;

export class SkillJobManager {
  private readonly jobs = new Map<string, InternalSkillJob>();

  constructor() {
    setInterval(() => this.pruneOldJobs(), 15 * 60 * 1000).unref();
  }

  private pruneOldJobs(): void {
    const now = Date.now();
    const finished: Array<{ id: string; ts: number }> = [];
    for (const [id, entry] of this.jobs.entries()) {
      if (
        entry.status.status === 'done' ||
        entry.status.status === 'failed' ||
        entry.status.status === 'cancelled'
      ) {
        const doneTs = Date.parse(entry.status.completedAt || entry.status.updatedAt);
        if (Number.isFinite(doneTs) && now - doneTs > 60 * 60 * 1000) {
          this.jobs.delete(id);
        } else {
          finished.push({ id, ts: Number.isFinite(doneTs) ? doneTs : 0 });
        }
      }
    }
    if (finished.length > MAX_FINISHED_SKILL_JOBS) {
      finished.sort((a, b) => a.ts - b.ts);
      const excess = finished.length - MAX_FINISHED_SKILL_JOBS;
      for (let i = 0; i < excess; i++) {
        this.jobs.delete(finished[i].id);
      }
    }
  }

  listJobs(): SkillJobStatus[] {
    this.pruneOldJobs();
    return [...this.jobs.values()]
      .map((j) => ({ ...j.status }))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  getJob(jobId: string): SkillJobStatus | null {
    const entry = this.jobs.get(jobId);
    return entry ? { ...entry.status } : null;
  }

  cancelJob(jobId: string): SkillJobStatus | null {
    const entry = this.jobs.get(jobId);
    if (!entry) return null;
    if (
      entry.status.status === 'preparing' ||
      entry.status.status === 'generating' ||
      entry.status.status === 'saving'
    ) {
      entry.controller.abort();
      const now = new Date().toISOString();
      entry.status.status = 'cancelled';
      entry.status.stageMessage = '任务已取消';
      entry.status.updatedAt = now;
      entry.status.completedAt = now;
    }
    return { ...entry.status };
  }

  startJob(params: {
    vault: VaultEngine;
    settings: PluginSettings;
    skillId: ResearchSkillId;
    skillSpec?: CustomSkillRecord;
    paperIds: string[];
    userInput?: string;
    answers?: SkillInterviewAnswer[];
  }): SkillJobStatus {
    this.pruneOldJobs();
    const skill = params.skillSpec || getSkillSpec(params.skillId);
    const jobId = `skill-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const now = new Date().toISOString();
    const controller = new AbortController();

    const status: SkillJobStatus = {
      jobId,
      skillId: params.skillId,
      skillTitleZh: skill.titleZh,
      paperIds: [...params.paperIds],
      status: 'preparing',
      stageMessage: '正在读取选中论文分页原文、表图与批注…',
      startedAt: now,
      updatedAt: now,
    };

    const entry: InternalSkillJob = { status, controller };
    this.jobs.set(jobId, entry);

    void this.executeJob(entry, params).catch(() => {
      // Errors handled inside executeJob
    });

    return { ...status };
  }

  private updateStatus(
    entry: InternalSkillJob,
    patch: Partial<SkillJobStatus>
  ): void {
    Object.assign(entry.status, patch, { updatedAt: new Date().toISOString() });
  }

  private async executeJob(
    entry: InternalSkillJob,
    params: {
      vault: VaultEngine;
      settings: PluginSettings;
      skillId: ResearchSkillId;
      skillSpec?: CustomSkillRecord;
      paperIds: string[];
      userInput?: string;
      answers?: SkillInterviewAnswer[];
    }
  ): Promise<void> {
    const skill = params.skillSpec || getSkillSpec(params.skillId);
    try {
      // 1. Assemble grounded full-paper context
      const fullContext = buildPaperContextBundle(params.vault, params.paperIds, 'full');
      if (entry.controller.signal.aborted) return;

      let externalContext = '';
      if (params.skillId === 'literature-survey' || params.skillId === 'idea-evaluator') {
        const wantsLocalOnly = (params.answers || []).some((a) =>
          a.selected.some((s) => s.includes('仅基于本地'))
        );
        if (!wantsLocalOnly) {
          this.updateStatus(entry, {
            stageMessage: '正在检索 OpenAlex 补充外部公开文献线索…',
          });
          const querySeed =
            params.userInput?.trim() ||
            params.paperIds
              .map((id) => params.vault.getPaper(id)?.title || '')
              .filter(Boolean)
              .slice(0, 2)
              .join(' ');
          externalContext = await fetchExternalScholarlyContext(querySeed);
        }
      }
      if (entry.controller.signal.aborted) return;

      const skillBody =
        params.skillSpec?.body?.trim() ||
        loadBundledSkillInstructions(skill.skillName);

      const answersSection =
        params.answers && params.answers.length > 0
          ? [
              '### User /grill-me Interview Decisions (Already Aligned — Do NOT ask further questions!)',
              ...params.answers.map((a, idx) => {
                const chosen = [
                  ...a.selected,
                  a.customText?.trim() ? `补充说明：${a.customText.trim()}` : '',
                ]
                  .filter(Boolean)
                  .join('；');
                return `${idx + 1}. **${a.question}** → ${chosen || '(按推荐默认)'}`;
              }),
            ].join('\n')
          : '### User /grill-me Decisions\nUser chose to generate directly using the recommended defaults. Do NOT ask further questions.';

      const systemPrompt = [
        `You are executing the PaperRead bundled research skill \`${skill.skillName}\` (${skill.titleZh}) in headless single-turn Markdown generation mode.`,
        '',
        '### CRITICAL WRITING & OUTPUT CONTRACT',
        '1. All paper content, page numbers, parsed figure/table embed snippets, and user `/grill-me` decisions are ALREADY provided below. Do NOT ask follow-up questions and do NOT attempt tool calls.',
        '2. Output ONLY clean Markdown starting directly with `# Title` (no ```markdown fences, no YAML frontmatter — PaperRead writes frontmatter automatically).',
        '3. **Organic, human-researcher style (ZERO AI slop)**:',
        '   - NEVER use generic numbered 4-part template headings ("1. 问题与动机", "2. 方法", "3. 实验", "4. 局限"). Write concrete, paper-specific `##` headings reflecting the real technical storyline.',
        '   - Write in natural, connected paragraphs; avoid turning everything into bold-prefix bullet spam.',
        '   - Ban empty AI clichés/praise ("综上所述", "总而言之", "值得注意的是", "值得一提的是", "不难发现", "显而易见", "巧妙地", "里程碑式", "本文创新性地提出了").',
        '   - Say each insight ONCE — never repeat the same takeaway in opening, overview, and closing.',
        '   - Match depth & length strictly to the paper\'s real technical substance and skill type: never pad short/simple papers; unpack hard math derivations and mechanisms thoroughly when the paper has them.',
        '4. **Embed parsed figures/tables inline**: Whenever the context lists `embed: ![...](paperread://region?paper=...&id=...)` for key Figures/Tables, embed the 1-3 most informative ones directly inline next to the explanation rather than writing bare links.',
        '5. **Grounded citations & math**: Cite verified pages with `[ShortName, p.N](paperread://jump?paper=<paper_id>&page=N)` and link papers with `[[<paper_id>|<ShortName>]]`. Use `$...$` inline and standalone `$$...$$` for display math. Never fabricate missing numbers.',
        '',
        '### Skill Reference Specification',
        skillBody || `${skill.titleZh}: ${skill.descriptionZh}`,
      ].join('\n');

      const userPrompt = [
        params.userInput?.trim()
          ? `### User Focus / Request\n${params.userInput.trim()}`
          : '',
        answersSection,
        externalContext ? `### External Retrieval\n${externalContext}` : '',
        '### Grounded PaperRead Vault Context',
        fullContext,
      ]
        .filter(Boolean)
        .join('\n\n');

      this.updateStatus(entry, {
        status: 'generating',
        stageMessage: 'AI 正在结合论文原文与你的要求深度撰写笔记…',
      });

      const completion = await runAiCompletion({
        settings: params.settings,
        systemPrompt,
        userPrompt,
        shortDirective: `Generate the complete Markdown note for PaperRead skill "${skill.skillName}" strictly following the instructions and paper context on stdin. Output ONLY the Markdown body starting with # Title.`,
        signal: entry.controller.signal,
      });

      if (entry.controller.signal.aborted) return;

      this.updateStatus(entry, {
        status: 'saving',
        providerUsed: completion.providerLabel,
        stageMessage: `正在将笔记写入 ${skill.outputDir}/ 并刷新双向索引…`,
      });

      const cleanedMd = cleanGeneratedMarkdown(completion.text);
      if (cleanedMd.length < 30) {
        throw new Error('AI 返回的内容过短，未能形成有效笔记，请重试或更换模型。');
      }

      const firstPaper = params.paperIds[0]
        ? params.vault.getPaper(params.paperIds[0])
        : null;
      const defaultTitle =
        params.paperIds.length === 1 && firstPaper
          ? `${(firstPaper.titleZh || firstPaper.title).slice(0, 42)} · ${skill.shortLabelZh}`
          : `${skill.titleZh} (${new Date().toISOString().slice(0, 10)})`;
      const noteTitle = extractNoteTitle(cleanedMd, defaultTitle);

      const tagSet = new Set<string>([skill.noteKind]);
      for (const pid of params.paperIds) {
        const p = params.vault.getPaper(pid);
        for (const t of p?.tags || []) tagSet.add(t);
      }

      const created = await params.vault.createVaultNote({
        title: noteTitle,
        kind: skill.noteKind,
        papers: params.paperIds,
        tags: [...tagSet].slice(0, 10),
        content: cleanedMd,
      });

      // For deep-read, mark the paper as done if it wasn't already done
      if (params.skillId === 'paper-deep-read' && params.paperIds.length === 1) {
        const p = params.vault.getPaper(params.paperIds[0]);
        if (p && p.state !== 'done') {
          await params.vault
            .updatePaperMetadata({ paperId: p.paperId, state: 'done' })
            .catch(() => {});
        }
      }

      const doneAt = new Date().toISOString();
      this.updateStatus(entry, {
        status: 'done',
        providerUsed: completion.providerLabel,
        stageMessage: `笔记已生成并保存至 ${created.targetId}`,
        completedAt: doneAt,
        createdNotePath: created.targetId,
        createdNoteTitle: created.title,
      });
    } catch (err) {
      if (entry.controller.signal.aborted || entry.status.status === 'cancelled') {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      const doneAt = new Date().toISOString();
      this.updateStatus(entry, {
        status: 'failed',
        stageMessage: '生成失败',
        error: msg,
        completedAt: doneAt,
      });
    }
  }
}
