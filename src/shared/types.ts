export type ReadingState = 'unread' | 'reading' | 'done';

export type NoteKind =
  | 'deep-read'
  | 'critique'
  | 'compare'
  | 'survey'
  | 'idea'
  | 'writing'
  | 'qa'
  | 'general';

export type BuiltinResearchSkillId =
  | 'paper-deep-read'
  | 'paper-critique'
  | 'paper-compare'
  | 'literature-survey'
  | 'idea-evaluator'
  | 'academic-writing'
  | 'paper-qa';

export type ResearchSkillId = BuiltinResearchSkillId | (string & {});

export type SkillSourceKind = 'builtin' | 'builtin-overridden' | 'custom';

export interface SkillValidationDiagnostic {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  field?: string;
}

export interface CustomSkillRecord {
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
  grillEnabled: boolean;
  grillRoundsHintZh: string;
  inputLabelZh: string;
  inputPlaceholderZh: string;
  quickPresetsZh: string[];
  source: SkillSourceKind;
  rawMarkdown: string;
  body: string;
  updatedAt?: string;
}

export interface SkillValidationResult {
  valid: boolean;
  diagnostics: SkillValidationDiagnostic[];
  parsedSpec?: CustomSkillRecord;
}

export type TitleDisplayMode = 'original' | 'translated' | 'bilingual';

export type LibraryViewMode = 'cards' | 'table';

export type ThemePreset = 'default' | 'claude' | 'codex' | 'linear';

export type PdfPaperTheme = 'auto' | 'white' | 'beige' | 'green' | 'dark';

export type PdfReadViewMode = 'original' | 'translated' | 'compare' | 'bilingual';

export type OverlayFontFamily =
  | 'sans'
  | 'serif'
  | 'kaiti'
  | 'fangsong'
  | 'lxgw'
  | 'source-serif'
  | 'source-sans';

export type InstallableFontId = 'lxgw' | 'source-serif' | 'source-sans';

export interface InstallableFontInfo {
  id: InstallableFontId;
  labelZh: string;
  subtitleZh: string;
  familyCss: string;
  filename: string;
  sizeHint: string;
  installed: boolean;
  installPath?: string;
}

export interface UnifiedCacheOverview {
  translation: TranslationCacheStats;
  thumbnails: {
    count: number;
    bytes: number;
    maxFiles: number;
    maxBytes: number;
  };
  easyscholar: {
    count: number;
    bytes: number;
  };
  totalBytes: number;
}

export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink';

export type MarkKind = 'highlight' | 'translation' | 'note';

export type RegionKind =
  | 'paragraph'
  | 'heading'
  | 'figure'
  | 'table'
  | 'formula'
  | 'caption'
  | 'other';

export interface MarkRect {
  /** Normalized coordinates [0..1] relative to PDF page dimensions */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PaperMark {
  id: string;
  paperId: string;
  kind: MarkKind;
  page: number; // 1-indexed
  rects: MarkRect[];
  /** Optional Chinese overlay DOM rects [0..1] when created from Translated view */
  overlayRects?: MarkRect[];
  text: string;
  color: HighlightColor;
  note?: string;
  translation?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaperRegion {
  id: string; // e.g. "p3-fig-1" or "p2-blk-4"
  page: number; // 1-indexed
  order: number;
  kind: RegionKind;
  rawLabel: string;
  /** Normalized bbox [0..1] relative to page width & height */
  bbox: MarkRect;
  /** Cleaned Markdown / LaTeX / HTML content for this block */
  content: string;
  /** Display label for figures/tables/headings, e.g. "Figure 2", "Table 1" */
  label?: string;
  /** Canonical lookup key for cross-references, e.g. "fig:2", "table:1" */
  refKey?: string;
  /** Paired caption text for figures/tables */
  caption?: string;
  /** Page number where the paired caption lives (may be page+1 for full-page figures) */
  captionPage?: number;
  /** Number of raw sub-panels merged into this unified figure/table region */
  subPanelCount?: number;
  /** Vault-relative image path inside {paper}/assets/regions/... */
  imageRelPath?: string;
  /** Cross-column / cross-page logical paragraph continuation links */
  continuedFrom?: string;
  continuedTo?: string;
  logicalGroupId?: string;
  /** Detected references to figures/tables inside this block, e.g. ["fig:1", "table:2"] */
  refs?: Array<{ label: string; refKey: string; targetRegionId?: string; targetPage?: number }>;
}

export interface PaperLayout {
  version: number;
  paperId: string;
  provider: string;
  model: string;
  parsedAt: string;
  pageCount: number;
  regions: PaperRegion[];
  summary: {
    figures: number;
    tables: number;
    formulas: number;
    headings: number;
    paragraphs: number;
  };
}

export interface ParseJobStatus {
  paperId: string;
  status: 'idle' | 'submitting' | 'pending' | 'running' | 'saving' | 'done' | 'failed';
  jobId?: string;
  model?: string;
  extractedPages?: number;
  totalPages?: number;
  message?: string;
  error?: string;
}

export interface JournalMetrics {
  impactFactor?: number | null;
  impactFactor5?: number | null;
  jcrZone?: string;
  casZone?: string;
  casTop?: boolean;
  ccf?: string;
  coreBadges?: string[];
  warning?: string;
  source?: string;
  updatedAt?: string;
}

export interface PaperRecord {
  paperId: string; // Vault-relative e.g. "papers/llm/1706.03762"
  title: string;
  titleZh: string;
  authors: string[];
  year: number | null;
  venue: string;
  arxivId: string;
  doi: string;
  abstract: string;
  impactFactor?: number | null;
  journalMetrics?: JournalMetrics | null;
  topic: string; // e.g. "" or "llm"
  pdfFilename: string;
  pdfAbsPath: string;
  pdfSizeBytes: number;
  pdfSha256: string;
  notesAbsPath: string;
  hasPdf: boolean;
  hasNotes: boolean;
  hasPaperMd: boolean;
  hasLayout: boolean;
  hasOverlay?: boolean;
  pageCount: number;
  state: ReadingState;
  tags: string[];
  marksCount: number;
  linkedNotesCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface VaultNoteSummary {
  notePath: string; // Vault-relative e.g. "notes/deep-read/transformer.md"
  title: string;
  kind: NoteKind;
  papers: string[]; // Linked paperIds (from frontmatter papers + body wikilinks)
  tags: string[];
  absPath: string;
  createdAt?: string;
  updatedAt: string;
  sizeBytes: number;
}

export interface SearchHit {
  sourceType: 'pdf_page' | 'paper_md' | 'note' | 'mark' | 'overlay_zh';
  sourceId: string; // paperId or notePath
  title: string;
  pageNum: number | null;
  markId?: string;
  cite: string;
  snippet: string;
  rank: number;
}

export interface TrashItem {
  trashId: string;
  kind: 'paper' | 'note';
  originalId: string;
  title: string;
  deletedAt: string;
  reason?: string;
}

export interface DuplicateGroup {
  groupId: string;
  reason: 'doi' | 'arxiv' | 'pdf_hash' | 'title';
  matchKey: string;
  papers: PaperRecord[];
}

export type DuplicateResolutionMode = 'auto' | 'replace' | 'force_new';

export interface ImportResult {
  status: 'imported' | 'attached_pdf' | 'replaced_pdf' | 'duplicate_conflict';
  paper?: PaperRecord;
  existingPaper?: PaperRecord;
  matchReason?: 'doi' | 'arxiv' | 'pdf_hash' | 'title';
  pdfDownloaded: boolean;
  message: string;
}

export type BilibiliTranslateModel =
  | 'Index-Translate-2B'
  | 'Index-Translate-9B'
  | 'Index-Translate-35B-A3B';

export const DEFAULT_MEDICAL_TRANSLATION_PROMPT = `你是一位资深临床医学与生物医学期刊审稿专家及学术译者。请将输入的英文学术内容翻译为准确、凝练、符合中华医学会与人民卫生出版社术语规范的中文学术书面语。
核心要求：
1. 医学与科研术语精准规范（如解剖、病理、免疫、影像、临床流行病学与分子生物学表达），行文自然流畅，杜绝生硬直译与翻译腔。
2. 保留基因/蛋白符号（如 CMKLR1、IL-6、TNF-α、TP53）、国际通用临床/试验缩写（如 CAA、KD、IVIG、RCT、ROC、AUC、HR、OR）及统计学与数学表达（如 95% CI、IQR、P < 0.001、n = 42）的原始英文/符号形式。
3. 严禁添加解释、评论或多余的括号英文原文注释，仅输出译文本身。`;

export const OVERLAY_EXTRACTOR_VERSION = 6;

export interface TranslationConfig {
  provider: 'auto' | 'bilibili' | 'free' | 'openai' | 'ollama';
  targetLang: string;
  bilibiliModel: BilibiliTranslateModel;
  /** User-editable custom academic translation prompt (falls back to DEFAULT_MEDICAL_TRANSLATION_PROMPT when empty) */
  customPrompt?: string;
  openai: {
    baseUrl: string;
    apiKey: string;
    model: string;
  };
  ollama: {
    baseUrl: string;
    model: string;
  };
}

export interface ParserConfig {
  accessToken: string;
  model: string;
  useChartRecognition: boolean;
}

export interface EasyScholarConfig {
  secretKey: string;
}

export interface UpdateConfig {
  autoUpdate: boolean;
  githubProxy: string;
  lastCheckedAt?: string;
}

export type CliEngineKind = 'agy' | 'claude' | 'codex' | 'gemini';

export type AiEngineProvider = 'auto' | CliEngineKind | 'openai' | 'ollama';

export interface CliBinaryStatus {
  kind: CliEngineKind;
  label: string;
  subscriptionHint: string;
  installed: boolean;
  resolvedPath: string;
  version?: string;
  installCmd: string;
  loginCmd: string;
  loginHint: string;
}

export interface CliInstallJobStatus {
  kind: CliEngineKind;
  status: 'idle' | 'running' | 'done' | 'failed' | 'cancelled';
  progress: number; // 0..100
  stageMessage: string;
  logTail: string;
  startedAt?: string;
  completedAt?: string;
  error?: string;
}

export interface AiEngineConfig {
  provider: AiEngineProvider;
  cliPaths: Partial<Record<CliEngineKind, string>>;
  cliModels: Partial<Record<CliEngineKind, string>>;
  timeoutSec: number;
  autoOpenGeneratedNote: boolean;
  useTranslationApiFallback: boolean;
  openai: {
    baseUrl: string;
    apiKey: string;
    model: string;
  };
  ollama: {
    baseUrl: string;
    model: string;
  };
}

export interface AiEngineSummary {
  ready: boolean;
  activeProvider: string;
  activeLabel: string;
  detectedClis: CliBinaryStatus[];
}

export interface SkillInterviewQuestion {
  id: string;
  question: string;
  options: string[];
  multiSelect?: boolean;
  allowCustom?: boolean;
}

export interface SkillInterviewAnswer {
  questionId: string;
  question: string;
  selected: string[];
  customText?: string;
}

export interface PaperChatQuote {
  page: number;
  text: string;
  regionId?: string;
  regionLabel?: string;
  isWord?: boolean;
}

export interface PaperChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  quote?: PaperChatQuote;
  providerUsed?: string;
  createdAt: string;
}

export interface PaperChatThread {
  paperId: string;
  updatedAt: string;
  messages: PaperChatMessage[];
}

export interface SkillJobStatus {
  jobId: string;
  skillId: ResearchSkillId;
  skillTitleZh: string;
  paperIds: string[];
  status: 'preparing' | 'generating' | 'saving' | 'done' | 'failed' | 'cancelled';
  providerUsed?: string;
  stageMessage: string;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  createdNotePath?: string;
  createdNoteTitle?: string;
  error?: string;
}

export interface UpdateStatus {
  currentVersion: string;
  autoUpdate: boolean;
  githubProxy: string;
  state:
    | 'idle'
    | 'checking'
    | 'up_to_date'
    | 'available'
    | 'downloading'
    | 'updated_pending_reload'
    | 'error';
  latestVersion?: string;
  releaseUrl?: string;
  releaseNotes?: string;
  publishedAt?: string;
  bundleUrl?: string;
  checksumUrl?: string;
  lastCheckedAt?: string;
  installedVersion?: string;
  canSelfUpdate: boolean;
  message?: string;
  error?: string;
}

export interface PluginSettings {
  vaultPath: string;
  defaultTopic: string;
  translation: TranslationConfig;
  aiEngine: AiEngineConfig;
  parser: ParserConfig;
  easyscholar: EasyScholarConfig;
  update: UpdateConfig;
  translationFontSize?: number;
  uiFontSize?: number;
  libraryViewMode?: LibraryViewMode;
  titleDisplayMode?: TitleDisplayMode;
  themePreset?: ThemePreset;
  pdfPaperTheme?: PdfPaperTheme;
  overlayFontFamily?: OverlayFontFamily;
  overlayFontScale?: number;
  overlayPreserveCitations?: boolean;
  autoTagOnImport?: boolean;
  lastOpenedPaperId?: string;
  lastOpenedPage?: number;
}

export interface PublicPluginSettings
  extends Omit<PluginSettings, 'translation' | 'aiEngine' | 'parser' | 'easyscholar'> {
  translation: Omit<TranslationConfig, 'openai'> & {
    openai: {
      baseUrl: string;
      apiKeyMasked: string;
      hasApiKey: boolean;
      model: string;
    };
  };
  aiEngine: Omit<AiEngineConfig, 'openai'> & {
    openai: {
      baseUrl: string;
      apiKeyMasked: string;
      hasApiKey: boolean;
      model: string;
    };
  };
  parser: {
    accessTokenMasked: string;
    hasAccessToken: boolean;
    model: string;
    useChartRecognition: boolean;
  };
  easyscholar: {
    secretKeyMasked: string;
    hasSecretKey: boolean;
  };
}

export interface WikilinkTarget {
  raw: string;
  alias?: string;
  resolvedType: 'paper' | 'note' | 'missing' | 'ambiguous';
  targetId?: string;
  candidates?: Array<{ type: 'paper' | 'note'; id: string; title: string }>;
}

export interface LinkedPaperBrief {
  paperId: string;
  title: string;
  titleZh?: string;
  year?: number | null;
}

export interface NoteDocument {
  kind: 'paper_note' | 'vault_note';
  targetId: string; // paperId or notePath
  title: string;
  noteKind?: NoteKind;
  linkedPapers?: LinkedPaperBrief[];
  tags?: string[];
  content: string;
  revision: string;
  absPath: string;
  links: WikilinkTarget[];
}

export interface BootstrapPayload {
  mode: 'library' | 'reader';
  settings: PublicPluginSettings;
  vaultExists: boolean;
  agenteroCatalogDetected: boolean;
  papers: PaperRecord[];
  topics: string[];
  allTags: string[];
  notes: VaultNoteSummary[];
  trashCount: number;
  duplicateGroupCount: number;
  updateStatus?: UpdateStatus;
  aiEngineSummary?: AiEngineSummary;
  skills?: CustomSkillRecord[];
  activeSkillJobs?: SkillJobStatus[];
  activeParseJobs?: ParseJobStatus[];
  activeCommand?: {
    paperId?: string;
    notePath?: string;
    page?: number;
    highlightId?: string;
    regionId?: string;
    tab?: 'pdf' | 'notes' | 'marks' | 'regions' | 'chat' | 'library';
    query?: string;
    nonce: string;
  };
}

export interface TranslateResult {
  translation: string;
  providerUsed: string;
  sourceText: string;
  targetLang: string;
  cached?: boolean;
}

export interface TranslationCacheStats {
  count: number;
  approxBytes: number;
  maxEntries: number;
  ttlDays: number;
  totalHits: number;
}

export type OverlayBlockKind = 'heading' | 'paragraph' | 'caption';

export interface PaperOverlayBlock {
  /** Stable block ID within the page, e.g. "p2-ov-3" */
  id: string;
  page: number; // 1-indexed
  order?: number;
  kind: OverlayBlockKind;
  /** Heading hierarchy level (1 = major section, 2 = subsection, 3 = minor heading) */
  headingLevel?: 1 | 2 | 3;
  /** True when the original PDF text block is predominantly bold */
  isBold?: boolean;
  /** True when the original PDF text block is predominantly italic */
  isItalic?: boolean;
  /** Normalized bbox [0..1] relative to PDF page width & height */
  bbox: MarkRect;
  /** Normalized average text line height on the page for font auto-fitting */
  avgLineHeight?: number;
  /** True PDF glyph font size normalized to page height (fontPt / pageHeightPt) */
  sourceFontSize?: number;
  /** True source baseline-to-baseline line-height ratio (pitch / sourceFontSize) */
  sourceLineHeight?: number;
  /** Original first-line indent normalized to page width [0..1] */
  firstLineIndent?: number;
  /** Preserved horizontal alignment from source layout (start/center/end/justify) */
  textAlign?: 'start' | 'center' | 'end' | 'justify';
  /** Column horizontal bounds [0..1] so obstacle-aware expansion never crosses gutters */
  columnX1?: number;
  columnX2?: number;
  /** Cleaned original English text corresponding to this visual box */
  sourceText: string;
  /** Deterministic 16-hex hash of normalized sourceText */
  sourceHash: string;
  /** Translated text rendered inside this visual box */
  translation: string;
  /** Complete logical paragraph source when stitched across columns or pages */
  fullLogicalSource?: string;
  /** Complete logical paragraph translation when stitched across columns or pages */
  fullLogicalTranslation?: string;
  /** Shared identifier linking split fragments of a cross-column/cross-page paragraph */
  logicalGroupId?: string;
  /** Linked PaddleOCR PaperRegion ID when sourced from layout.json */
  regionId?: string;
  providerUsed: string;
  updatedAt: string;
}

export interface PaperOverlayTranslationEntry {
  sourceText: string;
  translation: string;
  providerUsed: string;
}

export interface PaperOverlayDocument {
  version: 1;
  /** Layout extraction schema version (bumped when frontmatter/backmatter/typography rules upgrade) */
  extractorVersion?: number;
  /** Fingerprint of translation model + custom prompt hash + preserveCitations toggle */
  settingsFingerprint?: string;
  paperId: string;
  pdfSha256: string;
  targetLang: string;
  layoutSource: 'local' | 'paddle';
  translatedPages: number[];
  totalPages: number;
  updatedAt: string;
  blocks: PaperOverlayBlock[];
  /** Layout-independent map (sourceHash -> translation) for zero-cost re-layout migration */
  translationMap?: Record<string, PaperOverlayTranslationEntry>;
}
