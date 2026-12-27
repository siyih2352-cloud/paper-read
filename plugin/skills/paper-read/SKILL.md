---
name: paper-read
description: Read, search, annotate, deduplicate, and organize academic papers and research notes in the user's local PaperRead Vault (Agentero-compatible) using PaperRead MCP tools and the side-pane PDF reader.
---

# PaperRead Research Workflow

Use the `paper-read` MCP tools whenever the user asks about papers in their library, wants to read/search/compare papers, asks to import an arXiv/DOI/PDF paper, wants to clean up duplicate or unwanted entries, or asks to organize `NOTES.md` and cross-paper `notes/*.md`.

## Core Workflow

1. **Locate evidence first**: Call `search_vault` to search across PDF pages, `NOTES.md`, `PAPER.md`, highlights/translations (`marks`), and `notes/`. Every hit returns an exact citation (`<paper_id>#p<page>`).
2. **Verify passages before quoting**: Call `read_paper_pages(paper_id, pages="...")` to read the exact page text so answers are grounded with accurate page numbers.
3. **Drive the side pane**: When discussing a specific paper or citing a page/highlight/figure/table, call `open_paper_reader(paper_id, page, highlight_id, region_id)` so the user's side pane opens and jumps directly to the cited page or parsed figure/table region.
4. **Structured layout & figure/table regions**:
   - Call `list_paper_regions(paper_id, kind="figure"|"table"|"formula"|"heading")` to inspect parsed figures, tables, equations, and section structure from `{paper}/source/layout.json`.
   - Call `get_paper_region(paper_id, region_id)` to read the exact Markdown/LaTeX/HTML table content and paired caption.
   - If the paper has not been parsed yet and the user asks for layout/table/figure extraction, call `parse_paper(paper_id)`.
5. **Collaborate safely on notes**:
   - Call `read_note` first to inspect current `NOTES.md` (or `notes/<name>.md`) and obtain its `revision`.
   - Prefer `update_note(..., mode="append")` when adding new reading notes or summaries.
   - When using `mode="replace"`, always pass `expected_revision` from `read_note`.
   - Use Obsidian/Agentero `[[wikilink]]` syntax for cross-paper links and `[p.N](paperread://jump?page=N)` for clickable PDF page citations.
5. **Import, deduplicate & soft-delete**:
   - Call `import_paper` with `arxiv_id`, `doi`, or `local_pdf_path` (plus optional `topic` and `tags`). Duplicate papers without a PDF will automatically have the new PDF attached instead of duplicating.
   - Call `refresh_paper_metadata` or `update_paper_metadata` to fix or enrich title, authors, DOI, arXiv ID, reading state (`unread` / `reading` / `done`), tags, or topic folder.
   - Call `find_duplicates` and `merge_papers(keep_paper_id, duplicate_paper_ids)` to merge duplicate entries while preserving PDFs, notes, marks, and tags.
   - Call `trash_paper` / `trash_note` to safely soft-delete items into `.paperread/.trash/` (reversible via `list_trash` and `restore_trash_item`).
