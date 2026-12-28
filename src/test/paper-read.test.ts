import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { VaultEngine } from '../server/vault.js';
import { APP_MIME_TYPE, APP_URI } from '../server/index.js';
import { detectIdFromFilename, extractPdfFromBuffer } from '../server/pdf-extract.js';
import {
  TranslationCache,
  buildTranslationCacheKey,
} from '../server/translation-cache.js';
import { parseEasyScholarResponse } from '../server/easyscholar.js';
import { ConfigStore } from '../server/config.js';
import {
  PluginUpdater,
  applyGithubProxy,
  compareSemver,
  parseSha256Sums,
} from '../server/updater.js';
import {
  buildAndSaveLayoutFromPaddleJsonl,
  extractTextReferences,
  normalizePaperLayout,
  parseCanonicalRefLabel,
} from '../server/paddle-parser.js';
import {
  RESEARCH_SKILLS,
  buildSkillPrompt,
  inferNoteKindFromPath,
  normalizeNoteKind,
} from '../shared/skills.js';
import { renderLatexToMathML } from '../shared/latex.js';
import {
  stripAnsi,
  summarizeAiEngine,
  testAiEngineConnection,
} from '../server/ai-engine.js';
import {
  extractKeywordsFromPageText,
  generateAutoTagsForPaper,
  normalizeAndAlignTags,
  parseAiTagsJson,
} from '../server/auto-tagger.js';
import {
  SkillJobManager,
  cleanGeneratedMarkdown,
  extractNoteTitle,
  parseInterviewQuestionsJson,
  prepareSkillInterview,
} from '../server/skill-runner.js';
import {
  SkillStore,
  getSkillProtocolTemplate,
  validateSkillMarkdown,
} from '../server/skill-store.js';
import {
  analyzeLocalPageLayout,
  cleanSentenceText,
  clusterSpansIntoLines,
  detectPageColumns,
  looksLikeTextContinuation,
  splitAcademicSentences,
  type NormalizedTextSpan,
} from '../shared/layout-analysis.js';

function createSampleTwoPagePdf(
  page1Content: string,
  page2Content: string,
  options?: { padBytes?: number; customStream1?: string }
): Buffer {
  const esc = (s: string) =>
    s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const pad = options?.padBytes ? `\n%${'X'.repeat(options.padBytes)}\n` : '';
  const stream1 =
    options?.customStream1 ||
    `BT /F1 18 Tf 72 720 Td (${esc(page1Content)}) Tj ET${pad}`;
  const stream2 = `BT /F1 12 Tf 72 720 Td (${esc(page2Content)}) Tj ET`;

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `6 0 obj\n<< /Length ${Buffer.byteLength(stream1, 'utf8')} >>\nstream\n${stream1}\nendstream\nendobj\n`,
    `7 0 obj\n<< /Length ${Buffer.byteLength(stream2, 'utf8')} >>\nstream\n${stream2}\nendstream\nendobj\n`,
  ];

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj;
  }
  const xrefPos = Buffer.byteLength(body, 'utf8');
  body += `xref\n0 ${objects.length + 1}\n`;
  body += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(body, 'utf8');
}

function makeTempWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-read-test-'));
  const vaultPath = path.join(root, 'vault');
  const dataDir = path.join(root, 'data');
  return { root, vaultPath, dataDir };
}

test('PDF extraction: never detaches caller Buffer (0-byte regression), skips journal header by font size, detects filename DOI', async () => {
  // 1. Filename DOI & arXiv detection
  assert.deepEqual(detectIdFromFilename('10_1172_JCI186889.pdf'), {
    arxivId: '',
    doi: '10.1172/JCI186889',
  });
  assert.deepEqual(detectIdFromFilename('1706.03762v5.pdf'), {
    arxivId: '1706.03762',
    doi: '',
  });

  // 2. Large (>16KB, non-slab) PDF with small journal header + large title
  const customStream1 = [
    'BT /F1 9 Tf 72 760 Td (The Journal of Clinical Investigation) Tj ET',
    'BT /F1 8 Tf 72 745 Td (C L I N I C A L  R E S E A R C H) Tj ET',
    'BT /F1 18 Tf 72 690 Td (Cellular and molecular features of asthma mucus plugs) Tj ET',
    'BT /F1 10 Tf 72 640 Td (DOI: 10.9999/jci.mock.2025) Tj ET',
    `%${'P'.repeat(24_000)}`,
  ].join('\n');

  const largePdf = createSampleTwoPagePdf('', 'Page two methods discussion', {
    customStream1,
  });
  // Ensure dedicated ArrayBuffer (not pooled slab) so detach bug would trigger if unfixed!
  const dedicatedBuf = Buffer.from(new Uint8Array(largePdf));
  const origSize = dedicatedBuf.byteLength;
  const origHash = crypto.createHash('sha256').update(dedicatedBuf).digest('hex');

  const extracted = await extractPdfFromBuffer(dedicatedBuf);

  // Caller Buffer MUST remain completely intact (not 0 bytes!)
  assert.equal(dedicatedBuf.byteLength, origSize);
  assert.equal(
    crypto.createHash('sha256').update(dedicatedBuf).digest('hex'),
    origHash
  );

  // Font-size weighted title skips journal header
  assert.equal(
    extracted.metaTitle,
    'Cellular and molecular features of asthma mucus plugs'
  );
  assert.equal(extracted.detectedDoi, '10.9999/jci.mock.2025');
  assert.equal(extracted.pageCount, 2);
});

test('VaultEngine: Agentero compatibility, dedup auto-attach, merge, trash/restore, marks, notes & wikilinks', async () => {
  const { root, vaultPath, dataDir } = makeTempWorkspace();
  try {
    // Seed an existing Agentero catalog.sqlite + paper folder BEFORE VaultEngine opens
    const existingPaperDir = path.join(vaultPath, 'papers', 'legacy', '1706.03762');
    fs.mkdirSync(existingPaperDir, { recursive: true });
    fs.mkdirSync(path.join(vaultPath, '.agentero'), { recursive: true });

    const samplePdf = createSampleTwoPagePdf(
      'Attention Is All You Need. Scaled Dot-Product Attention computes query key dot products.',
      'Multi-Head Attention allows the model to jointly attend to information from different subspaces.',
      { padBytes: 20_000 }
    );
    fs.writeFileSync(path.join(existingPaperDir, '1706.03762.pdf'), samplePdf);

    const agenteroCatalogPath = path.join(vaultPath, '.agentero', 'catalog.sqlite');
    const catDb = new DatabaseSync(agenteroCatalogPath);
    catDb.exec(`
      CREATE TABLE papers (
        path TEXT PRIMARY KEY,
        title TEXT,
        authors_json TEXT,
        year INTEGER,
        venue TEXT,
        arxiv_id TEXT,
        state TEXT,
        tags_json TEXT
      );
    `);
    catDb
      .prepare(`INSERT INTO papers VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        'papers/legacy/1706.03762',
        'Attention Is All You Need',
        JSON.stringify(['Ashish Vaswani', 'Noam Shazeer']),
        2017,
        'NeurIPS',
        '1706.03762',
        'reading',
        JSON.stringify(['transformer', 'attention'])
      );
    catDb.close();
    const catalogMtimeBefore = fs.statSync(agenteroCatalogPath).mtimeMs;

    const engine = new VaultEngine(dataDir, vaultPath);
    const scanRes = await engine.rescan();
    assert.equal(scanRes.papersTotal, 1);
    assert.equal(scanRes.agenteroCatalogDetected, true);
    assert.equal(fs.statSync(agenteroCatalogPath).mtimeMs, catalogMtimeBefore);

    const paper = engine.getPaper('papers/legacy/1706.03762');
    assert.ok(paper);
    assert.equal(paper.title, 'Attention Is All You Need');
    assert.equal(paper.hasPdf, true);
    assert.equal(paper.pdfSizeBytes, samplePdf.byteLength);
    assert.equal(paper.pageCount, 2);

    // Search + marks + notes + wikilinks
    const enHits = engine.search({ query: 'Multi-Head Attention', scope: 'papers' });
    assert.ok(enHits.length >= 1);
    assert.equal(enHits[0].cite, 'papers/legacy/1706.03762#p2');

    const mark = await engine.saveMark({
      paperId: paper.paperId,
      kind: 'translation',
      page: 1,
      rects: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.04 }],
      text: 'Scaled Dot-Product Attention',
      color: 'blue',
      translation: '缩放点积注意力机制',
      note: '核心公式见 p.1',
    });
    assert.equal(engine.search({ query: '缩放点积注意力', scope: 'marks' }).length, 1);

    // Duplicate-proof highlight recolor: saving same sentence/rects without id reuses mark id & updates color in place
    const recolored = await engine.saveMark({
      paperId: paper.paperId,
      kind: 'highlight',
      page: 1,
      rects: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.04 }],
      text: 'Scaled Dot-Product Attention',
      color: 'pink',
    });
    assert.equal(recolored.id, mark.id);
    assert.equal(recolored.color, 'pink');
    assert.equal(recolored.translation, '缩放点积注意力机制');
    assert.equal(engine.listMarks(paper.paperId).length, 1);

    const noteBefore = engine.readNote({ paperId: paper.paperId });
    const appended = await engine.updateNote({
      paperId: paper.paperId,
      mode: 'append',
      content: '## 核心记录\n\n参考 [[transformer-survey]] 与 [[1706.03762]]。',
    });
    await assert.rejects(
      () =>
        engine.updateNote({
          paperId: paper.paperId,
          mode: 'replace',
          content: 'overwrite',
          expectedRevision: noteBefore.revision,
        }),
      /Revision conflict/
    );
    assert.notEqual(appended.revision, noteBefore.revision);

    await engine.updateNote({
      notePath: 'notes/transformer-survey.md',
      mode: 'replace',
      content: '# Transformer 综述\n\n核心基石论文：[[1706.03762]]。\n',
    });
    assert.equal(engine.resolveWikilink('1706.03762').targetId, 'papers/legacy/1706.03762');

    // Dedup auto-attach test: seed a DOI entry WITHOUT PDF, then import local PDF matching same DOI
    const noPdfDir = path.join(vaultPath, 'papers', 'bio-no-pdf');
    fs.mkdirSync(noPdfDir, { recursive: true });
    fs.writeFileSync(
      path.join(noPdfDir, 'NOTES.md'),
      '---\ntitle: "Asthma Mucus Plugs Study"\nauthors: ["Maude Liegeois"]\nyear: 2025\ndoi: "10.9999/mock.jci.1"\nstate: unread\ntags: ["asthma"]\n---\n\n# Asthma Mucus Plugs Study\n',
      'utf8'
    );
    await engine.indexSinglePaper('papers/bio-no-pdf');
    const beforeAttach = engine.getPaper('papers/bio-no-pdf')!;
    assert.equal(beforeAttach.hasPdf, false);

    const bioPdf = createSampleTwoPagePdf(
      'Asthma Mucus Plugs Study DOI: 10.9999/mock.jci.1',
      'Eosinophil peroxidase findings',
      { padBytes: 24_000 }
    );
    const attachedRes = await engine.importPaper({
      uploadedPdfBuffer: bioPdf,
      uploadedFilename: '10_9999_mock_jci_1.pdf',
      onDuplicate: 'auto',
    });
    assert.equal(attachedRes.status, 'attached_pdf');
    assert.equal(attachedRes.paper?.paperId, 'papers/bio-no-pdf');
    assert.equal(attachedRes.paper?.hasPdf, true);
    assert.equal(attachedRes.paper?.pdfSizeBytes, bioPdf.byteLength);
    assert.equal(attachedRes.paper?.pageCount, 2);

    // Re-importing same PDF now triggers duplicate_conflict
    const conflictRes = await engine.importPaper({
      uploadedPdfBuffer: bioPdf,
      uploadedFilename: 'duplicate.pdf',
      onDuplicate: 'auto',
    });
    assert.equal(conflictRes.status, 'duplicate_conflict');
    assert.equal(conflictRes.existingPaper?.paperId, 'papers/bio-no-pdf');

    // Force-new creates a duplicate -> findDuplicates detects it -> mergePapers merges & trashes duplicate
    const forced = await engine.importPaper({
      uploadedPdfBuffer: bioPdf,
      uploadedFilename: 'duplicate.pdf',
      tags: ['pulmonary'],
      onDuplicate: 'force_new',
    });
    assert.equal(forced.status, 'imported');
    assert.ok(forced.paper);
    await engine.saveMark({
      paperId: forced.paper.paperId,
      page: 2,
      text: 'Eosinophil peroxidase findings',
      color: 'green',
    });
    await engine.updateNote({
      paperId: forced.paper.paperId,
      mode: 'append',
      content: '这是一段来自重复条目的重要自定义笔记内容，合并后不应丢失。',
    });

    const dupGroups = engine.findDuplicates();
    assert.equal(dupGroups.length, 1);
    assert.equal(dupGroups[0].papers.length, 2);

    const merged = await engine.mergePapers('papers/bio-no-pdf', [forced.paper.paperId]);
    assert.equal(merged.trashedItems.length, 1);
    assert.ok(merged.mergedPaper.tags.includes('asthma'));
    assert.ok(merged.mergedPaper.tags.includes('pulmonary'));
    assert.equal(engine.listMarks('papers/bio-no-pdf').length, 1);
    assert.match(
      engine.readNote({ paperId: 'papers/bio-no-pdf' }).content,
      /来自重复条目的重要自定义笔记内容/
    );
    assert.equal(engine.findDuplicates().length, 0);

    // Trash & Restore & Purge lifecycle (now stored under .paperread/.trash/, backward-compatible with .agentero/.trash/)
    const trashed = engine.trashPaper('papers/legacy/1706.03762', 'test cleanup');
    assert.equal(engine.getPaper('papers/legacy/1706.03762'), null);
    assert.ok(
      fs.existsSync(path.join(vaultPath, '.paperread', '.trash', trashed.trashId, 'trash.meta.json'))
    );
    assert.ok(engine.listTrash().some((t) => t.trashId === trashed.trashId));

    const restored = await engine.restoreTrashItem(trashed.trashId);
    assert.equal(restored.restoredId, 'papers/legacy/1706.03762');
    assert.ok(engine.getPaper('papers/legacy/1706.03762'));
    assert.equal(engine.listMarks('papers/legacy/1706.03762').length, 1);

    // Folder CRUD: create empty nested folder, rename folder, move paper, delete empty folder
    const createdFolder = engine.createFolder('clinical/asthma');
    assert.ok(createdFolder.topics.includes('clinical/asthma'));
    const renamedFolder = await engine.renameFolder('clinical/asthma', 'clinical/airway');
    assert.ok(renamedFolder.topics.includes('clinical/airway'));
    assert.ok(!renamedFolder.topics.includes('clinical/asthma'));
    const deletedFolder = engine.deleteFolder('clinical/airway');
    assert.ok(!deletedFolder.topics.includes('clinical/airway'));

    // EasyScholar parser & rich metadata persistence in NOTES.md + SQLite
    const parsedMetrics = parseEasyScholarResponse({
      code: 200,
      msg: 'SUCCESS',
      data: {
        officialRank: {
          all: {
            sciif: '13.3',
            sciif5: '14.1',
            sci: 'Q1',
            sciUp: '医学1区',
            sciUpTop: '是',
            ccf: 'A',
            pku: '北大核心',
          },
        },
      },
    });
    assert.ok(parsedMetrics);
    assert.equal(parsedMetrics.impactFactor, 13.3);
    assert.equal(parsedMetrics.casZone, '中科院1区');
    assert.equal(parsedMetrics.casTop, true);
    assert.equal(parsedMetrics.jcrZone, 'Q1');
    assert.equal(parsedMetrics.ccf, 'CCF-A');

    const enrichedPaper = await engine.updatePaperMetadata({
      paperId: 'papers/legacy/1706.03762',
      titleZh: '注意力就是你所需要的一切',
      impactFactor: parsedMetrics.impactFactor,
      journalMetrics: parsedMetrics,
    });
    assert.equal(enrichedPaper.impactFactor, 13.3);
    assert.equal(enrichedPaper.journalMetrics?.casZone, '中科院1区');
    assert.equal(enrichedPaper.journalMetrics?.casTop, true);
    assert.equal(enrichedPaper.titleZh, '注意力就是你所需要的一切');
    assert.equal(engine.listPapers({ query: '注意力就是你' }).length, 1);

    // Re-index from disk NOTES.md and verify title_zh survives rescan
    const notesContent = fs.readFileSync(enrichedPaper.notesAbsPath, 'utf8');
    assert.ok(notesContent.includes('title_zh:'));
    await engine.rescan();
    assert.equal(
      engine.getPaper('papers/legacy/1706.03762')?.titleZh,
      '注意力就是你所需要的一切'
    );

    // Purge remaining merged duplicate in trash
    const purged = engine.purgeTrash();
    assert.equal(purged.purgedCount, 1);
    assert.equal(engine.listTrash().length, 0);

    assert.equal(await engine.deleteMark(paper.paperId, mark.id), true);
    engine.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Live MCP Server over stdio: chunked PDF upload, dedup conflict, trash/restore, and UI resource', async () => {
  const { root, vaultPath, dataDir } = makeTempWorkspace();
  const projectRoot = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '../..'
  );
  const serverEntry = path.join(projectRoot, 'dist', 'server', 'index.js');

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry, `--data-dir=${dataDir}`, `--vault=${vaultPath}`],
  });
  const client = new Client({ name: 'paper-read-test-client', version: '1.1.0' });

  try {
    await client.connect(transport);

    const resources = await client.listResources();
    const uiRes = resources.resources.find((r) => r.uri === APP_URI);
    assert.ok(uiRes);
    assert.equal(uiRes.mimeType, APP_MIME_TYPE);

    const readRes = await client.readResource({ uri: APP_URI });
    const htmlContent = readRes.contents[0];
    assert.ok('text' in htmlContent && typeof htmlContent.text === 'string');
    assert.ok(Buffer.byteLength(htmlContent.text, 'utf8') < 10 * 1024 * 1024);

    // Verify new tools registered & app_purge_trash is app-only
    const toolsRes = await client.listTools();
    const byName = new Map(toolsRes.tools.map((t) => [t.name, t]));
    assert.ok(byName.has('trash_paper'));
    assert.ok(byName.has('restore_trash_item'));
    assert.ok(byName.has('find_duplicates'));
    assert.ok(byName.has('merge_papers'));
    assert.ok(byName.has('refresh_paper_metadata'));
    assert.ok(byName.has('app_translate_paper_title'));
    assert.deepEqual(
      (byName.get('app_purge_trash')?._meta as Record<string, Record<string, unknown>>)?.ui
        ?.visibility,
      ['app']
    );
    assert.deepEqual(
      (byName.get('app_translate_paper_title')?._meta as Record<string, Record<string, unknown>>)
        ?.ui?.visibility,
      ['app']
    );

    // Chunked PDF upload over MCP stdio (2 chunks of a >20KB PDF)
    const samplePdf = createSampleTwoPagePdf(
      'Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks',
      'Dense Passage Retrieval indexes Wikipedia chunks cleanly.',
      { padBytes: 22_000 }
    );
    const mid = Math.ceil(samplePdf.byteLength / 2);
    const startRes = await client.callTool({
      name: 'app_upload_pdf_start',
      arguments: {
        filename: 'rag-paper.pdf',
        total_bytes: samplePdf.byteLength,
        total_chunks: 2,
      },
    });
    const uploadId = (startRes.structuredContent as { upload_id: string }).upload_id;

    await client.callTool({
      name: 'app_upload_pdf_chunk',
      arguments: {
        upload_id: uploadId,
        chunk_index: 0,
        data_base64: samplePdf.subarray(0, mid).toString('base64'),
      },
    });
    await client.callTool({
      name: 'app_upload_pdf_chunk',
      arguments: {
        upload_id: uploadId,
        chunk_index: 1,
        data_base64: samplePdf.subarray(mid).toString('base64'),
      },
    });

    const finishRes = await client.callTool({
      name: 'app_upload_pdf_finish',
      arguments: {
        upload_id: uploadId,
        topic: 'rag',
        tags: ['rag', 'nlp'],
      },
    });
    const uploaded = finishRes.structuredContent as {
      status: string;
      paper: { paperId: string; pageCount: number; pdfSizeBytes: number; hasPdf: boolean };
    };
    assert.equal(uploaded.status, 'imported');
    assert.equal(uploaded.paper.hasPdf, true);
    assert.equal(uploaded.paper.pdfSizeBytes, samplePdf.byteLength);
    assert.equal(uploaded.paper.pageCount, 2);

    // Verify chunked download reproduces exact PDF bytes
    const infoRes = await client.callTool({
      name: 'app_read_pdf_info',
      arguments: { paper_id: uploaded.paper.paperId },
    });
    const pdfInfo = infoRes.structuredContent as {
      totalBytes: number;
      totalChunks: number;
      chunkSize: number;
    };
    assert.equal(pdfInfo.totalBytes, samplePdf.byteLength);

    // Trash & restore via MCP tools
    const trashRes = await client.callTool({
      name: 'trash_paper',
      arguments: { paper_id: uploaded.paper.paperId, reason: 'cleanup' },
    });
    const trashItem = (trashRes.structuredContent as { item: { trashId: string } }).item;
    const restoreRes = await client.callTool({
      name: 'restore_trash_item',
      arguments: { trash_id: trashItem.trashId },
    });
    assert.equal(
      (restoreRes.structuredContent as { restoredId: string }).restoredId,
      uploaded.paper.paperId
    );

    // Verify PaddleOCR layout JSONL parsing -> source/layout.json + PAPER.md + assets/regions + MCP region tools
    assert.deepEqual(parseCanonicalRefLabel('Figure 2. Architecture overview'), {
      refKey: 'fig:2',
      label: 'Figure 2',
    });
    assert.deepEqual(parseCanonicalRefLabel('Extended Data Fig. 3 | Proteomics'), {
      refKey: 'ext-fig:3',
      label: 'Extended Data Fig. 3',
    });
    assert.equal(extractTextReferences('As shown in Fig. 2A and Table 1.').length, 2);

    const fakePngBase64 = Buffer.alloc(96, 137).toString('base64');
    const mockJsonl = [
      JSON.stringify({
        result: {
          layoutParsingResults: [
            {
              prunedResult: {
                page_index: 0,
                width: 1000,
                height: 1400,
                parsing_res_list: [
                  {
                    block_id: 0,
                    block_order: 1,
                    block_label: 'paragraph_title',
                    block_bbox: [100, 80, 700, 130],
                    block_content: '1. Introduction',
                  },
                  {
                    block_id: 1,
                    block_order: 2,
                    block_label: 'text',
                    block_bbox: [100, 160, 900, 320],
                    block_content:
                      'As illustrated in Figure 2 and summarized in Table 1, our method outperforms baselines.',
                  },
                  {
                    block_id: 2,
                    block_order: 3,
                    block_label: 'display_formula',
                    block_bbox: [200, 360, 800, 440],
                    block_content: '$$\\text{Attention}(Q,K,V)=\\text{softmax}(QK^T/\\sqrt{d_k})V$$',
                  },
                ],
              },
              markdown: {
                text: '## 1. Introduction\n\nAs illustrated in Figure 2 and summarized in Table 1, our method outperforms baselines.',
                images: {},
              },
            },
            {
              prunedResult: {
                page_index: 1,
                width: 1000,
                height: 1400,
                parsing_res_list: [
                  {
                    block_id: 0,
                    block_order: 1,
                    block_label: 'image',
                    block_bbox: [120, 100, 880, 520],
                    block_content: '![](imgs/fig2.png)',
                  },
                  {
                    block_id: 1,
                    block_order: 2,
                    block_label: 'figure_title',
                    block_bbox: [120, 535, 880, 590],
                    block_content: 'Figure 2. Overview of our neural retrieval pipeline.',
                  },
                  {
                    block_id: 2,
                    block_order: 3,
                    block_label: 'table_title',
                    block_bbox: [120, 680, 880, 725],
                    block_content: 'Table 1: Main benchmark comparison on NQ.',
                  },
                  {
                    block_id: 3,
                    block_order: 4,
                    block_label: 'table',
                    block_bbox: [120, 735, 880, 980],
                    block_content: '| Model | EM |\n|---|---|\n| RAG | 44.5 |',
                  },
                ],
              },
              markdown: {
                text: '![](imgs/fig2.png)\n\nFigure 2. Overview of our neural retrieval pipeline.\n\n| Model | EM |\n|---|---|\n| RAG | 44.5 |',
                images: { 'imgs/fig2.png': fakePngBase64 },
              },
            },
          ],
        },
      }),
    ].join('\n');

    const paperAbsDir = path.join(vaultPath, uploaded.paper.paperId);
    const { layout } = await buildAndSaveLayoutFromPaddleJsonl({
      paperId: uploaded.paper.paperId,
      paperAbsDir,
      model: 'PaddleOCR-VL-1.5',
      jsonlText: mockJsonl,
    });
    assert.equal(layout.summary.figures, 1);
    assert.equal(layout.summary.tables, 1);
    assert.equal(layout.summary.formulas, 1);
    assert.equal(layout.summary.headings, 1);

    const figRegion = layout.regions.find((r) => r.kind === 'figure')!;
    assert.equal(figRegion.label, 'Figure 2');
    assert.equal(figRegion.refKey, 'fig:2');
    assert.match(figRegion.caption || '', /Overview of our neural retrieval pipeline/);
    assert.ok(figRegion.imageRelPath && fs.existsSync(path.join(paperAbsDir, figRegion.imageRelPath)));

    const introPara = layout.regions.find((r) => r.kind === 'paragraph')!;
    assert.equal(introPara.refs?.length, 2);
    assert.equal(introPara.refs?.[0].targetPage, 2);
    assert.equal(introPara.refs?.[0].targetRegionId, figRegion.id);

    // Query parsed regions through live MCP tools
    await client.callTool({ name: 'rescan_vault', arguments: {} });
    const regionsRes = await client.callTool({
      name: 'list_paper_regions',
      arguments: { paper_id: uploaded.paper.paperId, kind: 'table' },
    });
    const tableRegions = (regionsRes.structuredContent as { regions: Array<{ id: string; label: string }> }).regions;
    assert.equal(tableRegions.length, 1);
    assert.equal(tableRegions[0].label, 'Table 1');

    const regionDetail = await client.callTool({
      name: 'get_paper_region',
      arguments: { paper_id: uploaded.paper.paperId, region_id: tableRegions[0].id },
    });
    assert.match((regionDetail.content as Array<{ text: string }>)[0].text, /44\.5/);

    const jumpRes = await client.callTool({
      name: 'open_paper_reader',
      arguments: { paper_id: uploaded.paper.paperId, region_id: figRegion.id },
    });
    const jumpData = jumpRes.structuredContent as {
      activeCommand: { page: number; regionId: string };
    };
    assert.equal(jumpData.activeCommand.page, 2);
    assert.equal(jumpData.activeCommand.regionId, figRegion.id);

    // Verify v2 normalizer: multi-panel figure grouping + cross-page caption pairing + cross-page continuation skipping figure plate
    const multiPanelLayout = normalizePaperLayout({
      version: 1,
      paperId: 'papers/mock',
      provider: 'baidu-aistudio-paddleocr',
      model: 'PaddleOCR-VL-1.5',
      parsedAt: new Date().toISOString(),
      pageCount: 3,
      summary: { figures: 3, tables: 0, formulas: 0, headings: 0, paragraphs: 2 },
      regions: [
        {
          id: 'p1-para-1',
          page: 1,
          order: 1,
          kind: 'paragraph',
          rawLabel: 'text',
          bbox: { x: 0.08, y: 0.7, w: 0.4, h: 0.2 },
          content: 'In considering the cellular mechanisms of asthma mucus plugs,',
        },
        {
          id: 'p2-fig-a',
          page: 2,
          order: 1,
          kind: 'figure',
          rawLabel: 'image',
          bbox: { x: 0.08, y: 0.08, w: 0.35, h: 0.35 },
          content: '',
        },
        {
          id: 'p2-fig-b',
          page: 2,
          order: 2,
          kind: 'figure',
          rawLabel: 'chart',
          bbox: { x: 0.48, y: 0.08, w: 0.4, h: 0.35 },
          content: '',
        },
        {
          id: 'p2-fig-c',
          page: 2,
          order: 3,
          kind: 'figure',
          rawLabel: 'chart',
          bbox: { x: 0.08, y: 0.48, w: 0.8, h: 0.38 },
          content: '',
        },
        {
          id: 'p3-cap-2',
          page: 3,
          order: 1,
          kind: 'paragraph',
          rawLabel: 'text',
          bbox: { x: 0.08, y: 0.07, w: 0.84, h: 0.12 },
          content: 'Figure 2. Multi-panel spatial proteomics of airway mucus plugs.',
        },
        {
          id: 'p3-para-2',
          page: 3,
          order: 2,
          kind: 'paragraph',
          rawLabel: 'text',
          bbox: { x: 0.08, y: 0.25, w: 0.4, h: 0.2 },
          content: 'we observed strong MUC5AC enrichment across fatal asthma donors.',
        },
      ],
    });
    assert.equal(multiPanelLayout.version, 2);
    assert.equal(multiPanelLayout.summary.figures, 1);
    const unifiedFig = multiPanelLayout.regions.find((r) => r.kind === 'figure')!;
    assert.equal(unifiedFig.label, 'Figure 2');
    assert.equal(unifiedFig.page, 2);
    assert.equal(unifiedFig.captionPage, 3);
    assert.equal(unifiedFig.subPanelCount, 3);

    const p1Para = multiPanelLayout.regions.find((r) => r.id === 'p1-para-1')!;
    const p3Para = multiPanelLayout.regions.find((r) => r.id === 'p3-para-2')!;
    assert.equal(p1Para.continuedTo, 'p3-para-2');
    assert.equal(p3Para.continuedFrom, 'p1-para-1');
    assert.equal(p1Para.logicalGroupId, p3Para.logicalGroupId);

    // Verify v1.4/v1.5 Bilibili Index-Translate & translationFontSize settings roundtrip
    const initialSettingsRes = await client.callTool({
      name: 'app_get_settings',
      arguments: {},
    });
    const initialSettings = (
      initialSettingsRes.structuredContent as {
        settings: {
          translationFontSize: number;
          translation: { provider: string; bilibiliModel: string };
        };
      }
    ).settings;
    assert.equal(initialSettings.translation.provider, 'auto');
    assert.equal(initialSettings.translation.bilibiliModel, 'Index-Translate-35B-A3B');
    assert.equal(initialSettings.translationFontSize, 14);

    const updatedSettingsRes = await client.callTool({
      name: 'app_update_settings',
      arguments: {
        translationFontSize: 17,
        translation: {
          provider: 'bilibili',
          bilibiliModel: 'Index-Translate-2B',
        },
      },
    });
    const updatedSettings = (
      updatedSettingsRes.structuredContent as {
        settings: {
          translationFontSize: number;
          translation: { provider: string; bilibiliModel: string };
        };
      }
    ).settings;
    assert.equal(updatedSettings.translation.provider, 'bilibili');
    assert.equal(updatedSettings.translation.bilibiliModel, 'Index-Translate-2B');
    assert.equal(updatedSettings.translationFontSize, 17);

    // Verify v1.7 translation cache MCP tools
    const cacheStatsRes = await client.callTool({
      name: 'app_get_translation_cache_stats',
      arguments: {},
    });
    const cacheStats = (
      cacheStatsRes.structuredContent as { stats: { count: number; maxEntries: number } }
    ).stats;
    assert.equal(cacheStats.count, 0);
    assert.equal(cacheStats.maxEntries, 5000);

    const clearRes = await client.callTool({
      name: 'app_clear_translation_cache',
      arguments: {},
    });
    assert.equal(
      (clearRes.structuredContent as { clearedCount: number }).clearedCount,
      0
    );

    // Verify v1.9 auto-update toggle & proxy persistence via MCP tools
    await client.callTool({
      name: 'app_update_settings',
      arguments: {
        update: {
          autoUpdate: false,
          githubProxy: 'https://ghfast.top',
        },
      },
    });
    const updStatusRes = await client.callTool({
      name: 'app_get_update_status',
      arguments: {},
    });
    const updStatus = (
      updStatusRes.structuredContent as {
        status: { autoUpdate: boolean; githubProxy: string };
      }
    ).status;
    assert.equal(updStatus.autoUpdate, false);
    assert.equal(updStatus.githubProxy, 'https://ghfast.top');
  } finally {
    await client.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('TranslationCache: L2 SQLite bounded LRU eviction, hit tracking, and in-flight deduplication', async () => {
  const { root, dataDir } = makeTempWorkspace();
  try {
    const cache = new TranslationCache(dataDir, { maxEntries: 2 });
    const k1 = buildTranslationCacheKey({
      text: 'Sentence one.',
      targetLang: 'zh-CN',
      modelKey: 'bilibili:Index-Translate-35B-A3B',
    });
    const k2 = buildTranslationCacheKey({
      text: 'Sentence two.',
      targetLang: 'zh-CN',
      modelKey: 'bilibili:Index-Translate-35B-A3B',
    });
    const k3 = buildTranslationCacheKey({
      text: 'Sentence three.',
      targetLang: 'zh-CN',
      modelKey: 'bilibili:Index-Translate-35B-A3B',
    });

    // Concurrent in-flight deduplication: compute runs only once
    let computeCalls = 0;
    const [r1a, r1b] = await Promise.all([
      cache.getOrCompute({
        cacheKey: k1,
        modelKey: 'bilibili:Index-Translate-35B-A3B',
        compute: async () => {
          computeCalls++;
          await new Promise((r) => setTimeout(r, 15));
          return {
            translation: '第一句。',
            providerUsed: 'Index-35B',
            sourceText: 'Sentence one.',
            targetLang: 'zh-CN',
          };
        },
      }),
      cache.getOrCompute({
        cacheKey: k1,
        modelKey: 'bilibili:Index-Translate-35B-A3B',
        compute: async () => {
          computeCalls++;
          return {
            translation: '重复调用不应发生',
            providerUsed: 'Index-35B',
            sourceText: 'Sentence one.',
            targetLang: 'zh-CN',
          };
        },
      }),
    ]);
    assert.equal(computeCalls, 1);
    assert.equal(r1a.translation, '第一句。');
    assert.equal(r1b.translation, '第一句。');

    // Insert k2, then touch k1 so k2 becomes the LRU victim
    await new Promise((r) => setTimeout(r, 5));
    cache.set(
      k2,
      {
        translation: '第二句。',
        providerUsed: 'Index-35B',
        sourceText: 'Sentence two.',
        targetLang: 'zh-CN',
      },
      'bilibili:Index-Translate-35B-A3B'
    );
    await new Promise((r) => setTimeout(r, 5));
    const hit1 = cache.get(k1);
    assert.equal(hit1?.cached, true);
    assert.equal(hit1?.translation, '第一句。');

    // Insert k3 -> capacity is 2, so k2 (oldest accessed) must be evicted while k1 and k3 remain
    await new Promise((r) => setTimeout(r, 5));
    cache.set(
      k3,
      {
        translation: '第三句。',
        providerUsed: 'Index-35B',
        sourceText: 'Sentence three.',
        targetLang: 'zh-CN',
      },
      'bilibili:Index-Translate-35B-A3B'
    );

    const stats = cache.getStats();
    assert.equal(stats.count, 2);
    assert.equal(stats.totalHits, 1);
    assert.equal(cache.get(k2), null);
    assert.equal(cache.get(k1)?.translation, '第一句。');
    assert.equal(cache.get(k3)?.translation, '第三句。');

    const cleared = cache.clear();
    assert.equal(cleared.clearedCount, 2);
    assert.equal(cache.getStats().count, 0);

    // Short-term contextual cache key isolation: same word in different contexts gets distinct cache keys
    const ctxKeyA = buildTranslationCacheKey({
      text: 'plug',
      targetLang: 'zh-CN',
      modelKey: 'bilibili:Index-Translate-35B-A3B',
      context: 'Airway mucus plugs obstruct fatal asthma bronchi.',
    });
    const ctxKeyB = buildTranslationCacheKey({
      text: 'plug',
      targetLang: 'zh-CN',
      modelKey: 'bilibili:Index-Translate-35B-A3B',
      context: 'Insert the power plug into the wall outlet.',
    });
    assert.notEqual(ctxKeyA, ctxKeyB);

    cache.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('PluginUpdater: semver, checksum verification, atomic tarball install, and symlink safety', () => {
  assert.equal(compareSemver('v1.9.0', '1.8.0'), 1);
  assert.equal(compareSemver('1.9.0', 'v1.9.0'), 0);
  assert.equal(compareSemver('1.8.9', '1.9.0'), -1);
  assert.equal(
    applyGithubProxy(
      'https://github.com/siyih2352-cloud/paper-read/releases/download/v1.9.0/paper-read-bundle.tar.gz',
      'https://ghfast.top/'
    ),
    'https://ghfast.top/https://github.com/siyih2352-cloud/paper-read/releases/download/v1.9.0/paper-read-bundle.tar.gz'
  );
  assert.equal(
    parseSha256Sums(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  paper-read-bundle.tar.gz\n'
    ),
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  );

  const { root, dataDir } = makeTempWorkspace();
  try {
    const installedDir = path.join(root, 'installed-plugin');
    const externalNm = path.join(root, 'dev-node-modules');
    fs.mkdirSync(path.join(installedDir, 'dist', 'server'), { recursive: true });
    fs.mkdirSync(path.join(installedDir, 'dist', 'ui'), { recursive: true });
    fs.mkdirSync(externalNm, { recursive: true });
    fs.writeFileSync(path.join(externalNm, 'keep.txt'), 'must-not-be-deleted');
    fs.symlinkSync(externalNm, path.join(installedDir, 'node_modules'), 'dir');
    fs.writeFileSync(
      path.join(installedDir, 'plugin.json'),
      JSON.stringify({ name: 'paper-read', version: '1.8.0' })
    );
    fs.writeFileSync(path.join(installedDir, 'mcp_config.json'), '{}');
    fs.writeFileSync(path.join(installedDir, 'dist', 'server', 'index.js'), '// v1.8.0');
    fs.writeFileSync(path.join(installedDir, 'dist', 'ui', 'index.html'), '<html>v1.8.0</html>');

    // Create a valid v1.9.0 update bundle tarball
    const srcBundle = path.join(root, 'bundle-src');
    fs.mkdirSync(path.join(srcBundle, 'dist', 'server'), { recursive: true });
    fs.mkdirSync(path.join(srcBundle, 'dist', 'ui'), { recursive: true });
    fs.mkdirSync(path.join(srcBundle, 'node_modules', 'dummy'), { recursive: true });
    fs.writeFileSync(
      path.join(srcBundle, 'plugin.json'),
      JSON.stringify({ name: 'paper-read', version: '1.9.0' })
    );
    fs.writeFileSync(path.join(srcBundle, 'mcp_config.json'), '{"v":"1.9.0"}');
    fs.writeFileSync(path.join(srcBundle, 'dist', 'server', 'index.js'), '// v1.9.0');
    fs.writeFileSync(path.join(srcBundle, 'dist', 'ui', 'index.html'), '<html>v1.9.0</html>');
    fs.writeFileSync(path.join(srcBundle, 'node_modules', 'dummy', 'index.js'), 'export {};');

    const tarPath = path.join(root, 'paper-read-bundle.tar.gz');
    execFileSync('tar', ['-czf', tarPath, '-C', srcBundle, '.']);
    const tarBuf = fs.readFileSync(tarPath);
    const validSha = crypto.createHash('sha256').update(tarBuf).digest('hex');

    const cfgStore = new ConfigStore(dataDir);
    const updater = new PluginUpdater(cfgStore, { pluginRoot: installedDir });
    assert.equal(updater.getStatus().canSelfUpdate, true);
    assert.equal(updater.getStatus().currentVersion, '1.8.0');

    // 1. Tampered SHA-256 must abort BEFORE modifying installed files
    assert.throws(
      () => updater.installFromTarballBuffer(tarBuf, '0'.repeat(64)),
      /SHA-256/
    );
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(installedDir, 'plugin.json'), 'utf8')).version,
      '1.8.0'
    );

    // 2. Valid SHA-256 installs atomically & preserves original symlink target
    const nextVer = updater.installFromTarballBuffer(tarBuf, validSha);
    assert.equal(nextVer, '1.9.0');
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(installedDir, 'plugin.json'), 'utf8')).version,
      '1.9.0'
    );
    assert.equal(
      fs.readFileSync(path.join(installedDir, 'dist', 'ui', 'index.html'), 'utf8'),
      '<html>v1.9.0</html>'
    );
    assert.equal(
      fs.readFileSync(path.join(externalNm, 'keep.txt'), 'utf8'),
      'must-not-be-deleted'
    );

    // 3. Appearance themePreset & titleDisplayMode persistence + invalid value fallback
    assert.equal(cfgStore.getPublic().themePreset, 'default');
    cfgStore.update({ themePreset: 'claude', titleDisplayMode: 'bilingual' });
    const reloadedCfg = new ConfigStore(dataDir);
    assert.equal(reloadedCfg.getPublic().themePreset, 'claude');
    assert.equal(reloadedCfg.getPublic().titleDisplayMode, 'bilingual');
    reloadedCfg.update({ themePreset: 'codex' });
    assert.equal(reloadedCfg.getPublic().themePreset, 'codex');
    reloadedCfg.update({ themePreset: 'unknown-theme' as 'default' });
    assert.equal(reloadedCfg.getPublic().themePreset, 'default');
    // Removed legacy 'paper' preset gracefully falls back to 'default'
    reloadedCfg.update({ themePreset: 'paper' as 'default' });
    assert.equal(reloadedCfg.getPublic().themePreset, 'default');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Multi-note bidirectional VaultEngine: categorized notes, many-to-many links, move/merge rewrite & vault-root assets', async () => {
  const { root, vaultPath, dataDir } = makeTempWorkspace();
  try {
    const engine = new VaultEngine(dataDir, vaultPath);
    const pdfA = createSampleTwoPagePdf(
      'Attention Is All You Need. Transformer architecture based solely on attention.',
      'Scaled Dot-Product Attention details on page two.',
      { padBytes: 18_000 }
    );
    const pdfB = createSampleTwoPagePdf(
      'FlashAttention Fast and Memory-Efficient Exact Attention with IO-Awareness.',
      'Tiling reduces HBM reads and writes on GPU SRAM.',
      { padBytes: 18_000 }
    );

    const impA = await engine.importPaper({
      uploadedPdfBuffer: pdfA,
      uploadedFilename: 'attention-2017.pdf',
      topic: 'llm',
      tags: ['transformer'],
    });
    const impB = await engine.importPaper({
      uploadedPdfBuffer: pdfB,
      uploadedFilename: 'flash-attention.pdf',
      topic: 'llm',
      tags: ['efficiency'],
    });
    assert.ok(impA.paper && impB.paper);
    const idA = impA.paper.paperId;
    const idB = impB.paper.paperId;

    // 1. Create categorized single-paper & multi-paper notes
    const deepRead = await engine.createVaultNote({
      title: 'Attention 精读讲义',
      kind: 'deep-read',
      papers: [idA],
      tags: ['transformer', 'deep-read'],
      content: `# Attention 精读讲义\n\n核心公式见 [Attention, p.2](paperread://jump?paper=${idA}&page=2)。\n`,
    });
    assert.ok(deepRead.targetId.startsWith('notes/deep-read/'));
    assert.equal(deepRead.noteKind, 'deep-read');
    assert.equal(deepRead.linkedPapers?.length, 1);
    assert.equal(deepRead.linkedPapers?.[0].paperId, idA);

    const critique = await engine.createVaultNote({
      title: 'Attention 审稿批判',
      kind: 'critique',
      papers: [idA],
      content: `# Attention 审稿批判\n\n二次复杂度瓶颈分析。\n`,
    });
    assert.ok(critique.targetId.startsWith('notes/critique/'));

    const compare = await engine.createVaultNote({
      title: 'Attention vs FlashAttention 横向对比',
      kind: 'compare',
      papers: [idA, idB],
      content: [
        '# Attention vs FlashAttention 横向对比',
        '',
        `- [[${idA}|Attention]]`,
        `- [[${idB}|FlashAttention]]`,
        '',
        `细节见 [Attention, p.2](paperread://jump?paper=${idA}&page=2) 与 [Flash, p.2](paperread://jump?paper=${idB}&page=2)。`,
      ].join('\n'),
    });
    assert.ok(compare.targetId.startsWith('notes/compare/'));
    assert.equal(compare.linkedPapers?.length, 2);

    // 2. Verify bidirectional counts & filtering
    assert.equal(engine.getPaper(idA)?.linkedNotesCount, 3);
    assert.equal(engine.getPaper(idB)?.linkedNotesCount, 1);
    assert.equal(engine.listVaultNotes({ paperId: idA }).length, 3);
    assert.equal(engine.listVaultNotes({ paperId: idB }).length, 1);
    assert.equal(engine.listVaultNotes({ kind: 'compare' }).length, 1);
    assert.equal(engine.listVaultNotes({ paperId: idA, kind: 'critique' }).length, 1);

    // 3. Link & unlink existing note dynamically
    const qaNote = await engine.createVaultNote({
      title: 'SRAM Tiling 问答',
      kind: 'qa',
      papers: [idB],
      content: '# SRAM Tiling 问答\n\n分析 IO 复杂度。\n',
    });
    assert.equal(engine.getPaper(idA)?.linkedNotesCount, 3);
    const afterLink = await engine.linkNotePapers({
      notePath: qaNote.targetId,
      addPaperIds: [idA],
    });
    assert.equal(afterLink.linkedPapers?.length, 2);
    assert.equal(engine.getPaper(idA)?.linkedNotesCount, 4);

    const afterUnlink = await engine.linkNotePapers({
      notePath: qaNote.targetId,
      removePaperIds: [idA],
    });
    assert.equal(afterUnlink.linkedPapers?.length, 1);
    assert.equal(engine.getPaper(idA)?.linkedNotesCount, 3);

    // 4. Moving paper to another topic automatically rewrites frontmatter, wikilinks & jump links
    const movedA = await engine.updatePaperMetadata({
      paperId: idA,
      topic: 'foundations',
    });
    assert.notEqual(movedA.paperId, idA);
    assert.equal(movedA.linkedNotesCount, 3);
    const compareAfterMove = engine.readNote({ notePath: compare.targetId });
    assert.ok(compareAfterMove.content.includes(movedA.paperId));
    assert.ok(!compareAfterMove.content.includes(idA));
    assert.ok(
      compareAfterMove.linkedPapers?.some((p) => p.paperId === movedA.paperId)
    );

    // 5. Vault-root asset resolution (including URL-encoded paths) & saveRegionImage caching
    const figDir = path.join(engine.getPaperAbsDir(movedA.paperId), 'assets', 'regions');
    fs.mkdirSync(figDir, { recursive: true });
    fs.writeFileSync(path.join(figDir, 'p1-fig-1.png'), Buffer.from([137, 80, 78, 71]));
    const asset = engine.readAssetDataUri(
      'notes/deep-read',
      encodeURI(`${movedA.paperId}/assets/regions/p1-fig-1.png`)
    );
    assert.equal(asset.mimeType, 'image/png');
    assert.ok(asset.dataUri.startsWith('data:image/png;base64,'));

    const fakePngDataUri = `data:image/png;base64,${Buffer.alloc(128, 1).toString('base64')}`;
    const savedReg = engine.saveRegionImage(movedA.paperId, 'p2-fig-1', fakePngDataUri);
    assert.equal(savedReg.relPath, 'assets/regions/p2-fig-1.png');
    assert.ok(fs.existsSync(path.join(engine.getPaperAbsDir(movedA.paperId), savedReg.relPath)));

    engine.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Live MCP Server: create_note, link_note_papers, filtered list_notes, open_paper_reader note_path & UI CSP', async () => {
  const { root, vaultPath, dataDir } = makeTempWorkspace();
  const serverEntry = path.resolve(process.cwd(), 'dist', 'server', 'index.js');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry, `--data-dir=${dataDir}`, `--vault=${vaultPath}`],
    stderr: 'pipe',
  });
  const client = new Client({ name: 'paper-read-multinote-test', version: '1.0.0' });

  try {
    await client.connect(transport);

    const tools = await client.listTools();
    const names = new Set(tools.tools.map((t) => t.name));
    assert.ok(names.has('create_note'));
    assert.ok(names.has('link_note_papers'));
    assert.ok(names.has('list_notes'));

    // Import a PDF via local_pdf_path
    const localPdf = path.join(root, 'sample-rag.pdf');
    fs.writeFileSync(
      localPdf,
      createSampleTwoPagePdf(
        'Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks',
        'Dense passage retrieval combined with sequence-to-sequence generation.',
        { padBytes: 18_000 }
      )
    );
    const imp = await client.callTool({
      name: 'import_paper',
      arguments: { local_pdf_path: localPdf, topic: 'rag' },
    });
    const paperId = (imp.structuredContent as { paper: { paperId: string } }).paper.paperId;

    // Create categorized note via MCP create_note
    const created = await client.callTool({
      name: 'create_note',
      arguments: {
        title: 'RAG 精读讲义',
        kind: 'deep-read',
        papers: [paperId],
        tags: ['rag'],
        content: `# RAG 精读讲义\n\n核心检索机制见 [RAG, p.2](paperread://jump?paper=${paperId}&page=2)。`,
      },
    });
    const createdDoc = created.structuredContent as { targetId: string; noteKind: string };
    assert.ok(createdDoc.targetId.startsWith('notes/deep-read/'));
    assert.equal(createdDoc.noteKind, 'deep-read');

    // list_notes with paper_id & kind filter
    const listed = await client.callTool({
      name: 'list_notes',
      arguments: { paper_id: paperId, kind: 'deep-read' },
    });
    const listedData = listed.structuredContent as { count: number; notes: Array<{ notePath: string }> };
    assert.equal(listedData.count, 1);
    assert.equal(listedData.notes[0].notePath, createdDoc.targetId);

    // get_paper includes linkedNotes
    const got = await client.callTool({
      name: 'get_paper',
      arguments: { paper_id: paperId },
    });
    const gotData = got.structuredContent as { linkedNotes: Array<{ notePath: string }> };
    assert.equal(gotData.linkedNotes.length, 1);

    // open_paper_reader carries both paperId & notePath
    const opened = await client.callTool({
      name: 'open_paper_reader',
      arguments: { paper_id: paperId, note_path: createdDoc.targetId, tab: 'notes' },
    });
    const openPayload = opened.structuredContent as {
      activeCommand?: { paperId?: string; notePath?: string; tab?: string };
    };
    assert.equal(openPayload.activeCommand?.paperId, paperId);
    assert.equal(openPayload.activeCommand?.notePath, createdDoc.targetId);
    assert.equal(openPayload.activeCommand?.tab, 'notes');

    // Verify UI single-file CSP compliance (zero external script src or stylesheet link href)
    const uiRes = await client.readResource({ uri: APP_URI });
    const uiHtml =
      'text' in uiRes.contents[0] ? (uiRes.contents[0].text as string) : '';
    assert.ok(uiHtml.length > 50_000 && uiHtml.length < 10 * 1024 * 1024);
    assert.equal(/<script[^>]+src=/i.test(uiHtml), false);
    assert.equal(/<link[^>]+href=/i.test(uiHtml), false);
  } finally {
    await client.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Built-in 7 Research Skills & CSP-safe LaTeX-to-MathML renderer', () => {
  // 1. Verify all 7 bundled skills exist on disk with valid English instructions & grill-me protocol
  assert.equal(RESEARCH_SKILLS.length, 7);
  for (const spec of RESEARCH_SKILLS) {
    const skillPath = path.resolve(
      process.cwd(),
      'plugin',
      'skills',
      spec.skillName,
      'SKILL.md'
    );
    assert.ok(fs.existsSync(skillPath), `Missing bundled skill file: ${skillPath}`);
    const content = fs.readFileSync(skillPath, 'utf8');
    assert.ok(content.includes(`name: ${spec.skillName}`));
    assert.ok(content.includes('ask_question'));
    assert.ok(content.includes('create_note'));
    assert.ok(content.includes(`"${spec.noteKind}"`));
    assert.ok(spec.titleZh.length > 0 && spec.descriptionZh.length > 0);
  }

  assert.equal(normalizeNoteKind('deep_read'), 'deep-read');
  assert.equal(inferNoteKindFromPath('notes/compare/transformer-vs-mamba.md'), 'compare');

  // Verify buildSkillPrompt output
  const prompt = buildSkillPrompt({
    skill: RESEARCH_SKILLS[0],
    papers: [],
    userInput: 'Focus on ablation study',
  });
  assert.ok(prompt.includes('paper-deep-read'));
  assert.ok(prompt.includes('/grill-me'));
  assert.ok(prompt.includes('notes/deep-read'));
  assert.ok(prompt.includes('Focus on ablation study'));

  // 2. Verify LaTeX-to-MathML rendering for real academic equations
  const attnHtml = renderLatexToMathML(
    '\\text{Attention}(Q, K, V) = \\text{softmax}\\left(\\frac{QK^\\top}{\\sqrt{d_k}}\\right)V',
    true
  );
  assert.ok(attnHtml.includes('<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">'));
  assert.ok(attnHtml.includes('<mfrac>'));
  assert.ok(attnHtml.includes('<msqrt>'));
  assert.ok(attnHtml.includes('⊤'));

  const lossHtml = renderLatexToMathML(
    '\\mathcal{L}(\\theta) = -\\frac{1}{N}\\sum_{i=1}^{N} y_i \\log \\hat{y}_i + \\lambda \\|\\theta\\|_2^2',
    true
  );
  assert.ok(lossHtml.includes('ℒ'));
  assert.ok(lossHtml.includes('<munderover>'));
  assert.ok(lossHtml.includes('∑'));
  assert.ok(lossHtml.includes('<mover accent="true">'));

  const casesHtml = renderLatexToMathML(
    '\\text{ReLU}(x) = \\begin{cases} x & x > 0 \\\\ 0 & x \\le 0 \\end{cases}',
    true
  );
  assert.ok(casesHtml.includes('<mtable>'));
  assert.ok(casesHtml.includes('≤'));

  const inlineHtml = renderLatexToMathML('x_{i,j}^{(t)} \\in \\mathbb{R}^d', false);
  assert.ok(inlineHtml.includes('display="inline"'));
  assert.ok(inlineHtml.includes('<msubsup>'));
  assert.ok(inlineHtml.includes('ℝ'));
});

test('Unified CLI AI Engine & Async SkillJobManager: CLI detection, dynamic /grill-me interview, background note generation & cancellation', async () => {
  const { root, vaultPath, dataDir } = makeTempWorkspace();
  try {
    // 1. Create a realistic executable mock subscription CLI (simulates agy -p with stdin)
    const mockCliPath = path.join(root, 'mock-agy');
    const mockCliScript = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('agy 2.0.0-mock');
  process.exit(0);
}
const promptIdx = args.indexOf('-p');
const directive = promptIdx >= 0 ? (args[promptIdx + 1] || '') : '';
const stdin = fs.readFileSync(0, 'utf8');
if (directive.includes('PaperRead AI Engine OK')) {
  console.log('PaperRead AI Engine OK');
  process.exit(0);
}
if (directive.includes('strict JSON')) {
  console.log(JSON.stringify({
    questions: [
      {
        id: 'q1',
        question: '聚焦 Attention 哪部分推导？',
        options: ['(推荐) Scaled Dot-Product + Multi-Head 完整推导', '仅看工程实现与复杂度'],
        multiSelect: false,
        allowCustom: true
      },
      {
        id: 'q2',
        question: '实验部分是否需要详细消融表格？',
        options: ['(推荐) 附完整消融表格', '精简文字总结'],
        multiSelect: false,
        allowCustom: true
      }
    ]
  }));
  process.exit(0);
}
const sleepMs = Number(process.env.MOCK_SLEEP_MS || '0');
setTimeout(() => {
  const hasPage1 = stdin.includes('#p1');
  console.log([
    '\`\`\`markdown',
    '# Attention 深度精读讲义',
    '',
    '## TL;DR',
    hasPage1 ? '基于原论文 [Attention, p.1](paperread://jump?paper=papers/llm/mock-attn&page=1) 验证。' : 'Missing context',
    '',
    '$$\\\\text{Attention}(Q,K,V)=\\\\text{softmax}\\\\left(\\\\frac{QK^\\\\top}{\\\\sqrt{d_k}}\\\\right)V$$',
    '\`\`\`'
  ].join('\\n'));
}, sleepMs);
`;
    fs.writeFileSync(mockCliPath, mockCliScript, { mode: 0o755 });

    const cfgStore = new ConfigStore(dataDir);
    cfgStore.update({
      aiEngine: {
        provider: 'agy',
        cliPaths: { agy: mockCliPath },
        timeoutSec: 30,
        autoOpenGeneratedNote: true,
      },
    });

    // 2. CLI detection & version probe
    const summary = summarizeAiEngine(cfgStore.get(), { probeVersions: true });
    assert.equal(summary.ready, true);
    assert.equal(summary.activeProvider, 'agy');
    const agyInfo = summary.detectedClis.find((c) => c.kind === 'agy');
    assert.equal(agyInfo?.installed, true);
    assert.equal(agyInfo?.version, 'agy 2.0.0-mock');

    // 3. Connectivity test
    const conn = await testAiEngineConnection(cfgStore.get(), 'agy');
    assert.equal(conn.ok, true);
    assert.ok(conn.reply.includes('PaperRead AI Engine OK'));

    // 4. Seed one paper in Vault and test dynamic /grill-me interview + async job
    const engine = new VaultEngine(dataDir, vaultPath);
    const pdfBuf = createSampleTwoPagePdf(
      'Attention Is All You Need. Scaled Dot-Product Attention.',
      'Multi-Head Attention ablation results on WMT translation.',
      { padBytes: 18_000 }
    );
    const imp = await engine.importPaper({
      uploadedPdfBuffer: pdfBuf,
      uploadedFilename: 'mock-attn.pdf',
      topic: 'llm',
      tags: ['transformer'],
    });
    assert.ok(imp.paper);
    const paperId = imp.paper.paperId;

    const interview = await prepareSkillInterview({
      vault: engine,
      settings: cfgStore.get(),
      skillId: 'paper-deep-read',
      paperIds: [paperId],
      userInput: '重点解释缩放因子',
    });
    assert.equal(interview.questions.length, 2);
    assert.ok(interview.questions[0].question.includes('Attention'));

    const jobs = new SkillJobManager();
    const started = jobs.startJob({
      vault: engine,
      settings: cfgStore.get(),
      skillId: 'paper-deep-read',
      paperIds: [paperId],
      answers: [
        {
          questionId: 'q1',
          question: interview.questions[0].question,
          selected: [interview.questions[0].options[0]],
        },
      ],
    });
    assert.ok(started.jobId);

    // Wait for async job completion
    let finalJob = jobs.getJob(started.jobId)!;
    const deadline = Date.now() + 10_000;
    while (
      Date.now() < deadline &&
      finalJob.status !== 'done' &&
      finalJob.status !== 'failed'
    ) {
      await new Promise((r) => setTimeout(r, 80));
      finalJob = jobs.getJob(started.jobId)!;
    }

    assert.equal(finalJob.status, 'done', `Unexpected job error: ${finalJob.error}`);
    assert.ok(finalJob.createdNotePath?.startsWith('notes/deep-read/'));
    assert.equal(finalJob.createdNoteTitle, 'Attention 深度精读讲义');

    // Verify note was saved with frontmatter, linked to paper, and paper marked done
    const updatedPaper = engine.getPaper(paperId)!;
    assert.equal(updatedPaper.linkedNotesCount, 1);
    assert.equal(updatedPaper.state, 'done');
    const savedNote = engine.readNote({ notePath: finalJob.createdNotePath! });
    assert.equal(savedNote.noteKind, 'deep-read');
    assert.equal(savedNote.linkedPapers?.[0]?.paperId, paperId);
    assert.ok(savedNote.content.includes('Attention 深度精读讲义'));
    assert.ok(!savedNote.content.includes('```markdown'));

    // 5. Utility edge-case checks
    assert.equal(stripAnsi('\x1b[32mOK\x1b[0m'), 'OK');
    assert.equal(
      cleanGeneratedMarkdown('```markdown\n---\ntitle: old\n---\n# Clean\nBody\n```'),
      '# Clean\nBody'
    );
    assert.equal(extractNoteTitle('# Hello **World**\nBody', 'Fallback'), 'Hello World');
    assert.ok(parseInterviewQuestionsJson('not json at all', 'paper-compare').length >= 1);

    // 6. Verify cancellation aborts running subprocess cleanly
    const slowCliPath = path.join(root, 'slow-agy');
    fs.writeFileSync(
      slowCliPath,
      '#!/usr/bin/env node\nsetTimeout(() => console.log("# Done"), 30000);\n',
      { mode: 0o755 }
    );
    cfgStore.update({ aiEngine: { cliPaths: { agy: slowCliPath } } });
    const slowJob = jobs.startJob({
      vault: engine,
      settings: cfgStore.get(),
      skillId: 'paper-critique',
      paperIds: [paperId],
    });
    const cancelled = jobs.cancelJob(slowJob.jobId);
    assert.equal(cancelled?.status, 'cancelled');

    engine.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Auto-tagger: keyword extraction, Vault tag alignment, AI tier & zero-cost fallback', async () => {
  // 1. Page-1 keyword extraction (EN + ZH)
  const kwEn = extractKeywordsFromPageText(
    'Abstract\nWe study airway mucus plugs.\nKeywords: Mucus Plugs, Type-2 Inflammation; Asthma, Single-Cell RNA-seq\n1. Introduction\n'
  );
  assert.deepEqual(kwEn, [
    'Mucus Plugs',
    'Type-2 Inflammation',
    'Asthma',
    'Single-Cell RNA-seq',
  ]);

  const kwZh = extractKeywordsFromPageText(
    '摘要：本文提出一种高效稀疏注意力机制。\n关键词：大语言模型；KV Cache；长上下文\n1 引言'
  );
  assert.deepEqual(kwZh, ['大语言模型', 'KV Cache', '长上下文']);

  // 2. Vault tag alignment (case-insensitive reuse + stop-word filtering + dedup)
  const aligned = normalizeAndAlignTags(
    ['Deep Learning', 'rag', 'KV-Cache', 'Research', 'kv-cache', '哮喘', '论文'],
    ['RAG', 'Transformer', '哮喘'],
    4
  );
  assert.deepEqual(aligned, ['RAG', 'KV-Cache', '哮喘']);

  // 3. JSON parser tolerance
  assert.deepEqual(
    parseAiTagsJson('```json\n{"tags": ["Attention", "Transformer", "序列建模"]}\n```'),
    ['Attention', 'Transformer', '序列建模']
  );

  // 4. End-to-end Tier 1 (mock AI CLI) and Tier 2 (PDF Keywords fallback)
  const { root, dataDir, vaultPath } = makeTempWorkspace();
  try {
    const engine = new VaultEngine(dataDir, vaultPath);
    await engine.rescan();

    // Seed an existing paper with a Vault tag to verify reuse
    const pdfSeed = createSampleTwoPagePdf(
      'Seed Paper on Sparse Attention',
      'Page 2 seed details'
    );
    await engine.importPaper({
      uploadedPdfBuffer: pdfSeed,
      uploadedFilename: 'seed.pdf',
      topic: 'llm',
      tags: ['Transformer'],
    });

    const pdfTarget = createSampleTwoPagePdf('', 'Page 2 decoding analysis', {
      customStream1: [
        'BT /F1 18 Tf 72 720 Td (Efficient Long Context Decoding) Tj ET',
        'BT /F1 11 Tf 72 680 Td (Keywords: kv-cache, Speculative Decoding, Long Context) Tj ET',
      ].join('\n'),
    });
    const imp = await engine.importPaper({
      uploadedPdfBuffer: pdfTarget,
      uploadedFilename: 'long-context.pdf',
      topic: 'llm',
    });
    assert.ok(imp.paper);

    const cfgStore = new ConfigStore(dataDir);
    assert.equal(cfgStore.get().autoTagOnImport, true);

    // Tier 1: Mock AI CLI returns tags aligning with existing Vault tag 'Transformer'
    const mockCli = path.join(root, 'mock-tag-cli');
    fs.writeFileSync(
      mockCli,
      [
        '#!/usr/bin/env node',
        'const fs = require("node:fs");',
        'fs.readFileSync(0, "utf8");',
        'process.stdout.write(JSON.stringify({ tags: ["transformer", "KV-Cache", "长上下文"] }));',
      ].join('\n'),
      { mode: 0o755 }
    );
    cfgStore.update({
      aiEngine: {
        provider: 'agy',
        cliPaths: { agy: mockCli },
        useTranslationApiFallback: false,
      },
    });
    const aiRes = await generateAutoTagsForPaper({
      vault: engine,
      settings: cfgStore.get(),
      paper: imp.paper,
    });
    assert.deepEqual(aiRes.tags, ['Transformer', 'KV-Cache', '长上下文']);
    assert.ok(aiRes.source.length > 0 && aiRes.source !== 'metadata');

    // Tier 2: Disable AI engine -> falls back cleanly to PDF page 1 Keywords
    cfgStore.update({
      aiEngine: {
        provider: 'ollama',
        ollama: { baseUrl: 'http://127.0.0.1:1', model: '' },
        useTranslationApiFallback: false,
      },
    });
    const metaRes = await generateAutoTagsForPaper({
      vault: engine,
      settings: cfgStore.get(),
      paper: imp.paper,
    });
    assert.equal(metaRes.source, 'metadata');
    assert.ok(metaRes.tags.includes('kv-cache'));
    assert.ok(metaRes.tags.includes('Speculative Decoding'));

    engine.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('v1.16.0 UI preferences (uiFontSize, libraryViewMode) & disk-cached PDF thumbnails', async () => {
  const { root, vaultPath, dataDir } = makeTempWorkspace();
  const serverEntry = path.resolve(process.cwd(), 'dist/server/index.js');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry, '--data-dir', dataDir, '--vault', vaultPath],
    env: {
      ...process.env,
      PAPERREAD_VAULT: vaultPath,
      PAPERREAD_DATA_DIR: dataDir,
    },
  });
  const client = new Client({ name: 'v116-test', version: '1.0.0' });

  try {
    await client.connect(transport);

    // 1. Default settings check
    const initRes = await client.callTool({ name: 'app_get_settings', arguments: {} });
    const initSettings = (
      initRes.structuredContent as {
        settings: { uiFontSize: number; libraryViewMode: string };
      }
    ).settings;
    assert.equal(initSettings.uiFontSize, 14);
    assert.equal(initSettings.libraryViewMode, 'cards');

    // 2. Persist uiFontSize (16) and libraryViewMode ('table')
    const updRes = await client.callTool({
      name: 'app_update_settings',
      arguments: { uiFontSize: 16, libraryViewMode: 'table' },
    });
    const updSettings = (
      updRes.structuredContent as {
        settings: { uiFontSize: number; libraryViewMode: string };
      }
    ).settings;
    assert.equal(updSettings.uiFontSize, 16);
    assert.equal(updSettings.libraryViewMode, 'table');

    // 3. Upload a PDF and roundtrip save/fetch thumbnail cache
    const pdfBuf = createSampleTwoPagePdf(
      'Thumb Cover Test Paper',
      'Second page'
    );
    const upRes = await client.callTool({
      name: 'app_upload_pdf',
      arguments: {
        filename: 'thumb-test.pdf',
        pdf_base64: pdfBuf.toString('base64'),
        topic: 'group-meeting',
      },
    });
    const paperId = (
      upRes.structuredContent as { paper: { paperId: string } }
    ).paper.paperId;

    // Initially no cached thumbnail
    const emptyThumb = await client.callTool({
      name: 'app_get_paper_thumbnails',
      arguments: { paper_ids: [paperId] },
    });
    assert.deepEqual(
      (emptyThumb.structuredContent as { thumbnails: Record<string, string> }).thumbnails,
      {}
    );

    // Save a tiny valid JPEG data URL and read it back
    const tinyJpegB64 = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9,
    ]).toString('base64');
    const dataUrl = `data:image/jpeg;base64,${tinyJpegB64}`;
    const saveRes = await client.callTool({
      name: 'app_save_paper_thumbnail',
      arguments: { paper_id: paperId, data_url: dataUrl },
    });
    assert.equal((saveRes.structuredContent as { saved: boolean }).saved, true);

    const hitThumb = await client.callTool({
      name: 'app_get_paper_thumbnails',
      arguments: { paper_ids: [paperId] },
    });
    assert.equal(
      (hitThumb.structuredContent as { thumbnails: Record<string, string> }).thumbnails[
        paperId
      ],
      dataUrl
    );

    // 4. Batch move papers via app_move_papers_batch (drag-and-drop backend)
    const moveRes = await client.callTool({
      name: 'app_move_papers_batch',
      arguments: { paper_ids: [paperId], topic: 'bio/asthma' },
    });
    assert.equal(
      (moveRes.structuredContent as { movedCount: number; topic: string }).movedCount,
      1
    );
    assert.equal(
      (moveRes.structuredContent as { topic: string }).topic,
      'bio/asthma'
    );

    // 5. Skill Protocol validation + CRUD via MCP tools
    const badVal = await client.callTool({
      name: 'app_validate_skill',
      arguments: { raw_markdown: 'No frontmatter at all' },
    });
    assert.equal(
      (badVal.structuredContent as { validation: { valid: boolean } }).validation.valid,
      false
    );

    const customSkillMd = [
      '---',
      'protocol: paperread-skill/v1',
      'name: clinical-endpoint-audit',
      'title_zh: 临床终点核查',
      'subtitle_zh: 提取入排标准、样本量与主要终点',
      'description: 针对临床试验论文核查研究设计与主要终点指标。',
      'note_kind: critique',
      'min_papers: 1',
      'max_papers: 2',
      'grill_enabled: true',
      '---',
      '',
      'Extract inclusion/exclusion criteria, sample sizes, primary endpoints, effect sizes, and p-values.',
      'Cite every claim inline with [ShortName, p.N](paperread://jump?paper=<paper_id>&page=N).',
    ].join('\n');

    const saveSkillRes = await client.callTool({
      name: 'app_save_skill',
      arguments: { raw_markdown: customSkillMd },
    });
    const savedList = (
      saveSkillRes.structuredContent as { skills: Array<{ id: string; source: string }> }
    ).skills;
    assert.ok(
      savedList.some((s) => s.id === 'clinical-endpoint-audit' && s.source === 'custom')
    );

    const delSkillRes = await client.callTool({
      name: 'app_delete_skill',
      arguments: { skill_id: 'clinical-endpoint-audit' },
    });
    assert.equal(
      (delSkillRes.structuredContent as { action: string }).action,
      'deleted'
    );
  } finally {
    await client.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Skill Protocol v1 validator & SkillStore override/reset lifecycle', () => {
  // 1. Default template must pass with zero errors and zero warnings
  const tplVal = validateSkillMarkdown(getSkillProtocolTemplate());
  assert.equal(tplVal.valid, true);
  assert.equal(tplVal.diagnostics.length, 0);

  // 2. Hard errors: destructive shell & binary output
  const unsafeVal = validateSkillMarkdown(`---
name: bad-skill
title_zh: 危险技能
note_kind: general
---
Run rm -rf /tmp/foo and output_format: pdf for every paper with page citations.
`);
  assert.equal(unsafeVal.valid, false);
  assert.ok(unsafeVal.diagnostics.some((d) => d.code === 'UNSAFE_SHELL_COMMAND'));
  assert.ok(unsafeVal.diagnostics.some((d) => d.code === 'NON_MARKDOWN_OUTPUT'));

  // 3. Warnings (valid=true, warns on foreign tool + missing grounding)
  const warnVal = validateSkillMarkdown(`---
name: ext-imported
title_zh: 外部导入测试
subtitle_zh: 测试外部工具告警
description: 测试外部工具告警
note_kind: general
---
Use python3 and browser_subagent to analyze the document carefully and summarize key findings in Chinese Markdown.
`);
  assert.equal(warnVal.valid, true);
  assert.ok(warnVal.diagnostics.some((d) => d.code === 'FOREIGN_TOOL_DEPENDENCY'));
  assert.ok(warnVal.diagnostics.some((d) => d.code === 'MISSING_GROUNDING_RULE'));

  // 4. Built-in override + reset back to default
  const { root, vaultPath } = makeTempWorkspace();
  try {
    const store = new SkillStore(vaultPath);
    const initial = store.listAllSkills();
    assert.equal(initial.length, 7);
    assert.equal(initial.find((s) => s.id === 'paper-deep-read')?.source, 'builtin');

    store.saveSkill(`---
protocol: paperread-skill/v1
name: paper-deep-read
title_zh: 精读定制版
subtitle_zh: 我改写过的深度精读
description: 个人定制的精读流程。
note_kind: deep-read
min_papers: 1
max_papers: 1
---
Focus heavily on ablation tables and failure modes. Always cite pages as [Short, p.N].
`);
    const overridden = store.getSkill('paper-deep-read')!;
    assert.equal(overridden.source, 'builtin-overridden');
    assert.equal(overridden.titleZh, '精读定制版');

    const reset = store.deleteOrResetSkill('paper-deep-read');
    assert.equal(reset.action, 'reset');
    assert.equal(store.getSkill('paper-deep-read')?.source, 'builtin');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Layout analysis & academic sentence precision: superscript clustering, 1/2/3-col XY-Cut, cross-column continuation & medical abbreviations', async () => {
  // 1. Academic & biomedical sentence splitting precision
  const bioPara =
    'Chemerin-CMKLR1 signaling was evaluated in group A. Patients in group B received 5 mg/kg i.v. daily (p < 0.001, Fig. 2A) as reported by J. Smith et al. Here, we demonstrate ﬁbroblast activation [1-3]. 这是第一句中文总结。第二句紧随其后[4]！';
  const sents = splitAcademicSentences(bioPara);
  assert.equal(sents.length, 5);
  assert.equal(sents[0].text, 'Chemerin-CMKLR1 signaling was evaluated in group A.');
  assert.match(sents[1].text, /^Patients in group B received 5 mg\/kg i\.v\. daily.*et al\.$/);
  assert.match(sents[2].text, /^Here, we demonstrate/);
  assert.equal(cleanSentenceText(sents[2].text), 'Here, we demonstrate fibroblast activation [1-3].');
  assert.equal(sents[3].text, '这是第一句中文总结。');
  assert.equal(sents[4].text, '第二句紧随其后[4]！');

  // Author initials must NOT split prematurely
  const authorText = 'As shown by A. B. Chen and Dr. J. Doe (e.g. Table 1), results converged.';
  assert.equal(splitAcademicSentences(authorText).length, 1);

  // 2. Superscript citation guard: superscript sits slightly above Line 2 and must stay on Line 2
  const supSpans: NormalizedTextSpan[] = [
    { id: 0, text: 'Previous line discusses airway remodeling thoroughly.', x: 0.08, y: 0.20, w: 0.40, h: 0.013 },
    { id: 1, text: 'Mucus plugs persist in severe asthma', x: 0.08, y: 0.222, w: 0.30, h: 0.013 },
    // Tiny superscript citation sitting slightly above Line 2 top edge, right after "asthma"
    { id: 2, text: '12,13', x: 0.381, y: 0.217, w: 0.022, h: 0.0065 },
    { id: 3, text: '.', x: 0.404, y: 0.222, w: 0.004, h: 0.013 },
  ];
  const supLines = clusterSpansIntoLines(supSpans);
  assert.equal(supLines.length, 2);
  assert.equal(supLines[0].text, 'Previous line discusses airway remodeling thoroughly.');
  assert.match(supLines[1].text, /severe asthma\s*12,13\./);

  // 3. Single-column regression: short last line on left must NOT be split into a second column
  const singleColSpans: NormalizedTextSpan[] = [];
  for (let i = 0; i < 10; i++) {
    singleColSpans.push({
      id: i,
      text: `This is line ${i + 1} spanning across the full single-column academic manuscript width cleanly.`,
      x: 0.1,
      y: 0.12 + i * 0.022,
      w: 0.8,
      h: 0.013,
    });
  }
  // Short last line sitting entirely on the left half (< 0.48 width)
  singleColSpans.push({
    id: 10,
    text: 'Final short concluding clause.',
    x: 0.1,
    y: 0.12 + 10 * 0.022,
    w: 0.26,
    h: 0.013,
  });
  const singleGeom = analyzeLocalPageLayout(singleColSpans, 'p1');
  assert.equal(singleGeom.isMultiColumn, false);
  assert.equal(singleGeom.columns.length, 1);
  assert.equal(singleGeom.blocks.length, 1);
  assert.match(singleGeom.blocks[0].text, /Final short concluding clause\.$/);

  // 4. Two-column + spanning title + cross-column hyphenated paragraph continuation
  const twoColSpans: NormalizedTextSpan[] = [
    { id: 0, text: 'Cardiovascular Remodeling Under Pressure Overload', x: 0.12, y: 0.08, w: 0.76, h: 0.022 },
  ];
  let sid = 1;
  // Left column (10 lines, ending mid-word with hyphen)
  for (let i = 0; i < 9; i++) {
    twoColSpans.push({
      id: sid++,
      text: `Left column body sentence fragment line ${i + 1} with steady content`,
      x: 0.07,
      y: 0.16 + i * 0.022,
      w: 0.40,
      h: 0.013,
    });
  }
  twoColSpans.push({
    id: sid++,
    text: 'which modulates the underlying inflammatory mech-',
    x: 0.07,
    y: 0.16 + 9 * 0.022,
    w: 0.40,
    h: 0.013,
  });
  // Right column (10 lines, continuing the hyphenated word)
  twoColSpans.push({
    id: sid++,
    text: 'anism observed in pediatric cohorts across centers.',
    x: 0.53,
    y: 0.16,
    w: 0.40,
    h: 0.013,
  });
  for (let i = 1; i < 10; i++) {
    twoColSpans.push({
      id: sid++,
      text: `Right column continuation line ${i + 1} discussing clinical outcomes`,
      x: 0.53,
      y: 0.16 + i * 0.022,
      w: 0.40,
      h: 0.013,
    });
  }
  const twoGeom = analyzeLocalPageLayout(twoColSpans, 'p2');
  assert.equal(twoGeom.isMultiColumn, true);
  assert.equal(twoGeom.columns.length, 2);
  const leftPara = twoGeom.blocks.find((b) => b.columnIndex === 0 && !b.isSpanning)!;
  const rightPara = twoGeom.blocks.find((b) => b.columnIndex === 1 && !b.isSpanning)!;
  assert.ok(leftPara && rightPara);
  assert.equal(leftPara.continuedTo, rightPara.id);
  assert.equal(rightPara.continuedFrom, leftPara.id);
  assert.equal(looksLikeTextContinuation('本文进一步探讨了冠状动脉瘤的', '临床进展与炎症机制。'), true);
  assert.equal(looksLikeTextContinuation('Complete sentence here.', 'Next paragraph starts here.'), false);

  // 5. Three-column XY-Cut detection
  const threeColSpans: NormalizedTextSpan[] = [];
  let tid = 0;
  const colXs = [0.05, 0.37, 0.69];
  for (const cx of colXs) {
    for (let r = 0; r < 6; r++) {
      threeColSpans.push({
        id: tid++,
        text: `Col text line ${r + 1} content`,
        x: cx,
        y: 0.15 + r * 0.024,
        w: 0.25,
        h: 0.012,
      });
    }
  }
  const threeCols = detectPageColumns(clusterSpansIntoLines(threeColSpans).flatMap((l) =>
    // Split spans into individual column segments for direct detectPageColumns check
    l.items.map((it) => ({
      items: [it],
      x1: it.x,
      y1: it.y,
      x2: it.x + it.w,
      y2: it.y + it.h,
      centerY: it.y + it.h / 2,
      avgH: it.h,
      text: it.text,
    }))
  ));
  assert.equal(threeCols.length, 3);

  // 6. PDF pageDimensions returned by extractPdfFromBuffer & symmetric-margin PaddleOCR bbox alignment
  const samplePdf = createSampleTwoPagePdf('Page one body.', 'Page two body.');
  const extracted = await extractPdfFromBuffer(samplePdf);
  assert.equal(extracted.pageDimensions.length, 2);
  assert.equal(Math.round(extracted.pageDimensions[0].width), 612);
  assert.equal(Math.round(extracted.pageDimensions[0].height), 792);

  const { root } = makeTempWorkspace();
  try {
    const mockNoDimJsonl = JSON.stringify({
      result: {
        layoutParsingResults: [
          {
            prunedResult: {
              page_index: 0,
              // Intentionally omit width/height to verify symmetric margin + PDF aspect alignment
              parsing_res_list: [
                {
                  block_id: 0,
                  block_order: 1,
                  block_label: 'text',
                  block_bbox: [100, 120, 900, 1180],
                  block_content: 'Sample paragraph with symmetric 10% margins.',
                },
              ],
            },
            markdown: { text: 'Sample paragraph with symmetric 10% margins.', images: {} },
          },
        ],
      },
    });
    const { layout } = await buildAndSaveLayoutFromPaddleJsonl({
      paperId: 'papers/test-aspect',
      paperAbsDir: root,
      model: 'PaddleOCR-VL-1.5',
      jsonlText: mockNoDimJsonl,
      pageDimensions: [{ width: 612, height: 792 }],
    });
    const blk = layout.regions[0];
    // Symmetric width est ~ 1000, aspect = 792/612 => ~1.294 => normalized x should be close to 0.10 (not skewed by 1.06)
    assert.ok(blk.bbox.x >= 0.09 && blk.bbox.x <= 0.11, `expected x near 0.10, got ${blk.bbox.x}`);
    assert.ok(blk.bbox.w >= 0.75 && blk.bbox.w <= 0.85, `expected w near 0.80, got ${blk.bbox.w}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
