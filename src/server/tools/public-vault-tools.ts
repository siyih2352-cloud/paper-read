import { z } from 'zod';
import type {
  DuplicateResolutionMode,
  NoteKind,
  ReadingState,
  RegionKind,
} from '../../shared/types.js';
import {
  errResult,
  okResult,
  type PaperReadToolContext,
} from './context.js';

export function registerPublicVaultTools(ctx: PaperReadToolContext): void {
  const {
    server,
    appUri,
    vault,
    configStore,
    ensureScanned,
    enrichPaperWithEasyScholar,
    translateAndPersistPaperTitle,
    autoTagAndPersistPaper,
    startParseJob,
    pollParseJobOnce,
    purgePaperRuntimeState,
    migratePaperRuntimeState,
  } = ctx;

  // ---- UI Entrypoint Tools ----

  server.registerTool(
    'open_paper_library',
    {
      title: 'PaperRead',
      description:
        'Open the PaperRead full-page research library dashboard (papers, topics, tags, full-text search, cross-paper notes, duplicates, trash, import, and settings).',
      inputSchema: {
        query: z.string().optional().describe('Optional initial search query'),
      },
      _meta: {
        ui: { resourceUri: appUri },
        'com.google.antigravity/ui': {
          entrypoints: [{ type: 'global', title: 'PaperRead' }],
        },
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const papersCount = vault.listPapers().length;
        const notesCount = vault.listVaultNotes().length;
        const activeCommand = args?.query
          ? { query: args.query, tab: 'library' as const, nonce: String(Date.now()) }
          : undefined;
        const summary = `PaperRead Vault (${configStore.get().vaultPath}): ${papersCount} papers, ${notesCount} cross-paper notes.`;
        // Keep trajectory CallToolResult ultra-lean (~200 B); UI hydrates full state via app_get_bootstrap.
        return okResult(summary, {
          mode: 'library',
          ...(activeCommand ? { activeCommand } : {}),
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'open_paper_reader',
    {
      title: 'PaperRead',
      description:
        'Open or update the PaperRead side-pane PDF reader & notes workspace. Call with paper_id and optional page/highlight_id to jump the user directly to a cited passage.',
      inputSchema: {
        paper_id: z
          .string()
          .optional()
          .describe('Vault-relative paper ID, e.g. "papers/llm/1706.03762"'),
        note_path: z
          .string()
          .optional()
          .describe('Optional cross-paper note path under notes/, e.g. "notes/survey.md"'),
        page: z.number().int().min(1).optional().describe('1-indexed PDF page to jump to'),
        highlight_id: z.string().optional().describe('Optional mark/highlight ID to pulse'),
        region_id: z
          .string()
          .optional()
          .describe('Optional parsed layout region ID (e.g. "p3-fig-1") to focus'),
        tab: z
          .enum(['pdf', 'notes', 'marks', 'regions', 'chat', 'library'])
          .optional()
          .describe('Optional panel tab to focus'),
      },
      _meta: {
        ui: { resourceUri: appUri },
        'com.google.antigravity/ui': {
          entrypoints: [
            {
              type: 'aux_pane',
              title: 'PaperRead',
              hideFloatingComposer: true,
            },
          ],
        },
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        let targetPage = args?.page;
        if (!targetPage && args?.paper_id && args?.region_id) {
          const reg = vault.getPaperRegion(args.paper_id, args.region_id);
          if (reg) targetPage = reg.page;
        }
        if (args?.paper_id) {
          configStore.update({
            lastOpenedPaperId: args.paper_id,
            lastOpenedPage: targetPage || 1,
          });
        }
        const activeCommand = {
          paperId: args?.paper_id,
          notePath: args?.note_path,
          page: targetPage,
          highlightId: args?.highlight_id,
          regionId: args?.region_id,
          tab: args?.tab,
          nonce: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        };

        let summary = `Opened PaperRead (${vault.listPapers().length} papers in vault).`;
        if (args?.paper_id) {
          const p = vault.getPaper(args.paper_id);
          summary = p
            ? `Opened "${p.title}" (${p.paperId})${args.page ? ` at page ${args.page}` : ''}${args.note_path ? ` with linked note ${args.note_path}` : ''}.`
            : `Paper "${args.paper_id}" was not found in the vault.`;
        } else if (args?.note_path) {
          summary = `Opened vault note "${args.note_path}".`;
        }
        // Keep trajectory CallToolResult ultra-lean; UI hydrates full state via APP_ONLY app_get_bootstrap.
        return okResult(summary, {
          mode: 'reader',
          activeCommand,
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  // ---- Model + App Knowledge Base Tools ----

  server.registerTool(
    'search_vault',
    {
      title: 'Search PaperRead Vault',
      description:
        'Full-text search across all PDF pages, PAPER.md, NOTES.md, highlights/translations (marks), and cross-paper notes. Returns ranked excerpts with exact page citations (paper_id#pN).',
      inputSchema: {
        query: z.string().min(1).describe('Search keywords or phrase'),
        scope: z
          .enum(['all', 'papers', 'notes', 'marks'])
          .optional()
          .describe('Limit search scope (default: all)'),
        paper_id: z.string().optional().describe('Restrict search to one paper_id'),
        topic: z.string().optional().describe('Restrict search to a topic folder'),
        limit: z.number().int().min(1).max(50).optional().describe('Max hits (default: 15)'),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const hits = vault.search({
          query: args.query,
          scope: args.scope,
          paperId: args.paper_id,
          topic: args.topic,
          limit: args.limit,
        });
        const lines =
          hits.length === 0
            ? [`No matches for "${args.query}".`]
            : hits.map(
                (h, i) =>
                  `${i + 1}. [${h.sourceType}] ${h.title} (${h.cite})\n   ${h.snippet}`
              );
        return okResult(lines.join('\n'), { query: args.query, hits });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'list_papers',
    {
      title: 'List Papers',
      description:
        'List papers in the PaperRead Vault with optional topic, reading state, tag, or metadata filter.',
      inputSchema: {
        topic: z.string().optional(),
        state: z.enum(['unread', 'reading', 'done']).optional(),
        tag: z.string().optional(),
        query: z.string().optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const papers = vault.listPapers({
          topic: args?.topic,
          state: args?.state as ReadingState | undefined,
          tag: args?.tag,
          query: args?.query,
        });
        const text =
          papers.length === 0
            ? 'No matching papers found.'
            : papers
                .map(
                  (p) =>
                    `- ${p.paperId} | [${p.state}] ${p.title}${p.year ? ` (${p.year})` : ''}${
                      p.tags.length ? ` | tags: ${p.tags.join(', ')}` : ''
                    } | ${p.hasPdf ? `${p.pageCount}p` : 'NO PDF'}`
                )
                .join('\n');
        return okResult(text, { count: papers.length, papers });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'get_paper',
    {
      title: 'Get Paper Metadata',
      description:
        'Get full metadata, tags, state, PDF status, marks count, and notes path for a specific paper_id.',
      inputSchema: {
        paper_id: z.string().min(1),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const paper = vault.getPaper(args.paper_id);
        if (!paper) return errResult(`Paper not found: ${args.paper_id}`);
        const marks = vault.listMarks(args.paper_id);
        const linkedNotes = vault.listVaultNotes({ paperId: args.paper_id });
        const text = [
          `Title: ${paper.title}`,
          `ID: ${paper.paperId}`,
          `Authors: ${paper.authors.join(', ') || '(unknown)'}`,
          `Year/Venue: ${paper.year || '?'} / ${paper.venue || '-'}`,
          `arXiv: ${paper.arxivId || '-'} | DOI: ${paper.doi || '-'}`,
          `State: ${paper.state} | Tags: ${paper.tags.join(', ') || '-'}`,
          `PDF: ${paper.hasPdf ? `${paper.pdfFilename} (${paper.pageCount}p)` : 'Missing'} | Marks: ${marks.length} | Linked Notes: ${linkedNotes.length}`,
          linkedNotes.length > 0
            ? `Linked Notes:\n${linkedNotes.map((n) => `  - [${n.kind}] ${n.notePath} (${n.title})`).join('\n')}`
            : '',
          paper.abstract ? `\nAbstract:\n${paper.abstract}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        return okResult(text, { paper, marks, linkedNotes });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'read_paper_pages',
    {
      title: 'Read Paper Pages',
      description:
        'Read exact extracted plain text of specific PDF pages (e.g. pages="1-3,8") for grounded citation verification. Always prefer this text-first tool over host read_file PDF page_image loads to avoid multimodal context bloat.',
      inputSchema: {
        paper_id: z.string().min(1).describe('Vault-relative paper_id'),
        pages: z
          .string()
          .optional()
          .describe('Page range expression like "1-3,8" (default: "1-3")'),
        max_chars: z
          .number()
          .int()
          .min(1000)
          .max(200000)
          .optional()
          .describe(
            'Safety cap on returned text characters (default: 28000, ~8-10 pages) to keep conversation context lean.'
          ),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const result = vault.readPaperPages(args.paper_id, args.pages);
        const cap = args.max_chars ?? 28_000;
        const includedBlocks: string[] = [];
        const returnedPages: number[] = [];
        const remainingPages: number[] = [];
        let usedChars = 0;
        let truncated = false;

        for (const p of result.pages) {
          const block = `=== [${p.cite}] ===\n${p.text}`;
          if (includedBlocks.length > 0 && usedChars + block.length > cap) {
            truncated = true;
            remainingPages.push(p.pageNum);
            continue;
          }
          if (includedBlocks.length === 0 && block.length > cap) {
            includedBlocks.push(
              `${block.slice(0, cap)}\n... [Page ${p.pageNum} truncated at ${cap} chars]`
            );
            returnedPages.push(p.pageNum);
            usedChars = cap;
            truncated = true;
            continue;
          }
          includedBlocks.push(block);
          returnedPages.push(p.pageNum);
          usedChars += block.length + 2;
        }

        let text = includedBlocks.join('\n\n');
        if (truncated && remainingPages.length > 0) {
          const firstRem = remainingPages[0];
          const lastRem = remainingPages[remainingPages.length - 1];
          const rangeHint = firstRem === lastRem ? `${firstRem}` : `${firstRem}-${lastRem}`;
          text += `\n\n[Context guard: output capped at ${cap} chars. Remaining requested pages: ${remainingPages.join(', ')}. Call read_paper_pages with pages="${rangeHint}" if needed.]`;
        }

        return okResult(text || 'No extracted text on requested pages.', {
          paper_id: args.paper_id,
          title: result.paper.title,
          total_pages: result.paper.pageCount,
          returned_pages: returnedPages,
          truncated,
          remaining_pages: remainingPages,
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'read_note',
    {
      title: 'Read Note',
      description:
        'Read a paper NOTES.md (pass paper_id) or a cross-paper vault note (pass note_path). Returns content, revision token, and resolved [[wikilinks]].',
      inputSchema: {
        paper_id: z.string().optional(),
        note_path: z.string().optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const doc = vault.readNote({
          paperId: args?.paper_id,
          notePath: args?.note_path,
        });
        return okResult(
          `[${doc.targetId}] (revision: ${doc.revision})\n\n${doc.content}`,
          doc as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'update_note',
    {
      title: 'Update Note',
      description:
        'Safely append to or replace a paper NOTES.md or cross-paper notes/*.md file. For mode="replace", pass expected_revision from read_note to prevent clobbering concurrent edits.',
      inputSchema: {
        paper_id: z.string().optional(),
        note_path: z.string().optional(),
        mode: z.enum(['append', 'replace']),
        content: z.string(),
        expected_revision: z
          .string()
          .optional()
          .describe('Required for safe optimistic concurrency on mode="replace"'),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const updated = await vault.updateNote({
          paperId: args.paper_id,
          notePath: args.note_path,
          mode: args.mode,
          content: args.content,
          expectedRevision: args.expected_revision,
        });
        return okResult(
          `Updated ${updated.targetId} (new revision: ${updated.revision}).`,
          updated as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'import_paper',
    {
      title: 'Import Paper',
      description:
        'Import a paper into the Vault by arXiv ID/URL, DOI, or local PDF path. Automatically checks duplicates (attaches PDF if existing entry lacks one, or reports conflict).',
      inputSchema: {
        arxiv_id: z.string().optional().describe('arXiv ID or URL, e.g. "1706.03762"'),
        doi: z.string().optional().describe('DOI or doi.org URL'),
        local_pdf_path: z.string().optional().describe('Absolute path to a local PDF file'),
        topic: z.string().optional().describe('Topic folder under papers/, e.g. "llm/agents"'),
        tags: z.array(z.string()).optional(),
        on_duplicate: z
          .enum(['auto', 'replace', 'force_new'])
          .optional()
          .describe('Duplicate handling policy (default: auto)'),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const res = await vault.importPaper({
          arxivId: args.arxiv_id,
          doi: args.doi,
          localPdfPath: args.local_pdf_path,
          topic: args.topic ?? configStore.get().defaultTopic,
          tags: args.tags,
          onDuplicate: (args.on_duplicate as DuplicateResolutionMode) || 'auto',
        });
        if (res.paper) {
          res.paper = await enrichPaperWithEasyScholar(res.paper);
          void translateAndPersistPaperTitle(res.paper.paperId, false).catch(() => {});
          if (
            configStore.get().autoTagOnImport !== false &&
            (!args.tags || args.tags.length === 0)
          ) {
            void autoTagAndPersistPaper(res.paper.paperId, false).catch(() => {});
          }
        }
        return okResult(res.message, res as unknown as Record<string, unknown>);
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'update_paper_metadata',
    {
      title: 'Update Paper Metadata',
      description:
        'Update a paper reading state (unread/reading/done), tags, title, authors, year, venue, arxiv_id, doi, or move it to another topic folder.',
      inputSchema: {
        paper_id: z.string().min(1),
        title: z.string().optional(),
        title_zh: z.string().optional(),
        authors: z.array(z.string()).optional(),
        year: z.number().int().nullable().optional(),
        venue: z.string().optional(),
        arxiv_id: z.string().optional(),
        doi: z.string().optional(),
        impact_factor: z.number().nullable().optional(),
        tags: z.array(z.string()).optional(),
        state: z.enum(['unread', 'reading', 'done']).optional(),
        topic: z.string().optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const paper = await vault.updatePaperMetadata({
          paperId: args.paper_id,
          title: args.title,
          titleZh: args.title_zh,
          authors: args.authors,
          year: args.year,
          venue: args.venue,
          arxivId: args.arxiv_id,
          doi: args.doi,
          impactFactor: args.impact_factor,
          tags: args.tags,
          state: args.state,
          topic: args.topic,
        });
        if (paper.paperId !== args.paper_id) {
          migratePaperRuntimeState(args.paper_id, paper.paperId);
        }
        return okResult(
          `Updated "${paper.title}" (${paper.paperId}) [state=${paper.state}, tags=${paper.tags.join(', ')}].`,
          { paper }
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'refresh_paper_metadata',
    {
      title: 'Refresh Paper Metadata Online',
      description:
        'Re-fetch paper metadata (title, authors, year, venue, DOI/arXiv) online from arXiv, Crossref, or OpenAlex and update NOTES.md frontmatter without altering user notes.',
      inputSchema: {
        paper_id: z.string().min(1),
        arxiv_id: z.string().optional(),
        doi: z.string().optional(),
        title: z.string().optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        let paper = await vault.refreshPaperMetadata(args.paper_id, {
          arxivId: args.arxiv_id,
          doi: args.doi,
          title: args.title,
        });
        paper = await enrichPaperWithEasyScholar(paper, true);
        return okResult(`Refreshed metadata for "${paper.title}" (${paper.paperId}).`, {
          paper,
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'trash_paper',
    {
      title: 'Move Paper to Trash',
      description:
        'Safely soft-delete a paper by moving its folder to .paperread/.trash/ (reversible via restore_trash_item). Never permanently deletes files.',
      inputSchema: {
        paper_id: z.string().min(1),
        reason: z.string().optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const item = vault.trashPaper(args.paper_id, args.reason);
        purgePaperRuntimeState(args.paper_id);
        return okResult(
          `Moved "${item.title}" (${item.originalId}) to trash [${item.trashId}].`,
          { item }
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'trash_note',
    {
      title: 'Move Vault Note to Trash',
      description:
        'Safely soft-delete a cross-paper note under notes/ by moving it to .paperread/.trash/.',
      inputSchema: {
        note_path: z.string().min(1),
        reason: z.string().optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const item = vault.trashNote(args.note_path, args.reason);
        return okResult(
          `Moved note "${item.title}" (${item.originalId}) to trash [${item.trashId}].`,
          { item }
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'list_trash',
    {
      title: 'List Trash Items',
      description: 'List soft-deleted papers and notes currently in .paperread/.trash/.',
      inputSchema: {},
    },
    async () => {
      try {
        await ensureScanned();
        const items = vault.listTrash();
        const text =
          items.length === 0
            ? 'Trash is empty.'
            : items
                .map(
                  (it) =>
                    `- [${it.trashId}] (${it.kind}) ${it.title} ← ${it.originalId}${
                      it.reason ? ` (${it.reason})` : ''
                    }`
                )
                .join('\n');
        return okResult(text, { items });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'restore_trash_item',
    {
      title: 'Restore Trash Item',
      description:
        'Restore a soft-deleted paper or note from .paperread/.trash/ back into the Vault.',
      inputSchema: {
        trash_id: z.string().min(1),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const restored = await vault.restoreTrashItem(args.trash_id);
        return okResult(
          `Restored ${restored.kind} "${restored.title}" to ${restored.restoredId}.`,
          restored as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'find_duplicates',
    {
      title: 'Find Duplicate Papers',
      description:
        'Scan the Vault for duplicate paper groups matched by DOI, arXiv ID, PDF SHA-256 hash, or high title similarity.',
      inputSchema: {},
    },
    async () => {
      try {
        await ensureScanned();
        const groups = vault.findDuplicates();
        const text =
          groups.length === 0
            ? 'No duplicate papers detected.'
            : groups
                .map(
                  (g, i) =>
                    `${i + 1}. [${g.reason}: ${g.matchKey}]\n` +
                    g.papers
                      .map(
                        (p) =>
                          `   - ${p.paperId} | ${p.title} | ${p.hasPdf ? `${p.pageCount}p` : 'NO PDF'} | ${p.marksCount} marks`
                      )
                      .join('\n')
                )
                .join('\n');
        return okResult(text, { count: groups.length, groups });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'merge_papers',
    {
      title: 'Merge Duplicate Papers',
      description:
        'Merge one or more duplicate papers into keep_paper_id (combining PDF, metadata, tags, marks/*.json, and preserving custom NOTES.md content) and move merged duplicates safely to .paperread/.trash/.',
      inputSchema: {
        keep_paper_id: z.string().min(1),
        duplicate_paper_ids: z.array(z.string().min(1)).min(1),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const res = await vault.mergePapers(
          args.keep_paper_id,
          args.duplicate_paper_ids
        );
        for (const dupId of args.duplicate_paper_ids) {
          if (dupId !== res.mergedPaper.paperId) {
            purgePaperRuntimeState(dupId);
          }
        }
        return okResult(
          `Merged ${res.trashedItems.length} duplicate(s) into "${res.mergedPaper.title}" (${res.mergedPaper.paperId}).`,
          res as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'list_marks',
    {
      title: 'List Paper Highlights & Marks',
      description:
        'List all saved highlights, annotations, and translations from marks/*.json for a paper.',
      inputSchema: {
        paper_id: z.string().min(1),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const marks = vault.listMarks(args.paper_id);
        const text =
          marks.length === 0
            ? `No marks saved for ${args.paper_id}.`
            : marks
                .map(
                  (m) =>
                    `- [${m.id}] p.${m.page} (${m.kind}/${m.color}): "${m.text.slice(0, 120)}"${
                      m.translation ? ` | 译: ${m.translation.slice(0, 100)}` : ''
                    }${m.note ? ` | 注: ${m.note}` : ''}`
                )
                .join('\n');
        return okResult(text, { paper_id: args.paper_id, marks });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'add_mark',
    {
      title: 'Add Paper Annotation Mark',
      description: 'Save a highlight, note, or translation mark to {paper}/marks/*.json.',
      inputSchema: {
        paper_id: z.string().min(1),
        page: z.number().int().min(1),
        text: z.string().min(1),
        kind: z.enum(['highlight', 'translation', 'note']).optional(),
        color: z.enum(['yellow', 'green', 'blue', 'pink']).optional(),
        note: z.string().optional(),
        translation: z.string().optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const mark = await vault.saveMark({
          paperId: args.paper_id,
          page: args.page,
          text: args.text,
          kind: args.kind,
          color: args.color,
          note: args.note,
          translation: args.translation,
        });
        return okResult(`Saved mark ${mark.id} on ${args.paper_id}#p${mark.page}.`, { mark });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'list_notes',
    {
      title: 'List Vault Notes',
      description:
        'List Markdown notes under notes/ with optional filtering by linked paper_id, note kind (deep-read, critique, compare, survey, idea, writing, qa, general), or tag.',
      inputSchema: {
        paper_id: z
          .string()
          .optional()
          .describe('Only return notes linked to this paper_id'),
        kind: z
          .enum([
            'deep-read',
            'critique',
            'compare',
            'survey',
            'idea',
            'writing',
            'qa',
            'general',
          ])
          .optional()
          .describe('Filter by note kind'),
        tag: z.string().optional().describe('Filter by tag'),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const notes = vault.listVaultNotes({
          paperId: args?.paper_id,
          kind: args?.kind as NoteKind | undefined,
          tag: args?.tag,
        });
        const text =
          notes.length === 0
            ? 'No matching vault notes yet.'
            : notes
                .map(
                  (n) =>
                    `- [${n.kind}] ${n.notePath} | ${n.title}${
                      n.papers.length ? ` | papers: ${n.papers.join(', ')}` : ''
                    }`
                )
                .join('\n');
        return okResult(text, { count: notes.length, notes });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'create_note',
    {
      title: 'Create Categorized Markdown Note',
      description:
        'Create a new Markdown note under notes/<kind>/ (e.g. notes/deep-read/, notes/compare/, notes/survey/, notes/critique/, notes/idea/, notes/writing/, notes/qa/) with YAML frontmatter linking one or more paper_ids. Returns the created NoteDocument with note_path (targetId) and revision.',
      inputSchema: {
        title: z.string().min(1).describe('Human-readable note title'),
        kind: z
          .enum([
            'deep-read',
            'critique',
            'compare',
            'survey',
            'idea',
            'writing',
            'qa',
            'general',
          ])
          .optional()
          .describe('Note category determining subfolder under notes/ (default: general)'),
        papers: z
          .array(z.string().min(1))
          .optional()
          .describe('Vault-relative paper_id(s) to link in YAML frontmatter'),
        tags: z.array(z.string()).optional().describe('Optional tags'),
        content: z
          .string()
          .optional()
          .describe('Full Markdown body (frontmatter is added/updated automatically)'),
        slug: z
          .string()
          .optional()
          .describe('Optional filename slug (defaults to slugified title)'),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const doc = await vault.createVaultNote({
          title: args.title,
          kind: args.kind as NoteKind | undefined,
          papers: args.papers,
          tags: args.tags,
          content: args.content,
          slug: args.slug,
        });
        return okResult(
          `Created ${doc.noteKind || 'general'} note "${doc.title}" at ${doc.targetId} (linked papers: ${doc.linkedPapers?.length ?? 0}, revision: ${doc.revision}).`,
          doc as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'link_note_papers',
    {
      title: 'Link or Unlink Papers on a Note',
      description:
        'Attach, detach, or replace linked paper_id(s) in a notes/**/*.md file YAML frontmatter and refresh the bidirectional paper-note index.',
      inputSchema: {
        note_path: z.string().min(1).describe('Vault-relative note path under notes/'),
        add_paper_ids: z.array(z.string().min(1)).optional(),
        remove_paper_ids: z.array(z.string().min(1)).optional(),
        set_paper_ids: z.array(z.string().min(1)).optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const doc = await vault.linkNotePapers({
          notePath: args.note_path,
          addPaperIds: args.add_paper_ids,
          removePaperIds: args.remove_paper_ids,
          setPaperIds: args.set_paper_ids,
        });
        return okResult(
          `Updated linked papers for ${doc.targetId}: ${(doc.linkedPapers || []).map((p) => p.paperId).join(', ') || '(none)'}.`,
          doc as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'resolve_wikilink',
    {
      title: 'Resolve Wikilink',
      description: 'Resolve an Obsidian/Agentero [[wikilink]] target to a paper_id or note_path.',
      inputSchema: {
        target: z.string().min(1),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const resolved = vault.resolveWikilink(args.target);
        return okResult(
          JSON.stringify(resolved),
          resolved as unknown as Record<string, unknown>
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'parse_paper',
    {
      title: 'Parse Paper Layout (Baidu PaddleOCR)',
      description:
        'Run Baidu AI Studio PaddleOCR layout parsing on a paper PDF to extract paragraphs, figures, tables, formulas, and PAPER.md into {paper}/source/layout.json. Uses cached results unless force=true.',
      inputSchema: {
        paper_id: z.string().min(1),
        force: z.boolean().optional().describe('Re-parse even if layout.json already exists'),
      },
    },
    async (args) => {
      try {
        const started = await startParseJob(args.paper_id, Boolean(args.force));
        if (started.cachedLayout) {
          const l = started.cachedLayout;
          return okResult(
            `Paper already parsed (${l.model}): ${l.summary.figures} figures, ${l.summary.tables} tables, ${l.summary.formulas} formulas, ${l.summary.paragraphs} paragraphs.`,
            { layout: l, cached: true }
          );
        }
        const deadline = Date.now() + 240_000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 2500));
          const polled = await pollParseJobOnce(args.paper_id);
          if (polled.jobStatus.status === 'done' && polled.layout) {
            const l = polled.layout;
            return okResult(
              `Parsed "${args.paper_id}" (${l.model}): ${l.summary.figures} figures, ${l.summary.tables} tables, ${l.summary.formulas} formulas, ${l.summary.paragraphs} paragraphs. Saved source/layout.json & PAPER.md.`,
              { layout: l, cached: false }
            );
          }
          if (polled.jobStatus.status === 'failed') {
            return errResult(polled.jobStatus.error || 'PaddleOCR parsing failed.');
          }
        }
        return errResult('PaddleOCR parsing is still running in background; poll again shortly.');
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'list_paper_regions',
    {
      title: 'List Parsed Paper Regions (Figures, Tables, Formulas, Sections)',
      description:
        'List structured layout regions from {paper}/source/layout.json, optionally filtered by kind (figure, table, formula, heading, paragraph, caption) or page number.',
      inputSchema: {
        paper_id: z.string().min(1),
        kind: z
          .enum(['figure', 'table', 'formula', 'heading', 'paragraph', 'caption', 'other'])
          .optional(),
        page: z.number().int().min(1).optional(),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const layout = vault.getPaperLayout(args.paper_id);
        if (!layout) {
          return okResult(
            `Paper "${args.paper_id}" has not been layout-parsed yet. Call parse_paper or click「解析版面」in PaperRead first.`,
            { parsed: false, regions: [] }
          );
        }
        const regions = vault.listPaperRegions(args.paper_id, {
          kind: args.kind as RegionKind | undefined,
          page: args.page,
        });
        const text =
          regions.length === 0
            ? 'No matching regions.'
            : regions
                .map(
                  (r) =>
                    `- [${r.id}] p.${r.page} (${r.kind})${r.label ? ` ${r.label}` : ''}${
                      r.caption
                        ? ` — ${r.caption.slice(0, 140)}`
                        : r.content
                          ? ` — ${r.content.replace(/\s+/g, ' ').slice(0, 120)}`
                          : ''
                    }`
                )
                .join('\n');
        return okResult(text, {
          parsed: true,
          summary: layout.summary,
          count: regions.length,
          regions,
        });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'get_paper_region',
    {
      title: 'Get Paper Region Details',
      description:
        'Read the full parsed Markdown/LaTeX/table content, caption, and coordinates of a specific region_id from {paper}/source/layout.json.',
      inputSchema: {
        paper_id: z.string().min(1),
        region_id: z.string().min(1),
      },
    },
    async (args) => {
      try {
        await ensureScanned();
        const region = vault.getPaperRegion(args.paper_id, args.region_id);
        if (!region) {
          return errResult(`Region "${args.region_id}" not found in ${args.paper_id}.`);
        }
        const text = [
          `[${region.id}] (${region.kind}) ${region.label || ''} — ${args.paper_id}#p${region.page}`,
          region.caption ? `Caption: ${region.caption}` : '',
          region.content ? `\n${region.content}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        return okResult(text, { region });
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.registerTool(
    'rescan_vault',
    {
      title: 'Rescan Vault',
      description:
        'Incrementally rescan the Vault directory to pick up newly added PDFs, edited notes, marks, or Agentero catalog updates.',
      inputSchema: {},
    },
    async () => {
      try {
        const res = await vault.rescan();
        return okResult(
          `Rescanned vault: ${res.papersTotal} papers (${res.papersIndexed} updated), ${res.notesTotal} cross-paper notes.`,
          res
        );
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err));
      }
    }
  );
}
