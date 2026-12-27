# PaperRead — Project Guide for Antigravity

PaperRead is a local-first academic paper reader and AI research knowledge base built as an **Antigravity MCP App plugin** (Agentero Vault compatible).

## Repository Layout

- `src/server/` — Node.js (≥22.5, built-in `node:sqlite` + FTS5) MCP server (`index.ts`), Agentero-compatible Vault engine (`vault.ts`), PDF metadata & arXiv/DOI/Crossref/OpenAlex importer (`importer.ts`, `pdf-extract.ts`), Baidu AI Studio PaddleOCR async layout parser & v2 multi-panel normalizer (`paddle-parser.ts`), Bilibili Index-Translate / OpenAI / Ollama / free fallback translator (`translator.ts`), and persistent settings (`config.ts`).
- `src/ui/` — React + Vite single-file MCP App frontend (`App.tsx`, `components/PdfReader.tsx`, `components/RegionsPanel.tsx`, `components/LibraryView.tsx`, `components/NotesPanel.tsx`, `components/MarksPanel.tsx`, `components/SettingsModal.tsx`, `lib/sentence.ts`, `lib/toc.ts`, `lib/pdfCrop.ts`).
- `src/shared/types.ts` — Shared TypeScript types between server and UI.
- `src/test/paper-read.test.ts` — End-to-end automated tests (PDF extraction, VaultEngine, live MCP stdio server).
- `plugin/` — Antigravity plugin manifest (`plugin.json`), `mcp_config.json`, launcher (`bin/paper-read-server`), monochrome icon (`assets/logo.svg`), and bundled `skills/paper-read/SKILL.md`.
- `scripts/install-plugin.mjs` — Installs the compiled bundle into `~/.gemini/config/plugins/paper-read` and initializes `~/PaperRead` if absent.

## Key Engineering Constraints

1. **MCP App Single-File & CSP (`default-src 'none'`)**:
   - `npm run build:ui` uses `vite-plugin-singlefile` to emit one self-contained `dist/ui/index.html` (< 10 MiB, 0 external `<script src>` or `<link href>`).
   - Never use `new Worker()` in the UI — `PdfReader.tsx` binds `globalThis.pdfjsWorker = pdfjsWorker` so `pdfjs-dist` v5 runs in-thread under CSP.
   - Respect Antigravity's 24 in-flight `callServerTool` cap per view (e.g. crop Figures/Tables directly from the loaded `pdfDoc` canvas via `lib/pdfCrop.ts`).
2. **PDF Buffer Detach Safety (`pdfjs-dist` v5)**:
   - Always pass an isolated copy `new Uint8Array(buf.byteLength)` to `pdfjs.getDocument({ data })` in Node so the caller's `Buffer` is never detached to 0 bytes.
3. **Agentero Vault Compatibility**:
   - Default Vault: `~/PaperRead` (`papers/<folder>/<paper-id>/`, `NOTES.md`, `PAPER.md`, `source/layout.json`, `marks/*.json`, `assets/regions/`, `notes/*.md`, `.paperread/.trash/`).
   - Never mutate `.agentero/catalog.sqlite` — only read it if present; PaperRead stores its own SQLite FTS5 index, L2 translation cache, and EasyScholar 30-day journal cache under `${PLUGIN_DATA}`.
4. **No Secrets in Git**:
   - User API keys (PaddleOCR Access Token, OpenAI key, EasyScholar SecretKey) live strictly in `${PLUGIN_DATA}/config.json` (mode `0600`), never in this repo.

## Development Workflow

```bash
# Typecheck, build single-file UI + server, and run all tests
npm run typecheck && npm run build && npm test

# Install updated plugin into ~/.gemini/config/plugins/paper-read
npm run install:plugin

# Package self-contained release tarball + SHA256SUMS.txt into release-dist/
npm run package:release

# Full build + test + install in one command
npm run deploy
```

After `npm run install:plugin`, hot-reload the running Antigravity MCP server (`paper-read_paper-read`) via `RefreshMcpServers` (or **MCP Servers** settings) and reopen the PaperRead pane.

## Release & Changelog Convention (Mandatory)

For **every** major/minor release (`vX.Y.0` or `vX.Y.Z`):
1. Bump `version` in `package.json`, `plugin/plugin.json`, and `src/server/index.ts`.
2. Add a bilingual (Chinese + English) entry at the top of `CHANGELOG.md` under `## [X.Y.Z] - YYYY-MM-DD` grouped by `Added / Changed / Fixed`.
3. Run `npm run deploy` and `npm run package:release` to verify tests and generate `release-dist/paper-read-bundle.tar.gz` + `release-dist/SHA256SUMS.txt`.
4. Push `main` and publish the GitHub Release (`vX.Y.Z`) with the matching bilingual release notes from `CHANGELOG.md` and the attached `paper-read-bundle.tar.gz` + `SHA256SUMS.txt` assets (also automated by `.github/workflows/release.yml` on `v*` tag push) so all installed plugins can auto-update seamlessly.
