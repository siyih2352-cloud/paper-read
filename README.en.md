<div align="center">

<img src="./plugin/assets/logo.svg" width="96" alt="PaperRead logo" />

# PaperRead

**A local-first paper reader and AI research knowledge base**

Sentence translation · Figure parsing · Markdown notes · Page-cited AI answers

[![Release](https://img.shields.io/github/v/release/siyih2352-cloud/paper-read?color=blue)](https://github.com/siyih2352-cloud/paper-read/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A522.5-339933?logo=node.js&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-App-8A2BE2)
![Antigravity](https://img.shields.io/badge/Antigravity-Plugin-black)

[简体中文](./README.md) | **English**

[Features](#-features) · [AI Collaboration](#-ai-collaboration) · [Quick Start](#-quick-start) · [Configuration](#-configuration) · [Changelog](./CHANGELOG.md) · [FAQ](#-faq)

<img src="./docs/screenshots/gallery.png" width="100%" alt="PaperRead reader with figure gallery" />

</div>

## ✨ Highlights

| 📖 Focused reading | 🌐 Instant translation | 🤖 AI collaboration |
|---|---|---|
| Hover to preview a sentence, click to translate; auto-generated TOC and one-click figure jumps | Built-in Bilibili Index-Translate, free with no API key | AI searches your whole library with page citations and jumps the reader to the cited page |

## 🧩 Features

| Feature | Description |
|---|---|
| **Sentence reading** | Preview by word, sentence, or paragraph (double-click any word in sentence mode); use `+ Append` or `Shift+click` to stitch split fragments across columns/pages |
| **Highlighter** | Four colors; click to switch or remove |
| **Translation engines** | Index-Translate by default (2B / 9B / 35B), or any OpenAI-compatible API or Ollama |
| **Smart TOC** | Multi-level outline built from PDF bookmarks and font hierarchy |
| **Figure gallery** | PaddleOCR layout parsing merges multi-panel figures and cross-page captions into a masonry gallery |
| **Split-view notes** | Edit `NOTES.md` beside the PDF with `[[wikilinks]]` and page citations |
| **Library management** | Import via arXiv / DOI / URL / PDF with metadata auto-fill, `Original / Translated / Bilingual` title display toggle, duplicates, folders, and trash |
| **Journal metrics** | EasyScholar integration for impact factor, CAS quartile, JCR, and CCF |
| **Full-text search** | Chinese and English search across PDFs, notes, highlights, and translations |
| **Theme presets** | 5 dual-mode presets (`Antigravity Default / Claude / Codex / Linear / Paper`), auto-synced with host light/dark mode |

<details>
<summary><b>More screenshots</b></summary>

<img src="./docs/screenshots/reading-dock.png" alt="Sentence reading dock with translation" width="100%" />
<img src="./docs/screenshots/notes-split.png" alt="Split view of PDF and NOTES.md" width="100%" />

</details>

<details>
<summary><b>Technical details</b></summary>

- Character-level sentence targeting: `caretRangeFromPoint` + `Range.getClientRects()`
- Two-tier translation cache: in-memory LRU + SQLite, with request coalescing
- Two-phase GPU pinch zoom with canvas virtualization
- Single-file UI under strict MCP App CSP, `pdfjs-dist` v5 running in-thread

</details>

## 🤖 AI Collaboration

PaperRead provides MCP tools that let Antigravity search, read, cite, and organize your papers. For example:

```text
Import arXiv 2401.12345 into the "LLM Reasoning" folder and draft reading notes
Find passages in my library about how mucus plugs form, with page numbers
Summarize this paper's method and findings based on my highlights
Extract the table in Figure 3 and compare it with another paper's results
Find and merge duplicate papers
```

| Tool | Purpose |
|---|---|
| `search_vault` | Library-wide search with `paper_id#p<page>` citations |
| `read_paper_pages` | Read the text of specific pages |
| `open_paper_reader` | Open a paper at a page, highlight, or figure |
| `read_note` / `update_note` | Read and update notes |
| `parse_paper` / `list_paper_regions` / `get_paper_region` | Layout parsing for figures, tables, and formulas |
| `import_paper` / `find_duplicates` / `merge_papers` | Import, deduplicate, and merge |
| `trash_paper` / `restore_trash_item` | Delete and restore |

See [SKILL.md](./plugin/skills/paper-read/SKILL.md) for the full workflow.

## 🚀 Quick Start

Requires [Antigravity](https://antigravity.google) and Node.js ≥ 22.5.

```bash
git clone https://github.com/siyih2352-cloud/paper-read.git
cd paper-read && npm install
npm run deploy
```

1. Enable PaperRead in Antigravity's **Plugins** panel
2. Open the library from the left sidebar, or the side-pane reader from a chat's `+` menu
3. Import a paper and start reading

## ⚙ Configuration

Enable extras as needed in the plugin's Settings:

| Feature | Setup |
|---|---|
| Translation (Index-Translate) | Enabled by default |
| OpenAI-compatible API / Ollama | Your own endpoint and key |
| Layout parsing (PaddleOCR-VL-1.5) | [Baidu AI Studio](https://aistudio.baidu.com/overview) Access Token |
| Journal metrics | [EasyScholar](https://www.easyscholar.cc/console/user/open) SecretKey |
| Auto-update | Enabled by default via GitHub Releases (toggleable, optional proxy) |

## 🗂 Library Structure

The library lives at `~/PaperRead` as Markdown and JSON, opens directly in Obsidian, and is compatible with Agentero.

```text
~/PaperRead/
├── papers/<folder>/<paper-id>/
│   ├── *.pdf                  # Original PDF
│   ├── NOTES.md               # Metadata and notes
│   ├── PAPER.md               # Parsed full text
│   ├── source/layout.json     # Layout structure
│   ├── assets/regions/        # Figure and table assets
│   └── marks/*.json           # Highlights and annotations
├── notes/                     # Cross-paper notes
└── .paperread/.trash/         # Trash
```

## ❓ FAQ

<details><summary>The PaperRead icon doesn't appear</summary>

Refresh `paper-read_paper-read` under **MCP Servers** settings, then reopen the pane.
</details>

<details><summary><code>node:sqlite</code> not found</summary>

Upgrade Node.js to 22.5 or later, then run `npm run deploy` again.
</details>

<details><summary>How to uninstall</summary>

Delete `~/.gemini/config/plugins/paper-read`.
</details>

## 🛠 Development

```bash
npm run typecheck       # Type check
npm run build           # Build UI and server
npm test                # Run tests
npm run install:plugin  # Install into Antigravity
```

```mermaid
flowchart LR
  UI["React UI<br/>(pdf.js)"] <-- MCP App --> S["MCP Server<br/>(Node + SQLite FTS5)"]
  S --> V[("~/PaperRead")]
  S --> T["Translation"]
  S --> P["PaddleOCR"]
  S --> E["Crossref · OpenAlex · EasyScholar"]
```

See [AGENTS.md](./AGENTS.md) for architecture notes. [Issues](https://github.com/siyih2352-cloud/paper-read/issues) and PRs are welcome.

## 🙏 Acknowledgments

[pdf.js](https://github.com/mozilla/pdf.js) · [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) · Bilibili Index-Translate · Agentero · [EasyScholar](https://www.easyscholar.cc) · [Model Context Protocol](https://modelcontextprotocol.io)

## 📄 License

[MIT](./LICENSE)
