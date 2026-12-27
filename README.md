# PaperRead

**本地优先的学术论文精读器与 AI 科研知识库（Antigravity MCP App 插件 · 兼容 Agentero Vault）**

> *Local-first academic paper reader and AI research knowledge base built as a native Antigravity MCP App plugin, with Agentero / Obsidian Vault compatibility.*

<p align="center">
  <img src="./docs/screenshots/gallery.png" alt="PaperRead PDF 阅读与表图瀑布流展览格" width="100%" />
</p>

---

## 界面一览 / Screenshots

### 逐句精读 & B 站免费 Index-Translate 底部翻译栏
悬停柔和灰底预览、单击/划词自动翻译、2B/35B 实时切换、可拖拽高度与字号持久化、4 色防重复荧光笔与两级有界 LRU 翻译缓存：

<p align="center">
  <img src="./docs/screenshots/reading-dock.png" alt="PaperRead 逐句精读与底部翻译栏" width="100%" />
</p>

### PDF + `NOTES.md` 双栏实时笔记
左侧精读论文并随时按页码摘录，右侧 Markdown 编辑器支持编辑/预览/双栏实时同步与 `[[wikilink]]` 知识图谱关联：

<p align="center">
  <img src="./docs/screenshots/notes-split.png" alt="PaperRead 双栏 PDF 与 NOTES.md 实时预览" width="100%" />
</p>

---

## 核心特性 / Highlights

- **原生嵌入 Antigravity 侧边栏与全局文库**：既可以在对话侧边栏（`aux_pane`）边看 PDF 边与 AI 深度探讨，也可以从左侧栏（`global`）打开全屏论文库统一分类、检索与管理。
- **丝滑 PDF 精读体验**：
  - 触摸板 60fps 两阶段 GPU 双指捏合缩放 + 画布虚拟化渲染。
  - **悬停预览 + 单击直译**：跟随「按句 / 按段」模式，鼠标滑过正文即以柔和灰底平滑预览当前句或整段，单击或拖拽划词统一进入底部固定「逐句精读栏」并自动翻译，正文彻底零弹窗。
  - **字符级按句精读与防重复高亮**：基于 `caretRangeFromPoint` 与 `Range.getClientRects()` 精准定位字符，底部栏集成 4 色荧光笔（防重复叠加，点异色原地换色、再点同色取消）、`↑/↓` 顺句步进、`扩选整段`（含跨栏/跨页续接）、`A-/A+` 译文字号持久化、底部栏顶边自由拖拽调高与一键重译。
  - **两级有界 LRU 翻译缓存**：前端内存 200 条 LRU + 后端 SQLite 持久化 5,000 条 / 30 天自动淘汰 + 并发请求合并，重开论文秒出译文且绝不堆砌卡顿，设置页可查看缓存统计并一键清空。
  - **左侧可折叠多级目录**：无需 API Key，自动融合 PDF 内置书签、字体字号/粗斜体层级（区分 H1 大标题与 H2/H3 小标题）与版面解析标题，点击直达对应章节位置并随滚动高亮。
- **内置免费高质量翻译（Bilibili Index-Translate）**：默认接入 B 站开源免费翻译服务 `Index-Translate`（零 API Key），底部精读栏支持一键切换 **`2B` / `35B`**（及设置中的 `9B`），同时也支持自定义 OpenAI 兼容接口、本地 Ollama 与免费兜底引擎。
- **百度 AI Studio PaddleOCR 版面解析与图表展览格**：
  - 一键提交异步版面解析，自动归并多面板 Figure（如 A–P 子图）与跨页题注，识别跨栏/跨页逻辑段落续接，并将结果永久缓存为 `source/layout.json` 与 `PAPER.md`。
  - **瀑布流图表展览格**：`表图` 面板采用 1/2/3 列自适应 Masonry 布局，前端直接从 PDF 渲染高清裁切缩略图并支持点击放大（Lightbox）；文内提到的 `Figure / Table` 跳转按钮收口至底部精读栏，正文零遮挡，跳图后支持一键返回原页。
- **文献分类管理 & EasyScholar 期刊指标**：
  - **真实文件夹分类**：支持在文库侧边栏新建文件夹（含多级子文件夹）、重命名、删除空文件夹，以及每篇论文一键移动到指定文件夹，直接映射 `papers/<folder>/` 真实目录。
  - **EasyScholar 期刊元数据**：在设置中填入 EasyScholar SecretKey 后，导入论文或联网重拉元数据时自动补全 **影响因子（IF）、中科院升级版分区、Top、JCR 分区、CCF 等级、核心目录与预警状态**（按期刊名本地缓存 30 天省额度），论文卡片直接展示徽章并支持按影响因子 / 发表年份排序。
  - 支持 arXiv ID / DOI / URL / 本地 PDF 导入（经 Crossref & OpenAlex 自动补全元数据）、重复检测与一键合并、安全回收站（`.paperread/.trash/`）恢复、SQLite FTS5 中英文全文检索与 `[[wikilink]]` 双向笔记。

---

## 目录与数据规范 / Vault Layout

默认论文库路径为 `~/PaperRead`（可在插件设置中切换，纯文本 Markdown + JSON 规范，无需依赖任何第三方工具，也兼容现有 Agentero / Obsidian 目录）：

```text
~/PaperRead/
├── papers/
│   └── <folder>/<paper-id>/
│       ├── *.pdf                  # 原始论文 PDF
│       ├── NOTES.md               # YAML 元数据（含 IF/分区）+ 个人精读笔记
│       ├── PAPER.md               # 版面解析生成的全文 Markdown（可选）
│       ├── source/layout.json     # 规范化版面结构、图表与段落续接缓存
│       ├── assets/regions/        # 提取的图表资源
│       └── marks/*.json           # 高亮、译文与批注坐标
├── notes/                         # 跨论文概念/综述笔记
└── .paperread/.trash/             # 软删除回收站（可一键恢复或彻底清空）
```

---

## 快速安装 / Quick Install (Antigravity)

### 环境要求 / Prerequisites

- **Node.js ≥ 22.5**（需内置 `node:sqlite`；macOS 推荐 Homebrew `node`）
- **Antigravity** 桌面端

### 一键构建并安装到 Antigravity

```bash
git clone https://github.com/siyih2352-cloud/paper-read.git
cd paper-read
npm install
npm run deploy
```

`npm run deploy` 会依次执行类型检查、单文件 UI 与 MCP Server 编译、全部自动化测试，并将插件安装至 `~/.gemini/config/plugins/paper-read`（同时自动初始化 `~/PaperRead` 目录）。

随后在 Antigravity 中：
1. 打开 **Plugins（插件）** 面板，确认启用 **PaperRead**（若已运行旧版，在 MCP Servers 设置中刷新 `paper-read_paper-read`）。
2. 从左侧边栏点击 **PaperRead** 图标打开全屏文库，或在任意对话右上角 `+` 菜单中打开侧边栏阅读器。

---

## 翻译、版面解析与期刊指标配置 / Configuration

点击插件右上角 **设置（齿轮图标）** 即可配置，所有密钥仅保存在本地插件数据目录（`0600` 权限）：

- **划词翻译**：默认开箱即用 **Bilibili `Index-Translate`**（免费、免 Key，默认 `Index-Translate-35B-A3B`，阅读栏内可随时切换 `2B` / `35B`）；也可切换为自定义 OpenAI 兼容 API 或本地 Ollama，并可查看/清空本地两级翻译缓存。
- **百度版面解析（可选）**：填入百度 AI Studio 飞桨星河社区的 Access Token（[aistudio.baidu.com](https://aistudio.baidu.com/overview)），即可启用 `PaddleOCR-VL-1.5` 异步解析、多面板图表汇总与跨页续接识别。
- **期刊指标（可选）**：填入 [EasyScholar 开放接口](https://www.easyscholar.cc/console/user/open) 的 SecretKey，即可自动补全影响因子、中科院分区、JCR、CCF 等期刊指标。

---

## 本地开发与持续迭代 / Development

推荐直接将本仓库目录（如 `~/Projects/paper-read`）设为 Antigravity 的 Workspace 进行开发与迭代，仓库内已内置 [AGENTS.md](./AGENTS.md) 说明架构与约束。

```bash
npm run typecheck       # 服务端 + 前端 TypeScript 类型检查
npm run build           # 构建单文件 UI (dist/ui/index.html) 与 MCP Server (dist/server/)
npm test                # 运行单元测试与 MCP stdio 端到端测试
npm run install:plugin  # 将构建产物同步至 ~/.gemini/config/plugins/paper-read
npm run deploy          # typecheck + build + test + install:plugin 一键流水线
```

---

## License

[MIT](./LICENSE)
