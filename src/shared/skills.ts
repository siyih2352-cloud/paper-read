import type { NoteKind, PaperRecord, ResearchSkillId } from './types.js';

export interface ResearchSkillSpec {
  id: ResearchSkillId;
  skillName: string;
  titleZh: string;
  shortLabelZh: string;
  subtitleZh: string;
  descriptionZh: string;
  noteKind: NoteKind;
  outputDir: string;
  scope: 'single' | 'multi' | 'any';
  minPapers: number;
  maxPapers?: number;
  grillRoundsHintZh: string;
  inputLabelZh: string;
  inputPlaceholderZh: string;
  quickPresetsZh: string[];
}

export const NOTE_KIND_META: Record<
  NoteKind,
  { labelZh: string; dir: string; badgeClass: string }
> = {
  'deep-read': { labelZh: '精读讲义', dir: 'deep-read', badgeClass: 'note-kind-deep-read' },
  critique: { labelZh: '审稿批判', dir: 'critique', badgeClass: 'note-kind-critique' },
  compare: { labelZh: '横向对比', dir: 'compare', badgeClass: 'note-kind-compare' },
  survey: { labelZh: '文献综述', dir: 'survey', badgeClass: 'note-kind-survey' },
  idea: { labelZh: 'Idea 评估', dir: 'idea', badgeClass: 'note-kind-idea' },
  writing: { labelZh: '学术写作', dir: 'writing', badgeClass: 'note-kind-writing' },
  qa: { labelZh: '文献问答', dir: 'qa', badgeClass: 'note-kind-qa' },
  general: { labelZh: '随笔笔记', dir: '', badgeClass: 'note-kind-general' },
};

export const NOTE_KIND_ORDER: NoteKind[] = [
  'deep-read',
  'compare',
  'survey',
  'critique',
  'idea',
  'writing',
  'qa',
  'general',
];

export function normalizeNoteKind(raw?: string | null): NoteKind {
  if (!raw) return 'general';
  const v = raw.trim().toLowerCase().replace(/[_\s]+/g, '-');
  if (v === 'deep-read' || v === 'deepread' || v === 'reading' || v === 'paper-reader') {
    return 'deep-read';
  }
  if (v === 'critique' || v === 'review' || v === 'peer-review') return 'critique';
  if (v === 'compare' || v === 'comparison' || v === 'matrix') return 'compare';
  if (v === 'survey' || v === 'deep-research' || v === 'literature-survey') return 'survey';
  if (v === 'idea' || v === 'idea-eval' || v === 'idea-evaluator') return 'idea';
  if (v === 'writing' || v === 'related-work' || v === 'academic-writing') return 'writing';
  if (v === 'qa' || v === 'q&a' || v === 'question' || v === 'paper-qa') return 'qa';
  return 'general';
}

export function inferNoteKindFromPath(notePath: string): NoteKind {
  const norm = notePath.replace(/\\/g, '/').toLowerCase();
  const match = norm.match(/^notes\/([^/]+)\//);
  if (!match) return 'general';
  return normalizeNoteKind(match[1]);
}

export const RESEARCH_SKILLS: ResearchSkillSpec[] = [
  {
    id: 'paper-deep-read',
    skillName: 'paper-deep-read',
    titleZh: '一键精读讲义',
    shortLabelZh: '精读讲义',
    subtitleZh: '拆解核心动机、方法细节、主图公式与实验消融',
    descriptionZh:
      '参考 Agentero paper-reader：先读取论文结构并追问你的阅读重点，再生成由浅入深的中文讲义式 Markdown 笔记（附精确页码跳转与图表对应），写入 notes/deep-read/ 并自动关联本文。',
    noteKind: 'deep-read',
    outputDir: 'notes/deep-read',
    scope: 'single',
    minPapers: 1,
    maxPapers: 1,
    grillRoundsHintZh: '1–2 轮追问确认',
    inputLabelZh: '补充关注点（可选）',
    inputPlaceholderZh: '例如：重点拆解 Method 第 3 节公式推导与 Ablation 实验，或留空由 AI 先追问',
    quickPresetsZh: [
      '标准完整中文讲义',
      '侧重方法推导与主图拆解',
      '侧重实验设置与复现细节',
      '快速把握核心创新与局限',
    ],
  },
  {
    id: 'paper-compare',
    skillName: 'paper-compare',
    titleZh: '多篇横向对比',
    shortLabelZh: '横向对比',
    subtitleZh: '生成跨论文对比矩阵表格、方法权衡与演进脉络',
    descriptionZh:
      '针对选中的 2 篇及以上论文，先追问核心对比维度与研究场景，再基于原文证据生成结构化对比表格、句内交叉分析与优劣权衡，写入 notes/compare/ 并双向关联全部选中论文。',
    noteKind: 'compare',
    outputDir: 'notes/compare',
    scope: 'multi',
    minPapers: 2,
    grillRoundsHintZh: '2–3 轮追问确认',
    inputLabelZh: '对比主题或关注维度（可选）',
    inputPlaceholderZh: '例如：对比核心架构、计算开销、基准成绩与适用边界，或留空由 AI 先追问',
    quickPresetsZh: [
      '方法机制 + 实验指标全维度对比',
      '效率 / 成本 / 可扩展性权衡',
      '问题假设与适用边界对比',
      '按时间线梳理演进关系',
    ],
  },
  {
    id: 'paper-qa',
    skillName: 'paper-qa',
    titleZh: '选定文献提问',
    shortLabelZh: '文献提问',
    subtitleZh: '基于所选 1 篇或多篇论文精准核验原文并沉淀问答笔记',
    descriptionZh:
      '围绕你选定的论文（可结合高亮批注与版面表图）精准检索原文作答，强制附可点击的精确页码跳转；经追问确认重点后将完整问答沉淀为 Markdown 笔记存入 notes/qa/。',
    noteKind: 'qa',
    outputDir: 'notes/qa',
    scope: 'any',
    minPapers: 1,
    grillRoundsHintZh: '1–2 轮追问确认',
    inputLabelZh: '你的问题（可先写初步问题，或留空由 AI 引导）',
    inputPlaceholderZh: '例如：这篇论文的损失函数如何设计？和另一篇的采样策略有什么本质差异？',
    quickPresetsZh: [
      '解释核心公式与变量物理意义',
      '梳理实验细节、超参与数据集',
      '找出与我研究问题最相关的证据',
      '结合我的高亮批注串联核心逻辑',
    ],
  },
  {
    id: 'literature-survey',
    skillName: 'literature-survey',
    titleZh: '深度文献综述',
    shortLabelZh: '深度综述',
    subtitleZh: '综合本地文库与联网检索，产出 MECE 分类综述报告',
    descriptionZh:
      '参考 Agentero deep-research 与 OpenScience research-lookup：先追问锁定 2–3 个具体研究问题（RQ），综合已选文献与必要外部核验，形成 MECE 分类体系、对比表与证据优先综述，写入 notes/survey/。',
    noteKind: 'survey',
    outputDir: 'notes/survey',
    scope: 'any',
    minPapers: 0,
    grillRoundsHintZh: '2–4 轮追问确认',
    inputLabelZh: '综述主题或初步研究问题（可选）',
    inputPlaceholderZh: '例如：长上下文推理加速的 KV-Cache 压缩方法演进与瓶颈',
    quickPresetsZh: [
      '仅基于当前选中论文做小型综述',
      '结合本地文库 + 联网补充关键文献',
      '聚焦方法流派分类与核心分歧',
      '聚焦评估基准与未解开放问题',
    ],
  },
  {
    id: 'paper-critique',
    skillName: 'paper-critique',
    titleZh: '审稿人批判审查',
    shortLabelZh: '审稿批判',
    subtitleZh: '顶会审稿视角深挖假设漏洞、实验偏差与可改进切入点',
    descriptionZh:
      '参考 OpenScience 审稿 QA 标准：以挑剔审稿人视角审查隐含假设、基线公平性、消融完整性、宣称与证据缺口及可复现性风险，并提炼可衍生的新研究机会，写入 notes/critique/。',
    noteKind: 'critique',
    outputDir: 'notes/critique',
    scope: 'single',
    minPapers: 1,
    maxPapers: 1,
    grillRoundsHintZh: '1–2 轮追问确认',
    inputLabelZh: '审查侧重点（可选）',
    inputPlaceholderZh: '例如：重点挑刺实验基线公平性与统计显著性，寻找可改进的研究切入点',
    quickPresetsZh: [
      '完整顶会审稿意见（Strengths/Weaknesses）',
      '重点挖掘可改进的后续研究机会',
      '重点核查可复现性与实验严谨度',
      '核查 Abstract/Intro 宣称与证据对齐',
    ],
  },
  {
    id: 'idea-evaluator',
    skillName: 'idea-evaluator',
    titleZh: '研究 Idea 评估',
    shortLabelZh: 'Idea 评估',
    subtitleZh: '五维打分 + 致命缺陷早筛 + 新颖性核验，输出评审级 Verdict',
    descriptionZh:
      '参考 Agentero idea-evaluator：结合选定的参考论文与你输入的初步 Idea，先追问约束条件与技术路线，再运行致命缺陷早筛、五维雷达评估与可行性分析，写入 notes/idea/。',
    noteKind: 'idea',
    outputDir: 'notes/idea',
    scope: 'any',
    minPapers: 0,
    grillRoundsHintZh: '2–4 轮追问确认',
    inputLabelZh: '初步研究 Idea 描述（可选）',
    inputPlaceholderZh: '简述你想解决的问题、核心机制、相比已有工作的差异，或留空由 AI 引导梳理',
    quickPresetsZh: [
      '评估基于所选论文的改进 Idea',
      '评估全新问题设定的可行性与新颖性',
      '对比 2–3 个候选方向并做取舍',
      '投稿前检查是否存在致命短板',
    ],
  },
  {
    id: 'academic-writing',
    skillName: 'academic-writing',
    titleZh: '学术写作与 Related Work',
    shortLabelZh: '学术写作',
    subtitleZh: '基于所选文献起草 Related Work、润色段落与核查证据对齐',
    descriptionZh:
      '参考 Agentero research-paper-writing：先追问目标期刊/会议、写作段落类型与你的主线定位，再输出结构清晰、逻辑流畅的学术草稿、Claim-Evidence 映射表与五维自审清单，写入 notes/writing/。',
    noteKind: 'writing',
    outputDir: 'notes/writing',
    scope: 'any',
    minPapers: 0,
    grillRoundsHintZh: '2–3 轮追问确认',
    inputLabelZh: '写作任务或你的工作定位（可选）',
    inputPlaceholderZh: '例如：基于所选论文起草英文 Related Work（2 个子方向），突出本文差异',
    quickPresetsZh: [
      '基于所选论文起草英文 Related Work',
      '起草中文相关工作综述段落',
      '草拟 Introduction 动机与贡献定位',
      '检查草稿的 Claim-Evidence 对齐与逻辑流',
    ],
  },
];

export function getSkillSpec(id: ResearchSkillId): ResearchSkillSpec {
  const found = RESEARCH_SKILLS.find((s) => s.id === id);
  return found || RESEARCH_SKILLS[0];
}

export function buildSkillPrompt(params: {
  skill: ResearchSkillSpec;
  papers: PaperRecord[];
  userInput?: string;
}): string {
  const { skill, papers, userInput } = params;
  const lines: string[] = [
    `Please activate and strictly follow the bundled PaperRead skill \`${skill.skillName}\` (${skill.titleZh}).`,
    '',
  ];

  if (papers.length > 0) {
    lines.push(`### Selected Papers (${papers.length})`);
    for (const p of papers) {
      const metaParts = [
        p.year ? String(p.year) : '',
        p.venue || '',
        p.arxivId ? `arXiv:${p.arxivId}` : '',
        p.hasPdf ? `${p.pageCount}p PDF` : 'no PDF',
        p.hasLayout ? 'layout parsed' : '',
        p.marksCount > 0 ? `${p.marksCount} marks` : '',
      ].filter(Boolean);
      const zhSuffix =
        p.titleZh && p.titleZh.trim() && p.titleZh.trim() !== p.title.trim()
          ? ` / ${p.titleZh.trim()}`
          : '';
      lines.push(
        `- \`${p.paperId}\` — **${p.title}**${zhSuffix}${metaParts.length ? ` (${metaParts.join(', ')})` : ''}`
      );
    }
    lines.push('');
  } else {
    lines.push('### Selected Papers');
    lines.push(
      '- None pre-selected; inspect the PaperRead Vault via `list_papers` / `search_vault` as needed.'
    );
    lines.push('');
  }

  if (userInput && userInput.trim()) {
    lines.push('### User Focus / Request');
    lines.push(userInput.trim());
    lines.push('');
  }

  lines.push('### Mandatory Execution Protocol');
  lines.push(
    '1. **Read first**: Inspect the selected paper(s) via PaperRead MCP tools (`get_paper`, `read_paper_pages`, `list_paper_regions`, `list_marks`, or `search_vault`) BEFORE asking questions so your questions are grounded in the actual paper(s).'
  );
  lines.push(
    '2. **Pre-generation `/grill-me` interview**: Before drafting or writing the note, walk through the skill\'s adaptive clarifying interview using `ask_question` one question at a time (each with a `(Recommended)` default and a shortcut to generate immediately with recommended defaults).'
  );
  lines.push(
    `3. **Markdown Note Delivery**: Once aligned with the user, save the final deliverable as a structured Markdown note in \`${skill.outputDir}/\` using PaperRead MCP \`create_note\` (with \`kind: "${skill.noteKind}"\` and \`papers\` containing all referenced \`paper_id\`s), include clickable citations \`[ShortName, p.N](paperread://jump?paper=<paper_id>&page=N)\` and \`[[wikilink]]\` links, and call \`open_paper_reader\` so PaperRead opens the generated note immediately.`
  );

  return lines.join('\n');
}
