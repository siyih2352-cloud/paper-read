# Changelog

All notable changes to **PaperRead** are documented in this file.  
所有重要版本更新均记录在此文件中（格式遵循 [Keep a Changelog](https://keepachangelog.com/) 与 [SemVer](https://semver.org/)）。

---

## [1.22.1] - 2027-01-02

### 优化 / Changed
- **全文译排版忠实度增强（`OVERLAY_EXTRACTOR_VERSION = 6`） / Enhanced Full-Text Overlay Layout & Typesetting Fidelity**：
  - 在 `overlay-layout.ts` 新增 `splitRegionLinesIntoSubBlocks`，当 PaddleOCR 将多条项目符号/编号列表、`BACKGROUND / METHODS / RESULTS / CONCLUSIONS` 结构化摘要或紧排缩进段落合并成单一大框时，基于 PDF.js 精确行几何自动拆回独立子块，并支持同栏孤立尾行吸收归位；
  - 提取并透传原文基线行距（`sourceLineHeight`），在 `overlayDomFit.ts` 中按原文行距自适应构建行高阶梯，使宽行距单栏预印本与紧凑双栏期刊都保持自然垂直节奏；
  - 自动识别多行两端对齐正文（`textAlign: 'justify'` + `text-justify: inter-ideograph`），将译文块与 DOM 测高探针统一改为 `word-break: normal; overflow-wrap: break-word; line-break: strict` 严格中文断行规则，并按阅读顺序追踪已占用 `renderBox` 避免相邻扩展块碰撞。
- **提取图片去题注与子图编号标签升级 / Clean Figure Labels (`Figure 1`, `Figure 2`, `Figure 1B`, `Figure 2B`) Without Cluttered Captions**：
  - 新增 `src/shared/figure-label.ts` 并接入 `paddle-parser.ts` 与前端表图/阅读器视图：`parseCanonicalRefLabel` 完整保留子图后缀（如 `Figure 1B`、`Fig. 2 (B)`、`Figure 2B–D`、`Extended Data Fig. 3C`、`Supplementary Fig. S2B`）并防止将 `Figure 1 A schematic...` 中的冠词 `A` 误判为子图；`normalizePaperLayout` 增强图片附近独立子图标记与跨页续图（`Figure 2A` → `Figure 2B`）归属；`formatFigureDisplayLabel` 对已缓存的旧 `layout.json` 亦可直接升级显示；
  - 在「表图」卡片、高清 Lightbox、双语视图卡片与图片插入笔记中移除图片题注展示与 `题注 p.X` 徽标，仅保留单个清晰图号标签（底层仍保留 `caption` 供「问 AI」与科研技能理解上下文）。

### 修复 / Fixed
- **彻底消除点选单句/单段翻译时的页面弹跳与整篇重渲染 / Eliminate Page Bounce & Full-Document Re-Renders on Sentence/Paragraph Click**：
  - 修复 `PdfReader.tsx` 自适应宽度 `ResizeObserver` 读取不含 padding 的 `contentRect.width`（与 `clientWidth` 相差 24px）且响应纯高度变化的缺陷，杜绝每次底部翻译栏显隐或译文返回时整页先缩约 4% 再 120ms 后弹回；
  - 将 `.sentence-dock` 改为覆盖于阅读区底部的 `position: absolute` 抽屉（搭配 `min-height: 124px`、滚动容器 `overflow-anchor: none` 与底部留白 `220px`），彻底消除滚动容器与目录栏挤压跳动；
  - 通过 `dockStateRef` 与稳定化的空数组/页级高亮/回调引用修复 `PdfPageCard` 的 `React.memo` 失效，使点选单句或单段仅更新当前命中的单页。
- **修复深色模式下全文译底色与原页不一致的问题 / Fix Dark-Mode Overlay Backing Color Mismatch**：
  - 新增 `src/shared/paper-theme-color.ts` 精确复现 `filter: invert(0.89) hue-rotate(180deg) contrast(1.06) brightness(0.95)` 的 W3C sRGB 管线并升级为 20 点主色聚类背景采样；
  - 将深色页底色校准为 `#151515`，并令 `.pdf-page-wrapper.paper-theme-dark > .overlay-paper-layer` 直接使用原始采样 RGB 走与 PDF `<canvas>` 完全一致的 CSS `filter`，在包括 macOS Display P3 在内的各类屏幕上实现白页、灰底框与彩色提示框的零色差无缝覆盖。

---

## [1.22.0] - 2026-12-31

### 新增 / Added
- **零配置开箱划选高亮与免费查词/单句翻译解锁 / Zero-Config Native Drag Selection, Double-Click Word Lookup & Sentence Reading**：解除未运行百度云 PaddleOCR 解析时对 PDF.js 原生文字层的交互拦截；新拖入的本地 PDF 无需配置任何云端 Key 即可直接鼠标拖选四色高亮、双击语境查词或使用 `按词 / 按句` 单击免费翻译，仅将四视图全文覆盖译、跨栏整段续接与页边图表跳转作为 PaddleOCR 可选增强能力，并对未含 DOI/arXiv 的本地初稿首次发起云端解析/全文译时给出一次性隐私知情提示。
- **全文译配置指纹校验与一键「重译整篇」 / Overlay Settings Fingerprint & One-Click Retranslate Entire Paper**：`source/overlay.<lang>.json` 纳入翻译模型、自定义医学提示词哈希与引用编号保留开关指纹（`settingsFingerprint`），修改配置后打开已译论文自动跳过过期缓存重译，并在阅读器工具栏新增「重译整篇」按钮一键清除本篇持久化译文；统一缓存管理清理译文缓存时同步清理全库 `overlay.*.json`。
- **中英双视图高亮坐标对齐与跨平台 Node 启动器 / Bilingual Highlight Coordinate Mapping (`overlayRects`) & Cross-Platform Node Launcher**：译文视图下对中文句子添加高亮或摘录笔记时自动反向映射英文原句与 `.textLayer` 坐标并持久化 `overlayRects`，消除批注面板双倍重复中文及切回原文视图后的荧光笔错位；新增跨平台 `bin/paper-read-server.mjs` 启动器、Windows `.cmd` 子进程封装与用户字体注册表写入、Unix 负 PID 进程组整树回收（`killProcessTree`）以及单字体并发下载去重锁。

### 优化 / Changed
- **前端 7 组重复功能入口全面收敛 / Streamlined UI Entrypoints Across Library, Reader & Settings**：
  - 表图与批注卡片统一为单一「问 AI」按钮直达右侧 `AI 随读问答`；文库多选浮动栏收敛为 `问工作台 / 运行科研技能 / 挂载上下文` 三项主动作；
  - 抽离共用 `useAcademicFonts` hook，将「底部精读字号」并入阅读器 `Aa` 排版菜单，精简「设置 → 外观」仅保留全局主题、界面字号、标题语言与开源学术字体管理；
  - 移除设置翻译页底部重复缓存卡、文库左侧树底部常驻字号行、知识笔记页第二个重复「新建笔记」按钮、宽屏顶栏重复「新建文件夹」按钮及阅读器已有 PDF 时易误触的顶栏替换上传图标；开启「复用翻译页 API 配置」时自动折叠 AI 引擎高级配置中的第二套 OpenAI / Ollama 输入框。
- **模块化拆分与历史死代码/孤立样式清理 / Modular Decoupling & Dead Code / Orphaned CSS Purge**：移除 5 个废弃 `APP_ONLY` 接口，清理 79 个历史孤立 CSS 类并拆分为 `src/ui/styles/{base,library,reader,workbench,modals}.css`（Vite 单文件内联打包）；将 `PdfReader.tsx` 拆出 `PdfPageCard`、`ReaderTypographyPopover`、`SentenceTranslationDock` 子组件，将 `src/server/index.ts` 按领域拆出 `tools/{context,public-vault-tools,ai-workbench-tools}.ts`，并为上传临时分块（150 MiB 上限流式落盘）与后台任务表补齐 `.unref()` 定时回收和容量上限。

### 修复 / Fixed
- **自动更新强制 SHA-256 门禁、配置原子写与损坏自动恢复 / Fail-Closed Update Checksum Gate, Atomic `config.json` & `.bak` Auto-Recovery**：自动更新在 `SHA256SUMS.txt` 拉取或校验失败时严格中止（Fail-Closed），本地 `install-plugin.mjs` 写入 `.dev-install` 防止后台自覆盖；`config.json` 升级为 `.tmp + chmod 0600 + renameSync` 原子落盘并维护 `.bak` 自动恢复，高频翻页进度剥离至独立 `reading-state.json`。
- **修复文件夹移动/合并丢失 AI 对话、笔记切页丢草稿与 HTML XSS 注入风险 / Fix Lost Chat Threads on Move/Merge, Unsaved Note Draft Loss & Markdown HTML Sanitization**：新增零依赖 HTML 白名单净化器 `html-sanitize.ts`（拦截脚本与事件注入，完整保留 MathML、跳页、双链、插图与 `<bos>/<eos>` 标记）；移动论文、重命名文件夹、查重合并与回收站操作同步迁移/合并 `.paperread/chats/` 并加单篇串行写锁；`NotesPanel` 在切标签/卸载/外部追加摘录前强制落盘未保存草稿，并修复富文本修改 `<figcaption>` 图注不保存的问题。
- **修复 AI 工作台气泡/跳页失灵、对照模式双指缩放失效、表图入笔记缺图、EasyScholar 缓存统计为 0 及 US Letter 坐标偏移 / Fix Workbench CSS/Jump Links, Compare Pinch-Zoom, Region Image Notes, EasyScholar Cache & US Letter Offset**：对齐 `AiWorkbenchView` 与 `PaperChatPanel` 全部样式类名并统一页码/双链点击委托；修复设置保存踢回首页、取消不回滚、元数据弹窗提前落盘与新填翻译 API Key 直接点测试漏存的问题；修复对照模式切换后触摸板双指捏合缩放失灵与图表跳转无脉冲返回锚点；修复表图插入笔记漏写 `paperread://region` 图片链接；修复统一缓存管理误读 `easyscholar-cache.json` 导致期刊缓存恒为 0、替换 PDF 未清理旧版面/旧译文、异步解析漏传 PDF 真实宽高导致美版 Letter 期刊垂直偏移 8%，以及 `source` 子分类文件夹导致文献隐身的问题。

---

## [1.21.0] - 2026-12-29

### 新增 / Added
- **Agentero 风格四视图全文阅读模式（原文 / 译文 / 对照 / 双语） / Agentero-Inspired 4-View Full-Text Translation (`Original / Translated / Compare / Bilingual`)**：阅读器工具栏升级为 `原文 | 译文 | 对照 | 双语` 四视图切换。新增**对照**视图（左原版英文 PDF + 右原版面译文 PDF，支持防抖同步滚动、双向跨栏悬停高亮、自动 50/50 适宽，并在进入时自动收起右侧抽屉、退出时恢复）与**双语**流式阅读视图（单栏逐段上下呈现英文与译文、自动合并跨栏/跨页续接段、浏览器内直接裁切内嵌图/表/公式与双语题注，并支持单段复制、重译、问 AI、记笔记与跳回原页）。
- **无干扰段尾进度/重译与右键原文对照卡片 / Non-Intrusive Tail Spinners, Inline Retry & Right-Click Source Peek Card**：翻译进行中的段落保留原文显示并在段尾呈现轻量加载指示；失败段落保留原文并在段尾提供单点「重译」按钮；右键任意译文块可弹出悬浮「原文对照卡片」，支持复制原英文、单段重新翻译与直接问 AI，按住 `Option` 仍可透视整页英文。
- **译文保留数字引用开关与占位 Token 保护 / Toggleable Citation Preservation (`overlayPreserveCitations`) & Protected Inline Tokens**：在 `Aa` 排版面板与「设置 → 外观」新增「译文保留引用编号 `[1]`」开关（默认隐藏数字引用保持纯净；开启后在翻译阶段以 `⟪C0⟫` / `⟪M0⟫` 占位符保护文献引用编号与行内公式，译后精确还原）。

### 优化 / Changed
- **Agentero 级 DOM 二分拟合、避障扩白边与双层分离覆层 / Binary-Search DOM Fit, Obstacle-Aware Expansion & Two-Layer Overlay**：新增 `overlayDomFit.ts` 拟合引擎，从 PDF 真实字号（`sourceFontSize`）、首行缩进（`firstLineIndent`）、粗/斜体、居中标题与 `1.25` 紧凑自然行距起步，采用左对齐（`text-align: start`）默认学术衬线排版（取消中文拉伸两端对齐与强行吸附列线），按「先紧行距 `1.25 → 1.10` → 避开图表与邻段借用安全留白 → 10 次二分拟合（`FIT_SAFETY = 0.97` + 2048 项 LRU 缓存）+ 页级 `commonScale` 统一协调」实现零截断协调排版；覆层拆分为底色遮罩层（`z:3`）→ 荧光笔/悬停高亮层（`z:5`，浅色 `multiply` 混合）→ 透明底色译文字形层（`z:6`），消除高亮发灰。

### 修复 / Fixed
- **彻底修复窄中缝双栏期刊跨栏串行与越界覆盖 / Fix Narrow-Gutter Cross-Column Fusion & Box Overflow (`OVERLAY_EXTRACTOR_VERSION = 5`)**：将抽取引擎重构为 Region-First 模式——先把每个 PDF 文本 span 严格归属到唯一包含它的 PaddleOCR 区块，再在区块内部独立聚行并钳制 `bbox` 不越界，同时补充基于 PaddleOCR 区块的双栏中缝检测，彻底杜绝如 *JAMA Pediatrics*（仅 `0.8%` 中缝）与 *Clinics* 首页的左右栏融合错位。
- **彻底修复半页写入被误判为整页完成导致的永久漏译 / Fix Partial-Page Cache Permanently Skipping Remaining Paragraphs**：调度器不再依赖粗粒度 `translatedPages` 跳过页面，改为每页按块级 ID 精确核对（已译完页面 `<3ms` 零请求跳过，中断或跨页续接产生的半页自动补齐缺失段落）。
- **修复多中心临床试验超长作者栏、DOI 页脚漏过滤与图例误伤 / Fix Long Multi-Author List, DOI Footer & Figure Legend Classification**：支持过滤长达 2,600 字的临床试验作者名单、`+ Supplemental content`、内联 `doi:10.xxxx` 引用页脚与通讯作者信息，同时将图注/表注类 `vision_footnote` 保留为 `caption` 正常翻译。

---

## [1.20.1] - 2026-12-29

### 新增 / Added
- **默认开启「自适应页面」铺满宽度与离屏双缓冲零白屏渲染 / Default-ON Auto-Fit Page Width & Offscreen Double-Buffered Rendering**：打开论文、拖拽调整窗口大小或切换单栏/双栏/目录时自动以 60fps GPU 实时铺满可用宽度，并在后台离屏 `<canvas>` 绘制完成后 1 帧无感替换，同时缓存每页 `getTextContent()`，彻底消除窗口缩放时的白屏闪烁与掉帧；手动双指捏合或点击 `+/-` 缩放自动切出自适应，工具栏一键恢复（`Cmd+0`）。
- **合并 `Aa` 排版与背景面板 + 开源学术字体一键安装器 / Unified `Aa` Typography & Background Popover + One-Click Academic Font Installer**：阅读器工具栏升级为 `Aa` 排版与背景弹窗（与「设置 → 外观」双向同步），支持一处调节阅读纸面背景、全文译字号（`75%–130%` 实时调节）与全文译字体（内置系统黑体/学术宋体/书卷楷体/公文仿宋）；新增跨平台 `font-manager.ts`，保持插件本体 5.5 MB 轻量，按需一键下载安装 **霞鹜文楷 Lite / 思源宋体 / 思源黑体**（自动复用 GitHub 代理与 TTF/OTF 魔数校验）至本机系统字体目录。
- **全文译工具栏失败段一键补译 / Toolbar One-Click Retry for Failed Overlay Paragraphs**：若偶发个别段落翻译失败，正文保持干净不绘警示框，仅在工具栏「全文译」旁显示「`N` 段失败 · 点此重译」按钮，点击精准补译缺失段落，不重复翻译已成功段落。

### 优化 / Changed
- **全篇正文严格锁定统一字号 / Strict Document-Wide Uniform Body Font Size**：基于全篇正文加权中位行高 × 用户倍率（默认 `95%`）锁定全篇所有正文段字号，标题按固定比例派生（`H1 1.22x / H2 1.12x / H3 1.04x`），题注 `0.90x`，杜绝同一页正文大小不一；仅对极少数溢出 `> 20%` 的密集段先压行距至 `1.16`、最多微缩 `10%`。
- **全文译行内引用清理、统一顶格与段落尾句归位 / Inline Citation Stripping, Flush-Left Column Snapping & Boundary Repair**：提取与提示词双层去除上标引用数字、`[1,2]`/`[3-5]` 与句末黏连文献编号，严格保留 `P < 0.001`、`95% CI [1.2-3.4]`、`IL-13`、`10⁶`、`m²`、`R²` 等科研统计与单位；新增按栏独占文本行归属、同栏掉落尾句自动回移、按源字符比例精准切分跨栏/跨页译文，以及同栏统一顶格左对齐（升级 `OVERLAY_EXTRACTOR_VERSION = 3`）。
- **全文译模式联动与零延迟均匀灰块悬停 / Overlay ClickMode Alignment & Zero-Delay Flat Gray Highlight**：移除译文段落默认整段 hover 框选，严格跟随顶部「按词（`Intl.Segmenter` 中文分词 + 英文术语）/ 按句 / 按段 / 关」联动；英文与中文选句/选词均采用 0ms `requestAnimationFrame` 即时响应的父层统一透明度合成灰块 + 行间垂直缝隙裁切，彻底消除灰色重叠条纹。

### 修复 / Fixed
- **修复全文译偶发段落失败与绕过兜底链问题 / Fix Overlay Fallback Bypass, Burst Rate Limits & Long-Paragraph Timeouts**：修复前端传参绕过 `auto` 兜底链的问题；加入 429/5xx/超时指数退避重试、`35B → 9B → 免费兜底` 降级、超 1,400 字符长段落按句自动分片，以及客户端单路 + 服务端并发 2 的温和限流。
- **修复选句偶发错位与跨栏串扰 / Fix Sentence/Word Hit-Testing Mis-Selection**：为英文 PDF 与中文译文块的 `caretRangeFromPoint` 增加严格鼠标坐标距离校验与行内几何兜底，修复行缝处吸附到别行或译文块退化误选首句的问题，并把高亮框严格约束在当前段落内。

---

## [1.20.0] - 2026-12-29

### 新增 / Added
- **论文阅读背景主题引擎与暗夜插图真彩保护 / PDF Reading Background Theme Engine & Dark-Mode Figure Protection**：新增 5 套可持久化纸张背景（`跟随主题` / `纯净白` / `羊皮米 #f5efe0` / `护眼绿 #e6f2e8` / `暗夜 #1c1f26`），支持在 PDF 工具栏一键切换及在「设置 → 外观」配置。米色与护眼绿使用 `mix-blend-mode: multiply` 纸面染色保持文字锐利；暗夜模式采用校准深灰底与柔白字，并对 PaddleOCR 识别的 `figure` 插图自动叠加原始真彩图层防止医学/科研图表反色失真；「全文译」覆盖层与四色高亮同步适配全部背景色。
- **面向普通用户的所见即所得富文本笔记 / WYSIWYG Rich-Text Notes Editor (Markdown-Backed)**：笔记面板默认升级为所见即所得富文本编辑器，提供直观排版工具栏（正文/H1/H2/H3、加粗、斜体、删除线、行内代码、无序/有序列表、引用、分割线、一键插入当前页码引用）与快捷键（`Cmd+B/I/E/1/2/3/S` 及 `# ` / `- ` / `> ` 空格自动排版）；底层仍无损读写标准 Markdown，自动隐藏并原样保留 YAML frontmatter，完整兼容 `[[双链]]`、`[p.N]` 跳页、LaTeX 公式、表格与相对路径插图，右上角保留低调的「源码」切换入口。
- **统一缓存治理面板与 PDF 内存秒开缓存 / Unified Cache Governance & In-Memory PDF LRU Cache**：新增 `cache-manager.ts` 对封面缩略图 `thumbs/` 实施 250 张 / 40 MiB 磁盘 LRU 淘汰与孤儿清理；新增有界 4 篇 / 64 MiB 前端 PDF 内存 LRU 缓存实现近期论文零分片秒开；在「设置 → 常规」统一展示翻译、缩略图、期刊指标与内存 PDF 缓存占用，支持分类或一键清理，修改翻译提示词/模型时自动失效 L1 内存缓存。
- **对话优先的统一 AI 研究工作台 / Chat-First Unified AI Research Workbench**：将左侧「AI 研究工作台」重构为多轮对话优先工作台，支持 0/1/多篇论文自由挂载、输入框内通过 `+ 技能` 或 `/` 直接触发所有研究技能，并提供可折叠「管理技能」抽屉新建或编辑自定义技能；阅读器右侧「AI 对话」输入框同步接入 `+ 技能` / `/` 技能选择器。

### 优化 / Changed
- **冷启动加速与代码精简 / Stale-While-Revalidate Cold Start & Bloat Cleanup**：已建索引的文库启动时直接从 SQLite 秒开渲染，`vault.rescan()` 与孤儿缩略图清理移至后台执行；移除已废弃的非 OCR 段落启发式代码、阅读页顶栏「AI 技能」下拉菜单与笔记面板空状态 AI 推荐提示。
- **沉浸式默认单栏阅读、极简顶栏与可常驻翻译底栏 / Single-Column Default, Clean Reader Topbar & Auto-Dismiss Pinnable Dock**：打开论文默认以单栏 PDF 阅读展示，按需切换「单栏 / 双栏」；阅读页顶栏精简为仅保留「文库、论文标题、单栏/双栏、设置」，移除「编辑、删除、导入」及冗余折叠菜单；文库中的论文编辑操作统一更名为「编辑元数据」避免歧义；底部翻译栏默认点击空白处或外部区域自然收起，并新增「常驻」图钉按钮供按需锁定。

### 修复 / Fixed
- **修复自动更新中途被中断或并发写入时偶发 `node_modules`（如 `zod`）缺失的严重问题 / Fix Non-Atomic Auto-Update Swap Causing Missing `zod` After Reload**：
  - 将 `src/server/updater.ts` 的更新暂存目录移至 `pluginRoot` 同分区，使用 O(1) 原子 `fs.renameSync` 交换 `node_modules` / `dist`，并将 `plugin.json` 与 `mcp_config.json` 调整为**最后**写入，彻底消除宿主监听到清单变更提前重启进程而截断 `node_modules` 拷贝的竞态窗口。
  - 新增 `O_CREAT | O_EXCL` 跨进程更新锁（自动回收过期或已退出进程锁），以及更新前关键运行依赖（`zod`、`@modelcontextprotocol/sdk`、`pdfjs-dist`）完整性校验。
  - 在 `scripts/package-release.mjs` 剔除 `zod/src` 下数百个无用 TypeScript 测试源码以加速解压，并新增隔离临时目录 `dist/server/index.js` 运行时导入冒烟检查。

---

## [1.19.0] - 2026-12-29

### 新增 / Added
- **医学学术默认翻译提示词与自定义 Prompt 支持 / Built-In Biomedical Default Prompt & Custom Translation Prompt**：在「设置 → 翻译」新增可编辑的「医学 / 学术翻译提示词（Prompt）」与一键「恢复医学学术默认」按钮，内置符合中华医学会/人民卫生出版社术语规范、保留基因/蛋白符号与统计学表达的临床与生物医学默认提示词；支持默认 **B站 Index-Translate**、OpenAI 与 Ollama 全引擎，同时作用于「全文译」与底部精读栏，修改提示词后缓存键自动混入 Prompt 哈希立即生效。
- **页边文字旁双向图/表跳转 / Unified Margin Figure & Table Jump Chips + Target Return-Back**：在英文原版与全文译两种模式下，于提及图/表的正文段落外侧页边常驻轻量半透明跳转标签（如 `↗ 图1`、`↗ 表2`）；点击精准滚动并脉冲高亮目标图/表，同时在目标图/表右上角与右下角悬浮胶囊提供一键原位回跳（返回原滚动位置并高亮原段落）；同步移除底部栏的图表跳转按钮。
- **全文译中文单句悬浮操作气泡 / Full-Text Overlay Sentence Action Popover**：开启「全文译」后自动关闭底部翻译栏；单击中文译文块自动通过 `caretRangeFromPoint` 定位所在单句（亦支持自由划选并保留原生 `Cmd+C` 复制），就近弹出悬浮气泡提供 `4 色荧光笔`、`问 AI`（挂载引用并自动切换聚焦至右侧双栏「AI 对话」）与 `记笔记`。
- **单句翻译自动附带前后句上下文 / Automatic Prev/Next Sentence Context for Single-Sentence Translation**：点击单句翻译时自动提取当前句的「前一句 + 后一句」（段首/段尾自动从相邻段落补足）作为语境参考传给翻译模型，并明确约束仅用于术语与指代消歧、严禁输出上下文内容，显著提升单句翻译准确度。

### 优化 / Changed
- **底部翻译栏全面极简重构与双栏 AI 对话统一 / Streamlined Translation-Only Bottom Dock & Unified Right-Pane AI Chat**：移除底栏原文框、底栏行内 AI 提问栏与快捷芯片、`↑/↓` 切句、模型切换器与模型/缓存徽章、`A-/A+` 字号步进（统一在「设置 → 外观」调节）、存批注书签及反重力快捷按钮；底栏仅展示纯净中文译文，所有按钮统一为 `26px` 等高紧凑样式（保留 `拼接`/`撤销`/`整段`/`4 色荧光笔`/`重译`/`记笔记`/`问 AI`），全部 AI 问答统一收口至右侧双栏「AI 对话」。
- **全文译现代学术层级排版与非正文精准过滤 / Publication Typography Hierarchy & Non-Body Section Filtering**：自动识别 `H1 / H2 / H3` 标题层级与原 PDF 字体加粗特征，对大小标题按层级加粗加深、自动加粗结构化段首引导词（如「背景：」「方法：」「结果：」「结论：」）及图表标题编号前缀；默认跳过论文标题、作者列表、单位/通讯地址、期刊元信息、`Keywords` 以及文末 `References`、致谢、基金、利益冲突、作者贡献、伦理与数据可用性声明（升级 `extractorVersion = 2`，旧缓存通过 `translationMap` 零 API 消耗自动迁移）。
- **全面转向 OCR-First 版面架构 / OCR-First Reading & Layout Architecture**：取消非 OCR 几何版面与本地图表扫描兜底，大幅精简代码与消除闪烁；录入 PDF 后及打开未解析论文时在阅读器顶部自动显示解析引导条（已配 Key 一键「立即解析」，未配 Key 直达「去设置 Key」），所有核心精读功能统一建立在 PaddleOCR 解析结果之上。

---

## [1.18.0] - 2026-12-29

### 新增 / Added
- **一键原地全文 PDF 中文覆盖翻译（`全文译`，PR #2） / One-Click In-Place Full-Text PDF Chinese Overlay Translation (`#2`)**：
  - **原地 DOM 覆盖与纸面底色采样**：直接在原 PDF 段落包围盒上原地渲染中文译文（快捷键 `Cmd/Ctrl+Shift+Y`），不修改原 PDF、不降低矢量图与公式清晰度；自动采样段落四周 `<canvas>` 像素底色以融合顶刊彩色摘要框，提供两阶段自适应字号/行高（最低 `82%` 可读下限）及溢出完整译文浮层兜底。
  - **双语透视与精读栏无损联动**：按住 `Option (Alt)` 键或点击工具栏「透视」按钮可即时半透明显露底层英文原版；单击任意中文覆盖块可直接唤醒底部精读栏对照英文原文与译文（零额外 API 调用），完整保留四色高亮、查词、插入 `NOTES.md` 与上下文提问，并支持在译文块内自由划选复制中文。
  - **免解析即开即译 + PaddleOCR 双源融合与五大科研保护区**：未运行 PaddleOCR 时直接基于 `pdf.js` 内存几何与多栏 XY-Cut 引擎提取正文并支持单/双/三栏与跨栏标题带；自动保护**插图内坐标轴文字、三线表统计单元格、独立数学公式、页眉页脚/旋转水印及文末 `References` 参考文献列表**；已有 `layout.json` 时自动升级为双源融合，并通过 `translationMap` 实现 `local -> paddle` 零 API 消耗无缝迁移。
  - **跨栏/跨页合译、视口优先调度与 Vault 中文全文检索**：跨栏/跨页断段先拼接为完整逻辑段落送译再按包围盒面积在自然标点处切分（不截断基因/统计英文符号）；按 `P0 当前页 → P1 相邻页 → P2 后台页` 动态插队调度并严守并发上限；译文原子化持久化至 `source/overlay.<lang>.json` 并同步写入 `fts_chunks`（`overlay_zh`），支持在文库中直接用中文检索英文 PDF 页码。

### 修复 / Fixed
- **全文翻译并发调度与缩放重排加固 / Harden Overlay Scheduler Concurrency & Zoom Re-Measurement**：将 `buildLogicalOverlayUnits` 改为浅拷贝切片避免并发调用时原地修改缓存跨页链表；在阅读器双路调度器中增加 `inFlightSliceIds` 去重防止相邻页跨页断段重复派发；为 `PdfTranslationOverlay` 的二阶段溢出重排 `useLayoutEffect` 补全 `pageDims` 依赖，确保微调缩放时准确重测溢出状态。

---

## [1.17.2] - 2026-12-29

### 修复 / Fixed
- **修复阅读器点击引用跳页后无法向下滑动、持续被拉回原页的问题 / Fix PDF Reader Scroll Snap-Back After Citation Jump**：此前点击 AI 对话、笔记、表图或批注中的引用跳页后，`jumpRequest` 状态未被消费清空，且 `App` 重渲染会生成新的 `onPageChange` 回调引用，导致 `PdfReader` 在用户滑动跨页或切换视图时反复重新执行旧的 `scrollToPage` 并将视口强制拉回第 1 页（或上次引用页）。现已为 `jumpRequest` 增加按 `nonce` 一次性消费与清空机制，使用 `ref` 稳定回调依赖，并将当前页判定升级为视口最大可见重叠面积计算，同时保留窄屏切换标签页后的滚动位置、清理了底部翻译栏重复的拼接/撤销按钮，并在消费 `pendingChatRequest` 后及时清空防止切 Tab 重发。

---

## [1.17.1] - 2026-12-28

### 修复 / Fixed
- **修复 Antigravity CLI (`agy`) 调用未读取管道 `stdin` 上下文的问题 / Fix `agy -p` Context Passing**：`agy -p <prompt>` 在传入参数时不会自动拼接管道 `stdin`，导致随读「AI 对话」、技能执行与自动打标仅收到短指令而提示「未收到论文上下文」。现改为直接通过 `--disable-slash-commands --output-format text -p <完整上下文与问题>` 传递（并做 108 KB 参数长度保护与禁斜杠展开），同时保留 `claude` / `codex` / `gemini` 的原有适配。

---

## [1.17.0] - 2026-12-28

### 新增 / Added
- **「看到哪问到哪」原生阅读器 AI 问答与双场景贯通 / AI-Native Contextual Reading Q&A (Side-Pane + Full-Page)**：
  - **底部精读栏行内提问**：在逐句译文下方新增紧凑单行提问输入框（回车直发）与 3 个场景快捷意图胶囊（文本句显示「解释逻辑 / 拆解术语 / 原文依据」，图表显示「解读数据 / 对比方法 / 找局限」），无需切离当前阅读位置即可针对选中句/图自由提自己的问题。
  - **反重力侧边栏无缝联动与防膨胀「新会话」**：侧边栏阅读默认开启「点击自动同步轻量上下文 Pill」（工具栏可一键开关，每次点击句子/图表自动静默替换反重力输入框上的单条 ~120 tokens 定位指针，去反重力直接打字即可提问）；底部提问栏、批注卡片与表图卡片同步提供「发当前 / 新会话（`target: 'new'`）」双选项，轻松落实「一论文一会话」。
  - **全屏阅读器原生「AI 对话」右侧栏**：阅读器右侧分栏与窄屏标签新增「AI 对话」，复用本机订阅 CLI / API / Ollama 引擎自动注入当前页及邻页纯文本、选中片段与滑动窗口历史；对话记录按论文持久化保存于 `.paperread/chats/`（重开接着聊，支持一键「新对话」）；回复原生渲染 Markdown + MathML 公式与可点击 `[p.N]` 跳页引用，支持单条「存入 `NOTES.md`」及整段「沉淀笔记」至 `notes/qa/`。

### 优化 / Changed
- **MCP 轨迹载荷瘦身与防多模态图像膨胀 / Lean MCP Trajectory Payloads & Text-First Guardrails**：
  - `open_paper_library` 与 `open_paper_reader` 的 `structuredContent` 瘦身为仅返回 `{ mode, activeCommand }`（~200 字节），由 UI 通过不进轨迹的 `app_get_bootstrap` 拉取全量文库数据，彻底避免每次切页将全库论文摘要、笔记与技能源码写入会话轨迹。
  - `read_paper_pages` 去除 `structuredContent` 中重复的全文副本，新增默认 `max_chars = 28000` 字符保护上限与剩余页码续读提示。
  - 精简 `attachContextPills` 挂载文本（去除冗长 600 字摘要），并在 `SKILL.md` 与技能执行协议中显式约束优先走纯文本工具、避免无必要调用宿主 `read_file` 批量拉取 PDF `page_image` 原图。

---

## [1.16.0] - 2026-12-28

### 新增 / Added
- **全局界面字号调节 / Global UI Font Size Control**：在「设置 → 外观」新增 4 档界面字号（小 `12px` / 标准 `14px` / 大 `16px` / 特大 `18px`）与连续滑块，并在左侧边栏底部提供快捷 `A- / A+` 按钮实时缩放；基于 `rem` 比例体系同步缩放侧栏、工具栏、卡片、表格、弹窗与笔记文字，绝不影响 PDF 原文画布坐标与清晰度。
- **文库「表格视图 | 卡片视图」双视图、真实 PDF 封面缩略图与全向拖拽归类 / Dual Card & Table Views, Cached PDF Cover Thumbnails & Drag-and-Drop Folders**：
  - **卡片视图**：复刻 macOS 磨砂玻璃文件夹卡片（扇形叠放最多 3 张真实 PDF 首页封面缩略图 + 文件夹名与论文篇数），下方展示带真实 PDF 首页预览的论文卡片（含期刊指标、年份、标签、状态与多选）；首次按需串行渲染并持久化缓存至 `${PLUGIN_DATA}/thumbs/`，二次打开瞬显且严控并发。
  - **表格视图**：支持目录面包屑与子文件夹置顶行，下方以高密度学术表格展示论文（多选、标题与作者、期刊与 IF/分区、年份、标签、状态与快捷操作）。
  - **全向拖拽归类**：卡片视图与表格视图的论文均支持直接拖拽到主区文件夹卡片/表格文件夹行、左侧边栏文件夹树节点、面包屑或「论文库」根目录；多选状态下拖拽一篇即可批量移入全部已选论文。
- **自定义技能工作台、`PaperRead 技能协议 v1` 检测与 AI 追问创建技能 / Customizable Skills Workbench, Skill Protocol v1 Validator & AI Skill Creator**：
  - **Vault 级技能存储与内置技能覆写**：自定义技能与对内置技能的修改统一保存于 `.paperread/skills/<id>/SKILL.md`（随 Vault 迁移、插件升级不丢失）；支持编辑现有内置技能并随时一键「恢复内置默认」，自定义技能立即可在工作台、阅读器 `AI 技能` 下拉菜单与内置执行引擎中运行。
  - **显式协议实时校验与 AI 一键适配**：建立 `paperread-skill/v1` 规范（校验 YAML Frontmatter、合法 slug、论文篇数边界、Markdown 产出与安全性，自动识别外部终端/Python/其他插件工具依赖并给出错误/警告诊断）；导入外部 `SKILL.md` 时支持「一键 AI 自动适配协议」。
  - **AI 追问创建技能（`/grill-me` Meta-Skill）**：在 AI 工作台点击「+ 新建 / 导入技能」即可用自然语言描述科研需求，由 AI 通过 2–3 轮 `/grill-me` 单选追问澄清范围、风格与维度，自动生成并校验合规 `SKILL.md`。

### 优化 / Changed
- **左侧边栏与顶部操作按钮直觉化重构 / Intuitive Folder-Tree Sidebar & Labeled Action Buttons**：左侧边栏主导航精简为「论文库（支持展开文件夹树并直接预览/点击其中的论文）」「知识笔记」「AI 研究工作台」，底部固定「查重清理」「回收站」「设置」与字号调节；阅读状态与标签筛选移入主区筛选条消除重复入口。全面替换难辨认的 20px 纯小图标按钮，文库顶栏与阅读器高频按钮（`导入论文`、`新建文件夹`、`新建笔记`、`刷新`、`编辑`、`删除`、`设置`）统一采用清晰中文文字 + 图标并放大点击热区。

---

## [1.15.1] - 2026-12-28

### 修复 / Fixed
- **彻底修复阅读页顶栏上半部被裁切（16px 上移）的问题 / Fix Reader Topbar Vertical Clipping (`scrollIntoView` Ancestor Scroll)**：定位到打开论文或跳页时 `PdfReader` 调用 `target.scrollIntoView()` 会连带滚动 `overflow: hidden` 祖先容器（导致整页上移约 16px、顶栏上半截被切、底部露出白边）。改为仅滚动 `.pdf-scroll-container` 自身，并将 `html, body, #root` 与 `.app-shell` 锁定为 `position: fixed; inset: 0; overflow: clip;` 彻底禁止外层程序化滚动。
- **阅读页「AI 技能」与「⋯」菜单改用顶层 Fixed 浮层 / Top-Level Fixed Popover for Reader Menus**：将 `AI 技能` 与窄屏更多菜单提升至 `.app-shell` 顶层 `position: fixed; z-index: 200`（按按钮坐标动态定位），并将页面入场动画 `fill-mode` 改为 `backwards` 避免残留 `transform` 层叠上下文，确保菜单在任何宽度与分栏模式下都不会被 PDF 工具栏或正文画布遮挡。

---

## [1.15.0] - 2026-12-28

### 新增 / Added
- **本地订阅 CLI + API 统一内置执行引擎与一键后台安装 / Built-In Local CLI & API AI Engine with One-Click Installer**：在全屏文库与侧边栏阅读视图均可直接运行 7 大科研技能并后台生成笔记，打破全屏视图无宿主对话通道的限制。支持复用本机已订阅的 `agy` / `claude` / `codex` / `gemini` CLI、OpenAI 兼容 API 与本地 Ollama；「设置 → AI 引擎」支持自动探测、点击「安装」在后端异步执行官方安装并展示实时进度条，装完后可一键拉起终端完成登录授权。
- **插件内动态 `/grill-me` 追问卡片与非阻塞后台任务胶囊 / In-App Dynamic `/grill-me` Interview & Background Job Dock**：启动技能时由后端预读论文内容动态生成 2–3 道贴合本文的单选题（支持推荐预设、补充说明或一键跳过直出）；确认后在后台异步执行（综述与 Idea 评估自动结合 OpenAlex 检索），支持收起为右下角悬浮任务胶囊继续看论文，完成后自动刷新并打开新生成的 `.md` 笔记。
- **混合自动论文打标系统 / Hybrid Automatic Paper Tagging**：导入论文时默认自动生成 2–4 个高信号中英混合标签并**优先复用文库已有标签**避免同义碎片（优先调用本地 AI 引擎，无引擎时零成本自动回退至 PDF 首页 `Keywords`/`关键词`、OpenAlex 主题与 arXiv 分类）；支持「设置 → 常规」开关、文库侧栏一键批量「补标」与元数据编辑页单篇「自动」重新生成。
- **笔记内联高清图表渲染与未解析前置提示 / Inline Region Figures, Lightbox & Pre-Parse Notice**：`NotesPanel` 原生渲染 `paperread://region?...` 与本地相对路径图片（复用 `pdfDoc` 画布高清裁切并自动落盘缓存，点击支持灯箱放大与跳原 PDF 页）；运行精读/批判/对比/问答前如存在未版面解析的论文，启动弹窗顶部先行提示并提供「一键解析」或「跳过」。

### 优化 / Changed
- **7 大科研 Skills 全面去 AI 味与自适应篇幅改革 / Anti-AI-Slop Skill Overhaul**：废除刻板的「四大模块」套话模板，改为由论文技术主线驱动的自然小标题与连贯段落，严禁车轱辘重复，按论文类型（方法/理论/实证/系统）与实际信息密度自适应篇幅。
- **全站精简与视觉精修 / Minimalist UI Refinement & 4-Theme Consolidation**：移除「护眼墨纸」主题，精简保留「跟随反重力 / Claude / Codex / Linear」4 套双模主题；删减设置「AI 引擎」、文库「AI 工作台」与启动弹窗冗余文案（高级配置折叠收拢、工作台精简为图标+标题+短说明）；论文卡片次要操作改为悬停显现；升级笔记预览区学术排版（74ch 舒适栏宽、三线表与图卡片）。
- **稳定性优先的性能与发布包瘦身 / Stability-First Performance & Bundle Slimming**：`VaultEngine` 新增 `has_layout` SQLite 持久化与表索引、批处理双链解析、按变更版本缓存 `findDuplicates()` 避免每次刷新重跑 $O(N^2)$ 查重；`NotesPanel` 页面隐藏时暂停轮询；发布打包裁剪运行期未使用的 `.map` SourceMap、`pdfjs-dist/web` 与平台原生 `@napi-rs/canvas`（内置纯 JS `DOMMatrix` 垫片并严格保留 `cmaps/` 与 `standard_fonts/` 保障中文 PDF 零退化），发布包体积由 ~24 MB 降至 ~5.9 MB。

### 修复 / Fixed
- **阅读器顶栏遮挡与窄屏截断修复 / Reader Topbar Stacking & Narrow-Pane Overflow Fix**：修复阅读页「AI 技能」下拉菜单因层叠上下文被下方 PDF 画布覆盖无法点击的问题（`.topbar` 独立提升层级并移除触发层叠上下文的过渡类）；修复窄侧栏下顶栏按钮显示不全被截断的问题，窄屏自动将次要操作收拢至「⋯」更多菜单并压缩返回按钮宽度。

---

## [1.13.0] - 2026-12-28

### 新增 / Added
- **内置 7 大科研 Skills 与 `/grill-me` 追问工作流 / 7 Bundled Research Skills with `/grill-me` Protocol**：插件内置打包 7 个全面适配 PaperRead MCP 工具的英文科研技能（`paper-deep-read` 一键精读讲义、`paper-critique` 审稿人批判审查、`paper-compare` 多篇横向对比、`literature-survey` 深度文献综述、`idea-evaluator` 研究 Idea 五维评估、`academic-writing` 学术写作与 Related Work、`paper-qa` 选定文献深度提问），前端全中文介绍与引导；所有技能均遵循「先读原文 → `ask_question` 自适应追问对齐 → 产出独立 `.md` 笔记并自动关联文献」协议。
- **文库多选、悬浮动作条与「AI 研究工作台」/ Library Multi-Select, Floating Action Bar & AI Workbench**：论文卡片新增多选勾选与批量全选，选中 1 篇或多篇后底部弹出上下文感知的悬浮技能条（精读/批判/横向对比/深度综述/Related Work/多篇提问/挂载上下文）；文库侧栏新增「AI 研究工作台」集中展示 7 张技能卡片；单篇阅读器顶栏新增「AI 技能」下拉菜单，空白笔记页提供一键精读引导；内置 `SkillLauncherModal` 启动弹窗支持切换技能、增删论文、快捷焦点预设、选择发往当前对话 / 新开后台对话 / 仅挂载上下文，并在全屏无对话视图提供一键复制结构化指令回退。
- **一篇文献关联多篇笔记的双向知识库系统 / Multi-Note Bidirectional Paper–Note Linking**：保留 `{paper}/NOTES.md` 兼容既有笔记与 Agentero Vault，同时支持在 `notes/<kind>/`（`deep-read` / `compare` / `survey` / `critique` / `idea` / `writing` / `qa`）下按类型存放独立 `.md` 笔记；后端 SQLite 新增 `note_paper_links` 双向索引，自动解析 YAML Frontmatter `papers:`、正文 `[[wikilink]]` 与 `paperread://jump?paper=` 引用，并在移动文件夹或合并重复论文时自动重写引用保持链接有效；新增 MCP 工具 `create_note` 与 `link_note_papers`，升级 `list_notes`、`get_paper` 与 `open_paper_reader`。
- **多笔记侧栏切换、跨论文跳页与 CSP 合规 LaTeX 公式渲染 / Multi-Note Switcher, Cross-Paper Jump & MathML LaTeX**：论文右侧笔记栏升级为多笔记视图（支持切换主笔记与全部关联笔记、新建关联笔记、手动关联/解绑、点击跨论文笔记上的关联文献 Chips 直接跳转）；支持 `[短名 p.N](paperread://jump?paper=<paperId>&page=N)` 跨论文精准跳页与 Vault 相对路径配图加载；内置零外部字体依赖、完全符合 `default-src 'none'` CSP 的 LaTeX-to-MathML 渲染器（行内 `$...$` 与行间 `$$...$$`）。

---

## [1.12.0] - 2026-12-27

### 新增 / Added
- **5 套双模预设主题 / 5 Dual-Mode Preset Themes**：新增「**跟随反重力（默认）**」「**Claude**（暖纸/炭灰 + 赤陶橙 + 衬线标题）」「**Codex**（极简黑白灰 + 利落窄圆角与工程细边线）」「**Linear**（冷石板灰 + 靛紫微光）」「**护眼墨纸**（低眩光宣纸 + 墨绿）」5 套预设；每套均独立调校浅色/深色两套色板并自动跟随 Antigravity 宿主深浅模式，保持与主界面视觉协调且不影响 PDF 原文与荧光笔辨识度。
- **「设置 → 外观」独立标签页 / Dedicated Appearance Tab**：设置弹窗扩展为 `常规 / 外观 / 翻译 / 扩展服务`，内置 5 张迷你双模配色预览卡，点击即可全界面实时预览并持久化保存；同步收拢「论文标题默认显示」与「底部精读译文字号」偏好设置。

---

## [1.11.0] - 2026-12-27

### 新增 / Added
- **论文标题翻译与三态切换 / Paper Title Translation & Display Toggle**：文库工具栏新增 `原文 | 译文 | 双语` 三态切换（状态持久化，同步生效于文库卡片与阅读页顶栏）；中文译题以 `title_zh` 持久化保存在 `NOTES.md` Frontmatter 与 SQLite 索引中，支持同时检索中英文标题、元数据弹窗手动润色或一键重译；切换至译文/双语模式及导入新论文时自动后台静默补齐。

### 优化 / Changed
- **主文库去顶栏 / Cleaner Top-Flush Library Layout**：彻底移除主文库视图顶部的蓝色 `PaperRead` 品牌栏，搜索栏与左侧导航直接顶格对齐，释放更多阅读与列表可视空间；仅在进入论文/笔记阅读页时保留精简单行导航条。
- **克制微动效与骨架屏 / Restrained Micro-Animations & Boot Skeleton**：引入统一阻尼缓动（`140–200ms`，纯 GPU 合成属性，兼容 `prefers-reduced-motion`）：涵盖文库/阅读器与分栏 Tab 淡入切换、弹窗与灯箱轻毛玻璃缩放入场、Toast 滑入、左侧目录与底部精读栏平滑展开、卡片微抬升与按钮按压反馈，以及首次连接 Shimmer 骨架屏。

---

## [1.10.0] - 2026-12-27

### 新增 / Added
- **「按词」语境查词模式 / Contextual Word-Lookup Mode**：顶部点选粒度栏升级为 `按词 | 按句 | 按段 | 关`；按词模式下悬停单字灰底预览、单击即带入当前所在句作为上下文语境精准直译专业术语（缓存键按短词+语境隔离），同时在「按句」模式下双击任意单词也可直接查词。
- **手动「+ 拼接」叠加翻译 / Manual Append-and-Translate (`+ 拼接` & `Shift + Click`)**：底部精读栏新增「`+ 拼接`」开关，同时支持按住 `Shift` 点击任意句子或跨栏/跨页半句直接追加到当前原文后合并翻译（自动修复断行连字符，支持跨页连续追加与一键「撤销」）。

### 优化 / Changed
- **设置界面极简重构 / Streamlined Settings UI**：精简为「常规 / 翻译 / 扩展服务」3 个清晰标签页，将百度 PaddleOCR 与 EasyScholar 收拢为带 `已配置 / 未配置` 徽章与「获取 Key ↗」直达入口的紧凑服务卡片，统一替换为原生滑动开关并移除冗余长段提示文案。

### 修复 / Fixed
- **更新检查免限流 / Rate-Limit-Free Update Checks**：将 GitHub 自动更新检查主通道改为无限流的 `github.com/.../releases/latest` 端点（保留 `api.github.com` 回退），彻底避免共享出口 IP 下的 `HTTP 403` 限流错误；同时修复 `node:sqlite` 无 FTS5 模块时的自动降级兼容。

---

## [1.9.0] - 2026-12-27

### 新增 / Added
- **GitHub 自动更新系统 / Auto-Update from GitHub Releases**：插件支持后台静默检测并自动更新至 GitHub 最新正式 Release（启动延迟 15 秒检查，之后每 6 小时检查一次），下载后经 `SHA256SUMS.txt` 校验并原子替换插件文件（绝不触碰 `~/PaperRead` 文献库与本地配置，失败自动回滚）。
- **设置页更新控制 / Update Controls in Settings**：可在「设置 → Vault 通用」中一键关闭或开启自动更新、配置可选 GitHub 下载代理前缀（适配国内网络加速），并随时点击「立即检查更新 / 立即更新」及查看更新日志。
- **顶部轻提示条 / Dismissible Update Banner**：后台自动更新完成后在界面顶部给出轻提示，提醒刷新 MCP 服务或重开 Antigravity 生效。
- **自动化发布流水线与更新日志 / Release Pipeline & Changelog**：新增 `scripts/package-release.mjs`、`.github/workflows/release.yml`（打 `v*` 标签时自动编译测试、打包 `paper-read-bundle.tar.gz` 与 `SHA256SUMS.txt` 并从 `CHANGELOG.md` 提取中英双语更新说明发布 GitHub Release）以及本 `CHANGELOG.md`。

---

## [1.8.0] - 2026-12-27

### 新增 / Added
- **真实文件夹分类管理 / Folder Classification CRUD**：文库侧边栏与窄屏筛选条支持新建文件夹（含嵌套子路径如 `bio/asthma`）、重命名、删除空文件夹，以及每篇论文一键移动到指定文件夹，直接映射 `papers/<folder>/` 真实目录。
- **EasyScholar 期刊指标集成 / EasyScholar Journal Metrics**：在「设置 → 期刊指标」中支持配置 EasyScholar SecretKey（附测试查询与按期刊名 30 天本地 SQLite 缓存）；导入论文或联网重拉元数据时自动补全影响因子（IF）、中科院分区、Top、JCR、CCF、核心目录与预警状态，写入 `NOTES.md` 并在论文卡片展示徽章，新增按影响因子 / 发表年份 / 标题排序。
- **GitHub 主页截图与英文文档 / Showcase Screenshots & English README**：新增裁剪优化后的三张核心界面截图与独立英文主页 `README.en.md`。

### 变更 / Changed
- **独立回收站目录 / Standalone Trash Path**：软删除目录由 `.agentero/.trash/` 迁移至 `.paperread/.trash/`，同时保持对旧 `.agentero/.trash/` 残留条目的向后兼容读取与恢复。

---

## [1.7.0] - 2026-12-27

### 新增 / Added
- **两级有界 LRU 翻译缓存 / Two-Tier Bounded LRU Translation Cache**：前端内存 200 条 LRU + 后端 SQLite 持久化 5,000 条（30 天 TTL 自动淘汰）+ 并发请求合并；底部栏新增「重译」按钮，设置页展示缓存条数/体积/命中率并支持一键清空。
- **防重复高亮与原地换色 / Deduplicated Highlighting**：`saveMark` 按归一化文本与坐标 IoU（≥ 0.72）自动去重，底部精读栏 4 色荧光笔支持点异色原地换色、再次点击同色取消高亮。

### 优化 / Changed
- **柔和灰底选中与零弹窗交互 / Calm Gray Selection & Zero Floating Popups**：移除选中句/段的蓝色底色与下划线，彻底删除正文悬浮工具条；按句单击、按段单击、拖拽划词与点击图表全部统一进入底部精读栏。

---

## [1.6.0] - 2026-12-27

### 新增 / Added
- **开源项目化首版发布 / Initial Open-Source Release**：独立工程化并开源至 GitHub（MIT 协议），涵盖原生 Antigravity MCP App 侧边栏阅读器、Bilibili Index-Translate（2B / 9B / 35B）免费翻译、百度 PaddleOCR 多面板图表瀑布流展览格、左侧可折叠多级目录、触摸板 60fps 双指缩放与 Agentero Vault 兼容知识库。
- **极简单色侧边栏图标 / Minimal Monochrome Sidebar Icon**：更换为自适应深浅色主题的翻开书页线条 SVG 图标。
- **无遮挡图表跳转 / Non-Obstructive Figure Jumps**：移除正文上的悬浮 Figure 标签，将当前句/段提及的图表跳转收口至底部精读栏。
