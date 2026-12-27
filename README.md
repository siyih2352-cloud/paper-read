<div align="center">

<img src="./plugin/assets/logo.svg" width="96" alt="PaperRead logo" />

# PaperRead

**读论文、译句子、让 AI 带页码引用你的文献库 —— 全部在本地完成。**

Antigravity 原生论文精读插件 · 免费逐句翻译 · 图表智能解析 · Markdown 笔记 · 兼容 Obsidian / Agentero

[![Release](https://img.shields.io/github/v/release/siyih2352-cloud/paper-read?color=blue)](https://github.com/siyih2352-cloud/paper-read/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A522.5-339933?logo=node.js&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-App-8A2BE2)
![Antigravity](https://img.shields.io/badge/Antigravity-Plugin-black)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](#-参与贡献)

**简体中文** | [English](./README.en.md)

[功能](#-功能一览) · [AI 用法](#-让-ai-读懂你的文献库) · [快速开始](#-快速开始) · [配置](#-可选配置) · [常见问题](#-常见问题)

<img src="./docs/screenshots/gallery.png" width="100%" alt="PaperRead 论文阅读与图表展览格" />

</div>

---

## ✨ 为什么是 PaperRead

| 📖 读得顺 | 🌐 译得快 | 🤖 AI 懂你的文献库 |
|---|---|---|
| 悬停预览句子、单击即译，正文零弹窗；自动生成多级目录，图表一键跳转 | 内置 Bilibili Index-Translate，**免费、免 API Key**，重新打开论文秒出译文 | AI 能检索全库并**带精确页码引用**，还能直接把侧边栏翻到它引用的那一页 |

> 你的 PDF、笔记、高亮全部是本地的 Markdown + JSON 文件，不上传、不锁定，Obsidian 可以直接打开。

---

## 🧩 功能一览

| 能力 | 你能得到什么 |
|---|---|
| **逐句精读栏** | 按句 / 按段悬停预览，单击或划词后在底部栏翻译；`↑/↓` 逐句步进，可跨栏、跨页扩选整段 |
| **4 色荧光笔** | 高亮不会重复叠加，点另一个颜色就地换色，再点同色取消 |
| **免费翻译** | 默认使用 Index-Translate（2B / 9B / 35B 可切换），也支持 OpenAI 兼容接口和本地 Ollama |
| **智能目录** | 无需 Key，融合 PDF 书签与字体层级，自动生成可折叠的 H1/H2/H3 目录 |
| **图表展览格** | 接入 PaddleOCR 版面解析，自动归并 A–P 多面板子图和跨页题注，以瀑布流方式浏览并可点击放大 |
| **双栏笔记** | PDF 与 `NOTES.md` 左右并排，实时预览，支持 `[[wikilink]]` 和可点击的页码引用 |
| **文献管理** | 支持 arXiv / DOI / URL / 本地 PDF 导入，自动补全元数据；查重合并、多级文件夹、回收站 |
| **期刊指标** | 接入 EasyScholar，自动显示 IF、中科院分区、JCR、CCF 徽章，并可按 IF 排序 |
| **全文检索** | SQLite FTS5 中英文全文检索，覆盖 PDF、笔记、高亮和译文 |

<details>
<summary><b>📸 更多截图</b></summary>

<img src="./docs/screenshots/reading-dock.png" alt="逐句精读与底部翻译栏" width="100%" />
<img src="./docs/screenshots/notes-split.png" alt="双栏 PDF 与 NOTES.md" width="100%" />

</details>

<details>
<summary><b>⚙️ 技术细节（给好奇的你）</b></summary>

- 基于 `caretRangeFromPoint` + `Range.getClientRects()` 实现字符级句子定位
- 两级翻译缓存：前端 200 条 LRU + 后端 SQLite 5,000 条 / 30 天，并合并并发请求
- 触摸板双指缩放分两阶段 GPU 渲染，并对画布做虚拟化
- 遵守 MCP App 严格 CSP，单文件 UI，`pdfjs-dist` v5 在主线程运行（不使用 Worker）

</details>

---

## 🤖 让 AI 读懂你的文献库

PaperRead 向 Antigravity 暴露了一组 MCP 工具，AI 可以**检索、阅读、引用、做笔记、整理**你的论文库。在对话里直接这样说：

```text
帮我导入 arXiv 2401.12345，放到「LLM 推理」文件夹，并生成一份结构化阅读笔记
在我的文献库里找出所有讨论 mucus plug 形成机制的段落，附页码引用
打开我最近在读的那篇论文，结合我的高亮梳理核心方法和实验结论
把 Figure 3 的表格内容提取出来，和另一篇论文的结果做对比
找出库里的重复论文并合并，保留所有笔记和高亮
```

| 工具 | 作用 |
|---|---|
| `search_vault` | 全库检索 PDF、笔记、高亮和译文，每条结果带 `paper_id#p页码` 引用 |
| `read_paper_pages` | 读取指定页原文，确保引用准确 |
| `open_paper_reader` | 让侧边栏打开论文并跳到对应页、高亮或图表 |
| `read_note` / `update_note` | 用 revision 做乐观锁，安全地追加或改写 `NOTES.md` |
| `parse_paper` / `list_paper_regions` / `get_paper_region` | 版面解析，以 Markdown / LaTeX / HTML 读取图、表和公式 |
| `import_paper` / `find_duplicates` / `merge_papers` | 导入、查重、合并 |
| `trash_paper` / `restore_trash_item` | 可恢复的软删除 |

<sub>完整工作流见 [`plugin/skills/paper-read/SKILL.md`](./plugin/skills/paper-read/SKILL.md)。</sub>

---

## 🆚 对比

| | 传统文献管理器 | 在线 AI 阅读器 | **PaperRead** |
|---|:-:|:-:|:-:|
| 数据完全在本地、纯文本格式 | ✅ | ❌ | ✅ |
| 免 Key 逐句翻译 | ➖ 需插件 | ✅ | ✅ |
| AI 带页码引用**你自己的全库** | ❌ | ➖ 通常只针对单篇 | ✅ |
| AI 可以直接操控阅读器跳页 | ❌ | ❌ | ✅ |
| 多面板图表解析 | ❌ | ➖ | ✅ |
| Markdown / Obsidian 笔记 | ➖ | ❌ | ✅ |

---

## 🚀 快速开始

**前置条件**：[Antigravity](https://antigravity.google) 桌面端、Node.js **≥ 22.5**（运行 `node -v` 确认）

```bash
git clone https://github.com/siyih2352-cloud/paper-read.git
cd paper-read && npm install
npm run deploy        # 类型检查 → 构建 → 测试 → 安装到 ~/.gemini/config/plugins/paper-read
```

1. 在 Antigravity 的 **Plugins** 面板中启用 **PaperRead**
2. 点击左侧边栏的 PaperRead 图标打开文库（也可以在对话右上角 `+` 菜单中打开侧边栏阅读器）
3. 导入第一篇论文，开始阅读 🎉

> 论文库默认位于 `~/PaperRead`，首次安装时自动创建，可以在设置中更改。

---

## ⚙ 可选配置

不做任何配置也能使用全部阅读和翻译功能。以下增强项在插件右上角 **⚙ 设置** 中填写：

| 功能 | 是否必需 | 是否免费 | 获取方式 |
|---|:-:|:-:|---|
| 划词翻译（Index-Translate） | 否，默认开启 | ✅ 免 Key | — |
| OpenAI 兼容接口 / Ollama | 否 | 取决于服务商 | 自备 |
| 版面解析（PaddleOCR-VL-1.5） | 否 | 有免费额度 | [百度 AI Studio](https://aistudio.baidu.com/overview) Access Token |
| 期刊指标（IF / 分区） | 否 | 有免费额度 | [EasyScholar](https://www.easyscholar.cc/console/user/open) SecretKey |

🔒 所有密钥只保存在本地插件数据目录的 `config.json` 中（文件权限 `0600`），不会进入仓库，也不会上传。

---

## 🗂 数据与隐私

- 论文、笔记、高亮都是普通文件，可以用 Git 或网盘同步，也可以直接用 Obsidian 打开
- 如果检测到 Agentero 的 `.agentero/catalog.sqlite`，**只读不写**
- 删除操作先移入 `.paperread/.trash/`，可以随时恢复

<details>
<summary>Vault 目录结构</summary>

```text
~/PaperRead/
├── papers/<folder>/<paper-id>/
│   ├── *.pdf                  # 原始 PDF
│   ├── NOTES.md               # YAML 元数据 + 精读笔记
│   ├── PAPER.md               # 版面解析生成的全文（可选）
│   ├── source/layout.json     # 版面结构缓存
│   ├── assets/regions/        # 图表资源
│   └── marks/*.json           # 高亮、译文、批注
├── notes/                     # 跨论文笔记
└── .paperread/.trash/         # 回收站
```

</details>

---

## ❓ 常见问题

<details><summary>启用后看不到 PaperRead 图标？</summary>

在 Antigravity 的 **MCP Servers** 设置中刷新 `paper-read_paper-read`，然后重新打开面板。
</details>

<details><summary>启动时报错 <code>node:sqlite</code> 找不到？</summary>

Node 版本低于 22.5。请升级 Node（macOS 可用 `brew install node`），然后重新执行 `npm run deploy`。
</details>

<details><summary>如何卸载？</summary>

删除 `~/.gemini/config/plugins/paper-read` 即可。你的论文库 `~/PaperRead` 不会受影响。
</details>

---

## 🛠 开发

<details>
<summary>架构与命令</summary>

```mermaid
flowchart LR
  UI["React 单文件 UI<br/>(pdf.js v5)"] <-- MCP App --> S["MCP Server<br/>(Node 22 + SQLite FTS5)"]
  S --> V[("~/PaperRead Vault")]
  S --> T["翻译<br/>Index-Translate / OpenAI / Ollama"]
  S --> P["PaddleOCR 版面解析"]
  S --> E["Crossref · OpenAlex · EasyScholar"]
```

```bash
npm run typecheck       # 类型检查
npm run build           # 构建 UI 与 Server
npm test                # 单元测试 + MCP stdio 端到端测试
npm run install:plugin  # 安装到 Antigravity
```

架构约束见 [AGENTS.md](./AGENTS.md)。
</details>

---

## 🗺 Roadmap

- [ ] 预构建 Release 包（无需本地构建）
- [ ] _欢迎在 [Issues](https://github.com/siyih2352-cloud/paper-read/issues) 提需求_

## 🤝 参与贡献

欢迎提交 Issue 和 PR！提交前请运行 `npm run typecheck && npm run build && npm test`。

## 🙏 致谢

[pdf.js](https://github.com/mozilla/pdf.js) · [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) · Bilibili Index-Translate · Agentero · [EasyScholar](https://www.easyscholar.cc) · [Model Context Protocol](https://modelcontextprotocol.io)

## 📄 License

[MIT](./LICENSE) © siyih2352-cloud

<div align="center"><sub>如果 PaperRead 帮你少熬了一夜，欢迎点个 ⭐</sub></div>
