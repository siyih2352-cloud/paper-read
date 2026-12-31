import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  CustomSkillRecord,
  NoteKind,
  PluginSettings,
  ResearchSkillId,
  SkillInterviewAnswer,
  SkillInterviewQuestion,
  SkillSourceKind,
  SkillValidationDiagnostic,
  SkillValidationResult,
} from '../shared/types.js';
import {
  NOTE_KIND_META,
  NOTE_KIND_ORDER,
  RESEARCH_SKILLS,
  type ResearchSkillSpec,
} from '../shared/skills.js';
import { runAiCompletion } from './ai-engine.js';
import { writeFileAtomicSync } from './fs-atomic.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PAPERREAD_SKILL_PROTOCOL = 'paperread-skill/v1';

const VALID_NOTE_KINDS = new Set<string>(NOTE_KIND_ORDER);
const RESERVED_SLUGS = new Set([
  'paper-read',
  'all',
  'new',
  'import',
  'custom',
  'default',
  'system',
]);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;

const BUILTIN_MAP = new Map<string, ResearchSkillSpec>(
  RESEARCH_SKILLS.map((s) => [s.id, s])
);

const UNSAFE_SHELL_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\brm\s+-rf\b/i, label: 'rm -rf' },
  { re: /\bsudo\s+/i, label: 'sudo' },
  { re: /\bcurl\b[^\n]*\|\s*(?:sh|bash)\b/i, label: 'curl | sh' },
  { re: /\bchmod\s+777\b/i, label: 'chmod 777' },
];

const NON_MARKDOWN_OUTPUT_RE =
  /\boutput_format\s*:\s*(?:pdf|docx|pptx|xlsx|html|binary)\b|\b(?:must|always)\s+(?:output|export|save)\s+(?:a|an)\s+(?:\.pdf|\.docx|\.pptx|\.xlsx)\s+file\b/i;

const FOREIGN_TOOL_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(?:run_command|execute_command|bash_tool|terminal_tool)\b/i, label: '终端命令工具' },
  { re: /\b(?:python3?|pip\s+install|npm\s+install|conda\s+run)\b/i, label: 'Python/Shell 脚本执行' },
  { re: /\b(?:browser_subagent|playwright|puppeteer|selenium)\b/i, label: '浏览器自动化工具' },
  { re: /\b(?:zotero_mcp|obsidian_cli|notion_mcp|github_mcp)\b/i, label: '其他插件 MCP 工具' },
];

const GROUNDING_HINT_RE =
  /(?:\bp\.\s*\d|\bpage\b|\bcit(?:e|ation)\b|\bevidence\b|\bground(?:ed|ing)\b|页码|原文|引用|证据|溯源)/i;

export function getSkillProtocolTemplate(): string {
  return `---
protocol: ${PAPERREAD_SKILL_PROTOCOL}
name: my-custom-skill
title_zh: 我的科研技能
subtitle_zh: 一句话说明核心用途（建议 15 字内）
description: 简述该技能的输入论文范围、分析逻辑与最终 Markdown 笔记产出。
note_kind: general
min_papers: 1
max_papers: 3
grill_enabled: true
input_label_zh: 补充关注点（可选）
input_placeholder_zh: 例如：重点关注某项实验指标或方法细节
quick_presets_zh:
  - 精简要点版
  - 深入推导版
---

# Role & Goal

You are a domain-expert academic researcher writing a concise, high-signal Markdown note in Chinese (preserving standard English technical terms) grounded strictly in the provided PaperRead Vault papers.

## Reading & Grounding Rules

- Base every claim, number, and comparison strictly on the provided paper text, parsed figures/tables, and user highlights.
- Cite page numbers inline as \`[ShortName, p.N](paperread://jump?paper=<paper_id>&page=N)\`.
- If a detail is missing or ambiguous in the provided excerpt, mark it honestly as unconfirmed rather than fabricating values.

## Output Structure & Style

- Choose organic headings driven by the paper's actual substance rather than generic numbered boilerplate.
- Adapt note length strictly to the paper's real information density; avoid filler summaries or repeating the same point across sections.
- Start with a concise \`# Title\` and output clean Markdown only (no outer code fence or YAML frontmatter).
`;
}

export function loadBundledSkillRawMarkdown(skillName: string): string {
  const candidates = [
    path.resolve(__dirname, '..', '..', 'skills', skillName, 'SKILL.md'),
    path.resolve(__dirname, '..', '..', 'plugin', 'skills', skillName, 'SKILL.md'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return fs.readFileSync(p, 'utf8');
    }
  }
  return '';
}

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\'/g, "'").trim();
  }
  return trimmed;
}

export function parseSkillFrontmatter(rawMarkdown: string): {
  hasFrontmatter: boolean;
  meta: Record<string, string | string[]>;
  body: string;
} {
  const normalized = rawMarkdown.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/.exec(normalized.trimStart());
  if (!match) {
    return { hasFrontmatter: false, meta: {}, body: normalized.trim() };
  }

  const fmText = match[1];
  const body = (match[2] || '').trim();
  const meta: Record<string, string | string[]> = {};
  const lines = fmText.split('\n');
  let activeListKey: string | null = null;

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith('#')) continue;

    if (activeListKey && /^\s+-\s+/.test(line)) {
      const item = unquoteYaml(line.replace(/^\s+-\s+/, ''));
      if (item) {
        const arr = Array.isArray(meta[activeListKey])
          ? (meta[activeListKey] as string[])
          : [];
        arr.push(item);
        meta[activeListKey] = arr;
      }
      continue;
    }

    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) {
      activeListKey = null;
      continue;
    }

    const key = kv[1].trim().toLowerCase();
    const val = kv[2].trim();
    if (!val) {
      meta[key] = [];
      activeListKey = key;
      continue;
    }
    activeListKey = null;

    if (val.startsWith('[') && val.endsWith(']')) {
      const items = val
        .slice(1, -1)
        .split(/[,，]/)
        .map((s) => unquoteYaml(s))
        .filter(Boolean);
      meta[key] = items;
    } else {
      meta[key] = unquoteYaml(val);
    }
  }

  return { hasFrontmatter: true, meta, body };
}

function getScalar(meta: Record<string, string | string[]>, key: string): string {
  const v = meta[key];
  if (Array.isArray(v)) return v.join(', ').trim();
  return typeof v === 'string' ? v.trim() : '';
}

function getStringList(meta: Record<string, string | string[]>, key: string): string[] {
  const v = meta[key];
  if (Array.isArray(v)) return v.map((s) => s.trim()).filter(Boolean);
  if (typeof v === 'string' && v.trim()) {
    return v
      .split(/[,，;；]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function buildBuiltinRawMarkdown(spec: ResearchSkillSpec): string {
  const bundled = loadBundledSkillRawMarkdown(spec.skillName);
  const parsed = parseSkillFrontmatter(bundled);
  const body = parsed.body || spec.descriptionZh;
  const presetsBlock =
    spec.quickPresetsZh.length > 0
      ? `quick_presets_zh:\n${spec.quickPresetsZh.map((p) => `  - ${p}`).join('\n')}`
      : '';
  const maxLine =
    typeof spec.maxPapers === 'number' ? `max_papers: ${spec.maxPapers}` : '';

  return [
    '---',
    `protocol: ${PAPERREAD_SKILL_PROTOCOL}`,
    `name: ${spec.id}`,
    `title_zh: ${spec.titleZh}`,
    `subtitle_zh: ${spec.subtitleZh}`,
    `description: ${spec.descriptionZh}`,
    `note_kind: ${spec.noteKind}`,
    `min_papers: ${spec.minPapers}`,
    maxLine,
    `grill_enabled: true`,
    `input_label_zh: ${spec.inputLabelZh}`,
    `input_placeholder_zh: ${spec.inputPlaceholderZh}`,
    presetsBlock,
    '---',
    '',
    body,
    '',
  ]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');
}

export function validateSkillMarkdown(
  rawMarkdown: string,
  options?: { sourceOverride?: SkillSourceKind }
): SkillValidationResult {
  const diagnostics: SkillValidationDiagnostic[] = [];
  const trimmed = (rawMarkdown || '').trim();

  if (!trimmed) {
    diagnostics.push({
      severity: 'error',
      code: 'EMPTY_CONTENT',
      message: '技能内容不能为空。',
    });
    return { valid: false, diagnostics };
  }

  const { hasFrontmatter, meta, body } = parseSkillFrontmatter(trimmed);
  if (!hasFrontmatter) {
    diagnostics.push({
      severity: 'error',
      code: 'MISSING_FRONTMATTER',
      message:
        '缺少协议规定的 YAML Frontmatter（需以 --- 包裹 name、title_zh、note_kind 等元字段）。可点击「AI 自动适配协议」一键补全。',
      field: 'frontmatter',
    });
  }

  const nameRaw = getScalar(meta, 'name').toLowerCase();
  const builtin = nameRaw ? BUILTIN_MAP.get(nameRaw) : undefined;

  if (!nameRaw) {
    diagnostics.push({
      severity: 'error',
      code: 'MISSING_NAME',
      message: 'Frontmatter 缺少必填字段 name（英文小写 slug，如 clinical-extract）。',
      field: 'name',
    });
  } else if (!SLUG_RE.test(nameRaw) || RESERVED_SLUGS.has(nameRaw)) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_SLUG',
      message: `技能标识 name="${nameRaw}" 不合法：仅允许 2–48 位小写字母、数字和连字符，且不能使用保留词。`,
      field: 'name',
    });
  }

  const titleZh =
    getScalar(meta, 'title_zh') ||
    getScalar(meta, 'title') ||
    builtin?.titleZh ||
    '';
  if (!titleZh) {
    diagnostics.push({
      severity: 'error',
      code: 'MISSING_TITLE_ZH',
      message: 'Frontmatter 缺少必填字段 title_zh（工作台展示的中文名称，如「实验指标抽取」）。',
      field: 'title_zh',
    });
  } else if (titleZh.length > 24) {
    diagnostics.push({
      severity: 'warning',
      code: 'LONG_TITLE_ZH',
      message: 'title_zh 超过 24 字，建议精简至 4–12 字以便卡片展示。',
      field: 'title_zh',
    });
  }

  const subtitleZh =
    getScalar(meta, 'subtitle_zh') ||
    builtin?.subtitleZh ||
    getScalar(meta, 'description').slice(0, 26);
  if (!getScalar(meta, 'subtitle_zh') && !builtin) {
    diagnostics.push({
      severity: 'warning',
      code: 'MISSING_SUBTITLE',
      message: '建议补充 subtitle_zh（15 字内短说明），让工作台卡片更直观。',
      field: 'subtitle_zh',
    });
  }

  const descriptionZh =
    getScalar(meta, 'description') ||
    builtin?.descriptionZh ||
    subtitleZh ||
    titleZh;
  if (!getScalar(meta, 'description') && !builtin) {
    diagnostics.push({
      severity: 'warning',
      code: 'MISSING_DESCRIPTION',
      message: '建议补充 description 说明该技能的适用场景与产出。',
      field: 'description',
    });
  }

  const noteKindRaw = getScalar(meta, 'note_kind') || builtin?.noteKind || 'general';
  let noteKind: NoteKind = 'general';
  if (VALID_NOTE_KINDS.has(noteKindRaw)) {
    noteKind = noteKindRaw as NoteKind;
  } else {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_NOTE_KIND',
      message: `note_kind="${noteKindRaw}" 不在协议允许值内（允许：${NOTE_KIND_ORDER.join(', ')}）。`,
      field: 'note_kind',
    });
  }

  const minPapersStr = getScalar(meta, 'min_papers');
  const maxPapersStr = getScalar(meta, 'max_papers');
  let minPapers = builtin?.minPapers ?? 1;
  let maxPapers: number | undefined = builtin?.maxPapers;

  if (minPapersStr !== '') {
    const parsedMin = Number(minPapersStr);
    if (!Number.isInteger(parsedMin) || parsedMin < 0 || parsedMin > 50) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_PAPER_BOUNDS',
        message: 'min_papers 必须为 0–50 之间的整数。',
        field: 'min_papers',
      });
    } else {
      minPapers = parsedMin;
    }
  }

  if (maxPapersStr !== '') {
    if (maxPapersStr === 'unlimited' || maxPapersStr === 'none' || maxPapersStr === 'null') {
      maxPapers = undefined;
    } else {
      const parsedMax = Number(maxPapersStr);
      if (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 50) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_PAPER_BOUNDS',
          message: 'max_papers 必须为 1–50 之间的整数（不限则留空）。',
          field: 'max_papers',
        });
      } else {
        maxPapers = parsedMax;
      }
    }
  }

  if (typeof maxPapers === 'number' && maxPapers < minPapers) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_PAPER_BOUNDS',
      message: `max_papers (${maxPapers}) 不能小于 min_papers (${minPapers})。`,
      field: 'max_papers',
    });
  }

  const grillStr = getScalar(meta, 'grill_enabled').toLowerCase();
  const grillEnabled =
    grillStr === 'false' || grillStr === '0' || grillStr === 'no' ? false : true;

  const nonWsBodyLen = body.replace(/\s+/g, '').length;
  if (nonWsBodyLen < 40) {
    diagnostics.push({
      severity: 'error',
      code: 'BODY_TOO_SHORT',
      message: '技能正文指令过短（需至少 40 个有效字符），请写清分析要求、格式或约束。',
      field: 'body',
    });
  } else if (body.length > 14_000) {
    diagnostics.push({
      severity: 'warning',
      code: 'BODY_VERY_LONG',
      message: '技能指令超过 14,000 字符，可能挤占论文原文上下文预算，建议精简。',
      field: 'body',
    });
  }

  // Runtime safety & compatibility checks
  for (const rule of UNSAFE_SHELL_PATTERNS) {
    if (rule.re.test(body)) {
      diagnostics.push({
        severity: 'error',
        code: 'UNSAFE_SHELL_COMMAND',
        message: `检测到不安全的系统命令指令（${rule.label}），PaperRead 技能协议禁止执行破坏性终端命令。`,
        field: 'body',
      });
    }
  }

  if (NON_MARKDOWN_OUTPUT_RE.test(trimmed)) {
    diagnostics.push({
      severity: 'error',
      code: 'NON_MARKDOWN_OUTPUT',
      message:
        '检测到要求输出 PDF/Word/PPT 等二进制格式；PaperRead 仅支持输出 Markdown 笔记并自动写入 notes/。',
      field: 'body',
    });
  }

  const foreignHits = FOREIGN_TOOL_PATTERNS.filter((p) => p.re.test(body)).map(
    (p) => p.label
  );
  if (foreignHits.length > 0) {
    diagnostics.push({
      severity: 'warning',
      code: 'FOREIGN_TOOL_DEPENDENCY',
      message: `正文提及插件内置引擎不可直接调用的外部能力（${foreignHits.join('、')}）；建议点击「AI 自动适配协议」改写为纯阅读推理与 Markdown 输出指令。`,
      field: 'body',
    });
  }

  if (nonWsBodyLen >= 40 && !GROUNDING_HINT_RE.test(body)) {
    diagnostics.push({
      severity: 'warning',
      code: 'MISSING_GROUNDING_RULE',
      message: '建议在正文中加入页码溯源或证据核验要求（如 [短名, p.N]），避免模型脱离原文编造。',
      field: 'body',
    });
  }

  const hasError = diagnostics.some((d) => d.severity === 'error');
  if (hasError) {
    return { valid: false, diagnostics };
  }

  const noteDir = NOTE_KIND_META[noteKind]?.dir;
  const outputDir = noteDir ? `notes/${noteDir}` : 'notes';
  const scope: 'single' | 'multi' | 'any' =
    maxPapers === 1 ? 'single' : minPapers >= 2 ? 'multi' : 'any';

  const source: SkillSourceKind =
    options?.sourceOverride ||
    (builtin ? 'builtin-overridden' : 'custom');

  const parsedSpec: CustomSkillRecord = {
    id: nameRaw as ResearchSkillId,
    skillName: nameRaw,
    titleZh,
    shortLabelZh: titleZh.slice(0, 8),
    subtitleZh: subtitleZh || descriptionZh.slice(0, 22),
    descriptionZh,
    noteKind,
    outputDir,
    scope,
    minPapers,
    maxPapers,
    grillEnabled,
    grillRoundsHintZh: grillEnabled ? '1–3 轮确认' : '直出',
    inputLabelZh:
      getScalar(meta, 'input_label_zh') ||
      builtin?.inputLabelZh ||
      '补充要求（可选）',
    inputPlaceholderZh:
      getScalar(meta, 'input_placeholder_zh') ||
      builtin?.inputPlaceholderZh ||
      '可输入重点关注的问题、章节或输出侧重（可留空）',
    quickPresetsZh:
      getStringList(meta, 'quick_presets_zh').length > 0
        ? getStringList(meta, 'quick_presets_zh').slice(0, 5)
        : builtin?.quickPresetsZh || [],
    source,
    rawMarkdown: trimmed,
    body,
  };

  return { valid: true, diagnostics, parsedSpec };
}

export class SkillStore {
  private vaultPath: string;

  constructor(vaultPath: string) {
    this.vaultPath = vaultPath;
  }

  switchVault(nextVaultPath: string): void {
    this.vaultPath = nextVaultPath;
  }

  getSkillsDir(): string {
    return path.join(this.vaultPath, '.paperread', 'skills');
  }

  private getSkillFilePath(skillId: string): string {
    return path.join(this.getSkillsDir(), skillId, 'SKILL.md');
  }

  listAllSkills(): CustomSkillRecord[] {
    const dir = this.getSkillsDir();
    const userSkillsById = new Map<string, CustomSkillRecord>();

    if (fs.existsSync(dir)) {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        entries = [];
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const skillFile = path.join(dir, entry.name, 'SKILL.md');
        if (!fs.existsSync(skillFile)) continue;
        try {
          const raw = fs.readFileSync(skillFile, 'utf8');
          const stat = fs.statSync(skillFile);
          const isBuiltinOverride = BUILTIN_MAP.has(entry.name);
          const validated = validateSkillMarkdown(raw, {
            sourceOverride: isBuiltinOverride ? 'builtin-overridden' : 'custom',
          });
          if (validated.valid && validated.parsedSpec) {
            userSkillsById.set(validated.parsedSpec.id, {
              ...validated.parsedSpec,
              updatedAt: stat.mtime.toISOString(),
            });
          }
        } catch {
          // skip unreadable custom skill
        }
      }
    }

    const result: CustomSkillRecord[] = [];
    for (const builtin of RESEARCH_SKILLS) {
      const override = userSkillsById.get(builtin.id);
      if (override) {
        result.push(override);
        userSkillsById.delete(builtin.id);
      } else {
        const raw = buildBuiltinRawMarkdown(builtin);
        const parsed = parseSkillFrontmatter(raw);
        result.push({
          ...builtin,
          grillEnabled: true,
          source: 'builtin',
          rawMarkdown: raw,
          body: parsed.body,
        });
      }
    }

    const customOnly = Array.from(userSkillsById.values()).sort((a, b) =>
      (b.updatedAt || '').localeCompare(a.updatedAt || '')
    );
    return [...result, ...customOnly];
  }

  getSkill(id: ResearchSkillId): CustomSkillRecord | undefined {
    return this.listAllSkills().find((s) => s.id === id);
  }

  getSkillInstructions(id: ResearchSkillId): string {
    const rec = this.getSkill(id);
    if (rec?.body) return rec.body;
    const raw = loadBundledSkillRawMarkdown(id);
    return parseSkillFrontmatter(raw).body;
  }

  saveSkill(rawMarkdown: string): {
    skill: CustomSkillRecord;
    validation: SkillValidationResult;
  } {
    const validation = validateSkillMarkdown(rawMarkdown);
    if (!validation.valid || !validation.parsedSpec) {
      const firstErr = validation.diagnostics.find((d) => d.severity === 'error');
      throw new Error(
        firstErr?.message || '技能未通过 PaperRead 协议校验，请修复错误后再保存。'
      );
    }

    const spec = validation.parsedSpec;
    const skillDir = path.join(this.getSkillsDir(), spec.id);
    fs.mkdirSync(skillDir, { recursive: true });
    const targetFile = this.getSkillFilePath(spec.id);
    writeFileAtomicSync(targetFile, `${spec.rawMarkdown.trim()}\n`);

    const saved: CustomSkillRecord = {
      ...spec,
      updatedAt: new Date().toISOString(),
    };
    return { skill: saved, validation };
  }

  deleteOrResetSkill(skillId: string): {
    action: 'reset' | 'deleted';
    skillId: string;
  } {
    if (!SLUG_RE.test(skillId)) {
      throw new Error(`Invalid skill ID: ${skillId}`);
    }
    const skillDir = path.join(this.getSkillsDir(), skillId);
    if (fs.existsSync(skillDir)) {
      fs.rmSync(skillDir, { recursive: true, force: true });
    }
    const isBuiltin = BUILTIN_MAP.has(skillId);
    return {
      action: isBuiltin ? 'reset' : 'deleted',
      skillId,
    };
  }
}

function stripOuterFence(raw: string): string {
  const t = raw.trim();
  const m = /^```(?:markdown|md|yaml)?\s*\n([\s\S]*?)\n```\s*$/i.exec(t);
  return m ? m[1].trim() : t;
}

function parseCreatorQuestionsJson(raw: string): SkillInterviewQuestion[] {
  const cleaned = raw.trim();
  const jsonMatch =
    cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ||
    cleaned.match(/\{[\s\S]*\}/)?.[0] ||
    cleaned;
  try {
    const parsed = JSON.parse(jsonMatch) as {
      questions?: Array<{
        id?: string;
        question?: string;
        options?: string[];
        multiSelect?: boolean;
      }>;
    };
    if (Array.isArray(parsed.questions) && parsed.questions.length > 0) {
      const valid = parsed.questions
        .filter(
          (q) =>
            typeof q.question === 'string' &&
            q.question.trim().length > 0 &&
            Array.isArray(q.options) &&
            q.options.length >= 2
        )
        .slice(0, 3)
        .map((q, idx) => ({
          id: q.id || `q${idx + 1}`,
          question: q.question!.trim(),
          options: q.options!.map((o) => String(o).trim()).filter(Boolean).slice(0, 4),
          multiSelect: Boolean(q.multiSelect),
          allowCustom: true,
        }));
      if (valid.length > 0) return valid;
    }
  } catch {
    // fall through
  }

  return [
    {
      id: 'q1',
      question: '这个技能通常一次处理几篇论文？',
      options: [
        '单篇精析（1 篇论文）(Recommended)',
        '多篇对比/汇总（2 篇及以上）',
        '不限篇数（0 篇或多篇皆可）',
      ],
      allowCustom: true,
    },
    {
      id: 'q2',
      question: '期望生成的笔记风格与篇幅是？',
      options: [
        '结构紧凑、直给结论与关键数据表 (Recommended)',
        '深度详尽、附公式/方法拆解与批判思考',
        '面向组会/汇报的要点讲稿风格',
      ],
      allowCustom: true,
    },
    {
      id: 'q3',
      question: '运行这个技能前是否需要 AI 先向你追问 1–2 个聚焦问题？',
      options: [
        '需要（按论文内容动态追问再生成）(Recommended)',
        '不需要（点击后按固定流程直接生成）',
      ],
      allowCustom: false,
    },
  ];
}

export async function prepareSkillCreatorInterview(params: {
  settings: PluginSettings;
  goal: string;
  existingSkills: CustomSkillRecord[];
}): Promise<{ questions: SkillInterviewQuestion[]; providerUsed: string }> {
  const existingNames = params.existingSkills
    .map((s) => `${s.id} (${s.titleZh})`)
    .join(', ');

  const systemPrompt = [
    'You are the PaperRead Skill Architect helping a researcher design a custom PaperRead Skill (protocol: paperread-skill/v1).',
    'Generate 2 to 3 sharp, concrete clarifying questions in Chinese so we can author a high-precision, zero-fluff SKILL.md tailored to the user\'s workflow.',
    'Each question must have 2 to 4 concise Chinese options with the best option first and suffixed with "(Recommended)".',
    'Focus on: paper scope (1 vs multi), concrete analytical dimensions/tables/checklists required, and output tone/depth.',
    'Output STRICT JSON ONLY:',
    '{"questions":[{"id":"q1","question":"...","options":["... (Recommended)","..."],"multiSelect":false}]}',
  ].join('\n');

  const userPrompt = [
    `User's natural-language skill goal:\n${params.goal.trim()}`,
    `Existing skills in Vault (avoid duplicating IDs): ${existingNames}`,
  ].join('\n\n');

  const completion = await runAiCompletion({
    settings: params.settings,
    systemPrompt,
    userPrompt,
    shortDirective:
      'Read the skill design goal on stdin and output ONLY the strict JSON object {"questions":[...]}.',
    timeoutMs: 45_000,
  });

  return {
    questions: parseCreatorQuestionsJson(completion.text),
    providerUsed: completion.providerLabel,
  };
}

const PROTOCOL_AUTHORING_SPEC = `
PaperRead Skill Protocol v1 (MUST FOLLOW STRICTLY):
1. File MUST begin with a valid YAML frontmatter block delimited by --- ... --- containing:
   - protocol: ${PAPERREAD_SKILL_PROTOCOL}
   - name: unique lowercase slug (2-48 chars, [a-z0-9-], e.g. clinical-endpoint-audit)
   - title_zh: concise Chinese title (4-12 chars)
   - subtitle_zh: crisp Chinese subtitle (<= 16 chars)
   - description: concise 1-sentence Chinese description
   - note_kind: one of (${NOTE_KIND_ORDER.join(', ')})
   - min_papers: integer 0..50
   - max_papers: integer >= min_papers (omit if unlimited)
   - grill_enabled: true or false
   - input_label_zh: concise Chinese label for optional user focus input
   - input_placeholder_zh: helpful Chinese placeholder
   - quick_presets_zh: 2-3 short Chinese preset chips as a YAML list
2. Markdown body (instructions for the AI executing this skill):
   - Write crisp, concrete English instructions that deliver Chinese notes (preserving standard English technical terms), anti-AI-slop, proportional length, organic headings driven by paper content (never generic 4-part boilerplate).
   - MUST include strict grounding & inline citation rule: [ShortName, p.N](paperread://jump?paper=<paper_id>&page=N) and honest [未在原文确认] markers when info is absent.
   - PaperRead executes the skill by piping paper text, parsed figures/tables, and user highlights via stdin and saving the returned Markdown directly to notes/<note_kind>/. Therefore NEVER instruct the model to run shell/bash/python commands, invoke external MCP tools, or output binary files (.pdf/.docx/.pptx).
   - Where parsed regions exist, encourage inline figure embeds: ![Figure X](paperread://region?paper=<paper_id>&id=<region_id>).
3. Output ONLY the raw SKILL.md document starting with --- (no conversational preamble, no outer \`\`\`markdown fence).
`.trim();

export async function generateSkillFromInterview(params: {
  settings: PluginSettings;
  goal: string;
  answers?: SkillInterviewAnswer[];
  existingSkills: CustomSkillRecord[];
}): Promise<{
  rawMarkdown: string;
  validation: SkillValidationResult;
  providerUsed: string;
}> {
  const existingIds = params.existingSkills.map((s) => s.id).join(', ');
  const answerLines = (params.answers || []).map((a, idx) => {
    const chosen = a.selected.join('；');
    const extra = a.customText?.trim() ? `（补充：${a.customText.trim()}）` : '';
    return `Q${idx + 1}: ${a.question}\nA${idx + 1}: ${chosen || '默认推荐'}${extra}`;
  });

  const userPrompt = [
    `User Skill Goal:\n${params.goal.trim()}`,
    answerLines.length > 0 ? `User /grill-me Answers:\n${answerLines.join('\n')}` : '',
    `Existing Skill IDs (choose a brand-new unique slug for name): ${existingIds}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const completion = await runAiCompletion({
    settings: params.settings,
    systemPrompt: `You are the PaperRead Skill Architect. Author a production-grade SKILL.md strictly conforming to:\n\n${PROTOCOL_AUTHORING_SPEC}`,
    userPrompt,
    shortDirective:
      'Read the user skill goal and answers on stdin, and output ONLY the complete, valid SKILL.md starting with ---.',
    timeoutMs: 90_000,
  });

  const rawMarkdown = stripOuterFence(completion.text);
  const validation = validateSkillMarkdown(rawMarkdown);
  return {
    rawMarkdown,
    validation,
    providerUsed: completion.providerLabel,
  };
}

export async function adaptExternalSkillWithAi(params: {
  settings: PluginSettings;
  rawMarkdown: string;
  validation: SkillValidationResult;
  existingSkills: CustomSkillRecord[];
}): Promise<{
  rawMarkdown: string;
  validation: SkillValidationResult;
  providerUsed: string;
}> {
  const diagText = params.validation.diagnostics
    .map((d) => `- [${d.severity.toUpperCase()}] (${d.code}) ${d.message}`)
    .join('\n');

  const userPrompt = [
    'Original external SKILL.md to adapt:',
    '<<<ORIGINAL_SKILL>>>',
    params.rawMarkdown.slice(0, 18_000),
    '<<<END_ORIGINAL_SKILL>>>',
    diagText ? `Protocol diagnostics to resolve:\n${diagText}` : '',
    `Existing Skill IDs in Vault: ${params.existingSkills.map((s) => s.id).join(', ')}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const completion = await runAiCompletion({
    settings: params.settings,
    systemPrompt: [
      'You adapt external academic/research SKILL.md files to strictly comply with PaperRead Skill Protocol v1.',
      'Preserve the original skill\'s intellectual rigor, domain criteria, and analytical depth, while fixing all frontmatter fields, removing incompatible external shell/python/foreign-tool instructions, and adapting citations/figures to PaperRead conventions.',
      '',
      PROTOCOL_AUTHORING_SPEC,
    ].join('\n'),
    userPrompt,
    shortDirective:
      'Read the external SKILL.md and protocol diagnostics on stdin, and output ONLY the adapted, compliant SKILL.md starting with ---.',
    timeoutMs: 90_000,
  });

  const adapted = stripOuterFence(completion.text);
  const validation = validateSkillMarkdown(adapted);
  return {
    rawMarkdown: adapted,
    validation,
    providerUsed: completion.providerLabel,
  };
}
