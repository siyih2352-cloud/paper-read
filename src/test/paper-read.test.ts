import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { VaultEngine } from '../server/vault.js';
import { APP_MIME_TYPE, APP_URI } from '../server/index.js';
import {
  detectIdFromFilename,
  extractPdfFromBuffer,
  extractPdfPageDimensions,
} from '../server/pdf-extract.js';
import {
  TranslationCache,
  buildOverlaySettingsFingerprint,
  buildTranslationCacheKey,
  doesOverlayFingerprintMatch,
} from '../server/translation-cache.js';
import {
  maskOverlayProtectedTokens,
  normalizeOpenAiChatEndpoint,
  restoreOverlayProtectedTokens,
  translateOverlayText,
} from '../server/translator.js';
import {
  clearUnifiedCache,
  getUnifiedCacheOverview,
  pruneThumbnailCache,
} from '../server/cache-manager.js';
import { EasyScholarClient, parseEasyScholarResponse } from '../server/easyscholar.js';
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
  isSafeImageUrl,
  isSafeLinkUrl,
  sanitizeRenderedHtml,
} from '../shared/html-sanitize.js';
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
  PaperChatStore,
  askPaperChat,
  saveChatAsQaNote,
} from '../server/paper-chat.js';
import {
  hashOverlaySourceText,
  splitTranslationAcrossBoxes,
} from '../shared/overlay-hash.js';
import {
  buildLogicalOverlayUnits,
  computeUniformBodyLineHeight,
  estimateInitialOverlayTypography,
  extractPageOverlaySlices,
  stripInlineNumericCitations,
  type RawPageTextSpan,
} from '../shared/overlay-layout.js';
import {
  installAcademicFont,
  isValidFontBinary,
  listInstallableFonts,
} from '../server/font-manager.js';
import {
  adaptRgbForPaperTheme,
  applyDarkPaperFilterRgb,
  DARK_PAPER_DEFAULT_BG,
  pickDominantPaperSample,
} from '../shared/paper-theme-color.js';
import { formatFigureDisplayLabel } from '../shared/figure-label.js';
import { PAPERREAD_VERSION } from '../shared/version.js';

async function uploadPdfChunkedInTest(
  client: Client,
  params: { filename: string; pdfBuf: Buffer; topic?: string }
): Promise<{ paper: { paperId: string } }> {
  const start = await client.callTool({
    name: 'app_upload_pdf_start',
    arguments: {
      filename: params.filename,
      total_bytes: params.pdfBuf.byteLength,
      total_chunks: 1,
    },
  });
  const uploadId = (start.structuredContent as { upload_id: string }).upload_id;
  await client.callTool({
    name: 'app_upload_pdf_chunk',
    arguments: {
      upload_id: uploadId,
      chunk_index: 0,
      data_base64: params.pdfBuf.toString('base64'),
    },
  });
  const fin = await client.callTool({
    name: 'app_upload_pdf_finish',
    arguments: {
      upload_id: uploadId,
      ...(params.topic ? { topic: params.topic } : {}),
    },
  });
  return fin.structuredContent as { paper: { paperId: string } };
}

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
      name: 'app_get_bootstrap',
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

    // Verify unified translation cache overview & clear MCP tools
    const cacheStatsRes = await client.callTool({
      name: 'app_get_cache_overview',
      arguments: {},
    });
    const cacheStats = (
      cacheStatsRes.structuredContent as {
        overview: { translation: { count: number; maxEntries: number } };
      }
    ).overview.translation;
    assert.equal(cacheStats.count, 0);
    assert.equal(cacheStats.maxEntries, 5000);

    const clearRes = await client.callTool({
      name: 'app_clear_cache',
      arguments: { scope: 'translation' },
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

    // Create an incomplete bundle missing zod -> must be rejected BEFORE touching installedDir
    const brokenBundle = path.join(root, 'bundle-broken');
    fs.mkdirSync(path.join(brokenBundle, 'dist', 'server'), { recursive: true });
    fs.mkdirSync(path.join(brokenBundle, 'dist', 'ui'), { recursive: true });
    fs.mkdirSync(path.join(brokenBundle, 'node_modules', 'dummy'), { recursive: true });
    fs.writeFileSync(
      path.join(brokenBundle, 'plugin.json'),
      JSON.stringify({ name: 'paper-read', version: '1.9.0' })
    );
    fs.writeFileSync(path.join(brokenBundle, 'mcp_config.json'), '{"v":"1.9.0"}');
    fs.writeFileSync(path.join(brokenBundle, 'dist', 'server', 'index.js'), '// v1.9.0');
    fs.writeFileSync(path.join(brokenBundle, 'dist', 'ui', 'index.html'), '<html>v1.9.0</html>');
    const brokenTarPath = path.join(root, 'broken-bundle.tar.gz');
    execFileSync('tar', ['-czf', brokenTarPath, '-C', brokenBundle, '.']);
    const brokenTarBuf = fs.readFileSync(brokenTarPath);

    // Create a valid v1.9.0 update bundle tarball (with critical runtime deps)
    const srcBundle = path.join(root, 'bundle-src');
    fs.mkdirSync(path.join(srcBundle, 'dist', 'server'), { recursive: true });
    fs.mkdirSync(path.join(srcBundle, 'dist', 'ui'), { recursive: true });
    fs.mkdirSync(path.join(srcBundle, 'node_modules', 'zod'), { recursive: true });
    fs.mkdirSync(path.join(srcBundle, 'node_modules', '@modelcontextprotocol', 'sdk'), {
      recursive: true,
    });
    fs.mkdirSync(path.join(srcBundle, 'node_modules', 'pdfjs-dist'), { recursive: true });
    fs.writeFileSync(
      path.join(srcBundle, 'plugin.json'),
      JSON.stringify({ name: 'paper-read', version: '1.9.0' })
    );
    fs.writeFileSync(path.join(srcBundle, 'mcp_config.json'), '{"v":"1.9.0"}');
    fs.writeFileSync(path.join(srcBundle, 'dist', 'server', 'index.js'), '// v1.9.0');
    fs.writeFileSync(path.join(srcBundle, 'dist', 'ui', 'index.html'), '<html>v1.9.0</html>');
    fs.writeFileSync(
      path.join(srcBundle, 'node_modules', 'zod', 'package.json'),
      JSON.stringify({ name: 'zod', version: '3.25.76' })
    );
    fs.writeFileSync(
      path.join(srcBundle, 'node_modules', '@modelcontextprotocol', 'sdk', 'package.json'),
      JSON.stringify({ name: '@modelcontextprotocol/sdk', version: '1.27.1' })
    );
    fs.writeFileSync(
      path.join(srcBundle, 'node_modules', 'pdfjs-dist', 'package.json'),
      JSON.stringify({ name: 'pdfjs-dist', version: '5.2.133' })
    );

    const tarPath = path.join(root, 'paper-read-bundle.tar.gz');
    execFileSync('tar', ['-czf', tarPath, '-C', srcBundle, '.']);
    const tarBuf = fs.readFileSync(tarPath);
    const validSha = crypto.createHash('sha256').update(tarBuf).digest('hex');

    const cfgStore = new ConfigStore(dataDir);
    const updater = new PluginUpdater(cfgStore, { pluginRoot: installedDir });
    assert.equal(updater.getStatus().canSelfUpdate, true);
    assert.equal(updater.getStatus().currentVersion, '1.8.0');

    // 1. Missing/empty or tampered SHA-256 must fail-closed BEFORE modifying installed files
    assert.throws(
      () => updater.installFromTarballBuffer(tarBuf, ''),
      /SHA-256/
    );
    assert.throws(
      () => updater.installFromTarballBuffer(tarBuf, '0'.repeat(64)),
      /SHA-256/
    );
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(installedDir, 'plugin.json'), 'utf8')).version,
      '1.8.0'
    );

    // 1b. Bundle missing zod (even with valid SHA-256) must abort BEFORE modifying installed files or lock
    const brokenSha = crypto.createHash('sha256').update(brokenTarBuf).digest('hex');
    assert.throws(
      () => updater.installFromTarballBuffer(brokenTarBuf, brokenSha),
      /zod\/package\.json/
    );
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(installedDir, 'plugin.json'), 'utf8')).version,
      '1.8.0'
    );

    // 1c. Active live-PID lockfile blocks concurrent update; stale dead-PID lockfile auto-recovers
    const lockPath = path.join(installedDir, '.paperread-update.lock');
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
    assert.throws(() => updater.installFromTarballBuffer(tarBuf, validSha), /正在执行更新/);
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: 99999999, startedAt: Date.now() - 20 * 60 * 1000 })
    );

    // 2. Valid SHA-256 installs atomically (same-FS renameSync, manifest last) & preserves original symlink target
    const nextVer = updater.installFromTarballBuffer(tarBuf, validSha);
    assert.equal(nextVer, '1.9.0');
    assert.equal(fs.existsSync(lockPath), false);
    assert.equal(
      fs.readdirSync(installedDir).some((n) => n.startsWith('.paperread-update-')),
      false
    );
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(installedDir, 'plugin.json'), 'utf8')).version,
      '1.9.0'
    );
    assert.equal(
      fs.existsSync(path.join(installedDir, 'node_modules', 'zod', 'package.json')),
      true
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
const promptArg = promptIdx >= 0 ? (args[promptIdx + 1] || '') : '';
const stdin = fs.readFileSync(0, 'utf8');
if (!args.includes('--disable-slash-commands')) {
  console.error('Missing --disable-slash-commands flag');
  process.exit(2);
}
if (promptArg.includes('PaperRead AI Engine OK')) {
  console.log('PaperRead AI Engine OK');
  process.exit(0);
}
if (promptArg.includes('STRICT JSON') || promptArg.includes('strict JSON')) {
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
  const hasPage1 = promptArg.includes('#p1');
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
    const initRes = await client.callTool({ name: 'app_get_bootstrap', arguments: {} });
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
    const upRes = await uploadPdfChunkedInTest(client, {
      filename: 'thumb-test.pdf',
      pdfBuf,
      topic: 'group-meeting',
    });
    const paperId = upRes.paper.paperId;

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

test('v1.17.0: lean open_paper trajectory, read_paper_pages cap/dedup & persistent PaperChat', async () => {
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
  const client = new Client({ name: 'v117-test', version: '1.0.0' });

  try {
    await client.connect(transport);

    // 1. Upload a 2-page PDF with multi-line text (~950 chars per page)
    const makeLines = (tag: string) =>
      Array.from(
        { length: 14 },
        (_, i) =>
          `BT /F1 11 Tf 40 ${740 - i * 20} Td (${tag} line ${i + 1}: experimental airway mucus proteomics quantification value ${i * 17}) Tj ET`
      ).join('\n');
    const pdfBuf = createSampleTwoPagePdf(
      '',
      `Page Two Results ${'quantification-metric-'.repeat(45)}`,
      { customStream1: makeLines('PageOne') }
    );
    const upRes = await uploadPdfChunkedInTest(client, {
      filename: 'chat-test.pdf',
      pdfBuf,
      topic: 'ai-chat',
    });
    const paperId = upRes.paper.paperId;

    // 2. Verify open_paper_library & open_paper_reader return ultra-lean structuredContent (no full papers/skills dump)
    const libRes = await client.callTool({
      name: 'open_paper_library',
      arguments: {},
    });
    const libSc = libRes.structuredContent as Record<string, unknown>;
    assert.equal(libSc.mode, 'library');
    assert.equal('papers' in libSc, false);
    assert.equal('skills' in libSc, false);

    const readerRes = await client.callTool({
      name: 'open_paper_reader',
      arguments: { paper_id: paperId, page: 2, tab: 'chat' },
    });
    const readerSc = readerRes.structuredContent as {
      mode: string;
      activeCommand?: { paperId?: string; page?: number; tab?: string };
      papers?: unknown;
    };
    assert.equal(readerSc.mode, 'reader');
    assert.equal(readerSc.papers, undefined);
    assert.equal(readerSc.activeCommand?.tab, 'chat');

    // 3. Verify read_paper_pages deduplicates structuredContent & enforces max_chars cap with continuation hint
    const pagesRes = await client.callTool({
      name: 'read_paper_pages',
      arguments: { paper_id: paperId, pages: '1-2', max_chars: 1100 },
    });
    const pagesSc = pagesRes.structuredContent as {
      returned_pages: number[];
      truncated: boolean;
      remaining_pages: number[];
      pages?: unknown;
    };
    const pagesText = (pagesRes.content as Array<{ text: string }>)[0].text;
    assert.equal(pagesSc.pages, undefined); // no duplicate full-text copy
    assert.equal(pagesSc.truncated, true);
    assert.deepEqual(pagesSc.returned_pages, [1]);
    assert.deepEqual(pagesSc.remaining_pages, [2]);
    assert.ok(pagesText.includes('pages="2"'));

    // 4. Per-paper persistent PaperChatStore + askPaperChat (mock CLI) + saveChatAsQaNote
    await client.close();
    const engine = new VaultEngine(dataDir, vaultPath);
    await engine.rescan();
    const cfgStore = new ConfigStore(dataDir);
    const mockCli = path.join(root, 'mock-chat-cli');
    fs.writeFileSync(
      mockCli,
      [
        '#!/usr/bin/env node',
        'const fs = require("node:fs");',
        'fs.readFileSync(0, "utf8");',
        'process.stdout.write("核心结论见第 2 页实验数据 [p.2](paperread://jump?page=2)。");',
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
    const chatStore = new PaperChatStore(vaultPath);
    const askRes = await askPaperChat({
      vault: engine,
      settings: cfgStore.get(),
      chatStore,
      paperId,
      question: '这段实验结论是什么？',
      currentPage: 2,
      quote: { page: 2, text: 'Page Two Results beta' },
    });
    assert.equal(askRes.thread.messages.length, 2);
    assert.ok(askRes.replyMessage.content.includes('[p.2](paperread://jump?page=2)'));
    // Reload from disk verifies persistence
    assert.equal(chatStore.getThread(paperId).messages.length, 2);

    const qaNote = await saveChatAsQaNote({
      vault: engine,
      chatStore,
      paperId,
    });
    assert.ok(qaNote.targetId.startsWith('notes/qa/'));
    assert.ok(
      qaNote.content.includes(
        `paperread://jump?paper=${encodeURIComponent(paperId)}&page=2`
      )
    );

    chatStore.clearThread(paperId);
    assert.equal(chatStore.getThread(paperId).messages.length, 0);
    engine.close();
  } finally {
    try {
      await client.close();
    } catch {
      // already closed
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Full-text PDF overlay layout engine (OCR-only): frontmatter/backmatter filtering, column-gutter fusion, stitching & proportional CJK split', () => {
  let idSeq = 1;
  const mkSpan = (
    text: string,
    x: number,
    y: number,
    w: number,
    h = 0.013,
    isRotated = false,
    fontName?: string
  ): RawPageTextSpan => ({
    id: idSeq++,
    text,
    x,
    y,
    w,
    h,
    isRotated,
    fontName,
  });

  // 0. Without PaddleOCR regions, extractPageOverlaySlices returns empty slices (no non-OCR fallback)
  const unparsedRes = extractPageOverlaySlices({
    pageNum: 1,
    spans: [mkSpan('Some unparsed body paragraph text.', 0.08, 0.2, 0.8, 0.013)],
  });
  assert.equal(unparsedRes.layoutSource, 'paddle');
  assert.equal(unparsedRes.slices.length, 0);

  // 1. Page 1 (PaddleOCR regions + PDF.js spans): skips doc_title, authors, affiliation, email, keywords & figure; keeps Abstract (H1 bold), Introduction & 2-col body
  const p1Spans: RawPageTextSpan[] = [
    mkSpan('Circulation Research | Vol 138 | December 2026', 0.08, 0.024, 0.42, 0.011),
    mkSpan('Downloaded from ahajournals.org at SCMC on Dec 29, 2026', 0.965, 0.35, 0.014, 0.32, true),
    mkSpan(
      'Chemerin-CMKLR1 Signaling Drives Coronary Artery Aneurysm Remodeling in Kawasaki Disease',
      0.08,
      0.085,
      0.84,
      0.022,
      false,
      'Times-Bold'
    ),
    mkSpan('Xiaomin He 1,2*, Wenhao Zhao 1, Mei Lin 2,3, David Chen 3', 0.12, 0.132, 0.72, 0.012),
    mkSpan("1 Department of Cardiology, Shanghai Children's Medical Center, Shanghai Jiao Tong University School of Medicine, China", 0.12, 0.148, 0.76, 0.011),
    mkSpan('Correspondence: hexiaomin@scmc.edu.cn', 0.12, 0.164, 0.45, 0.011),
    mkSpan('Abstract', 0.08, 0.19, 0.12, 0.016, false, 'Helvetica-Bold'),
    mkSpan(
      'Background: Coronary artery aneurysms remain the most severe cardiovascular complication in pediatric patients with acute Kawasaki disease.',
      0.08,
      0.218,
      0.84,
      0.013
    ),
    mkSpan('Keywords: Kawasaki disease; Coronary artery aneurysm; Chemerin; CMKLR1', 0.08, 0.268, 0.72, 0.011),
    mkSpan('1. Introduction', 0.08, 0.31, 0.22, 0.016, false, 'Helvetica-Bold'),
    mkSpan('Kawasaki disease is an acute systemic vasculitis affecting young children.', 0.08, 0.345, 0.38, 0.013),
    mkSpan('and clinical progression of giant coronary aneurysms was strongly associated with', 0.08, 0.443, 0.38, 0.013),
    mkSpan('elevated plasma chemerin levels and CMKLR1 upregulation in acute lesions [12].', 0.54, 0.345, 0.38, 0.013),
    mkSpan('accelerated kynurenine accumulation in coronary endothelial cells during', 0.54, 0.424, 0.38, 0.013),
    mkSpan('142', 0.49, 0.968, 0.025, 0.011),
  ];

  const p1Res = extractPageOverlaySlices({
    pageNum: 1,
    spans: p1Spans,
    paddleRegions: [
      {
        id: 'p1-reg-title',
        page: 1,
        order: 0,
        kind: 'heading',
        rawLabel: 'doc_title',
        bbox: { x: 0.07, y: 0.08, w: 0.86, h: 0.035 },
        content: '# Chemerin-CMKLR1 Signaling Drives Coronary Artery Aneurysm Remodeling in Kawasaki Disease',
      },
      {
        id: 'p1-reg-authors',
        page: 1,
        order: 1,
        kind: 'paragraph',
        rawLabel: 'text',
        bbox: { x: 0.10, y: 0.128, w: 0.78, h: 0.02 },
        content: 'Xiaomin He 1,2*, Wenhao Zhao 1, Mei Lin 2,3, David Chen 3',
      },
      {
        id: 'p1-reg-affil',
        page: 1,
        order: 2,
        kind: 'paragraph',
        rawLabel: 'text',
        bbox: { x: 0.10, y: 0.145, w: 0.80, h: 0.028 },
        content: "1 Department of Cardiology, Shanghai Children's Medical Center, Shanghai Jiao Tong University School of Medicine, China",
      },
      {
        id: 'p1-reg-abs-h',
        page: 1,
        order: 3,
        kind: 'heading',
        rawLabel: 'abstract_title',
        bbox: { x: 0.07, y: 0.185, w: 0.16, h: 0.025 },
        content: '## Abstract',
      },
      {
        id: 'p1-reg-abs-body',
        page: 1,
        order: 4,
        kind: 'paragraph',
        rawLabel: 'abstract',
        bbox: { x: 0.07, y: 0.212, w: 0.86, h: 0.04 },
        content: 'Background: Coronary artery aneurysms remain the most severe cardiovascular complication in pediatric patients with acute Kawasaki disease.',
      },
      {
        id: 'p1-reg-kw',
        page: 1,
        order: 5,
        kind: 'paragraph',
        rawLabel: 'text',
        bbox: { x: 0.07, y: 0.262, w: 0.78, h: 0.02 },
        content: 'Keywords: Kawasaki disease; Coronary artery aneurysm; Chemerin; CMKLR1',
      },
      {
        id: 'p1-reg-fig',
        page: 1,
        order: 6,
        kind: 'figure',
        rawLabel: 'image',
        bbox: { x: 0.08, y: 0.5, w: 0.38, h: 0.25 },
        content: '',
      },
      {
        id: 'p1-reg-col1',
        page: 1,
        order: 7,
        kind: 'paragraph',
        rawLabel: 'text',
        // Deliberately slightly wide bbox (x+w = 0.55) to verify column gutter guard blocks right-column spans!
        bbox: { x: 0.07, y: 0.335, w: 0.48, h: 0.13 },
        content: 'Kawasaki disease is an acute systemic vasculitis affecting young children.',
        continuedTo: 'p1-reg-col2',
      },
      {
        id: 'p1-reg-col2',
        page: 1,
        order: 8,
        kind: 'paragraph',
        rawLabel: 'text',
        bbox: { x: 0.53, y: 0.335, w: 0.40, h: 0.05 },
        content: 'elevated plasma chemerin levels and CMKLR1 upregulation in acute lesions [12].',
        continuedFrom: 'p1-reg-col1',
      },
      {
        id: 'p1-reg-col2-tail',
        page: 1,
        order: 9,
        kind: 'paragraph',
        rawLabel: 'text',
        bbox: { x: 0.53, y: 0.415, w: 0.40, h: 0.04 },
        content: 'accelerated kynurenine accumulation in coronary endothelial cells during',
      },
    ],
  });
  assert.equal(p1Res.layoutSource, 'paddle');
  const p1Texts = p1Res.slices.map((s) => s.sourceText);
  assert.equal(p1Texts.some((t) => t.includes('Chemerin-CMKLR1 Signaling')), false);
  assert.equal(p1Texts.some((t) => t.includes('Wenhao Zhao')), false);
  assert.equal(p1Texts.some((t) => t.includes('Shanghai Children')), false);
  assert.equal(p1Texts.some((t) => t.includes('Keywords:')), false);

  const abstractHeading = p1Res.slices.find(
    (s) => s.kind === 'heading' && s.sourceText === 'Abstract'
  );
  assert.ok(abstractHeading, 'Expected Abstract heading to be retained');
  assert.equal(abstractHeading.headingLevel, 1);
  assert.equal(abstractHeading.isBold, true);

  const fusedCol1 = p1Res.slices.find((s) => s.regionId === 'p1-reg-col1')!;
  const fusedCol2 = p1Res.slices.find((s) => s.regionId === 'p1-reg-col2')!;
  assert.ok(fusedCol1 && fusedCol2);
  assert.equal(fusedCol1.sourceText.includes('elevated plasma chemerin'), false);
  assert.equal(fusedCol1.continuedToId, fusedCol2.id);

  // 2. Page 2: cross-page continuation + skips figure/table/formula regions + keeps captions & Results
  const p2Res = extractPageOverlaySlices({
    pageNum: 2,
    spans: [
      mkSpan('sustained hemodynamic pressure overload in juvenile murine models [15].', 0.08, 0.08, 0.38, 0.013),
      mkSpan('Figure 1. Kaplan-Meier survival curves in WT versus Cmklr1-knockout mice.', 0.08, 0.405, 0.38, 0.012),
      mkSpan('2. Results', 0.08, 0.54, 0.16, 0.016, false, 'Helvetica-Bold'),
      mkSpan('Among 240 enrolled children, 42 developed medium-to-giant aneurysms.', 0.08, 0.575, 0.38, 0.013),
    ],
    paddleRegions: [
      {
        id: 'p2-reg-cont',
        page: 2,
        order: 0,
        kind: 'paragraph',
        rawLabel: 'text',
        bbox: { x: 0.07, y: 0.075, w: 0.40, h: 0.03 },
        content: 'sustained hemodynamic pressure overload in juvenile murine models [15].',
      },
      {
        id: 'p2-reg-fig1',
        page: 2,
        order: 1,
        kind: 'figure',
        rawLabel: 'image',
        bbox: { x: 0.08, y: 0.15, w: 0.38, h: 0.23 },
        content: '',
      },
      {
        id: 'p2-reg-fig1-cap',
        page: 2,
        order: 2,
        kind: 'caption',
        rawLabel: 'figure_title',
        bbox: { x: 0.07, y: 0.40, w: 0.40, h: 0.03 },
        content: 'Figure 1. Kaplan-Meier survival curves in WT versus Cmklr1-knockout mice.',
      },
      {
        id: 'p2-reg-eq1',
        page: 2,
        order: 3,
        kind: 'formula',
        rawLabel: 'display_formula',
        bbox: { x: 0.12, y: 0.48, w: 0.30, h: 0.03 },
        content: 'Z = (D_obs - D_pred) / SD_BSA',
      },
      {
        id: 'p2-reg-res-h',
        page: 2,
        order: 4,
        kind: 'heading',
        rawLabel: 'section_title',
        bbox: { x: 0.07, y: 0.535, w: 0.20, h: 0.025 },
        content: '## 2. Results',
      },
      {
        id: 'p2-reg-res-p',
        page: 2,
        order: 5,
        kind: 'paragraph',
        rawLabel: 'text',
        bbox: { x: 0.07, y: 0.57, w: 0.40, h: 0.04 },
        content: 'Among 240 enrolled children, 42 developed medium-to-giant aneurysms.',
      },
    ],
  });
  assert.equal(p2Res.slices.some((s) => s.kind === 'caption' && s.sourceText.startsWith('Figure 1.')), true);
  assert.equal(p2Res.slices.some((s) => s.sourceText.includes('D_obs')), false);

  const logicalUnits = buildLogicalOverlayUnits([p1Res, p2Res]);
  const crossPageUnit = logicalUnits.find(
    (u) =>
      u.text.includes('kynurenine accumulation in coronary endothelial cells during') &&
      u.text.includes('sustained hemodynamic pressure overload')
  );
  assert.ok(crossPageUnit, 'Expected Page 1 -> Page 2 split paragraph to stitch');
  assert.equal(crossPageUnit.slices.length, 2);

  // 3. Page 3: Backmatter State Machine (Acknowledgments, Conflicts, References ALL skipped) + Appendix resumption
  const p3Res = extractPageOverlaySlices({
    pageNum: 3,
    spans: [],
    paddleRegions: [
      {
        id: 'p3-conc',
        page: 3,
        order: 0,
        kind: 'paragraph',
        rawLabel: 'text',
        bbox: { x: 0.08, y: 0.08, w: 0.84, h: 0.03 },
        content: 'In conclusion, targeting CMKLR1 offers a promising therapeutic strategy.',
      },
      {
        id: 'p3-ack-h',
        page: 3,
        order: 1,
        kind: 'heading',
        rawLabel: 'section_title',
        bbox: { x: 0.08, y: 0.12, w: 0.24, h: 0.02 },
        content: 'Acknowledgments',
      },
      {
        id: 'p3-ack-p',
        page: 3,
        order: 2,
        kind: 'paragraph',
        rawLabel: 'text',
        bbox: { x: 0.08, y: 0.14, w: 0.84, h: 0.025 },
        content: 'This work was supported by the National Natural Science Foundation of China (Grant 82470123).',
      },
      {
        id: 'p3-ref-h',
        page: 3,
        order: 3,
        kind: 'heading',
        rawLabel: 'section_title',
        bbox: { x: 0.08, y: 0.18, w: 0.18, h: 0.02 },
        content: 'References',
      },
      {
        id: 'p3-ref-1',
        page: 3,
        order: 4,
        kind: 'paragraph',
        rawLabel: 'text',
        bbox: { x: 0.08, y: 0.21, w: 0.84, h: 0.025 },
        content: '[1] He X, Zhao W, et al. Chemerin in pediatric vasculitis. Circulation. 2025;151:210-224.',
      },
      {
        id: 'p3-app-h',
        page: 3,
        order: 5,
        kind: 'heading',
        rawLabel: 'section_title',
        bbox: { x: 0.08, y: 0.30, w: 0.56, h: 0.025 },
        content: 'Appendix A. Supplementary Experimental Procedures',
      },
      {
        id: 'p3-app-p',
        page: 3,
        order: 6,
        kind: 'paragraph',
        rawLabel: 'text',
        bbox: { x: 0.08, y: 0.34, w: 0.84, h: 0.03 },
        content: 'Coronary tissues were fixed in 4% paraformaldehyde and stained with Elastica van Gieson.',
      },
    ],
  });
  const p3Texts = p3Res.slices.map((s) => s.sourceText);
  assert.equal(p3Texts.some((t) => t.includes('In conclusion, targeting CMKLR1')), true);
  assert.equal(p3Texts.some((t) => t === 'Acknowledgments'), false);
  assert.equal(p3Texts.some((t) => t.includes('National Natural Science Foundation')), false);
  assert.equal(p3Texts.some((t) => t === 'References'), false);
  assert.equal(p3Texts.some((t) => t.includes('Chemerin in pediatric vasculitis')), false);
  assert.equal(p3Texts.some((t) => t.includes('Appendix A.')), true);
  assert.equal(p3Texts.some((t) => t.includes('Elastica van Gieson')), true);
  assert.equal(p3Res.nextInReferencesSection, false);

  // 4. Proportional CJK splitter: respects punctuation & never cuts inside ASCII tokens (CMKLR1, 95% CI, P < 0.001)
  const fullZh =
    '急性期川崎病患儿血浆 chemerin 与受体 CMKLR1 表达显著升高，且与巨大冠状动脉瘤形成独立相关（OR = 2.84, 95% CI 1.45-5.58, P < 0.001）[12]。';
  const splitParts = splitTranslationAcrossBoxes(fullZh, [0.42, 0.58]);
  assert.equal(splitParts.length, 2);
  assert.ok(splitParts[0].length > 8 && splitParts[1].length > 8);
  const rejoined = splitParts.join('');
  assert.ok(rejoined.includes('CMKLR1'));
  assert.ok(rejoined.includes('95% CI'));
  assert.ok(rejoined.includes('0.001'));
  assert.equal(splitParts[0].endsWith('，'), true);

  // 5. Auto-fit typography bounds check (82% floor & H1 prominence)
  const fitShort = estimateInitialOverlayTypography({
    bbox: { x: 0.08, y: 0.2, w: 0.38, h: 0.14 },
    avgLineHeight: 0.016,
    kind: 'paragraph',
    translationLength: 45,
    pageWidthPx: 680,
    pageHeightPx: 960,
  });
  const fitDense = estimateInitialOverlayTypography({
    bbox: { x: 0.08, y: 0.2, w: 0.38, h: 0.045 },
    avgLineHeight: 0.016,
    kind: 'paragraph',
    translationLength: 190,
    pageWidthPx: 680,
    pageHeightPx: 960,
  });
  assert.equal(fitShort.lineHeight, 1.25);
  assert.ok(fitDense.fontSizePx >= fitDense.minFontSizePx);
  assert.equal(fitDense.fontSizePx, fitShort.fontSizePx);

  // 6. Column-gutter detection on 1-column vs 3-column spans
  const fragmented1Col: RawPageTextSpan[] = [];
  for (let row = 0; row < 10; row++) {
    const y = 0.12 + row * 0.025;
    for (let colWord = 0; colWord < 8; colWord++) {
      fragmented1Col.push(
        mkSpan(`word${colWord}`, 0.10 + colWord * 0.098, y, 0.091, 0.013)
      );
    }
  }
  assert.equal(
    extractPageOverlaySlices({ pageNum: 1, spans: fragmented1Col }).columns.length,
    1
  );

  const fragmented3Col: RawPageTextSpan[] = [];
  for (let row = 0; row < 8; row++) {
    const y = 0.12 + row * 0.03;
    fragmented3Col.push(mkSpan('Left column prose line', 0.05, y, 0.26, 0.012));
    fragmented3Col.push(mkSpan('Middle column prose line', 0.37, y, 0.26, 0.012));
    fragmented3Col.push(mkSpan('Right column prose line', 0.69, y, 0.26, 0.012));
  }
  assert.equal(
    extractPageOverlaySlices({ pageNum: 1, spans: fragmented3Col }).columns.length,
    3
  );
});

test('Full-text PDF overlay MCP E2E: batch translation, local->paddle zero-API-call upgrade & Chinese search_vault', async () => {
  const { root, vaultPath, dataDir } = makeTempWorkspace();

  // Start local deterministic mock OpenAI-compatible translation endpoint
  let overlayLlmCallCount = 0;
  const seenPrompts: string[] = [];
  const mockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const parsed = JSON.parse(body) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const userPrompt =
        parsed.messages?.find((m) => m.role === 'user')?.content || '';
      seenPrompts.push(userPrompt);
      if (userPrompt.includes('in-place PDF layout overlay')) {
        overlayLlmCallCount++;
      }

      let zh = '默认学术中文译文。';
      if (userPrompt.includes('Chemerin-CMKLR1')) {
        zh = 'chemerin-CMKLR1 信号轴驱动川崎病冠状动脉瘤血管重塑';
      } else if (userPrompt.includes('kynurenine pathway')) {
        zh =
          '研究显示压力负荷下犬尿氨酸代谢通路激活，显著增加儿童冠状动脉瘤风险（OR = 2.61, 95% CI 1.32-5.14, P < 0.001）[8]。';
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: zh } }],
        })
      );
    });
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const addr = mockServer.address() as { port: number };
  const mockBaseUrl = `http://127.0.0.1:${addr.port}/v1`;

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
  const client = new Client({ name: 'overlay-e2e-test', version: '1.0.0' });

  try {
    await client.connect(transport);

    await client.callTool({
      name: 'app_update_settings',
      arguments: {
        translation: {
          provider: 'openai',
          targetLang: 'zh-CN',
          openai: {
            baseUrl: mockBaseUrl,
            apiKey: 'mock-overlay-key',
            model: 'mock-biomed-translator',
          },
        },
      },
    });

    const pdfBuf = createSampleTwoPagePdf(
      'Chemerin-CMKLR1 axis in Kawasaki disease',
      'Kynurenine pathway under pressure overload'
    );
    const upRes = await uploadPdfChunkedInTest(client, {
      filename: 'kd-overlay.pdf',
      pdfBuf,
      topic: 'cardiology',
    });
    const paperId = upRes.paper.paperId;

    const titleText =
      'Chemerin-CMKLR1 Signaling Drives Coronary Artery Aneurysm Remodeling';
    const stitchedCol1 =
      'Prospective clinical profiling demonstrated that activation of the kynurenine pathway';
    const stitchedCol2 =
      'significantly increased coronary aneurysm risk under pressure overload (P < 0.001) [8].';
    const stitchedFull = `${stitchedCol1} ${stitchedCol2}`;

    // 1. Batch translate in 'local' layout mode (1 heading + 1 cross-column 2-slice paragraph)
    const batchRes = await client.callTool({
      name: 'app_translate_overlay_batch',
      arguments: {
        paper_id: paperId,
        layout_source: 'local',
        total_pages: 2,
        items: [
          {
            logical_id: 'p1-ov-1',
            text: titleText,
            kind: 'heading',
            slices: [
              {
                id: 'p1-ov-1',
                page: 1,
                order: 0,
                bbox: { x: 0.08, y: 0.08, w: 0.84, h: 0.05 },
                source_text: titleText,
              },
            ],
          },
          {
            logical_id: 'chain-p2-ov-1',
            text: stitchedFull,
            kind: 'paragraph',
            slices: [
              {
                id: 'p2-ov-1',
                page: 2,
                order: 0,
                bbox: { x: 0.08, y: 0.72, w: 0.38, h: 0.12 },
                source_text: stitchedCol1,
              },
              {
                id: 'p2-ov-2',
                page: 2,
                order: 1,
                bbox: { x: 0.54, y: 0.08, w: 0.38, h: 0.14 },
                source_text: stitchedCol2,
              },
            ],
          },
        ],
      },
    });

    assert.equal(overlayLlmCallCount, 2);
    // Verify medical overlay prompt rules were passed to LLM
    assert.ok(seenPrompts.some((p) => p.includes('CMKLR1') && p.includes('95% CI')));

    const batchSc = batchRes.structuredContent as {
      blocks: Array<{
        id: string;
        page: number;
        translation: string;
        fullLogicalTranslation?: string;
      }>;
      translatedPages: number[];
      hasOverlay: boolean;
    };
    assert.equal(batchSc.hasOverlay, true);
    assert.deepEqual(batchSc.translatedPages, [1, 2]);
    assert.equal(batchSc.blocks.length, 3);
    assert.ok(batchSc.blocks[0].translation.includes('冠状动脉瘤'));
    // Both cross-column slices carry proportional split text AND full logical translation for bottom dock
    assert.ok(batchSc.blocks[1].translation.length > 5);
    assert.ok(batchSc.blocks[2].translation.length > 5);
    assert.ok(batchSc.blocks[1].fullLogicalTranslation?.includes('犬尿氨酸'));

    // 2. Verify persisted source/overlay.zh-CN.json on disk & 0-call reload via app_get_paper_overlay
    const overlayFile = path.join(vaultPath, paperId, 'source', 'overlay.zh-CN.json');
    assert.equal(fs.existsSync(overlayFile), true);
    const getRes = await client.callTool({
      name: 'app_get_paper_overlay',
      arguments: { paper_id: paperId },
    });
    const loadedOverlay = (
      getRes.structuredContent as {
        overlay: {
          layoutSource: string;
          blocks: unknown[];
          translationMap: Record<string, { translation: string }>;
        };
      }
    ).overlay;
    assert.equal(loadedOverlay.layoutSource, 'local');
    assert.equal(loadedOverlay.blocks.length, 3);
    assert.ok(
      loadedOverlay.translationMap[hashOverlaySourceText(stitchedFull)]?.translation.includes(
        '犬尿氨酸'
      )
    );

    // 3. Upgrade layout_source from 'local' -> 'paddle' with refined OCR boxes: MUST reuse persisted translationMap with ZERO new LLM calls!
    const paddleUpgradeRes = await client.callTool({
      name: 'app_translate_overlay_batch',
      arguments: {
        paper_id: paperId,
        layout_source: 'paddle',
        total_pages: 2,
        items: [
          {
            logical_id: 'ocr-p1-1',
            text: titleText,
            kind: 'heading',
            slices: [
              {
                id: 'ocr-p1-1',
                page: 1,
                order: 0,
                bbox: { x: 0.075, y: 0.078, w: 0.85, h: 0.052 },
                source_text: titleText,
                region_id: 'p1-blk-1',
              },
            ],
          },
          {
            logical_id: 'ocr-p2-chain',
            text: stitchedFull,
            kind: 'paragraph',
            slices: [
              {
                id: 'ocr-p2-1',
                page: 2,
                order: 0,
                bbox: { x: 0.08, y: 0.71, w: 0.38, h: 0.13 },
                source_text: stitchedCol1,
                region_id: 'p2-blk-1',
              },
              {
                id: 'ocr-p2-2',
                page: 2,
                order: 1,
                bbox: { x: 0.54, y: 0.08, w: 0.38, h: 0.14 },
                source_text: stitchedCol2,
                region_id: 'p2-blk-2',
              },
            ],
          },
        ],
      },
    });
    assert.equal(
      overlayLlmCallCount,
      2,
      'Expected zero extra LLM requests during local->paddle upgrade'
    );
    const upgradedSc = paddleUpgradeRes.structuredContent as {
      layoutSource: string;
      blocks: Array<{ id: string; regionId?: string }>;
    };
    assert.equal(upgradedSc.layoutSource, 'paddle');
    assert.equal(upgradedSc.blocks[0].regionId, 'p1-blk-1');

    // 4. Verify Chinese full-text search (search_vault) hits English PDF pages via sourceType === 'overlay_zh'!
    const searchRes = await client.callTool({
      name: 'search_vault',
      arguments: {
        query: '犬尿氨酸代谢通路',
        scope: 'papers',
        paper_id: paperId,
      },
    });
    const searchHits = (
      searchRes.structuredContent as {
        hits: Array<{ sourceType: string; pageNum: number; cite: string; snippet: string }>;
      }
    ).hits;
    assert.ok(searchHits.length >= 1, 'Expected Chinese overlay search hit');
    assert.equal(searchHits[0].sourceType, 'overlay_zh');
    assert.equal(searchHits[0].pageNum, 2);
    assert.equal(searchHits[0].cite, `${paperId}#p2`);

    // 4b. Custom translation prompt updates LLM instructions & busts L2 cache cleanly
    await client.callTool({
      name: 'app_update_settings',
      arguments: {
        translation: {
          customPrompt: '请按儿科心血管临床指南风格翻译，保持精准简洁。[CUSTOM_PROMPT_TEST_TAG]',
        },
      },
    });
    const customPromptRes = await client.callTool({
      name: 'app_translate',
      arguments: {
        text: 'Serum chemerin levels predicted coronary artery dilation in children.',
        context:
          '前句：We enrolled 240 pediatric patients with acute Kawasaki disease.\n后句：This association remained significant after multivariable adjustment.',
      },
    });
    assert.ok(
      (customPromptRes.structuredContent as { translation: string }).translation.length > 0
    );
    assert.ok(
      seenPrompts.some(
        (p) =>
          p.includes('[CUSTOM_PROMPT_TEST_TAG]') &&
          p.includes('FOR DISAMBIGUATION ONLY') &&
          p.includes('We enrolled 240 pediatric patients')
      ),
      'Expected custom translation prompt AND prev/next sentence context to be forwarded to LLM'
    );

    // 5. Clear paper overlay -> removes file and FTS5 chunks cleanly
    const clearRes = await client.callTool({
      name: 'app_clear_paper_overlay',
      arguments: { paper_id: paperId },
    });
    assert.equal((clearRes.structuredContent as { cleared: boolean }).cleared, true);
    assert.equal(fs.existsSync(overlayFile), false);

    const searchAfterClear = await client.callTool({
      name: 'search_vault',
      arguments: {
        query: '犬尿氨酸代谢通路',
        scope: 'papers',
        paper_id: paperId,
      },
    });
    const hitsAfterClear = (
      searchAfterClear.structuredContent as { hits: unknown[] }
    ).hits;
    assert.equal(hitsAfterClear.length, 0);

    // 6. Verify pdfPaperTheme persistence, unified cache overview/clear & workbench chat MCP tools
    const paperThemeRes = await client.callTool({
      name: 'app_update_settings',
      arguments: { pdfPaperTheme: 'beige' },
    });
    assert.equal(
      (paperThemeRes.structuredContent as { settings: { pdfPaperTheme: string } }).settings
        .pdfPaperTheme,
      'beige'
    );

    const cacheOverviewRes = await client.callTool({
      name: 'app_get_cache_overview',
      arguments: {},
    });
    const cacheOverview = (
      cacheOverviewRes.structuredContent as {
        overview: {
          translation: { count: number };
          thumbnails: { count: number; maxFiles: number };
          totalBytes: number;
        };
      }
    ).overview;
    assert.ok(cacheOverview.thumbnails.maxFiles > 0);
    assert.ok(cacheOverview.totalBytes >= 0);

    const clearAllCacheRes = await client.callTool({
      name: 'app_clear_cache',
      arguments: { scope: 'all' },
    });
    assert.equal(
      (
        clearAllCacheRes.structuredContent as {
          overview: { translation: { count: number }; thumbnails: { count: number } };
        }
      ).overview.translation.count,
      0
    );

    const wbEmpty = await client.callTool({
      name: 'app_get_workbench_chat',
      arguments: {},
    });
    assert.ok(
      Array.isArray(
        (wbEmpty.structuredContent as { thread: { messages: unknown[] } }).thread.messages
      )
    );
  } finally {
    try {
      await client.close();
    } catch {
      // ignore
    }
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Unified Cache Manager & pdfPaperTheme persistence: LRU thumbnail eviction, orphan cleanup, and per-scope clear', () => {
  const { root, dataDir } = makeTempWorkspace();
  try {
    // 1. pdfPaperTheme default & persistence
    const cfg = new ConfigStore(dataDir);
    assert.equal(cfg.getPublic().pdfPaperTheme, 'auto');
    cfg.update({ pdfPaperTheme: 'green' });
    const reloaded = new ConfigStore(dataDir);
    assert.equal(reloaded.getPublic().pdfPaperTheme, 'green');
    reloaded.update({ pdfPaperTheme: 'dark' });
    assert.equal(reloaded.getPublic().pdfPaperTheme, 'dark');
    reloaded.update({ pdfPaperTheme: 'invalid-preset' as 'auto' });
    assert.equal(reloaded.getPublic().pdfPaperTheme, 'auto');

    // 2. Thumbnail orphan pruning + LRU eviction
    const thumbsDir = path.join(dataDir, 'thumbs');
    fs.mkdirSync(thumbsDir, { recursive: true });
    const mkFile = (name: string, bytes: number, ageSec: number) => {
      const p = path.join(thumbsDir, name);
      fs.writeFileSync(p, Buffer.alloc(bytes, 1));
      const t = new Date(Date.now() - ageSec * 1000);
      fs.utimesSync(p, t, t);
    };
    mkFile('orphan.jpg', 512, 100);
    mkFile('oldest.jpg', 1024, 90);
    mkFile('middle.jpg', 1024, 50);
    mkFile('newest.jpg', 1024, 10);

    const pruned = pruneThumbnailCache(thumbsDir, {
      maxFiles: 2,
      maxBytes: 1024 * 1024,
      validFilenames: new Set(['oldest.jpg', 'middle.jpg', 'newest.jpg']),
    });
    assert.equal(pruned.removedCount, 2); // orphan.jpg + oldest.jpg
    assert.equal(fs.existsSync(path.join(thumbsDir, 'orphan.jpg')), false);
    assert.equal(fs.existsSync(path.join(thumbsDir, 'oldest.jpg')), false);
    assert.equal(fs.existsSync(path.join(thumbsDir, 'middle.jpg')), true);
    assert.equal(fs.existsSync(path.join(thumbsDir, 'newest.jpg')), true);

    // 3. Unified overview & scoped clear
    const tc = new TranslationCache(dataDir, { maxEntries: 100 });
    tc.set(
      'k-1',
      {
        translation: '测试译文',
        providerUsed: 'mock',
        sourceText: 'test text',
        targetLang: 'zh-CN',
      },
      'mock:model'
    );
    fs.writeFileSync(
      path.join(dataDir, 'easyscholar-cache.json'),
      JSON.stringify({ entries: { nature: { impactFactor: 50.5 } } })
    );

    const overview = getUnifiedCacheOverview({ dataDir, thumbsDir, translationCache: tc });
    assert.equal(overview.translation.count, 1);
    assert.equal(overview.thumbnails.count, 2);
    assert.equal(overview.easyscholar.count, 1);
    assert.ok(overview.totalBytes > 0);

    const clearedThumbs = clearUnifiedCache({
      scope: 'thumbnails',
      dataDir,
      thumbsDir,
      translationCache: tc,
    });
    assert.equal(clearedThumbs.overview.thumbnails.count, 0);
    assert.equal(clearedThumbs.overview.translation.count, 1);

    const clearedAll = clearUnifiedCache({
      scope: 'all',
      dataDir,
      thumbsDir,
      translationCache: tc,
    });
    assert.equal(clearedAll.overview.translation.count, 0);
    assert.equal(clearedAll.overview.thumbnails.count, 0);
    assert.equal(clearedAll.overview.easyscholar.count, 0);
    tc.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Overlay translator resilience: automatic retry on transient HTTP 429 & long-paragraph sentence chunking', async () => {
  let reqCount = 0;
  let failedOnce = false;
  const mockServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      reqCount++;
      if (!failedOnce) {
        failedOnce = true;
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'rate limited' }));
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const userMsg = body.messages?.find((m) => m.role === 'user')?.content || '';
      const partTag = userMsg.includes('SECOND_HALF_MARKER') ? '后半段译文。' : '前半段译文。';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: partTag } }],
        })
      );
    });
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = mockServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    const cfg = {
      provider: 'openai' as const,
      targetLang: 'zh-CN',
      bilibiliModel: 'Index-Translate-35B-A3B' as const,
      openai: {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'test-key',
        model: 'mock-translator',
      },
      ollama: { baseUrl: 'http://127.0.0.1:11434', model: '' },
    };

    const s1 = 'Inflammatory airway remodeling progresses rapidly in severe asthma. '.repeat(22);
    const s2 = 'SECOND_HALF_MARKER Clinical biomarker levels predict long-term response. '.repeat(10);
    const longParagraph = `${s1}${s2}`;
    assert.ok(longParagraph.length > 2000);

    const out = await translateOverlayText(longParagraph, cfg, 'Index-Translate-35B-A3B');
    assert.ok(out.translation.includes('前半段译文。'));
    assert.ok(out.translation.includes('后半段译文。'));
    // 1 initial 429 + 1 retry for chunk 1 + 1 call for chunk 2 = 3 requests
    assert.equal(reqCount, 3);
  } finally {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }
});

test('Overlay typesetting: inline citation stripping, paragraph boundary repair, flush-left column snapping & enlarged font', () => {
  // 1. Strip bibliographic numeric citations while keeping scientific data intact
  const cleaned = stripInlineNumericCitations(
    'Severe asthma drives airway remodeling [1, 2] and mucus plugging.12,13 Previous cohorts [3-5] showed P < 0.001 (95% CI [1.2-3.4]), IL-13 elevation (10⁶ cells/m²), and R² = 0.89¹⁴.'
  );
  assert.equal(cleaned.includes('[1, 2]'), false);
  assert.equal(cleaned.includes('[3-5]'), false);
  assert.equal(cleaned.includes('12,13'), false);
  assert.equal(cleaned.includes('¹⁴'), false);
  assert.ok(cleaned.includes('P < 0.001'));
  assert.ok(cleaned.includes('95% CI [1.2-3.4]'));
  assert.ok(cleaned.includes('IL-13'));
  assert.ok(cleaned.includes('10⁶'));
  assert.ok(cleaned.includes('m²'));
  assert.ok(cleaned.includes('R² = 0.89'));

  // 2. Intra-column boundary repair (spilled tail line moves back to prev paragraph) + flush-left alignment
  const spans: RawPageTextSpan[] = [
    { id: 1, text: 'Airway inflammation leads to persistent', x: 0.10, y: 0.10, w: 0.34, h: 0.013 },
    { id: 2, text: 'mucus plugging and elevated', x: 0.08, y: 0.12, w: 0.36, h: 0.013 },
    { id: 3, text: 'risk of severe exacerbations.', x: 0.08, y: 0.145, w: 0.30, h: 0.013 },
    { id: 4, text: 'In contrast, early biologic therapy', x: 0.095, y: 0.17, w: 0.345, h: 0.013 },
    { id: 5, text: 'significantly reduced hospitalization rates.', x: 0.08, y: 0.19, w: 0.36, h: 0.013 },
  ];
  const regions = [
    {
      id: 'r1',
      page: 2,
      order: 0,
      kind: 'paragraph' as const,
      rawLabel: 'text',
      bbox: { x: 0.08, y: 0.095, w: 0.36, h: 0.042 },
      content: 'Airway inflammation leads to persistent mucus plugging and elevated',
    },
    {
      id: 'r2',
      page: 2,
      order: 1,
      kind: 'paragraph' as const,
      rawLabel: 'text',
      bbox: { x: 0.08, y: 0.14, w: 0.36, h: 0.068 },
      content: 'risk of severe exacerbations. In contrast, early biologic therapy significantly reduced hospitalization rates.',
    },
  ];

  const extracted = extractPageOverlaySlices({
    pageNum: 2,
    spans,
    paddleRegions: regions,
  });
  assert.equal(extracted.slices.length, 2);
  assert.ok(extracted.slices[0].sourceText.endsWith('risk of severe exacerbations.'));
  assert.ok(extracted.slices[1].sourceText.startsWith('In contrast, early biologic therapy'));
  assert.equal(extracted.slices[0].bbox.x, extracted.slices[1].bbox.x);

  // 3. Strictly uniform locked body font size across paragraphs + 10% extreme-overflow cap
  const uniformH = computeUniformBodyLineHeight([
    { kind: 'paragraph', avgLineHeight: 0.0128, sourceText: 'Short paragraph.' },
    { kind: 'paragraph', avgLineHeight: 0.0132, sourceText: 'Longer body paragraph text here.'.repeat(5) },
    { kind: 'heading', avgLineHeight: 0.022, sourceText: 'Section Heading' },
  ]);
  const fitShort = estimateInitialOverlayTypography({
    bbox: { x: 0.08, y: 0.1, w: 0.4, h: 0.08 },
    avgLineHeight: 0.012,
    unifiedBodyLineHeight: uniformH,
    fontScale: 0.95,
    kind: 'paragraph',
    translationLength: 35,
    pageWidthPx: 900,
    pageHeightPx: 1200,
  });
  const fitLong = estimateInitialOverlayTypography({
    bbox: { x: 0.08, y: 0.2, w: 0.4, h: 0.22 },
    avgLineHeight: 0.0145,
    unifiedBodyLineHeight: uniformH,
    fontScale: 0.95,
    kind: 'paragraph',
    translationLength: 210,
    pageWidthPx: 900,
    pageHeightPx: 1200,
  });
  assert.equal(fitShort.fontSizePx, fitLong.fontSizePx);
  assert.equal(fitShort.minFontSizePx, Number(Math.max(7.2, fitShort.fontSizePx * 0.68).toFixed(2)));
  assert.equal(fitShort.lineHeight, 1.25);
});

test('Agentero-aligned overlay fidelity: exact source bbox, first-line indent, italic, centered heading, citation toggle & token masking', () => {
  // 1. First-line indent, italic, centered heading & preserved exact bbox (no synthetic rail snapping)
  const spans: RawPageTextSpan[] = [
    {
      id: 1,
      text: 'RESULTS',
      x: 0.21,
      y: 0.08,
      w: 0.12,
      h: 0.016,
      fontSize: 0.015,
      fontName: 'Times-Bold',
    },
    {
      id: 2,
      text: 'Patients with severe asthma [1, 2]',
      x: 0.11,
      y: 0.12,
      w: 0.34,
      h: 0.013,
      fontSize: 0.012,
      fontName: 'Times-Italic',
    },
    {
      id: 3,
      text: 'exhibited elevated mucus plugging.',
      x: 0.08,
      y: 0.14,
      w: 0.37,
      h: 0.013,
      fontSize: 0.012,
      fontName: 'Times-Italic',
    },
    {
      id: 4,
      text: 'Indented callout note stays at its own x.',
      x: 0.12,
      y: 0.18,
      w: 0.30,
      h: 0.012,
      fontSize: 0.011,
      fontName: 'Times-Roman',
    },
  ];
  const regions = [
    {
      id: 'h1',
      page: 2,
      order: 0,
      kind: 'heading' as const,
      rawLabel: 'paragraph_title',
      bbox: { x: 0.20, y: 0.075, w: 0.14, h: 0.022 },
      content: 'RESULTS',
    },
    {
      id: 'p1',
      page: 2,
      order: 1,
      kind: 'paragraph' as const,
      rawLabel: 'text',
      bbox: { x: 0.078, y: 0.115, w: 0.375, h: 0.042 },
      content: 'Patients with severe asthma [1, 2] exhibited elevated mucus plugging.',
    },
    {
      id: 'p2',
      page: 2,
      order: 2,
      kind: 'paragraph' as const,
      rawLabel: 'text',
      bbox: { x: 0.118, y: 0.175, w: 0.305, h: 0.022 },
      content: 'Indented callout note stays at its own x.',
    },
  ];

  // Default preserveCitations=false strips [1, 2]
  const resHidden = extractPageOverlaySlices({
    pageNum: 2,
    spans,
    paddleRegions: regions,
    preserveCitations: false,
  });
  assert.equal(resHidden.slices.length, 3);
  assert.equal(resHidden.slices[1].sourceText.includes('[1, 2]'), false);
  assert.equal(resHidden.slices[1].isItalic, true);
  assert.ok(
    typeof resHidden.slices[1].firstLineIndent === 'number' &&
      resHidden.slices[1].firstLineIndent > 0.02
  );
  // Exact bbox preserved: p2 x=0.12 is NOT snapped back onto p1 x=0.08
  assert.ok(Math.abs(resHidden.slices[2].bbox.x - 0.12) < 0.002);

  // preserveCitations=true keeps [1, 2] verbatim
  const resKept = extractPageOverlaySlices({
    pageNum: 2,
    spans,
    paddleRegions: regions,
    preserveCitations: true,
  });
  assert.ok(resKept.slices[1].sourceText.includes('[1, 2]'));

  // 2. Inline citation & LaTeX formula masking / restoration (preserving 95% CI [1.2-3.4])
  const raw =
    'Prior work [1, 4-6] showed $P < 0.001$ with 95% CI [1.2-3.4] in cohort [9].';
  const { masked, tokens } = maskOverlayProtectedTokens(raw);
  assert.equal(tokens.length, 3);
  assert.ok(masked.includes('95% CI [1.2-3.4]'));
  assert.equal(masked.includes('[1, 4-6]'), false);
  assert.equal(masked.includes('$P < 0.001$'), false);
  const translated = masked
    .replace('Prior work', '既往研究')
    .replace('showed', '显示')
    .replace('with', '且')
    .replace('in cohort', '在队列中');
  const restored = restoreOverlayProtectedTokens(translated, tokens);
  assert.ok(restored.includes('[1, 4-6]'));
  assert.ok(restored.includes('$P < 0.001$'));
  assert.ok(restored.includes('95% CI [1.2-3.4]'));
  assert.ok(restored.includes('[9]'));

  // 3. Narrow-gutter (0.008) JAMA-style two-column isolation: left & right columns NEVER fuse!
  const narrowGutterSpans: RawPageTextSpan[] = [
    // Left column (x=0.112..0.494) at y=0.12, 0.14
    { id: 10, text: 'Asthma exacerbations remain common', x: 0.112, y: 0.12, w: 0.382, h: 0.013, fontSize: 0.012 },
    { id: 11, text: 'even during biologic treatment.', x: 0.112, y: 0.14, w: 0.360, h: 0.013, fontSize: 0.012 },
    // Right column (x=0.502..0.885 — gutter is ONLY 0.008!) at EXACT same y=0.12, 0.14
    { id: 12, text: 'Key Points Findings in this trial', x: 0.502, y: 0.12, w: 0.383, h: 0.013, fontSize: 0.012 },
    { id: 13, text: 'reveal non-T2 airway inflammation.', x: 0.502, y: 0.14, w: 0.370, h: 0.013, fontSize: 0.012 },
  ];
  const narrowGutterRegions = [
    {
      id: 'left-p',
      page: 2,
      order: 0,
      kind: 'paragraph' as const,
      rawLabel: 'text',
      bbox: { x: 0.112, y: 0.115, w: 0.382, h: 0.045 },
      content: 'Asthma exacerbations remain common even during biologic treatment.',
    },
    {
      id: 'right-p',
      page: 2,
      order: 1,
      kind: 'paragraph' as const,
      rawLabel: 'text',
      bbox: { x: 0.502, y: 0.115, w: 0.383, h: 0.045 },
      content: 'Key Points Findings in this trial reveal non-T2 airway inflammation.',
    },
  ];
  const narrowRes = extractPageOverlaySlices({
    pageNum: 2,
    spans: narrowGutterSpans,
    paddleRegions: narrowGutterRegions,
  });
  assert.equal(narrowRes.slices.length, 2);
  assert.ok(narrowRes.slices[0].bbox.w <= 0.39);
  assert.ok(narrowRes.slices[0].bbox.x + narrowRes.slices[0].bbox.w <= 0.50);
  assert.ok(narrowRes.slices[1].bbox.x >= 0.498);
  assert.equal(narrowRes.slices[0].sourceText.includes('Key Points'), false);
  assert.equal(narrowRes.slices[1].sourceText.includes('Asthma exacerbations'), false);

  // 4. Long clinical-trial author list (650+ chars), DOI footer skipped; vision_footnote figure legend preserved as caption
  const longAuthorList =
    'Matthew C. Altman, MD; Tomasz Janczyk, MSc; Courtney Gaberino, MD; Agustin Calatroni, MS; ' +
    'Daniel J. Jackson, MD; Leonard B. Bacharier, MD; Meyer Kattan, MD; George T. OConnor, MD; ' +
    'Andrew H. Liu, MD; Katherine Rivera-Spoljaric, MD; Melanie Makhija, MD; Gurjit K. Khurana Hershey, MD, PhD; ' +
    'Stephen J. Teach, MD, MPH; Alkis Togias, MD; Peter J. Gergen, MD, MPH; William W. Busse, MD';
  const metaRegions = [
    {
      id: 'authors',
      page: 1,
      order: 0,
      kind: 'paragraph' as const,
      rawLabel: 'text',
      bbox: { x: 0.11, y: 0.18, w: 0.72, h: 0.06 },
      content: longAuthorList,
    },
    {
      id: 'doi-footer',
      page: 1,
      order: 1,
      kind: 'paragraph' as const,
      rawLabel: 'text',
      bbox: { x: 0.13, y: 0.89, w: 0.36, h: 0.02 },
      content: 'JAMA Pediatr. 2025;179(9):957-970. doi:10.1001/jamapediatrics.2025.2044',
    },
    {
      id: 'corresp',
      page: 1,
      order: 2,
      kind: 'paragraph' as const,
      rawLabel: 'vision_footnote',
      bbox: { x: 0.70, y: 0.86, w: 0.18, h: 0.06 },
      content: 'Corresponding Author: Matthew C. Altman, MD, Systems Immunology Division, Benaroya Research Institute.',
    },
    {
      id: 'fig-legend',
      page: 1,
      order: 3,
      kind: 'paragraph' as const,
      rawLabel: 'vision_footnote',
      bbox: { x: 0.11, y: 0.84, w: 0.38, h: 0.07 },
      content: 'Gene-expression modules measured from nasal lavage during exacerbation events showed significant differences between groups.',
    },
  ];
  const metaRes = extractPageOverlaySlices({
    pageNum: 1,
    spans: [],
    paddleRegions: metaRegions,
  });
  assert.equal(metaRes.slices.length, 1);
  assert.equal(metaRes.slices[0].regionId, 'fig-legend');
  assert.equal(metaRes.slices[0].kind, 'caption');
});

test('Academic font installer & overlay typography config persistence', async () => {
  const { root, dataDir } = makeTempWorkspace();
  try {
    // 1. Config persistence & clamping
    const cfg = new ConfigStore(dataDir);
    assert.equal(cfg.getPublic().overlayFontFamily, 'serif');
    assert.equal(cfg.getPublic().overlayFontScale, 1.0);
    assert.equal(cfg.getPublic().overlayPreserveCitations, false);
    cfg.update({
      overlayFontFamily: 'lxgw',
      overlayFontScale: 1.1,
      overlayPreserveCitations: true,
    });
    const reloaded = new ConfigStore(dataDir);
    assert.equal(reloaded.getPublic().overlayFontFamily, 'lxgw');
    assert.equal(reloaded.getPublic().overlayFontScale, 1.1);
    assert.equal(reloaded.getPublic().overlayPreserveCitations, true);
    reloaded.update({ overlayFontScale: 3.0 });
    assert.equal(reloaded.getPublic().overlayFontScale, 1.3);

    // 2. Magic-byte validation rejects HTML error pages & accepts valid TTF/OTF
    assert.equal(isValidFontBinary(Buffer.from('<html>403 Forbidden</html>')), false);
    const validTtf = Buffer.alloc(20_000, 0);
    validTtf[0] = 0x00;
    validTtf[1] = 0x01;
    validTtf[2] = 0x00;
    validTtf[3] = 0x00;
    assert.equal(isValidFontBinary(validTtf), true);

    // 3. Isolated font installation into temp userFontDir
    const userFontDir = path.join(root, 'fonts');
    assert.equal(
      listInstallableFonts({ userFontDir }).every((f) => !f.installed),
      true
    );

    const mockFetch = (async () =>
      new Response(validTtf, { status: 200 })) as unknown as typeof fetch;

    const installed = await installAcademicFont({
      fontId: 'lxgw',
      userFontDir,
      fetchImpl: mockFetch,
    });
    assert.equal(installed.font.installed, true);
    assert.equal(fs.existsSync(installed.installedPath), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Batch 1 safety & persistence: .dev-install protection, config.json .bak recovery, reading-state isolation, chat migration/merge & per-paper mutex', async () => {
  const { root, vaultPath, dataDir } = makeTempWorkspace();
  try {
    // 1. .dev-install marker disables canSelfUpdate so local deployments are never overwritten
    const devPluginDir = path.join(root, 'dev-plugin');
    fs.mkdirSync(devPluginDir, { recursive: true });
    fs.writeFileSync(
      path.join(devPluginDir, 'plugin.json'),
      JSON.stringify({ name: 'paper-read', version: '1.21.0' })
    );
    fs.writeFileSync(path.join(devPluginDir, 'mcp_config.json'), '{}');
    fs.writeFileSync(path.join(devPluginDir, '.dev-install'), '{"dev":true}');
    const cfg = new ConfigStore(dataDir);
    const devUpdater = new PluginUpdater(cfg, { pluginRoot: devPluginDir });
    assert.equal(devUpdater.getStatus().canSelfUpdate, false);

    // 2. ConfigStore atomic write + .bak recovery on truncated config.json + reading-state.json isolation
    cfg.update({
      vaultPath,
      parser: { accessToken: 'secret-paddle-token-123456' },
      easyscholar: { secretKey: 'secret-es-key-789012' },
      translation: {
        openai: { apiKey: 'sk-openai-secret-abcdef' },
      },
    });
    const configPath = path.join(dataDir, 'config.json');
    const bakPath = path.join(dataDir, 'config.json.bak');
    assert.equal(fs.existsSync(bakPath), true);

    // High-frequency reading page turns only update reading-state.json without rewriting config.json
    const beforeSnapshot = fs.readFileSync(configPath, 'utf8');
    cfg.update({ lastOpenedPaperId: 'papers/cardio/demo', lastOpenedPage: 12 });
    const afterSnapshot = fs.readFileSync(configPath, 'utf8');
    assert.equal(afterSnapshot, beforeSnapshot);
    assert.equal(fs.existsSync(path.join(dataDir, 'reading-state.json')), true);

    // Simulate power-loss truncation of config.json -> must preserve .corrupt.* and recover secrets from .bak
    fs.writeFileSync(configPath, '{"vaultPath": "/broken-half-json', 'utf8');
    const recoveredCfg = new ConfigStore(dataDir);
    assert.equal(recoveredCfg.get().vaultPath, path.resolve(vaultPath));
    assert.equal(recoveredCfg.get().parser.accessToken, 'secret-paddle-token-123456');
    assert.equal(recoveredCfg.get().easyscholar.secretKey, 'secret-es-key-789012');
    assert.equal(recoveredCfg.get().translation.openai.apiKey, 'sk-openai-secret-abcdef');
    assert.equal(recoveredCfg.getPublic().lastOpenedPaperId, 'papers/cardio/demo');
    assert.equal(recoveredCfg.getPublic().lastOpenedPage, 12);
    assert.equal(
      fs.readdirSync(dataDir).some((f) => f.startsWith('config.json.corrupt.')),
      true
    );

    // 3. Per-paper chat migration across movePaper / renameFolder / mergePapers / purgeTrash + clear-during-completion guard
    const engine = new VaultEngine(dataDir, vaultPath);
    const chatStore = engine.getChatStore();
    const pdf1 = createSampleTwoPagePdf(
      'Coronary Artery Aneurysm Mechanisms and Spatial Transcriptomics',
      'Endothelial shear stress remodeling on page two.',
      { padBytes: 18_000 }
    );
    const pdf2 = createSampleTwoPagePdf(
      'Coronary Artery Aneurysm Mechanisms and Spatial Transcriptomics',
      'Duplicate copy in another folder.',
      { padBytes: 18_000 }
    );

    const imp1 = await engine.importPaper({
      uploadedPdfBuffer: pdf1,
      uploadedFilename: 'caa-spatial-1.pdf',
      topic: 'inbox',
    });
    const imp2 = await engine.importPaper({
      uploadedPdfBuffer: pdf2,
      uploadedFilename: 'caa-spatial-2.pdf',
      topic: 'dup-folder',
      onDuplicate: 'force_new',
    });
    assert.ok(imp1.paper && imp2.paper);

    chatStore.saveThread({
      paperId: imp1.paper.paperId,
      updatedAt: '2026-12-30T10:00:00.000Z',
      messages: [
        {
          id: 'm1-u',
          role: 'user',
          content: '这篇论文的样本量是多少？',
          createdAt: '2026-12-30T10:00:00.000Z',
        },
        {
          id: 'm1-a',
          role: 'assistant',
          content: '共纳入 42 例患者。',
          createdAt: '2026-12-30T10:00:02.000Z',
        },
      ],
    });
    chatStore.saveThread({
      paperId: imp2.paper.paperId,
      updatedAt: '2026-12-30T11:00:00.000Z',
      messages: [
        {
          id: 'm2-u',
          role: 'user',
          content: '动物模型是什么？',
          createdAt: '2026-12-30T11:00:00.000Z',
        },
      ],
    });

    // Move paper 1 into folder 'cardio' -> chat must follow new paperId
    const moved1 = await engine.updatePaperMetadata({
      paperId: imp1.paper.paperId,
      topic: 'cardio',
    });
    assert.equal(moved1.topic, 'cardio');
    assert.equal(chatStore.getThread(moved1.paperId).messages.length, 2);

    // Rename folder 'cardio' -> 'coronary' -> chat must follow renamed folder paperId
    await engine.renameFolder('cardio', 'coronary');
    const renamedId1 = moved1.paperId.replace(/^papers\/cardio\//, 'papers/coronary/');
    assert.equal(chatStore.getThread(renamedId1).messages.length, 2);

    // Merge duplicate paper 2 into paper 1 -> chat threads merge cleanly (2 + 1 = 3 messages)
    const mergeRes = await engine.mergePapers(renamedId1, [imp2.paper.paperId]);
    assert.equal(chatStore.getThread(mergeRes.mergedPaper.paperId).messages.length, 3);

    // Concurrent metadata updates + user note append on the same paper must never overwrite each other
    await Promise.all([
      engine.updatePaperMetadata({
        paperId: renamedId1,
        titleZh: '冠状动脉瘤机制与空间转录组学',
      }),
      engine.updatePaperMetadata({
        paperId: renamedId1,
        tags: ['coronary-aneurysm', 'spatial-omics'],
      }),
      engine.updateNote({
        paperId: renamedId1,
        mode: 'append',
        content: '用户随手记下的关键临床发现。',
      }),
    ]);
    const afterConcurrent = engine.getPaper(renamedId1)!;
    assert.equal(afterConcurrent.titleZh, '冠状动脉瘤机制与空间转录组学');
    assert.deepEqual(afterConcurrent.tags, ['coronary-aneurysm', 'spatial-omics']);
    assert.ok(
      engine.readNote({ paperId: renamedId1 }).content.includes('用户随手记下的关键临床发现。')
    );

    // Clear-during-completion guard: stale pre-clear epoch must not resurrect cleared messages
    const epochBeforeClear = chatStore.getEpoch(renamedId1);
    chatStore.clearThread(renamedId1);
    assert.equal(chatStore.getThread(renamedId1).messages.length, 0);
    const staleAppend = await chatStore.appendMessagesIfEpochMatches(
      renamedId1,
      epochBeforeClear,
      [
        {
          id: 'stale-u',
          role: 'user',
          content: '旧会话请求',
          createdAt: '2026-12-30T12:00:00.000Z',
        },
      ]
    );
    assert.equal(staleAppend.appended, false);
    assert.equal(chatStore.getThread(renamedId1).messages.length, 0);

    // Trash & purge cleans up orphan chat files
    chatStore.saveThread({
      paperId: renamedId1,
      updatedAt: '2026-12-30T12:05:00.000Z',
      messages: [
        {
          id: 'fresh-u',
          role: 'user',
          content: '新会话消息',
          createdAt: '2026-12-30T12:05:00.000Z',
        },
      ],
    });
    const trashed = engine.trashPaper(renamedId1, 'cleanup test');
    engine.purgeTrash(trashed.trashId);
    assert.equal(chatStore.getThread(renamedId1).messages.length, 0);
    engine.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Batch 2 HTML XSS sanitizer: strips scripts/events/javascript: while preserving MathML, wikilinks, jump chips & ML tokens', () => {
  // 1. Neutralizes script, svg, iframe, input, event handlers, and obfuscated javascript: URLs
  const malicious = [
    '<p>Hello</p>',
    '<script>window.fetch("http://evil")</script>',
    '<img src="x.png" onerror="alert(1)" onload="evil()" alt="fig">',
    '<a href="javascript:alert(1)">bad1</a>',
    '<a href="&#106;avascript:alert(2)">bad2</a>',
    '<a href="java\nscript:alert(3)">bad3</a>',
    '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">bad4</a>',
    '<svg onload="alert(4)"><circle r="5"/></svg>',
    '<iframe src="https://evil.example">inside</iframe>',
    '<input type="text" autofocus onfocus="alert(5)">',
    '<img src="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+">',
  ].join('');
  const cleaned = sanitizeRenderedHtml(malicious);

  assert.equal(cleaned.includes('<script'), false);
  assert.equal(cleaned.includes('evil'), false);
  assert.equal(cleaned.includes('onerror'), false);
  assert.equal(cleaned.includes('onload'), false);
  assert.equal(cleaned.includes('onfocus'), false);
  assert.equal(cleaned.includes('javascript:'), false);
  assert.equal(cleaned.includes('<svg'), false);
  assert.equal(cleaned.includes('<iframe'), false);
  assert.equal(cleaned.includes('<input'), false);
  assert.equal(cleaned.includes('image/svg+xml'), false);
  assert.ok(cleaned.includes('<img src="x.png" alt="fig">'));

  // 2. Preserves MathML formulas, PaperRead jump/wikilink/region attributes & rich-editor data-math-raw
  const mathHtml = renderLatexToMathML('\\frac{\\alpha + \\beta}{\\sqrt{n}} \\le 1', true);
  const richSample = [
    `<div class="rich-math-block" contenteditable="false" data-math-raw="$$a > b$$" onclick="alert(1)">${mathHtml}</div>`,
    '<a href="#jump" class="page-cite-chip" data-jump-page="3" data-jump-paper="papers/llm/attn">p.3</a>',
    '<a href="#wikilink" class="wikilink-chip" data-wikilink-raw="attn|Attention" data-wikilink-type="paper" data-wikilink-target="papers/llm/attn">Attention</a>',
    '<figure class="pr-region-figure" data-region-paper="papers/llm/attn" data-region-id="p2-fig-1"><img data-md-src="paperread://region?id=p2-fig-1" class="pr-region-img" data-region-paper="papers/llm/attn" data-region-id="p2-fig-1" alt="Figure 1"><figcaption>Figure 1</figcaption></figure>',
    '<p>Decoder prepends <bos> and <eos> tokens when p < 0.05.</p>',
  ].join('');
  const cleanRich = sanitizeRenderedHtml(richSample);

  assert.equal(cleanRich.includes('onclick'), false);
  assert.ok(cleanRich.includes('<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">'));
  assert.ok(cleanRich.includes('<mfrac>'));
  assert.ok(cleanRich.includes('data-math-raw="$$a &gt; b$$"'));
  assert.ok(cleanRich.includes('data-jump-page="3"'));
  assert.ok(cleanRich.includes('data-jump-paper="papers/llm/attn"'));
  assert.ok(cleanRich.includes('data-wikilink-raw="attn|Attention"'));
  assert.ok(cleanRich.includes('data-region-id="p2-fig-1"'));
  assert.ok(cleanRich.includes('data-md-src="paperread://region?id=p2-fig-1"'));
  // Unknown ML pseudo-tags <bos> / <eos> and bare `<` are preserved visibly as escaped text
  assert.ok(cleanRich.includes('&lt;bos&gt;'));
  assert.ok(cleanRich.includes('&lt;eos&gt;'));
  assert.ok(cleanRich.includes('p &lt; 0.05'));

  assert.equal(isSafeLinkUrl('https://arxiv.org/abs/1706.03762'), true);
  assert.equal(isSafeLinkUrl('paperread://jump?page=5'), true);
  assert.equal(isSafeLinkUrl('javascript:void(0)'), false);
  assert.equal(isSafeImageUrl('data:image/png;base64,iVBORw0KGgo='), true);
  assert.equal(isSafeImageUrl('data:image/svg+xml;base64,PHN2Zz4='), false);
});

test('Batch 3 skill prompt grillEnabled adaptation: grillEnabled=false skips interview directive while preserving user focus', () => {
  const baseSkill = RESEARCH_SKILLS[0];
  const promptWithGrill = buildSkillPrompt({
    skill: { ...baseSkill, grillEnabled: true },
    papers: [],
    userInput: '重点检查样本量与统计功效',
  });
  assert.ok(promptWithGrill.includes('Pre-generation `/grill-me` interview'));
  assert.ok(promptWithGrill.includes('重点检查样本量与统计功效'));

  const promptDirect = buildSkillPrompt({
    skill: { ...baseSkill, grillEnabled: false },
    papers: [],
    userInput: '直接输出方法学审查表',
  });
  assert.ok(promptDirect.includes('Direct Execution (`grill_enabled: false`)'));
  assert.equal(promptDirect.includes('Pre-generation `/grill-me` interview'), false);
  assert.ok(promptDirect.includes('直接输出方法学审查表'));
});

test('Batch 4 translation fingerprint, token restoration, OpenAI endpoint normalizer, EasyScholar SQLite cache & PDF replace invalidation', async () => {
  const { root, vaultPath, dataDir } = makeTempWorkspace();
  try {
    // 1. Broadened protected token restoration (《C0》, <C0>, [C0], 【M0】, ⟪ C0 ⟫)
    const masked = maskOverlayProtectedTokens(
      'Expression of $IL-1\\beta$ increased significantly [12, 15] and [18-20].'
    );
    assert.equal(masked.tokens.length, 3);
    const mutatedByLlm =
      '【M0】的表达水平显著升高《C1》以及 < C2 >。';
    const restored = restoreOverlayProtectedTokens(mutatedByLlm, masked.tokens);
    assert.equal(
      restored,
      '$IL-1\\beta$的表达水平显著升高[12, 15]以及 [18-20]。'
    );

    // 2. OpenAI endpoint URL deduplication (works identically for Translation & AI Engine)
    assert.equal(
      normalizeOpenAiChatEndpoint('https://api.deepseek.com/v1/'),
      'https://api.deepseek.com/v1/chat/completions'
    );
    assert.equal(
      normalizeOpenAiChatEndpoint('https://api.siliconflow.cn/v1/chat/completions'),
      'https://api.siliconflow.cn/v1/chat/completions'
    );
    assert.equal(
      normalizeOpenAiChatEndpoint('https://api.siliconflow.cn/v1/chat/completions/'),
      'https://api.siliconflow.cn/v1/chat/completions'
    );

    // 3. Overlay settingsFingerprint invalidates on prompt / preserveCitations / model change
    const cfg = new ConfigStore(dataDir);
    const baseTrans = cfg.get().translation;
    const fpDefault = buildOverlaySettingsFingerprint(baseTrans, false);
    const fpWithCites = buildOverlaySettingsFingerprint(baseTrans, true);
    const fpWithPrompt = buildOverlaySettingsFingerprint(
      { ...baseTrans, customPrompt: '心血管专科术语规范' },
      false
    );
    assert.notEqual(fpDefault, fpWithCites);
    assert.notEqual(fpDefault, fpWithPrompt);
    // Legacy overlay without storedFingerprint matches default settings, but invalidates when cites or custom prompt enabled
    assert.equal(
      doesOverlayFingerprintMatch({
        storedFingerprint: undefined,
        expectedFingerprint: fpDefault,
        config: baseTrans,
        preserveCitations: false,
      }),
      true
    );
    assert.equal(
      doesOverlayFingerprintMatch({
        storedFingerprint: undefined,
        expectedFingerprint: fpWithCites,
        config: baseTrans,
        preserveCitations: true,
      }),
      false
    );

    // 4. EasyScholar SQLite cache stats & clear via Unified Cache Manager + Vault overlay wipe
    const es = new EasyScholarClient(dataDir);
    const sqlitePath = path.join(dataDir, 'easyscholar-cache.sqlite');
    const tmpDb = new DatabaseSync(sqlitePath);
    tmpDb
      .prepare(
        'INSERT INTO journal_rank_cache (venue_key, venue_name, metrics_json, found, updated_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(
        'circulation',
        'Circulation',
        JSON.stringify({ impactFactor: 35.5, casZone: '医学1区' }),
        1,
        Date.now()
      );
    tmpDb.close();

    const tc = new TranslationCache(dataDir);
    const thumbsDir = path.join(dataDir, 'thumbs');
    const engine = new VaultEngine(dataDir, vaultPath);

    const pdfV1 = createSampleTwoPagePdf(
      'Preprint v1 Ten Pages',
      'Old page two text',
      { padBytes: 18_000 }
    );
    const imp = await engine.importPaper({
      uploadedPdfBuffer: pdfV1,
      uploadedFilename: 'preprint-v1.pdf',
    });
    assert.ok(imp.paper);
    const paperId = imp.paper.paperId;

    // Seed layout.json, PAPER.md, and overlay.zh-CN.json on v1 PDF
    const absDir = engine.getPaperAbsDir(paperId);
    fs.mkdirSync(path.join(absDir, 'source'), { recursive: true });
    fs.writeFileSync(
      path.join(absDir, 'source', 'layout.json'),
      JSON.stringify({
        version: 2,
        paperId,
        model: 'PaddleOCR-VL-1.5',
        parsedAt: new Date().toISOString(),
        pageCount: 2,
        summary: { figures: 0, tables: 0, formulas: 0, headings: 0, paragraphs: 1 },
        regions: [
          {
            id: 'p1-1',
            page: 1,
            order: 1,
            kind: 'paragraph',
            rawLabel: 'text',
            bbox: { x: 0.1, y: 0.1, w: 0.8, h: 0.2 },
            content: 'Old preprint paragraph',
          },
        ],
      })
    );
    fs.writeFileSync(path.join(absDir, 'PAPER.md'), '# Old OCR Markdown\n');
    engine.markPaperHasLayout(paperId);
    engine.upsertPaperOverlayBlocks({
      paperId,
      layoutSource: 'paddle',
      settingsFingerprint: fpDefault,
      blocks: [
        {
          id: 'b1',
          page: 1,
          kind: 'paragraph',
          bbox: { x: 0.1, y: 0.1, w: 0.8, h: 0.2 },
          sourceText: 'Old preprint paragraph',
          sourceHash: hashOverlaySourceText('Old preprint paragraph'),
          translation: '旧版预印本段落译文',
          providerUsed: 'mock',
          updatedAt: new Date().toISOString(),
        },
      ],
    });
    assert.equal(
      fs.existsSync(path.join(absDir, 'source', 'overlay.zh-CN.json')),
      true
    );

    const overviewBefore = getUnifiedCacheOverview({
      dataDir,
      thumbsDir,
      translationCache: tc,
      easyScholar: es,
    });
    assert.equal(overviewBefore.easyscholar.count, 1);
    assert.ok(overviewBefore.easyscholar.bytes > 0);

    // Clearing easyscholar cache empties SQLite table cleanly without crashing open connection
    const esCleared = clearUnifiedCache({
      scope: 'easyscholar',
      dataDir,
      thumbsDir,
      translationCache: tc,
      easyScholar: es,
    });
    assert.equal(esCleared.clearedCount, 1);
    assert.equal(esCleared.overview.easyscholar.count, 0);

    // Clearing translation cache with vault also wipes persisted source/overlay.*.json
    const transCleared = clearUnifiedCache({
      scope: 'translation',
      dataDir,
      thumbsDir,
      translationCache: tc,
      easyScholar: es,
      vault: engine,
    });
    assert.ok(transCleared.clearedCount >= 1);
    assert.equal(
      fs.existsSync(path.join(absDir, 'source', 'overlay.zh-CN.json')),
      false
    );

    // 5. Blind-spot 4: Replacing PDF with different binary invalidates stale layout.json, PAPER.md & overlay.*.json
    engine.upsertPaperOverlayBlocks({
      paperId,
      layoutSource: 'paddle',
      settingsFingerprint: fpDefault,
      blocks: [
        {
          id: 'b1',
          page: 1,
          kind: 'paragraph',
          bbox: { x: 0.1, y: 0.1, w: 0.8, h: 0.2 },
          sourceText: 'Old preprint paragraph',
          sourceHash: hashOverlaySourceText('Old preprint paragraph'),
          translation: '旧版预印本段落译文',
          providerUsed: 'mock',
          updatedAt: new Date().toISOString(),
        },
      ],
    });
    const pdfV2 = createSampleTwoPagePdf(
      'Journal Final Published Version Fourteen Pages',
      'Completely new published text on page two.',
      { padBytes: 22_000 }
    );
    const replaced = await engine.attachPdfToPaper(paperId, pdfV2);
    assert.equal(replaced.hasLayout, false);
    assert.equal(replaced.hasOverlay, false);
    assert.equal(replaced.hasPaperMd, false);
    assert.equal(fs.existsSync(path.join(absDir, 'source', 'layout.json')), false);
    assert.equal(fs.existsSync(path.join(absDir, 'PAPER.md')), false);
    assert.equal(
      fs.existsSync(path.join(absDir, 'source', 'overlay.zh-CN.json')),
      false
    );

    es.close();
    tc.close();
    engine.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Batch 5 US Letter page dimensions, nested source folder discovery, overlayRects mark dedup, pdfSha256 & font download lock', async () => {
  const { root, vaultPath, dataDir } = makeTempWorkspace();
  try {
    const engine = new VaultEngine(dataDir, vaultPath);

    // 1. Nested `source` category folder (`papers/cardiology/source/caa-study`) must NOT be hidden as a fake paper
    const letterPdf = createSampleTwoPagePdf(
      'Coronary Artery Aneurysm Cohort Study in US Letter Format',
      'Detailed hemodynamic tables and Kaplan-Meier survival curves on page two.',
      { padBytes: 18_000 }
    );
    fs.mkdirSync(path.join(vaultPath, 'papers', 'cardiology', 'imaging'), {
      recursive: true,
    });
    const imp = await engine.importPaper({
      uploadedPdfBuffer: letterPdf,
      uploadedFilename: 'caa-study.pdf',
      topic: 'cardiology/source',
    });
    assert.ok(imp.paper);
    assert.equal(imp.paper.topic, 'cardiology/source');
    assert.ok(imp.paper.paperId.startsWith('papers/cardiology/source/'));

    engine.rescan();
    const topics = engine.listTopics();
    assert.ok(topics.includes('cardiology'));
    assert.ok(topics.includes('cardiology/source'));
    assert.ok(topics.includes('cardiology/imaging'));
    const allPapers = engine.listPapers();
    assert.equal(allPapers.length, 1);
    assert.equal(allPapers[0].paperId, imp.paper.paperId);

    // 2. getPdfInfo returns 64-char pdfSha256 so PdfReader & pdfThumb share identical 0ms memory cache keys
    const pdfInfo = engine.getPdfInfo(imp.paper.paperId);
    const expectedSha = crypto.createHash('sha256').update(letterPdf).digest('hex');
    assert.equal(pdfInfo.pdfSha256, expectedSha);

    // 3. US Letter (612x792) PDF dimension extraction + 144-DPI PaddleOCR layout normalization without width/height
    const absPdfPath = path.join(
      engine.getPaperAbsDir(imp.paper.paperId),
      pdfInfo.filename
    );
    const dims = await extractPdfPageDimensions(absPdfPath);
    assert.deepEqual(dims, [
      { width: 612, height: 792 },
      { width: 612, height: 792 },
    ]);

    // Simulate 144-DPI Letter raster (1224 x 1584) where PaddleOCR omits prunedResult.width/height
    // Bottom block at y1=1425 on 1584px canvas -> true y = 1425/1584 = 0.8996 (A4 fallback 1731px would drift to ~0.823!)
    const mockJsonl = JSON.stringify({
      result: {
        layoutParsingResults: [
          {
            prunedResult: {
              page_index: 0,
              parsing_res_list: [
                {
                  block_label: 'doc_title',
                  block_content: 'Coronary Artery Aneurysm Cohort Study',
                  block_bbox: [122, 110, 1102, 190],
                },
                {
                  block_label: 'text',
                  block_content: 'Bottom paragraph near footer on US Letter page.',
                  block_bbox: [122, 1425, 1102, 1504],
                },
              ],
            },
          },
        ],
      },
    });
    const parsed = await buildAndSaveLayoutFromPaddleJsonl({
      paperId: imp.paper.paperId,
      paperAbsDir: engine.getPaperAbsDir(imp.paper.paperId),
      model: 'PaddleOCR-VL-1.5',
      jsonlText: mockJsonl,
      pageDimensions: dims,
    });
    const bottomPara = parsed.layout.regions.find((r) => r.kind === 'paragraph');
    assert.ok(bottomPara);
    assert.ok(
      Math.abs(bottomPara.bbox.y - 1425 / 1584) < 0.015,
      `Expected US Letter normalized y ~${(1425 / 1584).toFixed(4)}, got ${bottomPara.bbox.y}`
    );

    // 4. overlayRects + bilingual English text / Chinese translation mark persistence & recolor dedup
    const savedMark = await engine.saveMark({
      paperId: imp.paper.paperId,
      page: 1,
      color: 'yellow',
      text: 'Bottom paragraph near footer on US Letter page.',
      translation: '位于美版信纸底部页脚附近的正文段落。',
      rects: [{ x: 0.1, y: 0.899, w: 0.8, h: 0.022 }],
      overlayRects: [{ x: 0.1, y: 0.899, w: 0.65, h: 0.024 }],
    });
    assert.equal(savedMark.overlayRects?.length, 1);
    assert.equal(savedMark.overlayRects?.[0].w, 0.65);

    // Recoloring from Translated view (matching Chinese text / overlayRects) updates existing mark instead of duplicating
    const recolored = await engine.saveMark({
      paperId: imp.paper.paperId,
      page: 1,
      color: 'green',
      text: 'Bottom paragraph near footer on US Letter page.',
      translation: '位于美版信纸底部页脚附近的正文段落。',
      rects: [{ x: 0.1, y: 0.899, w: 0.8, h: 0.022 }],
      overlayRects: [{ x: 0.1, y: 0.899, w: 0.65, h: 0.024 }],
    });
    assert.equal(recolored.id, savedMark.id);
    assert.equal(recolored.color, 'green');
    const listedMarks = engine.listMarks(imp.paper.paperId);
    assert.equal(listedMarks.length, 1);
    assert.deepEqual(listedMarks[0].overlayRects, [
      { x: 0.1, y: 0.899, w: 0.65, h: 0.024 },
    ]);

    // 5. Concurrent installAcademicFont deduplicates in-flight download (fetchImpl invoked strictly once)
    const tempFontsDir = path.join(root, 'user-fonts');
    let fetchCount = 0;
    const fakeOtf = Buffer.alloc(24_000, 0x41);
    fakeOtf.write('OTTO', 0, 'ascii');
    const mockFetch: typeof fetch = async () => {
      fetchCount++;
      await new Promise((r) => setTimeout(r, 25));
      return new Response(fakeOtf, { status: 200 });
    };
    const [res1, res2] = await Promise.all([
      installAcademicFont({
        fontId: 'lxgw',
        userFontDir: tempFontsDir,
        fetchImpl: mockFetch,
      }),
      installAcademicFont({
        fontId: 'lxgw',
        userFontDir: tempFontsDir,
        fetchImpl: mockFetch,
      }),
    ]);
    assert.equal(fetchCount, 1);
    assert.equal(res1.installedPath, res2.installedPath);
    assert.equal(res1.font.installed, true);
    assert.equal(fs.existsSync(res1.installedPath), true);

    engine.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Batch 7 P2 hygiene: version SSOT sync, dead APP_ONLY tools removed, SKILL.md public tools & app_clear_paper_overlay verified', async () => {
  // 1. Verify PAPERREAD_VERSION matches package.json & plugin/plugin.json
  const pkgJson = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')
  ) as { version: string };
  const pluginJson = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'plugin', 'plugin.json'), 'utf8')
  ) as { version: string };
  assert.equal(PAPERREAD_VERSION, pkgJson.version);
  assert.equal(PAPERREAD_VERSION, pluginJson.version);

  // 2. Verify SKILL.md documents add_mark, open_paper_library, and resolve_wikilink
  const skillMd = fs.readFileSync(
    path.resolve(process.cwd(), 'plugin', 'skills', 'paper-read', 'SKILL.md'),
    'utf8'
  );
  assert.ok(skillMd.includes('add_mark'));
  assert.ok(skillMd.includes('open_paper_library'));
  assert.ok(skillMd.includes('resolve_wikilink'));

  // 3. Verify live MCP server via bin/paper-read-server.mjs launcher (exact mcp_config.json entrypoint!)
  const { root, vaultPath, dataDir } = makeTempWorkspace();
  const launcherEntry = path.resolve(
    process.cwd(),
    'plugin',
    'bin',
    'paper-read-server.mjs'
  );
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [launcherEntry, `--data-dir=${dataDir}`, `--vault=${vaultPath}`],
    stderr: 'pipe',
  });
  const client = new Client({ name: 'batch7-hygiene-test', version: PAPERREAD_VERSION });
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    const names = new Set(listed.tools.map((t) => t.name));

    for (const deadTool of [
      'app_upload_pdf',
      'app_get_translation_cache_stats',
      'app_clear_translation_cache',
      'app_get_settings',
      'app_poll_skill_job',
    ]) {
      assert.equal(
        names.has(deadTool),
        false,
        `Expected deprecated APP_ONLY tool "${deadTool}" to be removed`
      );
    }

    assert.equal(names.has('app_clear_paper_overlay'), true);
    assert.equal(names.has('add_mark'), true);
    assert.equal(names.has('open_paper_library'), true);
    assert.equal(names.has('resolve_wikilink'), true);
  } finally {
    await client.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Dark-mode overlay backing color exact CSS-filter match & dominant paper sampling', () => {
  // Pure white canvas through filter: invert(0.89) hue-rotate(180deg) contrast(1.06) brightness(0.95) -> rgb(21, 21, 21)
  const whiteDark = applyDarkPaperFilterRgb(255, 255, 255);
  assert.deepEqual(whiteDark, { r: 21, g: 21, b: 21 });
  assert.equal(DARK_PAPER_DEFAULT_BG, 'rgb(21, 21, 21)');

  const darkPaletteWhite = adaptRgbForPaperTheme(255, 255, 255, 'dark');
  assert.equal(darkPaletteWhite.bg, 'rgb(21, 21, 21)');
  assert.equal(darkPaletteWhite.isDarkBg, true);

  // Pale blue medical callout box preserves hue & dark luminance seamlessly
  const calloutDark = adaptRgbForPaperTheme(230, 240, 250, 'dark');
  assert.equal(calloutDark.bg, 'rgb(27, 35, 43)');
  assert.equal(calloutDark.isDarkBg, true);

  // Dark navy journal banner inverts to light blue with dark readable ink
  const bannerDark = adaptRgbForPaperTheme(20, 40, 80, 'dark');
  assert.equal(bannerDark.isDarkBg, false);
  assert.equal(bannerDark.fg, '#111827');

  // Dominant cluster sampler snaps to pure white even when 50% of perimeter hits dark glyph anti-aliasing
  const mixedSamples = [
    ...Array.from({ length: 8 }, () => ({ r: 255, g: 255, b: 255, lum: 255 })),
    ...Array.from({ length: 8 }, () => ({ r: 90, g: 90, b: 90, lum: 90 })),
  ];
  assert.deepEqual(pickDominantPaperSample(mixedSamples), { r: 255, g: 255, b: 255 });
});

test('Overlay layout fidelity: sub-paragraph & list splitting, true sourceLineHeight, and justified alignment', () => {
  // 1. Over-merged PaddleOCR region containing 3 bullet list items splits cleanly into 3 slices
  const listSpans: RawPageTextSpan[] = [
    { id: 1, text: '• First experimental finding with detailed metrics.', x: 0.08, y: 0.12, w: 0.38, h: 0.013, fontSize: 0.012 },
    { id: 2, text: '• Second experimental finding on validation cohort.', x: 0.08, y: 0.142, w: 0.38, h: 0.013, fontSize: 0.012 },
    { id: 3, text: '• Third experimental finding for clinical transfer.', x: 0.08, y: 0.164, w: 0.38, h: 0.013, fontSize: 0.012 },
  ];
  const listRes = extractPageOverlaySlices({
    pageNum: 2,
    spans: listSpans,
    paddleRegions: [
      {
        id: 'list-1',
        page: 2,
        order: 0,
        kind: 'paragraph',
        rawLabel: 'list',
        bbox: { x: 0.075, y: 0.115, w: 0.4, h: 0.068 },
        content: '• First... • Second... • Third...',
      },
    ],
  });
  assert.equal(listRes.slices.length, 3);
  assert.ok(listRes.slices[0].sourceText.startsWith('• First'));
  assert.ok(listRes.slices[1].sourceText.startsWith('• Second'));
  assert.ok(listRes.slices[2].sourceText.startsWith('• Third'));

  // 2. Over-merged structured abstract splits cleanly & preserves justified alignment + airy sourceLineHeight
  const mergedParaSpans: RawPageTextSpan[] = [
    { id: 10, text: 'BACKGROUND: Acute airway obstruction drives severe', x: 0.08, y: 0.24, w: 0.40, h: 0.013, fontSize: 0.012 },
    { id: 11, text: 'respiratory decline across pediatric asthma cohorts', x: 0.08, y: 0.2575, w: 0.40, h: 0.013, fontSize: 0.012 },
    { id: 12, text: 'requiring rapid biomarker stratification in practice.', x: 0.08, y: 0.275, w: 0.398, h: 0.013, fontSize: 0.012 },
    { id: 13, text: 'in clinical care.', x: 0.08, y: 0.2925, w: 0.14, h: 0.013, fontSize: 0.012 },
    { id: 14, text: 'METHODS: We enrolled 420 patients across six centers', x: 0.08, y: 0.312, w: 0.40, h: 0.013, fontSize: 0.012 },
    { id: 15, text: 'and quantified spatial proteomics over two years.', x: 0.08, y: 0.3295, w: 0.36, h: 0.013, fontSize: 0.012 },
  ];
  const mergedRes = extractPageOverlaySlices({
    pageNum: 2,
    spans: mergedParaSpans,
    paddleRegions: [
      {
        id: 'abs-1',
        page: 2,
        order: 1,
        kind: 'paragraph',
        rawLabel: 'text',
        bbox: { x: 0.075, y: 0.235, w: 0.41, h: 0.115 },
        content: 'BACKGROUND: ... METHODS: ...',
      },
    ],
  });
  assert.equal(mergedRes.slices.length, 2);
  assert.ok(mergedRes.slices[0].sourceText.startsWith('BACKGROUND:'));
  assert.ok(mergedRes.slices[1].sourceText.startsWith('METHODS:'));
  assert.equal(mergedRes.slices[0].textAlign, 'justify');
  assert.ok(
    typeof mergedRes.slices[0].sourceLineHeight === 'number' &&
      mergedRes.slices[0].sourceLineHeight >= 1.4
  );

  const airyFit = estimateInitialOverlayTypography({
    bbox: mergedRes.slices[0].bbox,
    avgLineHeight: mergedRes.slices[0].avgLineHeight,
    sourceFontSize: mergedRes.slices[0].sourceFontSize,
    sourceLineHeight: mergedRes.slices[0].sourceLineHeight,
    kind: 'paragraph',
    translationLength: 80,
    pageWidthPx: 800,
    pageHeightPx: 1100,
  });
  assert.ok(airyFit.lineHeight >= 1.4, `Expected airy lineHeight >= 1.4, got ${airyFit.lineHeight}`);
});

test('Figure sub-panel labels (Figure 1, Figure 2, Figure 1B, Figure 2B) & cross-page continuation', () => {
  assert.deepEqual(parseCanonicalRefLabel('Figure 1B. Kaplan-Meier survival curve'), {
    refKey: 'fig:1',
    label: 'Figure 1B',
  });
  assert.deepEqual(parseCanonicalRefLabel('Fig. 2 (B): Sensitivity analysis across subgroups'), {
    refKey: 'fig:2',
    label: 'Figure 2B',
  });
  assert.deepEqual(parseCanonicalRefLabel('Extended Data Fig. 3C | Spatial proteomic map'), {
    refKey: 'ext-fig:3',
    label: 'Extended Data Fig. 3C',
  });
  assert.deepEqual(parseCanonicalRefLabel('Supplementary Fig. S2B. ROC curve comparison'), {
    refKey: 'supp-fig:s2',
    label: 'Supplementary Fig. S2B',
  });
  assert.deepEqual(parseCanonicalRefLabel('Figure 2B–D. Longitudinal cytokine trajectories'), {
    refKey: 'fig:2',
    label: 'Figure 2B–D',
  });
  // Must NOT misparse English article "A" after space as sub-panel A
  assert.deepEqual(parseCanonicalRefLabel('Figure 1 A schematic overview of the pipeline'), {
    refKey: 'fig:1',
    label: 'Figure 1',
  });

  // Retroactive display label upgrade for already-persisted layout.json v2 regions
  assert.equal(
    formatFigureDisplayLabel({
      kind: 'figure',
      label: 'Figure 2',
      caption: 'Figure 2B. Heatmap of differential gene expression.',
    }),
    'Figure 2B'
  );
  assert.equal(
    formatFigureDisplayLabel({
      kind: 'figure',
      label: 'Figure 1',
      caption: 'Figure 1 (continued). (B) Subgroup survival curve.',
    }),
    'Figure 1B'
  );
  assert.equal(
    formatFigureDisplayLabel({
      kind: 'figure',
      label: 'Figure 1',
      caption: 'Figure 1. (A) Architecture overview. (B) Ablation results.',
    }),
    'Figure 1'
  );

  // normalizePaperLayout: same-page Figure 1A & Figure 1B + cross-page Figure 2B continuation
  const subPanelLayout = normalizePaperLayout({
    version: 1,
    paperId: 'papers/mock-panels',
    provider: 'baidu-aistudio-paddleocr',
    model: 'PaddleOCR-VL-1.5',
    parsedAt: new Date().toISOString(),
    pageCount: 3,
    summary: { figures: 4, tables: 0, formulas: 0, headings: 0, paragraphs: 4 },
    regions: [
      {
        id: 'p1-img-1',
        page: 1,
        order: 1,
        kind: 'figure',
        rawLabel: 'image',
        bbox: { x: 0.08, y: 0.08, w: 0.38, h: 0.3 },
        content: '',
      },
      {
        id: 'p1-cap-1a',
        page: 1,
        order: 2,
        kind: 'caption',
        rawLabel: 'figure_title',
        bbox: { x: 0.08, y: 0.39, w: 0.38, h: 0.04 },
        content: 'Figure 1A. Baseline cohort distribution.',
      },
      {
        id: 'p1-img-2',
        page: 1,
        order: 3,
        kind: 'figure',
        rawLabel: 'image',
        bbox: { x: 0.52, y: 0.08, w: 0.38, h: 0.3 },
        content: '',
      },
      {
        id: 'p1-cap-1b',
        page: 1,
        order: 4,
        kind: 'caption',
        rawLabel: 'figure_title',
        bbox: { x: 0.52, y: 0.39, w: 0.38, h: 0.04 },
        content: 'Figure 1B. Post-treatment response curve.',
      },
      // Page 2: Figure 2 with panel A marker
      {
        id: 'p2-panel-a',
        page: 2,
        order: 1,
        kind: 'paragraph',
        rawLabel: 'text',
        bbox: { x: 0.08, y: 0.08, w: 0.025, h: 0.022 },
        content: 'A',
      },
      {
        id: 'p2-img-1',
        page: 2,
        order: 2,
        kind: 'figure',
        rawLabel: 'image',
        bbox: { x: 0.1, y: 0.09, w: 0.78, h: 0.42 },
        content: '',
      },
      {
        id: 'p2-cap-2',
        page: 2,
        order: 3,
        kind: 'caption',
        rawLabel: 'figure_title',
        bbox: { x: 0.1, y: 0.53, w: 0.78, h: 0.05 },
        content: 'Figure 2. Multi-page clinical outcomes plate.',
      },
      // Page 3: continuation panel B (no caption on page 3, marker B labeled as text)
      {
        id: 'p3-panel-b',
        page: 3,
        order: 1,
        kind: 'paragraph',
        rawLabel: 'text',
        bbox: { x: 0.08, y: 0.08, w: 0.025, h: 0.022 },
        content: 'B',
      },
      {
        id: 'p3-img-1',
        page: 3,
        order: 2,
        kind: 'figure',
        rawLabel: 'image',
        bbox: { x: 0.1, y: 0.09, w: 0.78, h: 0.42 },
        content: '',
      },
    ],
  });

  const figs = subPanelLayout.regions.filter((r) => r.kind === 'figure');
  assert.equal(figs.length, 4);
  assert.deepEqual(
    figs.map((f) => f.label),
    ['Figure 1A', 'Figure 1B', 'Figure 2A', 'Figure 2B']
  );
});
