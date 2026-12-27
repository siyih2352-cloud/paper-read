<div align="center">

<img src="./plugin/assets/logo.svg" width="96" alt="PaperRead logo" />

# PaperRead

**本地优先的论文精读器与 AI 科研知识库**

逐句翻译 · 图表解析 · Markdown 笔记 · AI 带页码引用

[![Release](https://img.shields.io/github/v/release/siyih2352-cloud/paper-read?color=blue)](https://github.com/siyih2352-cloud/paper-read/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A522.5-339933?logo=node.js&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-App-8A2BE2)
![Antigravity](https://img.shields.io/badge/Antigravity-Plugin-black)

**简体中文** | [English](./README.en.md)

[功能](#-功能) · [AI 协作](#-ai-协作) · [快速开始](#-快速开始) · [配置](#-配置) · [更新日志](./CHANGELOG.md) · [常见问题](#-常见问题)

<img src="./docs/screenshots/gallery.png" width="100%" alt="PaperRead 论文阅读与图表展览格" />

</div>

## ✨ 亮点

| 📖 专注阅读 | 🌐 即时翻译 | 🤖 AI 协作 |
|---|---|---|
| 悬停预览句子，单击即译；自动生成目录，图表一键跳转 | 内置 Bilibili Index-Translate，免费、无需 API Key | AI 检索整个文献库并附页码引用，阅读器同步跳转到对应页 |

## 🧩 功能

| 功能 | 说明 |
|---|---|
| **逐句精读** | 按词、按句或按段预览（按句下双击可临时查词）；支持「+ 拼接」或 `Shift+点击` 跨栏跨页叠加翻译 |
| **荧光笔** | 四色高亮，点击切换颜色或取消 |
| **翻译引擎** | 默认 Index-Translate（2B / 9B / 35B），也可接入 OpenAI 兼容接口或 Ollama |
| **智能目录** | 结合 PDF 书签与字体层级，自动生成多级目录 |
| **图表展览格** | 基于 PaddleOCR 版面解析，归并多面板子图与跨页题注，瀑布流浏览 |
| **双栏笔记** | PDF 与 `NOTES.md` 并排编辑，支持 `[[wikilink]]` 与页码引用 |
| **文献管理** | 通过 arXiv / DOI / URL / PDF 导入并补全元数据，支持标题「原文 / 译文 / 双语」切换、查重、文件夹与回收站 |
| **期刊指标** | 接入 EasyScholar，显示影响因子、中科院分区、JCR、CCF |
| **全文检索** | 中英文全文检索，覆盖 PDF、笔记、高亮与译文 |
| **预设主题** | 内置「跟随反重力 / Claude / Codex / Linear / 护眼墨纸」5 套双模预设，自动同步宿主深浅色 |

<details>
<summary><b>更多截图</b></summary>

<img src="./docs/screenshots/reading-dock.png" alt="逐句精读与底部翻译栏" width="100%" />
<img src="./docs/screenshots/notes-split.png" alt="双栏 PDF 与 NOTES.md" width="100%" />

</details>

<details>
<summary><b>技术细节</b></summary>

- 字符级句子定位：`caretRangeFromPoint` + `Range.getClientRects()`
- 两级翻译缓存：前端 LRU + 后端 SQLite，合并并发请求
- 双指缩放两阶段 GPU 渲染，画布虚拟化
- 单文件 UI，符合 MCP App 严格 CSP，`pdfjs-dist` v5 主线程运行

</details>

## 🤖 AI 协作

PaperRead 为 Antigravity 提供一组 MCP 工具，AI 可以检索、阅读、引用和整理你的论文。例如：

```text
导入 arXiv 2401.12345 到「LLM 推理」文件夹，并生成阅读笔记
在文献库中找出讨论 mucus plug 形成机制的段落，附页码
结合我的高亮，梳理这篇论文的核心方法和结论
提取 Figure 3 的表格，与另一篇论文的结果对比
找出重复论文并合并
```

| 工具 | 用途 |
|---|---|
| `search_vault` | 全库检索，结果附 `paper_id#p页码` |
| `read_paper_pages` | 读取指定页原文 |
| `open_paper_reader` | 打开论文并跳转到指定页、高亮或图表 |
| `read_note` / `update_note` | 读取和更新笔记 |
| `parse_paper` / `list_paper_regions` / `get_paper_region` | 版面解析，读取图、表与公式 |
| `import_paper` / `find_duplicates` / `merge_papers` | 导入、查重与合并 |
| `trash_paper` / `restore_trash_item` | 删除与恢复 |

完整工作流见 [SKILL.md](./plugin/skills/paper-read/SKILL.md)。

## 🚀 快速开始

需要 [Antigravity](https://antigravity.google) 与 Node.js ≥ 22.5。

```bash
git clone https://github.com/siyih2352-cloud/paper-read.git
cd paper-read && npm install
npm run deploy
```

1. 在 Antigravity 的 **Plugins** 面板中启用 PaperRead
2. 点击左侧边栏图标打开文库，或在对话的 `+` 菜单中打开侧边栏阅读器
3. 导入一篇论文，开始阅读

## ⚙ 配置

在插件右上角的设置中按需开启：

| 功能 | 获取方式 |
|---|---|
| 翻译（Index-Translate） | 默认启用 |
| OpenAI 兼容接口 / Ollama | 自备服务地址与 Key |
| 版面解析（PaddleOCR-VL-1.5） | [百度 AI Studio](https://aistudio.baidu.com/overview) Access Token |
| 期刊指标 | [EasyScholar](https://www.easyscholar.cc/console/user/open) SecretKey |
| 自动更新 | 默认开启（跟踪 GitHub Releases，可关闭并支持代理前缀） |

## 🗂 文献库结构

论文库默认位于 `~/PaperRead`，以 Markdown 和 JSON 存储，可直接用 Obsidian 打开，兼容 Agentero。

```text
~/PaperRead/
├── papers/<folder>/<paper-id>/
│   ├── *.pdf                  # 原始 PDF
│   ├── NOTES.md               # 元数据与笔记
│   ├── PAPER.md               # 版面解析全文
│   ├── source/layout.json     # 版面结构
│   ├── assets/regions/        # 图表资源
│   └── marks/*.json           # 高亮与批注
├── notes/                     # 跨论文笔记
└── .paperread/.trash/         # 回收站
```

## ❓ 常见问题

<details><summary>启用后没有看到 PaperRead 图标</summary>

在 **MCP Servers** 设置中刷新 `paper-read_paper-read`，然后重新打开面板。
</details>

<details><summary>提示找不到 <code>node:sqlite</code></summary>

请将 Node.js 升级到 22.5 或更高版本，再执行 `npm run deploy`。
</details>

<details><summary>如何卸载</summary>

删除 `~/.gemini/config/plugins/paper-read` 即可。
</details>

## 🛠 开发

```bash
npm run typecheck       # 类型检查
npm run build           # 构建 UI 与 Server
npm test                # 运行测试
npm run install:plugin  # 安装到 Antigravity
```

```mermaid
flowchart LR
  UI["React UI<br/>(pdf.js)"] <-- MCP App --> S["MCP Server<br/>(Node + SQLite FTS5)"]
  S --> V[("~/PaperRead")]
  S --> T["翻译服务"]
  S --> P["PaddleOCR"]
  S --> E["Crossref · OpenAlex · EasyScholar"]
```

架构说明见 [AGENTS.md](./AGENTS.md)。欢迎提交 [Issue](https://github.com/siyih2352-cloud/paper-read/issues) 和 PR。

## 🙏 致谢

[pdf.js](https://github.com/mozilla/pdf.js) · [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) · Bilibili Index-Translate · Agentero · [EasyScholar](https://www.easyscholar.cc) · [Model Context Protocol](https://modelcontextprotocol.io)

## 📄 License

[MIT](./LICENSE)
