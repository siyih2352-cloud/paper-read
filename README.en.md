<div align="center">

<img src="./plugin/assets/logo.svg" width="96" alt="PaperRead logo" />

# PaperRead

**Read papers, translate sentences, and let AI cite your own library with exact page numbers — all local-first.**

Native paper reader plugin for Antigravity · Free sentence translation · Figure & table parsing · Markdown notes · Obsidian / Agentero compatible

[![Release](https://img.shields.io/github/v/release/siyih2352-cloud/paper-read?color=blue)](https://github.com/siyih2352-cloud/paper-read/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A522.5-339933?logo=node.js&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-App-8A2BE2)
![Antigravity](https://img.shields.io/badge/Antigravity-Plugin-black)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](#-contributing)

[简体中文](./README.md) | **English**

[Features](#-features) · [AI Usage](#-let-ai-understand-your-library) · [Quick Start](#-quick-start) · [Configuration](#-optional-configuration) · [FAQ](#-faq)

<img src="./docs/screenshots/gallery.png" width="100%" alt="PaperRead reader with figure gallery" />

</div>

---

## ✨ Why PaperRead

| 📖 Read smoothly | 🌐 Translate instantly | 🤖 AI that knows your library |
|---|---|---|
| Hover to preview a sentence, click to translate — zero popups over the text. Auto-generated multi-level TOC and one-click figure jumps | Built-in Bilibili Index-Translate: **free, no API key**. Reopened papers show cached translations instantly | AI searches your whole vault and answers **with exact page citations**, then flips the side pane to the cited page |

> Your PDFs, notes, and highlights are plain local Markdown + JSON files. No upload, no lock-in — open them directly in Obsidian.

---

## 🧩 Features

| Capability | What you get |
|---|---|
| **Sentence reading dock** | Sentence/paragraph hover preview; click or select to translate in a bottom dock; `↑/↓` to step through sentences; expand to a full paragraph across columns and pages |
| **4-color highlighter** | No duplicate stacking; click another color to recolor in place, click the same color to remove |
| **Free translation** | Index-Translate by default (2B / 9B / 35B), plus any OpenAI-compatible API or local Ollama |
| **Smart TOC** | No key needed: fuses PDF bookmarks with font hierarchy into a collapsible H1/H2/H3 outline |
| **Figure gallery** | PaddleOCR layout parsing merges multi-panel figures (A–P) and cross-page captions into a zoomable masonry gallery |
| **Split-view notes** | PDF and `NOTES.md` side by side with live preview, `[[wikilinks]]`, and clickable page citations |
| **Library management** | Import arXiv / DOI / URL / local PDF with metadata auto-fill (Crossref & OpenAlex); duplicate merge, nested folders, trash |
| **Journal metrics** | EasyScholar integration shows IF, CAS quartile, JCR, CCF badges; sort by IF |
| **Full-text search** | SQLite FTS5 search across PDFs, notes, highlights, and translations (Chinese & English) |

<details>
<summary><b>📸 More screenshots</b></summary>

<img src="./docs/screenshots/reading-dock.png" alt="Sentence reading dock with translation" width="100%" />
<img src="./docs/screenshots/notes-split.png" alt="Split view of PDF and NOTES.md" width="100%" />

</details>

<details>
<summary><b>⚙️ Technical details</b></summary>

- Character-level sentence targeting via `caretRangeFromPoint` + `Range.getClientRects()`
- Two-tier translation cache: 200-entry in-memory LRU + SQLite 5,000 entries / 30 days, with in-flight request coalescing
- Two-phase GPU pinch zoom with canvas virtualization
- Strict MCP App CSP: single-file UI, `pdfjs-dist` v5 running in-thread (no Worker)

</details>

---

## 🤖 Let AI understand your library

PaperRead exposes MCP tools to Antigravity so the agent can **search, read, cite, annotate, and organize** your papers. Just ask:

```text
Import arXiv 2401.12345 into the "LLM Reasoning" folder and draft structured reading notes
Find every passage in my library about how mucus plugs form, with page citations
Open the paper I'm currently reading and summarize its method and results using my highlights
Extract the table in Figure 3 and compare it with the results of another paper
Find duplicate papers in my library and merge them, keeping all notes and highlights
```

| Tool | Purpose |
|---|---|
| `search_vault` | Search PDFs, notes, highlights, and translations; every hit carries a `paper_id#p<page>` citation |
| `read_paper_pages` | Read exact page text to ground quotes |
| `open_paper_reader` | Open the side pane at a page, highlight, or figure |
| `read_note` / `update_note` | Safely append to or rewrite `NOTES.md` with revision-based optimistic locking |
| `parse_paper` / `list_paper_regions` / `get_paper_region` | Layout parsing; read figures, tables, formulas as Markdown / LaTeX / HTML |
| `import_paper` / `find_duplicates` / `merge_papers` | Import, deduplicate, merge |
| `trash_paper` / `restore_trash_item` | Reversible soft delete |

<sub>Full workflow: [`plugin/skills/paper-read/SKILL.md`](./plugin/skills/paper-read/SKILL.md).</sub>

---

## 🆚 Comparison

| | Traditional reference managers | Online AI readers | **PaperRead** |
|---|:-:|:-:|:-:|
| Fully local, plain-text data | ✅ | ❌ | ✅ |
| Key-free sentence translation | ➖ via add-ons | ✅ | ✅ |
| AI cites **your whole library** with pages | ❌ | ➖ usually single paper | ✅ |
| AI drives the reader to the cited page | ❌ | ❌ | ✅ |
| Multi-panel figure parsing | ❌ | ➖ | ✅ |
| Markdown / Obsidian notes | ➖ | ❌ | ✅ |

---

## 🚀 Quick Start

**Prerequisites**: [Antigravity](https://antigravity.google) desktop and Node.js **≥ 22.5** (check with `node -v`).

```bash
git clone https://github.com/siyih2352-cloud/paper-read.git
cd paper-read && npm install
npm run deploy        # typecheck → build → test → install to ~/.gemini/config/plugins/paper-read
```

1. Enable **PaperRead** in Antigravity's **Plugins** panel
2. Click the PaperRead icon in the left sidebar to open the library (or open the side-pane reader from the `+` menu in any chat)
3. Import your first paper and start reading 🎉

> The vault lives at `~/PaperRead` by default (created on first install; configurable in Settings).

---

## ⚙ Optional configuration

Reading and translation work out of the box. Extras live under **⚙ Settings** (top right):

| Feature | Required | Free | How to get |
|---|:-:|:-:|---|
| Translation (Index-Translate) | No, on by default | ✅ no key | — |
| OpenAI-compatible API / Ollama | No | Depends on provider | Bring your own |
| Layout parsing (PaddleOCR-VL-1.5) | No | Free quota | [Baidu AI Studio](https://aistudio.baidu.com/overview) Access Token |
| Journal metrics (IF / quartiles) | No | Free quota | [EasyScholar](https://www.easyscholar.cc/console/user/open) SecretKey |

🔒 Keys are stored only in the local plugin data directory's `config.json` (mode `0600`) — never in the repo, never uploaded.

---

## 🗂 Data & privacy

- Papers, notes, and highlights are ordinary files — sync them with Git or any cloud drive, or open them in Obsidian
- If Agentero's `.agentero/catalog.sqlite` is present, it is **read-only**
- Deletions go to `.paperread/.trash/` first and can be restored any time

<details>
<summary>Vault layout</summary>

```text
~/PaperRead/
├── papers/<folder>/<paper-id>/
│   ├── *.pdf                  # Original PDF
│   ├── NOTES.md               # YAML metadata + reading notes
│   ├── PAPER.md               # Full-text Markdown from layout parsing (optional)
│   ├── source/layout.json     # Layout structure cache
│   ├── assets/regions/        # Figure/table assets
│   └── marks/*.json           # Highlights, translations, annotations
├── notes/                     # Cross-paper notes
└── .paperread/.trash/         # Trash
```

</details>

---

## ❓ FAQ

<details><summary>PaperRead icon doesn't appear after enabling?</summary>

Refresh `paper-read_paper-read` under Antigravity's **MCP Servers** settings, then reopen the pane.
</details>

<details><summary>Error: <code>node:sqlite</code> not found?</summary>

Your Node is older than 22.5. Upgrade (e.g. `brew install node` on macOS) and rerun `npm run deploy`.
</details>

<details><summary>How do I uninstall?</summary>

Delete `~/.gemini/config/plugins/paper-read`. Your vault at `~/PaperRead` is untouched.
</details>

---

## 🛠 Development

<details>
<summary>Architecture & commands</summary>

```mermaid
flowchart LR
  UI["React single-file UI<br/>(pdf.js v5)"] <-- MCP App --> S["MCP Server<br/>(Node 22 + SQLite FTS5)"]
  S --> V[("~/PaperRead Vault")]
  S --> T["Translation<br/>Index-Translate / OpenAI / Ollama"]
  S --> P["PaddleOCR layout parsing"]
  S --> E["Crossref · OpenAlex · EasyScholar"]
```

```bash
npm run typecheck       # Type check
npm run build           # Build UI and server
npm test                # Unit + MCP stdio end-to-end tests
npm run install:plugin  # Install into Antigravity
```

See [AGENTS.md](./AGENTS.md) for architecture constraints.
</details>

---

## 🗺 Roadmap

- [ ] Prebuilt release bundle (no local build required)
- [ ] _Feature requests welcome in [Issues](https://github.com/siyih2352-cloud/paper-read/issues)_

## 🤝 Contributing

Issues and PRs are welcome! Please run `npm run typecheck && npm run build && npm test` before submitting.

## 🙏 Acknowledgments

[pdf.js](https://github.com/mozilla/pdf.js) · [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) · Bilibili Index-Translate · Agentero · [EasyScholar](https://www.easyscholar.cc) · [Model Context Protocol](https://modelcontextprotocol.io)

## 📄 License

[MIT](./LICENSE) © siyih2352-cloud

<div align="center"><sub>If PaperRead saved you a late night, a ⭐ would mean a lot.</sub></div>
