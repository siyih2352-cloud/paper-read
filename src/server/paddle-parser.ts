import fs from 'node:fs';
import path from 'node:path';
import type {
  MarkRect,
  PaperLayout,
  PaperRegion,
  ParserConfig,
  RegionKind,
} from '../shared/types.js';
import { writeFileAtomicSync } from './fs-atomic.js';
import {
  appendPanelSuffixToLabel,
  extractStandalonePanelLetter,
  formatPanelLetters,
  hasExplicitPanelSuffix,
  parseCanonicalRefLabel,
} from '../shared/figure-label.js';

export { parseCanonicalRefLabel };

export const BAIDU_PADDLE_JOBS_URL = 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs';

export interface PaddleJobSubmitResult {
  jobId: string;
  model: string;
}

export interface PaddleJobPollResult {
  state: 'pending' | 'running' | 'success' | 'failed';
  extractedPages?: number;
  totalPages?: number;
  jsonlUrl?: string;
  errorMsg?: string;
}

interface RawPaddleBlock {
  block_id?: number;
  block_order?: number;
  block_label?: string;
  block_bbox?: number[];
  block_content?: string;
}

interface RawPaddlePageResult {
  prunedResult?: {
    width?: number;
    height?: number;
    page_index?: number;
    parsing_res_list?: RawPaddleBlock[];
  };
  markdown?: {
    text?: string;
    images?: Record<string, string>;
  };
  outputImages?: Record<string, string>;
  inputImage?: string;
}

const FETCH_TIMEOUT_MS = 60_000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function submitPaddleOcrJob(
  pdfAbsPath: string,
  config: ParserConfig
): Promise<PaddleJobSubmitResult> {
  const token = config.accessToken?.trim();
  if (!token) {
    throw new Error(
      '尚未配置百度 AI Studio Access Token，请先在「设置 → 页面版面解析」中填入 Token。'
    );
  }
  if (!fs.existsSync(pdfAbsPath)) {
    throw new Error(`PDF file not found: ${pdfAbsPath}`);
  }

  const model = config.model?.trim() || 'PaddleOCR-VL-1.5';
  const buf = fs.readFileSync(pdfAbsPath);
  const filename = path.basename(pdfAbsPath);

  const form = new FormData();
  form.append('model', model);
  form.append(
    'optionalPayload',
    JSON.stringify({
      useDocOrientationClassify: false,
      useDocUnwarping: false,
      useChartRecognition: Boolean(config.useChartRecognition),
    })
  );
  form.append('file', new Blob([buf], { type: 'application/pdf' }), filename);

  const res = await fetchWithTimeout(
    BAIDU_PADDLE_JOBS_URL,
    {
      method: 'POST',
      headers: {
        Authorization: `bearer ${token}`,
      },
      body: form,
    },
    120_000
  );

  const text = await res.text();
  if (!res.ok) {
    throw new Error(
      `百度 PaddleOCR 提交解析失败 (HTTP ${res.status}): ${text.slice(0, 260)}`
    );
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`百度 PaddleOCR 返回非 JSON 响应: ${text.slice(0, 200)}`);
  }

  const data = (parsed.data as Record<string, unknown> | undefined) || parsed;
  const jobId =
    (typeof data.jobId === 'string' && data.jobId) ||
    (typeof data.job_id === 'string' && data.job_id) ||
    (typeof data.id === 'string' && data.id) ||
    '';

  if (!jobId) {
    const errMsg =
      (typeof parsed.msg === 'string' && parsed.msg) ||
      (typeof parsed.message === 'string' && parsed.message) ||
      text.slice(0, 200);
    throw new Error(`百度 PaddleOCR 未返回 jobId：${errMsg}`);
  }

  return { jobId, model };
}

export async function pollPaddleOcrJob(
  jobId: string,
  token: string
): Promise<PaddleJobPollResult> {
  const res = await fetchWithTimeout(
    `${BAIDU_PADDLE_JOBS_URL}/${encodeURIComponent(jobId)}`,
    {
      method: 'GET',
      headers: {
        Authorization: `bearer ${token.trim()}`,
      },
    },
    25_000
  );

  const text = await res.text();
  if (!res.ok) {
    throw new Error(
      `查询百度解析任务状态失败 (HTTP ${res.status}): ${text.slice(0, 240)}`
    );
  }

  const parsed = JSON.parse(text) as Record<string, unknown>;
  const info = (parsed.data as Record<string, unknown> | undefined) || parsed;
  const rawState = String(info.state || info.status || '').toLowerCase();
  const progress = (info.extractProgress || info.progress || {}) as Record<
    string,
    unknown
  >;

  const extractedPages =
    typeof progress.extractedPages === 'number'
      ? progress.extractedPages
      : undefined;
  const totalPages =
    typeof progress.totalPages === 'number' ? progress.totalPages : undefined;

  if (rawState === 'success' || rawState === 'done' || rawState === 'completed') {
    const resultUrlObj = (info.resultUrl || {}) as Record<string, unknown>;
    const jsonlUrl =
      (typeof resultUrlObj.jsonUrl === 'string' && resultUrlObj.jsonUrl) ||
      (typeof resultUrlObj.jsonlUrl === 'string' && resultUrlObj.jsonlUrl) ||
      (typeof info.jsonlUrl === 'string' && info.jsonlUrl) ||
      (typeof info.jsonUrl === 'string' && info.jsonUrl) ||
      '';
    return {
      state: 'success',
      extractedPages,
      totalPages,
      jsonlUrl,
    };
  }

  if (rawState === 'failed' || rawState === 'error' || rawState === 'cancelled') {
    return {
      state: 'failed',
      extractedPages,
      totalPages,
      errorMsg:
        String(info.errorMsg || info.error_msg || info.message || '解析任务失败'),
    };
  }

  return {
    state: rawState === 'running' || rawState === 'processing' ? 'running' : 'pending',
    extractedPages,
    totalPages,
  };
}

export async function downloadPaddleJsonl(jsonlUrl: string): Promise<string> {
  // Pre-signed BOS/OSS URLs must NOT receive Authorization header
  const res = await fetchWithTimeout(jsonlUrl, { method: 'GET' }, 120_000);
  if (!res.ok) {
    throw new Error(`下载解析结果 JSONL 失败 (HTTP ${res.status})`);
  }
  return res.text();
}

export function classifyBlockLabel(rawLabel: string): RegionKind {
  const l = (rawLabel || '').toLowerCase().trim();
  if (['image', 'figure', 'chart', 'seal', 'picture'].includes(l)) return 'figure';
  if (['table'].includes(l)) return 'table';
  if (['formula', 'display_formula', 'equation', 'inline_formula', 'formula_number'].includes(l)) {
    return 'formula';
  }
  if (['doc_title', 'paragraph_title', 'title', 'section_title', 'abstract_title'].includes(l)) {
    return 'heading';
  }
  if (['figure_title', 'table_title', 'chart_title', 'caption', 'figure_caption', 'table_caption'].includes(l)) {
    return 'caption';
  }
  if (
    [
      'text',
      'abstract',
      'content',
      'list',
      'reference',
      'reference_content',
      'footnote',
      'algorithm',
      'vision_footnote',
    ].includes(l)
  ) {
    return 'paragraph';
  }
  return 'other';
}

/**
 * Scan paragraph text for figure/table mentions like "Figure 2A", "Fig. 3", "Table 1", "图 2".
 */
export function extractTextReferences(
  text: string
): Array<{ label: string; refKey: string }> {
  const found = new Map<string, string>();
  const patterns: Array<{ re: RegExp; prefix: string }> = [
    { re: /\bExtended\s+Data\s+(?:Figures?|Figs?\.?)\s*([S]?\d+[A-Za-z]?)/gi, prefix: 'ext-fig' },
    { re: /\bSupplementary\s+(?:Figures?|Figs?\.?)\s*([S]?\d+[A-Za-z]?)/gi, prefix: 'supp-fig' },
    { re: /\bSupplementary\s+Tables?\s*([S]?\d+[A-Za-z]?)/gi, prefix: 'supp-table' },
    { re: /\b(?:Figures?|Figs?\.?)\s*([S]?\d+[A-Za-z]?)/gi, prefix: 'fig' },
    { re: /\b(?:Tables?|Tabs?\.?)\s*([S]?\d+[A-Za-z]?)/gi, prefix: 'table' },
    { re: /图\s*(\d+)/g, prefix: 'fig' },
    { re: /表\s*(\d+)/g, prefix: 'table' },
  ];

  for (const { re, prefix } of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const fullLabel = m[0].replace(/\s+/g, ' ').trim();
      const numPart = m[1].replace(/[A-Za-z]+$/, '').toLowerCase();
      if (!numPart) continue;
      const key = `${prefix}:${numPart}`;
      if (!found.has(key)) {
        found.set(key, fullLabel);
      }
    }
  }

  return [...found.entries()].map(([refKey, label]) => ({ label, refKey }));
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function normalizeBbox(
  bbox: number[] | undefined,
  pageW: number,
  pageH: number
): MarkRect {
  if (!Array.isArray(bbox) || bbox.length < 4 || pageW <= 0 || pageH <= 0) {
    return { x: 0, y: 0, w: 0, h: 0 };
  }
  const [x1, y1, x2, y2] = bbox;
  const x = clamp01(x1 / pageW);
  const y = clamp01(y1 / pageH);
  const xMax = clamp01(x2 / pageW);
  const yMax = clamp01(y2 / pageH);
  return {
    x,
    y,
    w: Math.max(0.005, xMax - x),
    h: Math.max(0.005, yMax - y),
  };
}

function bboxCenterDist(a: MarkRect, b: MarkRect): number {
  const ax = a.x + a.w / 2;
  const ay = a.y + a.h / 2;
  const bx = b.x + b.w / 2;
  const by = b.y + b.h / 2;
  // Weight vertical proximity higher than horizontal offset for captions
  const dx = Math.abs(ax - bx);
  const dy =
    a.y + a.h < b.y
      ? b.y - (a.y + a.h)
      : b.y + b.h < a.y
        ? a.y - (b.y + b.h)
        : Math.abs(ay - by) * 0.25;
  return dy * 2.2 + dx * 0.6;
}

async function saveRegionImage(
  source: string,
  destAbsPath: string
): Promise<boolean> {
  try {
    fs.mkdirSync(path.dirname(destAbsPath), { recursive: true });
    if (/^https?:\/\//i.test(source)) {
      const res = await fetchWithTimeout(source, { method: 'GET' }, 30_000);
      if (!res.ok) return false;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength < 64) return false;
      writeFileAtomicSync(destAbsPath, buf);
      return true;
    }
    const b64 = source.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
    const buf = Buffer.from(b64, 'base64');
    if (buf.byteLength < 64) return false;
    writeFileAtomicSync(destAbsPath, buf);
    return true;
  } catch {
    return false;
  }
}

function extractPagesFromJsonl(jsonlText: string): RawPaddlePageResult[] {
  const pages: RawPaddlePageResult[] = [];
  const lines = jsonlText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const resultObj = (obj.result as Record<string, unknown> | undefined) || obj;
    const layoutList = resultObj.layoutParsingResults;
    if (Array.isArray(layoutList)) {
      for (const item of layoutList) {
        if (item && typeof item === 'object') {
          pages.push(item as RawPaddlePageResult);
        }
      }
    } else if (resultObj.prunedResult || resultObj.markdown) {
      pages.push(resultObj as unknown as RawPaddlePageResult);
    }
  }
  return pages;
}

function unionBboxes(boxes: MarkRect[]): MarkRect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of boxes) {
    if (b.w <= 0 || b.h <= 0) continue;
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.w > maxX) maxX = b.x + b.w;
    if (b.y + b.h > maxY) maxY = b.y + b.h;
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 0, h: 0 };
  // Add tiny padding so figure axes & sub-panel labels aren't clipped tightly
  const padX = 0.008;
  const padY = 0.008;
  const x = clamp01(minX - padX);
  const y = clamp01(minY - padY);
  const x2 = clamp01(maxX + padX);
  const y2 = clamp01(maxY + padY);
  return { x, y, w: Math.max(0.01, x2 - x), h: Math.max(0.01, y2 - y) };
}

function isTinyDecorativeVisual(r: PaperRegion): boolean {
  const area = r.bbox.w * r.bbox.h;
  if (area < 0.0022) return true;
  // Tiny running header / footer publisher badges
  if ((r.bbox.y < 0.045 || r.bbox.y > 0.92) && r.bbox.h < 0.045) return true;
  return false;
}

function isShortPanelLetter(text: string): boolean {
  const t = text.trim();
  return /^[A-Za-z0-9]{1,2}$/.test(t) || /^\([A-Za-z]\)$/.test(t);
}

function stripTrailingCitationMarkers(text: string): string {
  return text
    .trim()
    .replace(/\s*\$\s*\^\{[^}]+\}\s*\$\s*$/g, '')
    .replace(/\s*\[\d+(?:\s*[-–,]\s*\d+)*\]\s*$/g, '')
    .replace(/\s*\(\d+(?:\s*[-–,]\s*\d+)*\)\s*$/g, '')
    .replace(/["'”’\)\]]+$/g, '')
    .trim();
}

function looksLikeParagraphContinuation(prev: PaperRegion, next: PaperRegion): boolean {
  const prevRaw = prev.content.trim();
  const nextRaw = next.content.trim();
  if (prevRaw.length < 20 || nextRaw.length < 15) return false;
  // Never merge references or captions
  if (prev.rawLabel === 'reference_content' || next.rawLabel === 'reference_content') {
    return false;
  }
  if (parseCanonicalRefLabel(nextRaw) !== null) return false;

  // Case 1: prev ends with hyphenated word split
  if (/[a-zA-Z]-$/.test(prevRaw) && /^[a-z]/.test(nextRaw)) {
    return true;
  }

  const prevClean = stripTrailingCitationMarkers(prevRaw);
  const endsWithSentencePunct = /[.!?。！？:]$/.test(prevClean);
  if (endsWithSentencePunct) return false;

  // Next starts with lowercase letter, continuation punctuation, or Greek/math symbol
  const startsContinuation =
    /^[a-z,;)\]]/.test(nextRaw) ||
    /^(?:and|or|but|that|which|where|with|from|to|in|of|for|by|as|than|were|was|is|are|had|have|has)\b/i.test(
      nextRaw
    );
  if (startsContinuation) return true;

  // Also handle uppercase acronym/proper-noun continuation mid-sentence when prev ends with
  // a clear preposition/conjunction/article/comma (e.g. "observed in" + "COPD patients")
  if (/(?:,|\b(?:in|of|for|with|and|or|to|from|by|as|at|the|a|an|that|which|between|among|including|such as))$/i.test(prevClean)) {
    return true;
  }

  return false;
}

/**
 * Post-process parsed regions into v2 Agentero-grade layout:
 *  1. Detect real canonical Figure/Table captions across all block labels (figure_title/text/abstract).
 *  2. Group multi-panel Figure/Table fragments into ONE clean unified Figure/Table region per plate,
 *     supporting both same-page captions and next-page-top captions (common in JCI/Nature/Cell).
 *  3. Link cross-column and cross-page continued paragraphs into logical groups.
 *  4. Resolve all in-text Figure/Table references to the grouped regions.
 */
export function normalizePaperLayout(input: PaperLayout): PaperLayout {
  const rawRegions = (input.regions || []).map((r) => ({
    ...r,
    continuedFrom: undefined,
    continuedTo: undefined,
    logicalGroupId: undefined,
    refs: undefined,
  }));

  // 1. Identify canonical captions (length >= 12 so single-letter "A", "B" panel markers are ignored)
  interface CaptionCandidate {
    region: PaperRegion;
    kind: 'figure' | 'table';
    refKey: string;
    label: string;
  }

  const captions: CaptionCandidate[] = [];
  const captionRegionIds = new Set<string>();

  for (const r of rawRegions) {
    if (r.kind === 'other' || r.kind === 'figure' || r.kind === 'table') continue;
    const text = (r.content || '').trim();
    if (text.length < 12) continue;
    const parsed = parseCanonicalRefLabel(text);
    if (!parsed) continue;
    // Skip regular body prose that merely starts with "Figure 2 shows..." unless it's a real caption
    // (real captions have "Figure 2." / "Figure 2B." / "Figure 2 (B):" / "Figure 2 (continued)" or are labeled figure_title/table_title)
    const cleanCaptionStart = text.replace(/[*_`#]+/g, '').trim();
    const isCaptionPunct =
      /^(?:Extended\s+Data\s+|Supplement(?:ary|al)\s+)?(?:Figure|Fig\.?|Table|Tab\.?|图|表)\s*[S]?\d+(?:[A-La-l](?![A-Za-z])(?:\s*(?:[-–—]|,|&)\s*[A-La-l](?![A-Za-z]))*|\s*\(\s*(?:[A-La-l](?:\s*(?:[-–—]|,|&)\s*[A-La-l])*|cont(?:inued|\.?))\s*\))?\s*[.:|—–-]/i.test(
        cleanCaptionStart
      ) ||
      /^(?:Extended\s+Data\s+|Supplement(?:ary|al)\s+)?(?:Figure|Fig\.?|图)\s*[S]?\d+\s*\(\s*cont(?:inued|\.?)\s*\)/i.test(
        cleanCaptionStart
      );
    if (!isCaptionPunct && r.kind !== 'caption') continue;

    const targetKind: 'figure' | 'table' = parsed.refKey.includes('table')
      ? 'table'
      : 'figure';
    r.kind = 'caption';
    captions.push({
      region: r,
      kind: targetKind,
      refKey: parsed.refKey,
      label: parsed.label,
    });
    captionRegionIds.add(r.id);
  }

  // 2. Separate visual figure/table fragments from non-visual regions
  const nonVisualRegions: PaperRegion[] = [];
  const figureFragmentsByPage = new Map<number, PaperRegion[]>();
  const tableFragmentsByPage = new Map<number, PaperRegion[]>();
  const subPanelLabelsByPage = new Map<number, PaperRegion[]>();

  for (const r of rawRegions) {
    if (r.kind === 'figure') {
      if (isTinyDecorativeVisual(r)) continue;
      const list = figureFragmentsByPage.get(r.page) || [];
      list.push(r);
      figureFragmentsByPage.set(r.page, list);
    } else if (r.kind === 'table') {
      if (isTinyDecorativeVisual(r)) continue;
      const list = tableFragmentsByPage.get(r.page) || [];
      list.push(r);
      tableFragmentsByPage.set(r.page, list);
    } else if (
      !captionRegionIds.has(r.id) &&
      ((r.kind === 'caption' && isShortPanelLetter(r.content)) ||
        ((r.kind === 'paragraph' || r.kind === 'heading') &&
          extractStandalonePanelLetter(r.content) !== null &&
          r.bbox.w < 0.065 &&
          r.bbox.h < 0.055))
    ) {
      // Single-letter sub-panel markers like "A", "B", "C" belong to the figure plate, not standalone captions
      const list = subPanelLabelsByPage.get(r.page) || [];
      list.push(r);
      subPanelLabelsByPage.set(r.page, list);
    } else {
      nonVisualRegions.push(r);
    }
  }

  const mergedVisuals: PaperRegion[] = [];
  const usedCaptions = new Set<string>();
  const claimedFigurePages = new Set<number>();
  const usedFigureFallbackNums = new Set<number>();
  for (const c of captions) {
    if (c.kind === 'figure') {
      const m = /:(\d+)$/.exec(c.refKey);
      if (m) usedFigureFallbackNums.add(Number(m[1]));
    }
  }
  const nextFallbackFigureNum = (): number => {
    let n = 1;
    while (usedFigureFallbackNums.has(n)) n++;
    usedFigureFallbackNums.add(n);
    return n;
  };

  // Helper to collect nearby uppercase sub-panel letters (A..L) positioned around a figure's fragments
  const collectNearbyPanelLetters = (
    page: number,
    fragments: PaperRegion[]
  ): { boxes: MarkRect[]; letters: string[] } => {
    const prelim = unionBboxes(fragments.map((f) => f.bbox));
    const panelBlocks = subPanelLabelsByPage.get(page) || [];
    const boxes: MarkRect[] = [];
    const letters: string[] = [];
    for (const pl of panelBlocks) {
      const nearX = pl.bbox.x >= prelim.x - 0.06 && pl.bbox.x <= prelim.x + prelim.w + 0.06;
      const nearY = pl.bbox.y >= prelim.y - 0.05 && pl.bbox.y <= prelim.y + prelim.h + 0.04;
      if (!nearX || !nearY) continue;
      boxes.push(pl.bbox);
      const letter = extractStandalonePanelLetter(pl.content);
      if (letter) letters.push(letter);
    }
    return { boxes, letters };
  };

  // Helper to build one unified Figure region from fragments + optional caption
  const buildUnifiedVisual = (
    kind: 'figure' | 'table',
    page: number,
    fragments: PaperRegion[],
    cap: CaptionCandidate | null,
    fallbackIndex: number,
    inheritedParent?: { label: string; refKey: string } | null
  ): PaperRegion => {
    const boxes = fragments.map((f) => f.bbox);
    let detectedPanelSuffix = '';

    // Include sub-panel letter labels (A, B, C...) on this page that sit near the visual cluster
    if (kind === 'figure') {
      const nearby = collectNearbyPanelLetters(page, fragments);
      for (const b of nearby.boxes) boxes.push(b);
      if (nearby.letters.length > 0) {
        detectedPanelSuffix = formatPanelLetters(nearby.letters);
      }
    }

    const unionBox = unionBboxes(boxes);
    let baseLabel =
      cap?.label ||
      inheritedParent?.label ||
      (kind === 'figure' ? `Figure ${fallbackIndex}` : `Table ${fallbackIndex}`);
    if (kind === 'figure' && detectedPanelSuffix && !hasExplicitPanelSuffix(baseLabel)) {
      baseLabel = appendPanelSuffixToLabel(baseLabel, detectedPanelSuffix);
    }

    const refKey =
      cap?.refKey ||
      inheritedParent?.refKey ||
      (kind === 'figure' ? `fig:${fallbackIndex}` : `table:${fallbackIndex}`);
    const combinedContent = fragments
      .map((f) => f.content)
      .filter(Boolean)
      .join('\n\n')
      .trim();
    const firstImg = fragments.find((f) => f.imageRelPath)?.imageRelPath;
    const panelSlug = detectedPanelSuffix
      ? `-${detectedPanelSuffix.toLowerCase().replace(/[^a-z0-9]+/g, '')}`
      : hasExplicitPanelSuffix(baseLabel)
        ? `-${baseLabel.slice(-2).toLowerCase().replace(/[^a-z0-9]+/g, '')}`
        : '';

    return {
      id: `p${page}-${kind === 'figure' ? 'fig' : 'tbl'}-${refKey.replace(/[^a-z0-9]/gi, '-')}${panelSlug}`,
      page,
      order: Math.min(...fragments.map((f) => f.order)),
      kind,
      rawLabel: kind === 'figure' ? 'figure_group' : 'table',
      bbox: unionBox,
      content: combinedContent,
      label: baseLabel,
      refKey,
      caption: cap?.region.content || undefined,
      captionPage: cap?.region.page,
      subPanelCount: fragments.length,
      imageRelPath: firstImg,
    };
  };

  // 3A. Group FIGURES:
  // First pass: pages that have figure fragments AND same-page figure caption(s)
  const figCaptions = captions.filter((c) => c.kind === 'figure');
  const sortedFigPages = [...figureFragmentsByPage.keys()].sort((a, b) => a - b);

  for (const page of sortedFigPages) {
    const frags = figureFragmentsByPage.get(page)!;
    const samePageCaps = figCaptions.filter(
      (c) => c.region.page === page && !usedCaptions.has(c.region.id)
    );

    if (samePageCaps.length === 1) {
      usedCaptions.add(samePageCaps[0].region.id);
      claimedFigurePages.add(page);
      mergedVisuals.push(
        buildUnifiedVisual('figure', page, frags, samePageCaps[0], nextFallbackFigureNum())
      );
    } else if (samePageCaps.length > 1) {
      // Assign each fragment on this page to its spatially nearest caption on the same page
      const buckets = new Map<string, PaperRegion[]>();
      for (const c of samePageCaps) buckets.set(c.region.id, []);
      for (const f of frags) {
        let bestCap = samePageCaps[0];
        let bestD = Infinity;
        for (const c of samePageCaps) {
          const d = bboxCenterDist(f.bbox, c.region.bbox);
          if (d < bestD) {
            bestD = d;
            bestCap = c;
          }
        }
        buckets.get(bestCap.region.id)!.push(f);
      }
      claimedFigurePages.add(page);
      for (const c of samePageCaps) {
        const group = buckets.get(c.region.id)!;
        if (group.length > 0) {
          usedCaptions.add(c.region.id);
          mergedVisuals.push(
            buildUnifiedVisual('figure', page, group, c, nextFallbackFigureNum())
          );
        }
      }
    }
  }

  // Second pass: full-page figure plates whose caption sits at the top of page + 1 (or page - 1),
  // or continuation panels on page + 1 following a figure on the previous page (e.g. Figure 1B).
  for (const page of sortedFigPages) {
    if (claimedFigurePages.has(page)) continue;
    const frags = figureFragmentsByPage.get(page)!;

    const nextPageCap = figCaptions.find(
      (c) =>
        !usedCaptions.has(c.region.id) &&
        c.region.page === page + 1 &&
        c.region.bbox.y < 0.55
    );
    const prevPageCap = !nextPageCap
      ? figCaptions.find(
          (c) => !usedCaptions.has(c.region.id) && c.region.page === page - 1
        )
      : undefined;
    const matchedCap = nextPageCap || prevPageCap || null;
    if (matchedCap) usedCaptions.add(matchedCap.region.id);

    // If no unused caption matched, check if this page is a continuation panel (e.g. B, C–D)
    // of a figure on the immediately preceding page.
    let inheritedParent: { label: string; refKey: string } | null = null;
    if (!matchedCap) {
      const nearby = collectNearbyPanelLetters(page, frags);
      const hasContinuationPanel =
        nearby.letters.length > 0 && !nearby.letters.includes('A');
      if (hasContinuationPanel) {
        const prevFig = [...mergedVisuals]
          .reverse()
          .find((v) => v.kind === 'figure' && v.page === page - 1 && v.refKey);
        if (prevFig && prevFig.refKey) {
          const baseOnly = (prevFig.label || '').replace(/[A-L](?:(?:[-–—]|,)[A-L])*$/, '').trim();
          inheritedParent = {
            label: baseOnly || prevFig.label || 'Figure',
            refKey: prevFig.refKey,
          };
        }
      }
    }

    claimedFigurePages.add(page);
    mergedVisuals.push(
      buildUnifiedVisual(
        'figure',
        page,
        frags,
        matchedCap,
        inheritedParent ? 0 : nextFallbackFigureNum(),
        inheritedParent
      )
    );
  }

  // 3B. Group TABLES:
  const tblCaptions = captions.filter((c) => c.kind === 'table');
  const sortedTblPages = [...tableFragmentsByPage.keys()].sort((a, b) => a - b);
  let tblFallbackIdx = 1;

  for (const page of sortedTblPages) {
    const frags = tableFragmentsByPage.get(page)!;
    const samePageCaps = tblCaptions.filter(
      (c) => c.region.page === page && !usedCaptions.has(c.region.id)
    );
    if (samePageCaps.length === 1) {
      usedCaptions.add(samePageCaps[0].region.id);
      mergedVisuals.push(buildUnifiedVisual('table', page, frags, samePageCaps[0], tblFallbackIdx++));
    } else if (samePageCaps.length > 1) {
      const buckets = new Map<string, PaperRegion[]>();
      for (const c of samePageCaps) buckets.set(c.region.id, []);
      for (const f of frags) {
        let bestCap = samePageCaps[0];
        let bestD = Infinity;
        for (const c of samePageCaps) {
          const d = bboxCenterDist(f.bbox, c.region.bbox);
          if (d < bestD) {
            bestD = d;
            bestCap = c;
          }
        }
        buckets.get(bestCap.region.id)!.push(f);
      }
      for (const c of samePageCaps) {
        const group = buckets.get(c.region.id)!;
        if (group.length > 0) {
          usedCaptions.add(c.region.id);
          mergedVisuals.push(buildUnifiedVisual('table', page, group, c, tblFallbackIdx++));
        }
      }
    } else {
      const adjCap =
        tblCaptions.find(
          (c) => !usedCaptions.has(c.region.id) && Math.abs(c.region.page - page) === 1
        ) || null;
      if (adjCap) usedCaptions.add(adjCap.region.id);
      mergedVisuals.push(buildUnifiedVisual('table', page, frags, adjCap, tblFallbackIdx++));
    }
  }

  // Deduplicate visual IDs cleanly if two figures somehow shared a refKey
  const usedIds = new Set<string>();
  for (const v of mergedVisuals) {
    let id = v.id;
    let n = 2;
    while (usedIds.has(id)) {
      id = `${v.id}-${n++}`;
    }
    v.id = id;
    usedIds.add(id);
  }

  // Filter out stray short OCR text labels that sit inside a grouped figure/table plate
  const isInsideVisualPlate = (r: PaperRegion): boolean => {
    if (r.kind !== 'paragraph' && r.kind !== 'caption') return false;
    if (captionRegionIds.has(r.id)) return false;
    const cx = r.bbox.x + r.bbox.w / 2;
    const cy = r.bbox.y + r.bbox.h / 2;
    for (const v of mergedVisuals) {
      if (v.page !== r.page) continue;
      if (
        cx >= v.bbox.x &&
        cx <= v.bbox.x + v.bbox.w &&
        cy >= v.bbox.y &&
        cy <= v.bbox.y + v.bbox.h
      ) {
        return true;
      }
    }
    return false;
  };

  const cleanedNonVisuals = nonVisualRegions.filter((r) => !isInsideVisualPlate(r));

  // Recombine & sort all regions by page + reading order
  const allRegions = [...cleanedNonVisuals, ...mergedVisuals].sort(
    (a, b) => a.page - b.page || a.order - b.order
  );

  // 4. Link cross-column and cross-page continued paragraphs into logical groups
  const bodyParas = allRegions.filter(
    (r) =>
      r.kind === 'paragraph' &&
      r.rawLabel !== 'reference_content' &&
      r.content.trim().length >= 30
  );

  for (let i = 0; i < bodyParas.length - 1; i++) {
    const prev = bodyParas[i];
    const next = bodyParas[i + 1];
    // Allow same page (left column -> right column) or next text page (skipping up to 1 intervening full-page figure plate)
    if (next.page < prev.page || next.page > prev.page + 2) continue;

    // On same page, ensure next isn't just a normal vertical paragraph below prev in same column with clear indent/gap?
    // Actually if prev ends mid-sentence AND next starts lowercase/continuation, it's genuinely the same paragraph
    // (either split across columns, split by an inserted figure/table, or split across pages!)
    if (looksLikeParagraphContinuation(prev, next)) {
      const groupId = prev.logicalGroupId || `lg-${prev.id}`;
      prev.logicalGroupId = groupId;
      prev.continuedTo = next.id;
      next.logicalGroupId = groupId;
      next.continuedFrom = prev.id;
    }
  }

  // 5. Link all in-text Figure/Table mentions to the grouped canonical targets
  const refTargetMap = new Map<string, PaperRegion>();
  for (const r of allRegions) {
    if ((r.kind === 'figure' || r.kind === 'table') && r.refKey && !refTargetMap.has(r.refKey)) {
      refTargetMap.set(r.refKey, r);
    }
  }

  for (const r of allRegions) {
    if (r.kind !== 'paragraph') continue;
    const mentions = extractTextReferences(r.content);
    if (mentions.length === 0) continue;
    const resolved = mentions
      .map((m) => {
        const target = refTargetMap.get(m.refKey);
        return {
          label: m.label,
          refKey: m.refKey,
          targetRegionId: target?.id,
          targetPage: target?.page,
        };
      })
      .filter((m) => m.targetRegionId !== undefined);
    if (resolved.length > 0) {
      r.refs = resolved;
    }
  }

  return {
    ...input,
    version: 2,
    regions: allRegions,
    summary: {
      figures: allRegions.filter((r) => r.kind === 'figure').length,
      tables: allRegions.filter((r) => r.kind === 'table').length,
      formulas: allRegions.filter((r) => r.kind === 'formula').length,
      headings: allRegions.filter((r) => r.kind === 'heading').length,
      paragraphs: allRegions.filter((r) => r.kind === 'paragraph').length,
    },
  };
}

/**
 * Parse Baidu PaddleOCR JSONL output into Agentero-compatible:
 *  - {paperDir}/source/layout.json (v2 normalized)
 *  - {paperDir}/PAPER.md
 *  - {paperDir}/assets/regions/*.png
 */
export async function buildAndSaveLayoutFromPaddleJsonl(params: {
  paperId: string;
  paperAbsDir: string;
  model: string;
  jsonlText: string;
  pageDimensions?: Array<{ width: number; height: number }>;
}): Promise<{ layout: PaperLayout; paperMarkdown: string }> {
  const rawPages = extractPagesFromJsonl(params.jsonlText);
  if (rawPages.length === 0) {
    throw new Error('解析结果中未包含任何页面版面数据（layoutParsingResults 为空）。');
  }

  const regionsDir = path.join(params.paperAbsDir, 'assets', 'regions');
  fs.mkdirSync(regionsDir, { recursive: true });

  const allRegions: PaperRegion[] = [];
  const markdownPages: string[] = [];
  let figCounter = 0;
  let tableCounter = 0;

  for (let i = 0; i < rawPages.length; i++) {
    const pageResult = rawPages[i];
    const pageNum =
      typeof pageResult.prunedResult?.page_index === 'number'
        ? pageResult.prunedResult.page_index + 1
        : i + 1;

    const blocks = pageResult.prunedResult?.parsing_res_list || [];

    // Determine coordinate space dimensions for normalizing block_bbox to [0..1]
    let pageW = Number(pageResult.prunedResult?.width || 0);
    let pageH = Number(pageResult.prunedResult?.height || 0);
    if (pageW <= 0 || pageH <= 0) {
      let minX = Infinity;
      let maxX = 0;
      let maxY = 0;
      for (const b of blocks) {
        if (Array.isArray(b.block_bbox) && b.block_bbox.length >= 4) {
          if (b.block_bbox[0] > 0 && b.block_bbox[0] < minX) minX = b.block_bbox[0];
          if (b.block_bbox[2] > maxX) maxX = b.block_bbox[2];
          if (b.block_bbox[3] > maxY) maxY = b.block_bbox[3];
        }
      }
      const pdfDim = params.pageDimensions?.[pageNum - 1];
      if (pdfDim && pdfDim.width > 0 && pdfDim.height > 0 && maxX > 0) {
        const aspect = pdfDim.height / pdfDim.width;
        const symmetricW =
          Number.isFinite(minX) && minX > 0 && minX < maxX * 0.28
            ? minX + maxX
            : maxX * 1.06;
        // Check if estimated raster width snaps closely to a standard DPI render of pdfDim.width
        const candidateScales = [
          1,
          96 / 72,
          100 / 72,
          120 / 72,
          144 / 72,
          150 / 72,
          180 / 72,
          200 / 72,
          216 / 72,
          288 / 72,
          300 / 72,
          1000 / pdfDim.width,
        ];
        const rawScale = symmetricW / pdfDim.width;
        let snappedScale: number | null = null;
        let bestErr = 0.028;
        for (const s of candidateScales) {
          const candW = pdfDim.width * s;
          const candH = pdfDim.height * s;
          if (candW < maxX || candH < maxY) continue;
          const relErr = Math.abs(s - rawScale) / s;
          if (relErr < bestErr) {
            bestErr = relErr;
            snappedScale = s;
          }
        }
        if (snappedScale !== null) {
          pageW = pdfDim.width * snappedScale;
          pageH = pdfDim.height * snappedScale;
        } else {
          pageW = Math.max(symmetricW, maxX * 1.04, pdfDim.width);
          pageH = Math.max(maxY * 1.03, pageW * aspect);
        }
      } else {
        pageW = Math.max(maxX * 1.06, 1000);
        pageH = Math.max(maxY * 1.06, 1414);
      }
    }

    // Download/save cropped images returned by PaddleOCR for this page
    const savedImageMap = new Map<string, string>(); // original key -> relative path from paper root
    const rawImages = pageResult.markdown?.images || {};
    let imgIdx = 0;
    for (const [imgKey, imgVal] of Object.entries(rawImages)) {
      if (!imgVal || typeof imgVal !== 'string') continue;
      imgIdx++;
      const extMatch = imgKey.match(/\.(png|jpg|jpeg|webp)$/i);
      const ext = extMatch ? extMatch[0].toLowerCase() : '.png';
      const fileName = `p${pageNum}-img-${imgIdx}${ext}`;
      const absOut = path.join(regionsDir, fileName);
      const ok = await saveRegionImage(imgVal, absOut);
      if (ok) {
        savedImageMap.set(imgKey, `assets/regions/${fileName}`);
      }
    }

    // Build page regions
    const pageRegions: PaperRegion[] = [];
    const sortedBlocks = [...blocks].sort(
      (a, b) => (a.block_order ?? a.block_id ?? 0) - (b.block_order ?? b.block_id ?? 0)
    );

    const savedImgList = [...savedImageMap.values()];
    let visualBlockCursor = 0;

    for (let bIdx = 0; bIdx < sortedBlocks.length; bIdx++) {
      const b = sortedBlocks[bIdx];
      const rawLabel = b.block_label || 'text';
      const kind = classifyBlockLabel(rawLabel);
      const bbox = normalizeBbox(b.block_bbox, pageW, pageH);
      const content = (b.block_content || '').trim();

      let id = `p${pageNum}-blk-${bIdx + 1}`;
      let label: string | undefined;
      let refKey: string | undefined;
      let imageRelPath: string | undefined;

      if (kind === 'figure') {
        figCounter++;
        id = `p${pageNum}-fig-${figCounter}`;
        label = `Figure ${figCounter}`;
        refKey = `fig:${figCounter}`;
        // Match cropped image if mentioned in content or by visual order
        const imgRef = content.match(/\(([^)]+\.(?:png|jpg|jpeg|webp))\)/i)?.[1];
        if (imgRef && savedImageMap.has(imgRef)) {
          imageRelPath = savedImageMap.get(imgRef);
        } else if (visualBlockCursor < savedImgList.length) {
          imageRelPath = savedImgList[visualBlockCursor++];
        }
      } else if (kind === 'table') {
        tableCounter++;
        id = `p${pageNum}-tbl-${tableCounter}`;
        label = `Table ${tableCounter}`;
        refKey = `table:${tableCounter}`;
        const imgRef = content.match(/\(([^)]+\.(?:png|jpg|jpeg|webp))\)/i)?.[1];
        if (imgRef && savedImageMap.has(imgRef)) {
          imageRelPath = savedImageMap.get(imgRef);
        }
      } else if (kind === 'heading') {
        id = `p${pageNum}-hd-${bIdx + 1}`;
        label = content.replace(/^#+\s*/, '').slice(0, 90);
      } else if (kind === 'formula') {
        id = `p${pageNum}-eq-${bIdx + 1}`;
        label = `Formula (p.${pageNum})`;
      }

      pageRegions.push({
        id,
        page: pageNum,
        order: b.block_order ?? bIdx + 1,
        kind,
        rawLabel,
        bbox,
        content,
        label,
        refKey,
        imageRelPath,
      });
    }

    // Pair figure/table regions with closest caption block on the same page
    const captionCandidates = pageRegions.filter(
      (r) =>
        r.kind === 'caption' ||
        (r.kind === 'paragraph' && parseCanonicalRefLabel(r.content) !== null)
    );
    const usedCaptions = new Set<string>();

    for (const region of pageRegions) {
      if (region.kind !== 'figure' && region.kind !== 'table') continue;
      let bestCap: PaperRegion | null = null;
      let bestDist = Infinity;

      for (const cap of captionCandidates) {
        if (usedCaptions.has(cap.id)) continue;
        const parsedRef = parseCanonicalRefLabel(cap.content);
        // Prefer matching prefix (fig vs table) when detectable
        if (
          parsedRef &&
          ((region.kind === 'figure' && parsedRef.refKey.includes('table')) ||
            (region.kind === 'table' && parsedRef.refKey.includes('fig')))
        ) {
          continue;
        }
        const dist = bboxCenterDist(region.bbox, cap.bbox);
        if (dist < bestDist && dist < 0.65) {
          bestDist = dist;
          bestCap = cap;
        }
      }

      if (bestCap) {
        usedCaptions.add(bestCap.id);
        region.caption = bestCap.content;
        const parsedRef = parseCanonicalRefLabel(bestCap.content);
        if (parsedRef) {
          region.label = parsedRef.label;
          region.refKey = parsedRef.refKey;
        }
      }
    }

    allRegions.push(...pageRegions);

    // Build clean page Markdown (rewriting image links to local ./assets/regions/ paths)
    let pageMd = (pageResult.markdown?.text || '').trim();
    if (!pageMd) {
      pageMd = pageRegions
        .filter((r) => r.kind !== 'other' && r.content)
        .map((r) => (r.kind === 'heading' ? `## ${r.content}` : r.content))
        .join('\n\n');
    }
    for (const [origKey, localRel] of savedImageMap.entries()) {
      pageMd = pageMd.split(origKey).join(`./${localRel}`);
    }
    if (pageMd) {
      markdownPages.push(`<!-- page ${pageNum} -->\n${pageMd}`);
    }
  }

  // Build refKey -> target region lookup and link all in-text mentions in paragraphs
  const refTargetMap = new Map<string, PaperRegion>();
  for (const r of allRegions) {
    if ((r.kind === 'figure' || r.kind === 'table') && r.refKey && !refTargetMap.has(r.refKey)) {
      refTargetMap.set(r.refKey, r);
    }
  }

  for (const r of allRegions) {
    if (r.kind !== 'paragraph' && r.kind !== 'caption') continue;
    const mentions = extractTextReferences(r.content);
    if (mentions.length === 0) continue;
    const resolved = mentions
      .map((m) => {
        const target = refTargetMap.get(m.refKey);
        return {
          label: m.label,
          refKey: m.refKey,
          targetRegionId: target?.id,
          targetPage: target?.page,
        };
      })
      .filter((m) => m.targetRegionId !== undefined);
    if (resolved.length > 0) {
      r.refs = resolved;
    }
  }

  const rawLayout: PaperLayout = {
    version: 1,
    paperId: params.paperId,
    provider: 'baidu-aistudio-paddleocr',
    model: params.model,
    parsedAt: new Date().toISOString(),
    pageCount: rawPages.length,
    regions: allRegions,
    summary: {
      figures: allRegions.filter((r) => r.kind === 'figure').length,
      tables: allRegions.filter((r) => r.kind === 'table').length,
      formulas: allRegions.filter((r) => r.kind === 'formula').length,
      headings: allRegions.filter((r) => r.kind === 'heading').length,
      paragraphs: allRegions.filter((r) => r.kind === 'paragraph').length,
    },
  };

  const layout = normalizePaperLayout(rawLayout);

  // Write Agentero-compatible {paper}/source/layout.json & {paper}/PAPER.md atomically
  const sourceDir = path.join(params.paperAbsDir, 'source');
  fs.mkdirSync(sourceDir, { recursive: true });
  writeFileAtomicSync(
    path.join(sourceDir, 'layout.json'),
    JSON.stringify(layout, null, 2)
  );

  const paperMarkdown = markdownPages.join('\n\n---\n\n') + '\n';
  writeFileAtomicSync(path.join(params.paperAbsDir, 'PAPER.md'), paperMarkdown);

  return { layout, paperMarkdown };
}
