import type {
  CustomSkillRecord,
  NoteKind,
  PaperRecord,
  ResearchSkillId,
} from './types.js';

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
  grillEnabled?: boolean;
  grillRoundsHintZh: string;
  inputLabelZh: string;
  inputPlaceholderZh: string;
  quickPresetsZh: string[];
  source?: 'builtin' | 'builtin-overridden' | 'custom';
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
    titleZh: '深度精读',
    shortLabelZh: '深度精读',
    subtitleZh: '拆解核心机制、公式推导与主图',
    descriptionZh: '按论文类型与技术密度自适应拆解方法、公式与消融，内联主图并写入笔记。',
    noteKind: 'deep-read',
    outputDir: 'notes/deep-read',
    scope: 'single',
    minPapers: 1,
    maxPapers: 1,
    grillRoundsHintZh: '1–2 轮确认',
    inputLabelZh: '补充关注点（可选）',
    inputPlaceholderZh: '如：重点推导第 3 节公式、或只看某模块设计（可留空）',
    quickPresetsZh: [
      '深挖公式与核心机制',
      '侧重实验与复现细节',
      '精简速览版',
    ],
  },
  {
    id: 'paper-compare',
    skillName: 'paper-compare',
    titleZh: '多篇对比',
    shortLabelZh: '多篇对比',
    subtitleZh: '横向对比矩阵与方法权衡',
    descriptionZh: '围绕机制、假设与实验边界建立对比表与交叉权衡分析，双向关联全部论文。',
    noteKind: 'compare',
    outputDir: 'notes/compare',
    scope: 'multi',
    minPapers: 2,
    grillRoundsHintZh: '2–3 轮确认',
    inputLabelZh: '对比主题或维度（可选）',
    inputPlaceholderZh: '如：对比架构机制、显存开销与适用边界（可留空）',
    quickPresetsZh: [
      '机制 + 实验全维度对比',
      '效率与成本权衡',
      '假设边界对比',
    ],
  },
  {
    id: 'paper-qa',
    skillName: 'paper-qa',
    titleZh: '文献提问',
    shortLabelZh: '文献提问',
    subtitleZh: '溯源原文精准答疑并沉淀笔记',
    descriptionZh: '基于所选论文精确核验原文与公式图表作答，按问题复杂度沉淀简洁笔记。',
    noteKind: 'qa',
    outputDir: 'notes/qa',
    scope: 'any',
    minPapers: 1,
    grillRoundsHintZh: '1 轮确认',
    inputLabelZh: '你的问题',
    inputPlaceholderZh: '输入具体问题，例如某公式物理意义、超参细节或两篇论文差异',
    quickPresetsZh: [
      '解释核心公式物理意义',
      '梳理实验超参与细节',
      '结合我的批注答疑',
    ],
  },
  {
    id: 'literature-survey',
    skillName: 'literature-survey',
    titleZh: '文献综述',
    shortLabelZh: '文献综述',
    subtitleZh: '脉络分类与证据优先综述',
    descriptionZh: '锁定研究问题，结合本地文库与公开文献形成 MECE 分类综述。',
    noteKind: 'survey',
    outputDir: 'notes/survey',
    scope: 'any',
    minPapers: 0,
    grillRoundsHintZh: '2–3 轮确认',
    inputLabelZh: '综述主题或研究问题（可选）',
    inputPlaceholderZh: '如：长上下文 KV-Cache 压缩方法演进与瓶颈',
    quickPresetsZh: [
      '仅基于已选论文综述',
      '本地文库 + 外部线索',
      '聚焦分歧与开放问题',
    ],
  },
  {
    id: 'paper-critique',
    skillName: 'paper-critique',
    titleZh: '审稿批判',
    shortLabelZh: '审稿批判',
    subtitleZh: '深挖假设漏洞、实验偏差与机会',
    descriptionZh: '以顶会审稿视角给出严重度分级的短悍挑刺、证据对齐表与改进切入点。',
    noteKind: 'critique',
    outputDir: 'notes/critique',
    scope: 'single',
    minPapers: 1,
    maxPapers: 1,
    grillRoundsHintZh: '1–2 轮确认',
    inputLabelZh: '审查侧重点（可选）',
    inputPlaceholderZh: '如：聚焦基线公平性、隐含假设或后续可改进机会',
    quickPresetsZh: [
      '顶会审稿意见',
      '挖掘后续研究机会',
      '核查可复现性',
    ],
  },
  {
    id: 'idea-evaluator',
    skillName: 'idea-evaluator',
    titleZh: 'Idea 评估',
    shortLabelZh: 'Idea 评估',
    subtitleZh: '致命缺陷早筛、五维打分与可行性',
    descriptionZh: '结合参考论文先做致命缺陷早筛与新颖性核验，输出评审级 Verdict 与证伪实验。',
    noteKind: 'idea',
    outputDir: 'notes/idea',
    scope: 'any',
    minPapers: 0,
    grillRoundsHintZh: '2–3 轮确认',
    inputLabelZh: '初步 Idea 描述（可选）',
    inputPlaceholderZh: '简述想解决的问题、核心机制及相比参考论文的差异',
    quickPresetsZh: [
      '评估基于所选论文的改进',
      '对比 2–3 个候选方向',
      '开题前致命缺陷早筛',
    ],
  },
  {
    id: 'academic-writing',
    skillName: 'academic-writing',
    titleZh: '学术写作',
    shortLabelZh: '学术写作',
    subtitleZh: 'Related Work 起草与证据对齐',
    descriptionZh: '基于所选论文输出一段一意的高流畅学术草稿、Claim-Evidence 映射表与自查。',
    noteKind: 'writing',
    outputDir: 'notes/writing',
    scope: 'any',
    minPapers: 0,
    grillRoundsHintZh: '2–3 轮确认',
    inputLabelZh: '写作任务或自身定位（可选）',
    inputPlaceholderZh: '如：基于所选论文起草英文 Related Work，突出本文差异',
    quickPresetsZh: [
      '起草英文 Related Work',
      '起草中文相关工作',
      '检查逻辑流与证据对齐',
    ],
  },
];

export function getSkillSpec(
  id: ResearchSkillId,
  catalog?: Array<ResearchSkillSpec | CustomSkillRecord>
): ResearchSkillSpec {
  if (catalog && catalog.length > 0) {
    const customFound = catalog.find((s) => s.id === id);
    if (customFound) return customFound;
  }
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
    '1. **Read first (Text-First, Context-Lean)**: Inspect the selected paper(s) via PaperRead MCP text tools (`get_paper`, `read_paper_pages`, `list_paper_regions`, `list_marks`, or `search_vault`) BEFORE asking questions. Avoid bulk-loading Vault PDFs via host `read_file` in `page_image` mode (only inspect a single page image if an unparsed figure strictly requires visual reading).'
  );
  if (skill.grillEnabled === false) {
    lines.push(
      '2. **Direct Execution (`grill_enabled: false`)**: Skip the pre-generation clarifying interview unless a critical ambiguity blocks execution; proceed directly to generating the final Markdown note.'
    );
  } else {
    lines.push(
      '2. **Pre-generation `/grill-me` interview**: Before drafting or writing the note, walk through the skill\'s adaptive clarifying interview using `ask_question` one question at a time (each with a `(Recommended)` default and a shortcut to generate immediately with recommended defaults).'
    );
  }
  lines.push(
    `3. **Markdown Note Delivery**: Once aligned, save the final note into \`${skill.outputDir}/\` via \`create_note\` (with \`kind: "${skill.noteKind}"\` and \`papers\` listing all referenced \`paper_id\`s). Use organic paper-driven headings (never generic 4-part AI templates), natural prose without AI clichés or repetition, inline embedded figures \`![Label](paperread://region?paper=<paper_id>&id=<region_id>)\` where parsed regions exist, clickable page citations \`[ShortName, p.N](paperread://jump?paper=<paper_id>&page=N)\`, and call \`open_paper_reader\`.`
  );

  return lines.join('\n');
}
