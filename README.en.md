<div align="center">

<img src="./plugin/assets/logo.svg" width="88" alt="PaperRead logo" />

# PaperRead

**A local-first academic paper reader and AI research knowledge base**

Card & Table views · Free sentence translation · Figure parsing · 7 built-in & custom AI skills · Bidirectional Markdown notes

[![Release](https://img.shields.io/github/v/release/siyih2352-cloud/paper-read?color=blue)](https://github.com/siyih2352-cloud/paper-read/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A522.5-339933?logo=node.js&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-App-8A2BE2)
![Antigravity](https://img.shields.io/badge/Antigravity-Plugin-black)

[简体中文](./README.md) | **English**

[Demo](#-walkthrough) · [Features](#-core-features) · [AI Skills & Protocol](#-ai-skills-workbench--custom-protocol) · [Quick Start](#-quick-start) · [Configuration](#-configuration) · [Changelog](./CHANGELOG.md)

<img src="./docs/screenshots/library-cards.png" width="100%" alt="PaperRead Library Card View with frosted glass folders" />

</div>

---

| 📖 Focused Reader | 🤖 Built-In AI Research Engine | 🗂 Bidirectional Local Vault |
|---|---|---|
| Word/sentence/paragraph free translation, 4-color highlights, smart TOC, and multi-panel figure gallery | 7 `/grill-me` skills + custom skill protocol; reuses your local subscription CLIs with no extra API key | Card & Table views, drag-and-drop folders, auto-tagging, and many-to-many notes; Obsidian & Agentero compatible |

## 🎬 Walkthrough

<div align="center">
  <img src="./docs/screenshots/demo.webp" width="100%" alt="PaperRead walkthrough: library views, drag-and-drop folders, sentence translation, figures, and AI skills" />
</div>

## 🧩 Core Features

### 1. Library: Card & Table Views, Drag-and-Drop Folders & Auto-Tagging

- **Card & Table view switcher**: Card View renders frosted-glass folder cards with fanned real PDF page-1 cover thumbnails (disk-cached for instant reopen) and cover cards for papers; Table View offers a compact academic table with folder breadcrumbs.
- **Intuitive folder tree & omnidirectional drag-and-drop**: Expand folders directly in the left sidebar to preview and open papers; drag single or multi-selected papers onto folder cards, table folder rows, sidebar folders, or the root library.
- **Metadata, journal metrics & hybrid auto-tagging**: Import via arXiv, DOI, or local PDF with duplicate detection and soft-delete trash; EasyScholar journal metrics (`IF / CAS / JCR / CCF`); `Original / Translated / Bilingual` title display; automatic 2–4 tag generation on import that reuses existing Vault tags.
- **Themes & UI font scaling**: 4 dual-mode presets (`Antigravity Default / Claude / Codex / Linear`, auto-synced with host light/dark mode) plus `12px–18px` global UI font scaling that never distorts the PDF canvas.

### 2. Deep Reading: Free Sentence Translation & Multi-Panel Figure Gallery

<img src="./docs/screenshots/reader-figures.png" width="100%" alt="PaperRead sentence translation dock and PaddleOCR figure gallery" />

- **Zero-key translation**: Powered by Bilibili Index-Translate (`2B / 9B / 35B`) by default—hover to preview, click to translate. Supports `Word / Sentence / Paragraph` granularity (double-click any word in sentence mode for contextual lookup), `+ Append` / `Shift+Click` cross-column stitching, and a two-tier LRU + SQLite cache.
- **Highlights & smart outline**: 4-color deduplicated highlights, multi-level TOC derived from bookmarks and typography, and 60fps trackpad pinch zoom.
- **PaddleOCR figure gallery**: Async Baidu AI Studio layout parsing groups multi-panel subfigures with cross-page captions into a masonry gallery with lightbox zoom and one-click jump back to the PDF page.

### 3. Bidirectional Knowledge Base: Multi-Notes, Inline Figures & Math

<img src="./docs/screenshots/reader-notes.png" width="100%" alt="PaperRead split view of PDF and Markdown notes" />

- **Many-to-many paper–note linking**: Keeps `{paper}/NOTES.md` while storing categorized notes under `notes/<kind>/` linked to one or more papers; moving folders or merging duplicates rewrites references automatically.
- **Academic typography & citations**: Supports `[[wikilinks]]`, clickable `[ShortName, p.N](paperread://jump?...)` cross-paper page jumps, inline cropped PDF figures with HD lightbox, and CSP-safe LaTeX-to-MathML formulas with zero external font dependencies.
- **Full-text search**: SQLite FTS5 search across PDFs, notes, highlights, and translations, jumping straight to the cited page.

## 🤖 AI Skills Workbench & Custom Protocol

<img src="./docs/screenshots/ai-workbench.png" width="100%" alt="PaperRead AI Research Workbench" />

PaperRead ships with 7 research skills—**Deep Read**, **Paper Compare**, **Paper Q&A**, **Literature Survey**, **Peer Critique**, **Idea Evaluator**, and **Academic Writing**—runnable either via the Antigravity chat agent in the side pane or directly in the background from the full-page library.

- **Reuse your local subscription CLIs**: Auto-detects `agy`, `claude`, `codex`, and `gemini` CLIs (with one-click background installer & progress bar in Settings, plus macOS terminal login), and also supports any OpenAI-compatible API or local Ollama.
- **In-app `/grill-me` interview & non-blocking job dock**: Pre-reads the selected papers and generates 2–3 tailored clarifying questions before drafting (or skip straight to output); active jobs minimize to a floating bottom-right pill and open the generated note automatically when done.
- **Custom skills & `paperread-skill/v1` protocol**: Edit any built-in skill (with one-click reset to default) or add your own under `.paperread/skills/<id>/SKILL.md` in your Vault. Click **+ New / Import Skill** for three workflows:
  1. **AI Guided Creator**: Describe what you want in plain language; AI runs a 2–3 question `/grill-me` interview and drafts a validated `SKILL.md`.
  2. **Import `SKILL.md`**: Drop or paste an external skill file with live protocol diagnostics and one-click **AI Auto-Adapt**.
  3. **Write from Template**: Author directly against the built-in protocol skeleton with live validation.

<img src="./docs/screenshots/skill-creator.png" width="100%" alt="PaperRead AI Skill Creator and protocol validator" />

<details>
<summary><b>Antigravity MCP Tools Overview (Chat Collaboration)</b></summary>

Ask the Antigravity agent in natural language to work directly on your Vault:

```text
Import arXiv 2401.12345 into "LLM Reasoning" and auto-tag it
Find passages in my library about mucus plug formation with page citations
Using my highlights and Figure 2, write a deep-read note into notes/deep-read/
```

| Group | Tools |
|---|---|
| Search & Reading | `search_vault` · `read_paper_pages` · `open_paper_reader` · `get_paper` |
| Notes & Links | `create_note` · `read_note` · `update_note` · `list_notes` · `link_note_papers` · `resolve_wikilink` |
| Layout & Marks | `parse_paper` · `list_paper_regions` · `get_paper_region` · `add_mark` · `list_marks` |
| Maintenance | `import_paper` · `update_paper_metadata` · `find_duplicates` · `merge_papers` · `trash_paper` · `restore_trash_item` |

</details>

## 🚀 Quick Start

Requires [Antigravity](https://antigravity.google) and **Node.js ≥ 22.5** (built-in `node:sqlite`).

### Option 1: Prebuilt Release Bundle (Recommended, no build step)

```bash
mkdir -p ~/.gemini/config/plugins/paper-read && \
curl -fsSL https://github.com/siyih2352-cloud/paper-read/releases/latest/download/paper-read-bundle.tar.gz | \
tar -xz -C ~/.gemini/config/plugins/paper-read
```

### Option 2: Build from Source (Developers)

```bash
git clone https://github.com/siyih2352-cloud/paper-read.git
cd paper-read && npm install
npm run deploy
```

**Get started in 3 steps**:
1. Enable PaperRead in Antigravity's **Plugins** panel (or refresh the `paper-read_paper-read` MCP server).
2. Open the full-page library from the left sidebar, or the side-pane reader from any chat's `+` menu.
3. Drop a PDF or paste an arXiv ID / DOI to read and translate immediately with zero API keys; connect a local CLI in **Settings → AI Engine** to run all research skills.

## ⚙ Configuration

All settings live in the in-app **Settings** modal; secrets stay local in `${PLUGIN_DATA}/config.json` (`0600`):

| Module | Default | Notes |
|---|---|---|
| Translation (Index-Translate) | Enabled | Free, no key required; optionally switch to OpenAI-compatible API or Ollama |
| AI Research Engine | Auto-detect local CLIs | Reuses `agy / claude / codex / gemini` (one-click install), or OpenAI / Ollama |
| Layout & Figure Parsing | Optional | [Baidu AI Studio](https://aistudio.baidu.com/overview) Access Token (`PaddleOCR-VL-1.5`) |
| Journal Metrics | Optional | [EasyScholar](https://www.easyscholar.cc/console/user/open) SecretKey (30-day local cache) |
| Auto-Update | Enabled | Tracks GitHub Releases with SHA-256 verification and optional proxy prefix |

## 🗂 Vault Layout

Stored locally at `~/PaperRead` as plain Markdown and JSON—opens directly in Obsidian and stays compatible with Agentero:

```text
~/PaperRead/
├── papers/<folder>/<paper-id>/
│   ├── *.pdf                    # Original PDF
│   ├── NOTES.md                 # Metadata, tags, and primary note
│   ├── PAPER.md                 # Parsed full text
│   ├── source/layout.json       # Figures, tables, formulas, and paragraphs
│   ├── assets/regions/          # Cached inline figure crops
│   └── marks/*.json             # Highlights and translation marks
├── notes/
│   ├── deep-read/               # Categorized notes (compare / survey / critique / idea / writing / qa)
│   └── ...
└── .paperread/
    ├── skills/<id>/SKILL.md     # Custom skills and built-in skill overrides
    └── .trash/                  # Soft-delete trash with one-click restore
```

## ❓ FAQ & Development

<details><summary>The UI still shows an older version or the icon is missing</summary>

Refresh `paper-read_paper-read` in Antigravity's **MCP Servers** settings (or restart Antigravity), then reopen PaperRead.
</details>

<details><summary><code>node:sqlite</code> not found</summary>

Upgrade Node.js to 22.5 or newer.
</details>

<details><summary>How to uninstall</summary>

Delete `~/.gemini/config/plugins/paper-read`. Your papers and notes in `~/PaperRead` remain untouched.
</details>

<details><summary>Local development & architecture</summary>

```bash
npm run typecheck        # Type check server and UI
npm run build            # Single-file UI + server build
npm test                 # Run test suite
npm run deploy           # Build, test, and install locally
npm run package:release  # Build self-contained release bundle + SHA256SUMS.txt
```

```mermaid
flowchart LR
  UI["Single-File React UI<br/>(pdf.js v5 in-thread)"] <-- MCP App --> S["MCP Server<br/>(Node + SQLite FTS5)"]
  S --> V[("~/PaperRead Vault")]
  S --> AI["Local CLIs · OpenAI · Ollama"]
  S --> T["Index-Translate"]
  S --> P["PaddleOCR · EasyScholar · OpenAlex"]
```

See [AGENTS.md](./AGENTS.md) for engineering constraints. [Issues](https://github.com/siyih2352-cloud/paper-read/issues) and PRs are welcome.
</details>

## 🙏 Acknowledgments

[pdf.js](https://github.com/mozilla/pdf.js) · [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) · Bilibili Index-Translate · Agentero · [EasyScholar](https://www.easyscholar.cc) · [OpenAlex](https://openalex.org) · [Model Context Protocol](https://modelcontextprotocol.io)

## 📄 License

[MIT](./LICENSE)
