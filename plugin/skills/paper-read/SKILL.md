---
name: paper-read
description: Read, search, annotate, deduplicate, and organize academic papers and linked Markdown notes in the user's local PaperRead Vault (Agentero-compatible) using PaperRead MCP tools and the side-pane PDF reader.
---

# PaperRead Research Workspace

Use the `paper-read` MCP tools whenever the user works with papers or notes in their library, imports arXiv/DOI/PDF papers, cleans up duplicates/trash, or launches any bundled PaperRead research skill.

## Vault Layout & Multi-Note Knowledge Model

- `papers/<topic>/<paper-id>/`: PDF, legacy/primary `NOTES.md`, optional `PAPER.md`, `source/layout.json`, `marks/*.json`, `assets/regions/`.
- `notes/<kind>/<slug>.md`: Categorized Markdown notes linked to one or more papers via YAML frontmatter (`title`, `kind`, `papers: [...]`, `tags`, `created`, `updated`) and body `[[wikilink]]`s. One paper can be linked to arbitrarily many notes (`deep-read`, `critique`, `compare`, `survey`, `idea`, `writing`, `qa`, `general`).
- `.paperread/.trash/`: Reversible soft-delete storage.

## Core Tool Workflow

1. **Locate & verify evidence first (Text-First, Context-Lean)**:
   - **Never** bulk-load Vault PDFs via the host `read_file` tool in `page_image` mode when plain text suffices — multi-page PDF images rapidly bloat long sessions and trigger streaming timeouts. Always start with PaperRead's lightweight text tools below, and only inspect a single page image if a specific unparsed chart strictly requires visual inspection.
   - Call `search_vault` for ranked full-text hits across PDF pages, `PAPER.md`, notes, and highlights (`marks`).
   - Call `read_paper_pages(paper_id, pages="...")` to verify exact wording and page numbers in targeted 3–8 page chunks before quoting.
   - Call `list_paper_regions(paper_id, kind=...)` and `get_paper_region(paper_id, region_id)` to inspect parsed figures, tables, equations, and sections (or `parse_paper` if not parsed yet).
   - Call `list_marks(paper_id)` to incorporate the user's highlights, translations, and inline notes, and `add_mark(paper_id, page, text, color, note, translation)` to save new page-anchored highlights or reading annotations back into `marks/*.json`.
2. **Drive the side pane**:
   - Call `open_paper_reader(paper_id, page, highlight_id, region_id, note_path, tab)` to open a paper at an exact page/region or show a newly created linked note in the right panel.
   - Call `open_paper_library()` to open or focus the PaperRead Vault library dashboard in the side pane.
3. **Create & link Markdown notes cleanly**:
   - Call `create_note(title, kind, papers, tags, content)` to save new structured Markdown notes directly under `notes/<kind>/` with valid YAML frontmatter and bidirectional links.
   - Call `list_notes(paper_id=..., kind=...)` to inspect existing notes linked to a paper or category.
   - Call `link_note_papers(note_path, add_paper_ids=..., remove_paper_ids=...)` to link/unlink papers on any existing note.
   - Call `resolve_wikilink(target)` to resolve any `[[wikilink]]` slug, title, or arXiv ID to its canonical `paper_id` or `notes/...` path before reading or linking.
   - Call `read_note` before `update_note(..., mode="replace", expected_revision=...)` for safe optimistic concurrency; prefer `mode="append"` when adding sections to existing notes.
   - Always use clickable citations: `[ShortName, p.N](paperread://jump?paper=<paper_id>&page=N)` (or `[p.N](paperread://jump?page=N)` inside single-paper `NOTES.md`) and `[[paper_id|ShortName]]` wikilinks.
4. **Bundled Research Skills**:
   - `paper-deep-read` — Lecture-style deep reading note (`notes/deep-read/`)
   - `paper-critique` — Top-venue reviewer critique & reproducibility audit (`notes/critique/`)
   - `paper-compare` — Multi-paper horizontal comparison matrix (`notes/compare/`)
   - `literature-survey` — Survey-grade MECE literature synthesis (`notes/survey/`)
   - `idea-evaluator` — Five-dimension research idea evaluation & fatal-flaws gate (`notes/idea/`)
   - `academic-writing` — Related Work drafting, paragraph flow, and claim-evidence audit (`notes/writing/`)
   - `paper-qa` — Grounded single/multi-paper Q&A distilled into a permanent note (`notes/qa/`)
5. **Import, deduplicate & soft-delete**:
   - Use `import_paper`, `refresh_paper_metadata`, `update_paper_metadata`, `find_duplicates`, `merge_papers`, `trash_paper`, `trash_note`, `list_trash`, and `restore_trash_item`.
