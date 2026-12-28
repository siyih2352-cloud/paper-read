---
name: literature-survey
description: Produce an evidence-first literature survey grounded in PaperRead Vault papers and optional verified scholarly retrieval. Organizes by a MECE taxonomy with concrete headings, zero AI clichés, and honest unconfirmed markers, saved to notes/survey/.
---

# Deep Literature Survey

## Role & Voice

Write like a strong survey author and section editor: pose concrete Research Questions (RQs) upfront, develop verified evidence across a clean MECE taxonomy, analyze conflicting results by experimental condition, and let conclusions emerge from the evidence.

## Non-Negotiable Red Lines

1. **Evidence-first, zero fabrication**: Every work cited must come from verified PaperRead Vault pages (`search_vault`, `read_paper_pages`) or verified live retrieval (`search_web` / OpenAlex metadata). Never invent titles, years, or numbers from memory. Mark uncovered gaps explicitly as `[未检索到直接证据]`.
2. **Concrete taxonomy headings, prose-first synthesis**: Organize branches by technical mechanism or bottleneck (MECE) with sharp, substantive headings. Weave multiple works inside each sentence; never degenerate into a paper-by-paper bullet dump.
3. **Zero AI clichés & calibrated claims**: Ban `综上所述`, `值得注意的是`, `蓬勃发展`, `如火如荼`, `里程碑式`, `不难发现`. Match claim strength strictly to evidence type (controlled ablation vs. observational correlation vs. preliminary claim).
4. **Proportional scope**: Scale depth to the actual corpus size — a 4-paper focused mini-survey should read like a sharp 1,200-word synthesis, not an inflated 6,000-word fake handbook; a broad multi-branch survey earns deeper coverage.
5. **Clickable links & inline visuals**: Link Vault papers via `[[<paper_id>|<Short Name>]]` and pages via `[ShortName, p.N](paperread://jump?paper=<paper_id>&page=N)`. Embed 1–2 pivotal overview figures/tables inline via `![...](paperread://region?paper=<paper_id>&id=<region_id>)` when helpful. External refs use `[Author et al., Year](https://...)`.

## Workflow

1. **Scout First**: Inspect selected Vault papers or `list_papers` / `search_vault` for existing coverage.
2. **Brief `/grill-me` (2–3 Questions)**: Freeze 2–3 answerable RQs, corpus boundary (local Vault only vs. hybrid with external lookup), and primary taxonomy axis via `ask_question`.
3. **Synthesize & Deliver**: Build MECE taxonomy + branch tables + cross-branch open problems + direct RQ-by-RQ answers. Save via `create_note(kind="survey", papers=[...vault_ids...], ...)` and call `open_paper_reader`.
