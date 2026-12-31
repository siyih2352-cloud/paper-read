<div align="center">

<img src="./plugin/assets/logo.svg" width="88" alt="PaperRead logo" />

# PaperRead

**本地优先的论文精读器与 AI 科研知识库**

卡片/表格双视图 · 逐句免费翻译 · 图表解析 · 7 大内置与自定义 AI 科研技能 · 双向 Markdown 笔记

[![Release](https://img.shields.io/github/v/release/siyih2352-cloud/paper-read?color=blue)](https://github.com/siyih2352-cloud/paper-read/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A522.5-339933?logo=node.js&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-App-8A2BE2)
![Antigravity](https://img.shields.io/badge/Antigravity-Plugin-black)

**简体中文** | [English](./README.en.md)

[实机演示](#-实机演示) · [核心功能](#-核心功能) · [AI 技能与自定义协议](#-ai-技能工作台与自定义协议) · [快速开始](#-快速开始) · [配置](#-按需配置) · [更新日志](./CHANGELOG.md)

<img src="./docs/screenshots/library-cards.png" width="100%" alt="PaperRead 文库卡片视图与磨砂文件夹" />

</div>

---

| 📖 四视图阅读器 | 🤖 内置 AI 科研引擎 | 🗂 本地双向知识库 |
|---|---|---|
| 零配置划选/按词/按句免费精读，可选版面解析解锁「原文/译文/对照/双语」四视图与多面板图表跳转 | 7 大 `/grill-me` 技能 + 自定义技能协议，直接复用本机订阅 CLI，无需额外 API Key | 卡片/表格双视图、拖拽归类、自动打标、一篇多笔记双向关联，兼容 Obsidian 与 Agentero |

## 🎬 实机演示

<div align="center">
  <img src="./docs/screenshots/demo.webp" width="100%" alt="PaperRead 实机操作演示：文库视图、逐句精读翻译、图表与 AI 技能" />
</div>

## 🧩 核心功能

### 1. 论文库：卡片 / 表格双视图、拖拽归类与自动打标

- **卡片视图与表格视图一键切换**：卡片视图展示磨砂质感文件夹卡片（扇形叠放最多 3 张真实 PDF 首页封面，本地缓存秒开）与论文封面卡片；表格视图提供高密度学术清单与目录面包屑。
- **直觉化侧栏与全向拖拽**：左侧边栏支持展开文件夹树直接预览/打开论文；卡片或表格行可直接拖拽到主区文件夹、左侧边栏目录树或根目录，多选时支持批量拖入。
- **元数据、指标与自动打标**：支持 arXiv / DOI / 本地 PDF 导入、查重合并与回收站；自动补全 EasyScholar 期刊指标（IF / 中科院分区 / JCR / CCF），支持标题「原文 / 译文 / 双语」切换；导入时默认自动生成 2–4 个中英混合标签并优先复用文库已有标签。
- **外观与字号**：内置「跟随反重力 / Claude / Codex / Linear」4 套双模预设主题（自动同步宿主深浅色），支持 `12px–18px` 全局界面字号缩放（不影响 PDF 原文画布清晰度）。

### 2. 论文精读：零配置划选翻译、四视图覆盖译与图表展览格

<img src="./docs/screenshots/reader-figures.png" width="100%" alt="PaperRead 逐句精读翻译与多面板图表展览格" />

- **零配置开箱精读**：拖入本地 PDF 无需配置任何云端 Key，即可直接鼠标拖选高亮、双击语境查词或使用 `按词 / 按句` 单击精读（默认内置 Bilibili Index-Translate `2B / 9B / 35B` 免费翻译，亦支持 OpenAI 兼容接口与本地 Ollama 离线翻译）；前端 LRU + 后端 SQLite 两级缓存。
- **PaddleOCR 四视图与图表展览格（可选增强）**：配置百度 AI Studio Access Token 解析版面后，自动解锁 `原文 / 译文（原位排版覆盖）/ 对照（左右双栏同步滚动）/ 双语` 四视图切换、跨栏跨页段落续接、页边图表芯片跳转与右侧多面板 Figure/Table 瀑布流展览格（支持一键带高清裁切图插入笔记）。
- **高亮批注与智能目录**：中英双视图四色荧光笔点击换色或取消，自动防重；融合 PDF 书签与字体排版自动生成多级目录，触摸板 60fps 双指缩放。

### 3. 双向知识库：一篇多笔记、内联主图与数学公式

<img src="./docs/screenshots/reader-notes.png" width="100%" alt="PaperRead 双栏 PDF 与 Markdown 笔记" />

- **多笔记双向关联**：保留 `{paper}/NOTES.md` 的同时，支持按类别在 `notes/<kind>/` 下为同一篇或多篇论文沉淀多份独立 Markdown 笔记；移动文件夹或合并重复论文时自动重写引用链接。
- **学术排版与精准溯源**：支持 `[[wikilink]]`、`[短名, p.N](paperread://jump?...)` 跨论文跳页、内联 PDF 区域主图裁切（自动缓存并支持灯箱放大），以及符合严格 CSP 的零外部字体 LaTeX-to-MathML 数学公式渲染。
- **全文检索**：基于 SQLite FTS5，回车一键检索全部 PDF 正文、笔记、高亮与译文，结果直达对应页。

## 🤖 AI 技能工作台与自定义协议

<img src="./docs/screenshots/ai-workbench.png" width="100%" alt="PaperRead AI 研究工作台" />

PaperRead 内置 7 个开箱即用的科研技能：**深度精读**、**多篇对比**、**文献提问**、**文献综述**、**审稿批判**、**Idea 评估**、**学术写作**，既可在对话侧边栏交由 Antigravity Agent 执行，也可在全屏文库中通过内置引擎直接后台运行。

- **复用本机订阅 CLI，无需额外买 API Key**：支持自动探测并调用本机已登录订阅的 `agy` / `claude` / `codex` / `gemini` 官方 CLI（设置页支持一键后台安装与进度条，macOS 一键拉起终端登录），亦兼容 OpenAI 接口与本地 Ollama。
- **`/grill-me` 追问卡片与非阻塞后台任务**：运行前先预读论文原文并动态生成 2–3 道贴合本文的单选题对齐关注点（支持跳过直出）；生成过程收起为右下角任务胶囊，不影响继续读论文，完成后自动落盘笔记并打开预览。
- **自定义技能与 `paperread-skill/v1` 协议**：支持编辑任意内置技能（随时可「恢复内置默认」），自定义技能保存在 Vault 内的 `.paperread/skills/<id>/SKILL.md`。点击「+ 新建 / 导入技能」提供三种方式：
  1. **AI 追问创建**：用自然语言描述需求，由 AI 通过 2–3 轮 `/grill-me` 追问生成合规 `SKILL.md`；
  2. **导入 `SKILL.md`**：拖入或粘贴外部技能文件，实时校验协议兼容性并支持「一键 AI 自动适配协议」；
  3. **模板手写**：按内置协议骨架编写并实时检查。

<img src="./docs/screenshots/skill-creator.png" width="100%" alt="PaperRead AI 追问创建与导入自定义技能" />

<details>
<summary><b>Antigravity MCP 工具速览（对话协作）</b></summary>

在对话中可直接用自然语言让 Agent 调用 PaperRead 工具操作文献库，例如：

```text
导入 arXiv 2401.12345 到「LLM 推理」文件夹并自动打标
在文献库中找出讨论 mucus plug 形成机制的段落，附页码引用
结合我的高亮和 Figure 2，生成一篇精读讲义并保存到 notes/deep-read/
```

| 工具组 | 主要工具 |
|---|---|
| 检索与阅读 | `search_vault` · `read_paper_pages` · `open_paper_reader` · `open_paper_library` · `get_paper` |
| 笔记与双链 | `create_note` · `read_note` · `update_note` · `list_notes` · `link_note_papers` · `resolve_wikilink` |
| 版面与批注 | `parse_paper` · `list_paper_regions` · `get_paper_region` · `add_mark` · `list_marks` |
| 文库维护 | `import_paper` · `update_paper_metadata` · `find_duplicates` · `merge_papers` · `trash_paper` · `restore_trash_item` |

</details>

## 🚀 快速开始

运行环境：[Antigravity](https://antigravity.google) 与 **Node.js ≥ 22.5**（内置 `node:sqlite`）。

### 方式一：预编译包安装（推荐，免克隆与编译）

```bash
mkdir -p ~/.gemini/config/plugins/paper-read && \
curl -fsSL https://github.com/siyih2352-cloud/paper-read/releases/latest/download/paper-read-bundle.tar.gz | \
tar -xz -C ~/.gemini/config/plugins/paper-read
```

### 方式二：源码部署（开发者）

```bash
git clone https://github.com/siyih2352-cloud/paper-read.git
cd paper-read && npm install
npm run deploy
```

**三步上手**：
1. 在 Antigravity 的 **Plugins** 面板启用 PaperRead（或刷新 `paper-read_paper-read` MCP 服务）。
2. 点击左侧栏 `PaperRead` 打开全屏文库，或在任意对话的 `+` 菜单打开侧边栏阅读器。
3. 拖入本地 PDF 或粘贴 arXiv / DOI 即可零配置开始精读与免费翻译；在「设置 → AI 引擎」连接本机订阅 CLI 即可启用全套 AI 科研技能。

## ⚙ 按需配置

所有配置在插件「设置」面板中完成，密钥仅保存在本机 `${PLUGIN_DATA}/config.json`（权限 `0600`）：

| 模块 | 默认状态 | 说明 |
|---|---|---|
| 逐句翻译（Index-Translate） | 默认启用 | 免费免 Key，也可切换 OpenAI 兼容接口或 Ollama |
| AI 科研引擎 | 自动探测本机 CLI | 复用已订阅的 `agy / claude / codex / gemini`（支持一键安装），或填 API / Ollama |
| 版面与全文译（PaddleOCR） | 可选增强 | 填入 [百度 AI Studio](https://aistudio.baidu.com/overview) Access Token（推荐 `PaddleOCR-VL-1.5`），解锁四视图全文覆盖译、跨栏段落点选与表图展览格 |
| 期刊指标 | 可选 | 填入 [EasyScholar](https://www.easyscholar.cc/console/user/open) SecretKey（按期刊名缓存 30 天） |
| 自动更新 | 默认启用 | 跟踪 GitHub Releases 自动校验替换，支持配置国内代理前缀或手动关闭 |

## 🗂 文献库结构

默认位于 `~/PaperRead`，纯本地 Markdown + JSON 存储，可直接用 Obsidian 打开，兼容 Agentero Vault：

```text
~/PaperRead/
├── papers/<folder>/<paper-id>/
│   ├── *.pdf                    # 原始 PDF
│   ├── NOTES.md                 # 元数据、标签与主笔记
│   ├── PAPER.md                 # 版面解析全文
│   ├── source/layout.json       # 图表、公式与段落区块索引
│   ├── assets/regions/          # 内联图表缓存
│   └── marks/*.json             # 荧光笔高亮与译文批注
├── notes/
│   ├── deep-read/               # 精读讲义（另含 compare / survey / critique / idea / writing / qa）
│   └── ...
└── .paperread/
    ├── skills/<id>/SKILL.md     # 自定义技能与内置技能覆写
    └── .trash/                  # 回收站（支持一键恢复）
```

## ❓ 常见问题 & 开发

<details><summary>更新或启用后界面仍是旧版 / 看不到图标</summary>

在 Antigravity 的 **MCP Servers** 设置中刷新 `paper-read_paper-read`（或重启 Antigravity），然后重新点开左侧 `PaperRead` 面板即可。
</details>

<details><summary>提示找不到 <code>node:sqlite</code></summary>

请将本机 Node.js 升级至 22.5 或更高版本。
</details>

<details><summary>如何卸载</summary>

删除 `~/.gemini/config/plugins/paper-read` 即可，不会影响 `~/PaperRead` 中的文献与笔记。
</details>

<details><summary>本地开发与架构说明</summary>

```bash
npm run typecheck        # TypeScript 类型检查
npm run build            # 单文件 UI + Server 构建
npm test                 # 运行自动化测试
npm run deploy           # 构建、测试并安装到本地插件目录
npm run package:release  # 生成自包含发布包与 SHA256SUMS.txt
```

```mermaid
flowchart LR
  UI["React 单文件 UI<br/>(pdf.js v5 主线程)"] <-- MCP App --> S["MCP Server<br/>(Node + SQLite FTS5)"]
  S --> V[("~/PaperRead Vault")]
  S --> AI["订阅 CLI · OpenAI · Ollama"]
  S --> T["Index-Translate"]
  S --> P["PaddleOCR · EasyScholar · OpenAlex"]
```

工程约束详见 [AGENTS.md](./AGENTS.md)。欢迎提交 [Issue](https://github.com/siyih2352-cloud/paper-read/issues) 与 PR。
</details>

## 🙏 致谢

[pdf.js](https://github.com/mozilla/pdf.js) · [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) · Bilibili Index-Translate · Agentero · [EasyScholar](https://www.easyscholar.cc) · [OpenAlex](https://openalex.org) · [Model Context Protocol](https://modelcontextprotocol.io)

## 📄 License

[MIT](./LICENSE)
