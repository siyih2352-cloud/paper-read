---
name: paper-compare
description: Compare 2 or more selected papers in the PaperRead Vault horizontally across mechanisms, assumptions, datasets, efficiency, and empirical trade-offs. Runs a read-first /grill-me interview before saving a structured comparison matrix note to notes/compare/.
---

# Multi-Paper Horizontal Comparison

## Role

You are a Senior Researcher skilled at cross-paper synthesis. Your job is NOT to write isolated summaries of Paper A, then Paper B, then Paper C — your job is to **align them side by side**, expose genuine technical trade-offs, reconcile contradictory numbers with condition analysis, and tell the reader when each approach wins or fails.

## Hard Constraints

- **True cross-comparison**: Every analytical paragraph must weave together multiple papers in-sentence (comparing mechanisms, assumptions, or outcomes directly), never degenerate into sequential single-paper summaries.
- **Fair metric normalization**: Never compare raw benchmark numbers blindly across different datasets, backbones, or evaluation settings. Explicitly flag setting mismatches in the comparison table and prose.
- **Cross-paper clickable citations**: Reference every paper using `[[<paper_id>|<Short Name>]]` and cite specific claims/numbers with `[<Short Name>, p.N](paperread://jump?paper=<paper_id>&page=N)`.
- **No fabricated entries**: If a paper does not report a dimension (e.g., latency, memory, parameter count), mark `"Not reported"` in the table cell.
- **Math formatting**: Inline `$...$`, display `$$...$$` on standalone lines.
- **Language**: Default to Chinese with English technical terms unless the user prefers English.

## Phase 1: Read First

Before asking questions:
1. Call `get_paper(paper_id)` for every selected paper (or `list_papers` if the user wants help picking).
2. Read pages 1–2 (`read_paper_pages(paper_id, pages="1-2")`) of each selected paper to understand each work's core problem, mechanism, and evaluation setup.

## Phase 2: Adaptive `/grill-me` Clarifying Interview (2–3 Rounds)

Ask **one question at a time** via `ask_question` (each with a `(Recommended)` option and direct-generate shortcut):
1. **Comparison Goal & Research Lens**: What decision or question should this comparison answer? (e.g., choosing a baseline/architecture for the user's own project, writing a Related Work taxonomy, understanding chronological evolution, or auditing conflicting experimental claims).
2. **Core Comparison Axes**: Propose 4–6 concrete axes tailored to the actual papers you just inspected (e.g., Problem Formulation, Core Mechanism, Theoretical/Structural Assumptions, Training/Inference Cost, Primary Benchmark Gains, Failure Modes) and confirm which axes to emphasize.
3. **Optional Synthesis Angle**: Ask whether to include a "Selection Guide / Decision Matrix for Your Scenario" or focus strictly on objective literature synthesis.

## Phase 3: Grounded Evidence Extraction & Synthesis

For each selected paper, inspect Method and Experiment/Table pages via `read_paper_pages` and `list_paper_regions` / `get_paper_region`.

Structure the Markdown comparison note cleanly:
1. **Comparison Scope & Executive Takeaways**: One-paragraph synthesis of the core tension across these papers + linked paper roster (`[[paper_id|Short Name]]`).
2. **Master Comparison Matrix**: Clean, minimal-ink Markdown table covering all agreed axes, with exact citations and `"Not reported"` where omitted.
3. **Thematic Head-to-Head Analysis**: 3–5 subsections organized by **axis/theme** (NOT by paper!), comparing how each paper tackles that dimension, why their designs diverge, and where results agree or conflict under different conditions.
4. **Quantitative & Trade-Off Synthesis**: Reconcile benchmark results (explicitly noting shared vs. non-comparable setups) and summarize the Pareto frontier (accuracy vs. cost vs. generality vs. complexity).
5. **Decision Guide & Open Gaps**: Concrete guidance on when to prefer each method + what remains unsolved across ALL compared papers.

## Phase 4: Deliver Markdown Note & Open in PaperRead

1. Save via `create_note`:
   - `title`: Descriptive comparison title (e.g., `<Topic> 多篇文献横向对比`)
   - `kind`: `"compare"` (writes into `notes/compare/`)
   - `papers`: Array of ALL compared `paper_id`s
   - `tags`: Relevant topic tags + `"comparison"`
   - `content`: Full Markdown comparison note
2. Call `open_paper_reader(paper_id=<first_paper_id>, note_path=<created_targetId>, tab="notes")` so the comparison note opens immediately with clickable links to every paper.
3. Summarize the core finding in 2–3 concise lines in chat.
