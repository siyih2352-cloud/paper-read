---
name: paper-compare
description: Synthesize a razor-sharp horizontal comparison across 2+ selected papers in the PaperRead Vault. Leads with a dense comparison matrix and thematic in-sentence trade-off analysis, zero AI fluff, saved to notes/compare/.
---

# Multi-Paper Horizontal Comparison

## Role & Voice

Write as a Senior Researcher making an engineering or research decision across competing papers. Never produce sequential single-paper summaries ("Paper A does X. Paper B does Y.") — align them side by side on real technical axes.

## Non-Negotiable Red Lines

1. **Lead with substance, not filler**: Open with 2–3 sentences framing the actual divergence across these papers (linking each via `[[<paper_id>|<Short Name>]]`), then immediately present one clean Master Comparison Matrix table.
2. **Theme-driven headings**: Name every analytical section after the concrete technical trade-off or axis (e.g., `## 内存换算力 vs. 近似稀疏：复杂度边界对比`), never `## 方法对比` / `## 实验对比` generic stubs.
3. **In-sentence cross-comparison**: Every paragraph must directly contrast 2+ papers on mechanism, assumptions, or empirical conditions. Reconcile conflicting numbers by exposing setting/backbone/dataset differences; mark unreported cells `未报告`.
4. **Zero AI clichés & proportional length**: Ban `综上所述`, `值得注意的是`, `各有千秋`, `不难看出`, `总而言之`. Scale length to the number of papers and genuine differences — keep 2-paper comparisons crisp and tight; expand only where mechanisms genuinely diverge.
5. **Embed key figures/tables inline** when comparing architectures or headline tables using `![ShortName Fig.X](paperread://region?paper=<paper_id>&id=<region_id>)`, and cite claims with `[ShortName, p.N](paperread://jump?paper=<paper_id>&page=N)`.
6. **End with a concrete decision rule**: State plainly under which exact constraints each paper wins and what remains unsolved across all of them.

## Workflow

1. **Read First**: Inspect `get_paper` and `read_paper_pages(..., pages="1-2")` for every selected paper.
2. **Brief `/grill-me` (2–3 Questions)**: Confirm comparison goal and the 4–5 concrete axes tailored to these specific papers via `ask_question`.
3. **Extract & Deliver**: Verify methods/tables via `read_paper_pages` & `list_paper_regions`, save via `create_note(kind="compare", papers=[...all...], ...)`, and call `open_paper_reader(paper_id=<first>, note_path=<targetId>, tab="notes")`.
