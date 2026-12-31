import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  NoteDocument,
  PaperChatMessage,
  PaperChatQuote,
  PaperChatThread,
  PluginSettings,
} from '../shared/types.js';
import { runAiCompletion } from './ai-engine.js';
import { KeyedMutex, writeFileAtomicSync } from './fs-atomic.js';
import type { VaultEngine } from './vault.js';

export class PaperChatStore {
  private vaultPath: string;
  private readonly mutex = new KeyedMutex();
  private readonly epochs = new Map<string, number>();
  private readonly redirectMap = new Map<string, string>();

  constructor(vaultPath: string) {
    this.vaultPath = vaultPath;
  }

  switchVault(nextVaultPath: string): void {
    this.vaultPath = nextVaultPath;
    this.epochs.clear();
    this.redirectMap.clear();
  }

  private getChatsDir(): string {
    return path.join(this.vaultPath, '.paperread', 'chats');
  }

  private getThreadPath(paperId: string): string {
    const hash = crypto.createHash('sha256').update(paperId).digest('hex').slice(0, 20);
    return path.join(this.getChatsDir(), `${hash}.json`);
  }

  /**
   * Follow any in-session folder/paper rename chain so an in-flight AI completion
   * started before a folder move still lands on the paper's new paperId.
   */
  resolveCurrentId(paperId: string): string {
    let cur = paperId;
    const visited = new Set<string>();
    while (this.redirectMap.has(cur) && !visited.has(cur)) {
      visited.add(cur);
      cur = this.redirectMap.get(cur)!;
    }
    return cur;
  }

  getEpoch(paperId: string): number {
    const canonical = this.resolveCurrentId(paperId);
    return this.epochs.get(canonical) ?? 0;
  }

  private bumpEpoch(paperId: string): void {
    const canonical = this.resolveCurrentId(paperId);
    this.epochs.set(canonical, (this.epochs.get(canonical) ?? 0) + 1);
  }

  getThread(paperId: string): PaperChatThread {
    const canonical = this.resolveCurrentId(paperId);
    const file = this.getThreadPath(canonical);
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as PaperChatThread;
        if (parsed && Array.isArray(parsed.messages)) {
          return {
            paperId: canonical,
            updatedAt: parsed.updatedAt || new Date().toISOString(),
            messages: parsed.messages.slice(-60),
          };
        }
      } catch {
        // fall through to clean thread
      }
    }
    return {
      paperId: canonical,
      updatedAt: new Date().toISOString(),
      messages: [],
    };
  }

  saveThread(thread: PaperChatThread): PaperChatThread {
    const canonical = this.resolveCurrentId(thread.paperId);
    const dir = this.getChatsDir();
    fs.mkdirSync(dir, { recursive: true });
    const normalized: PaperChatThread = {
      paperId: canonical,
      updatedAt: new Date().toISOString(),
      messages: thread.messages.slice(-60),
    };
    writeFileAtomicSync(
      this.getThreadPath(canonical),
      JSON.stringify(normalized, null, 2)
    );
    return normalized;
  }

  /**
   * Append a completed Q&A turn atomically on top of the latest persisted thread.
   * If `clearThread` was called while the LLM request was in flight (`epoch` mismatch),
   * drops the stale pre-clear turn instead of resurrecting cleared history.
   */
  async appendMessagesIfEpochMatches(
    paperId: string,
    expectedEpoch: number,
    newMessages: PaperChatMessage[]
  ): Promise<{ thread: PaperChatThread; appended: boolean }> {
    const canonical = this.resolveCurrentId(paperId);
    return this.mutex.runExclusive(`chat:${canonical}`, () => {
      const targetId = this.resolveCurrentId(canonical);
      if (this.getEpoch(targetId) !== expectedEpoch) {
        return { thread: this.getThread(targetId), appended: false };
      }
      const latest = this.getThread(targetId);
      const saved = this.saveThread({
        paperId: targetId,
        updatedAt: new Date().toISOString(),
        messages: [...latest.messages, ...newMessages],
      });
      return { thread: saved, appended: true };
    });
  }

  clearThread(paperId: string): PaperChatThread {
    const canonical = this.resolveCurrentId(paperId);
    this.bumpEpoch(canonical);
    const file = this.getThreadPath(canonical);
    if (fs.existsSync(file)) {
      try {
        fs.unlinkSync(file);
      } catch {
        // ignore
      }
    }
    return {
      paperId: canonical,
      updatedAt: new Date().toISOString(),
      messages: [],
    };
  }

  /**
   * Migrate a per-paper chat thread when a paper moves folders or its parent folder is renamed.
   */
  migrateThread(oldPaperId: string, newPaperId: string): void {
    if (!oldPaperId || !newPaperId || oldPaperId === newPaperId) return;
    const oldFile = this.getThreadPath(oldPaperId);
    const newFile = this.getThreadPath(newPaperId);

    const prevEpoch = this.epochs.get(oldPaperId);
    if (prevEpoch !== undefined) {
      this.epochs.set(newPaperId, Math.max(prevEpoch, this.epochs.get(newPaperId) ?? 0));
      this.epochs.delete(oldPaperId);
    }
    // Update redirect chain (and collapse any A -> B when B -> C happens)
    for (const [k, v] of this.redirectMap.entries()) {
      if (v === oldPaperId) {
        this.redirectMap.set(k, newPaperId);
      }
    }
    this.redirectMap.delete(newPaperId);
    this.redirectMap.set(oldPaperId, newPaperId);

    if (!fs.existsSync(oldFile)) return;

    try {
      const oldParsed = JSON.parse(fs.readFileSync(oldFile, 'utf8')) as PaperChatThread;
      const oldMsgs = Array.isArray(oldParsed?.messages) ? oldParsed.messages : [];
      let nextMsgs = oldMsgs;

      if (fs.existsSync(newFile)) {
        try {
          const newParsed = JSON.parse(fs.readFileSync(newFile, 'utf8')) as PaperChatThread;
          if (Array.isArray(newParsed?.messages) && newParsed.messages.length > 0) {
            nextMsgs = PaperChatStore.dedupAndSortMessages([
              ...oldMsgs,
              ...newParsed.messages,
            ]);
          }
        } catch {
          // overwrite corrupt destination with valid old thread
        }
      }

      if (nextMsgs.length > 0) {
        fs.mkdirSync(this.getChatsDir(), { recursive: true });
        writeFileAtomicSync(
          newFile,
          JSON.stringify(
            {
              paperId: newPaperId,
              updatedAt: oldParsed?.updatedAt || new Date().toISOString(),
              messages: nextMsgs.slice(-60),
            } satisfies PaperChatThread,
            null,
            2
          )
        );
      }
      fs.unlinkSync(oldFile);
    } catch {
      // Non-fatal if old chat file was unreadable
    }
  }

  /**
   * Merge chat histories from duplicate papers into `keepPaperId` and clean up duplicate chat files.
   */
  mergeThreads(keepPaperId: string, duplicatePaperIds: string[]): PaperChatThread {
    const uniqueDups = Array.from(new Set(duplicatePaperIds)).filter(
      (id) => Boolean(id) && id !== keepPaperId
    );
    const baseThread = this.getThread(keepPaperId);
    const collected: PaperChatMessage[] = [...baseThread.messages];
    let touched = false;

    for (const dupId of uniqueDups) {
      const dupFile = this.getThreadPath(dupId);
      this.redirectMap.set(dupId, keepPaperId);
      if (!fs.existsSync(dupFile)) continue;
      touched = true;
      try {
        const parsed = JSON.parse(fs.readFileSync(dupFile, 'utf8')) as PaperChatThread;
        if (Array.isArray(parsed?.messages) && parsed.messages.length > 0) {
          collected.push(...parsed.messages);
        }
      } catch {
        // ignore broken dup file
      }
      try {
        fs.unlinkSync(dupFile);
      } catch {
        // ignore
      }
    }

    if (!touched) return baseThread;
    const merged = PaperChatStore.dedupAndSortMessages(collected);
    if (merged.length === 0) return baseThread;
    return this.saveThread({
      paperId: keepPaperId,
      updatedAt: new Date().toISOString(),
      messages: merged,
    });
  }

  private static dedupAndSortMessages(messages: PaperChatMessage[]): PaperChatMessage[] {
    const seen = new Set<string>();
    const out: PaperChatMessage[] = [];
    for (const m of messages) {
      if (!m || typeof m.content !== 'string') continue;
      const fp = m.id
        ? `id:${m.id}`
        : `body:${m.role}:${m.createdAt || ''}:${m.content.trim()}`;
      if (seen.has(fp)) continue;
      seen.add(fp);
      out.push(m);
    }
    return out.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
  }
}

function buildPageRangeForFocus(
  focusPage: number | undefined,
  totalPages: number
): string {
  if (totalPages <= 0) return '1';
  const cur = Math.max(1, Math.min(totalPages, focusPage || 1));
  const pages = new Set<number>();
  pages.add(1);
  if (cur > 1) pages.add(cur - 1);
  pages.add(cur);
  if (cur < totalPages) pages.add(cur + 1);
  return Array.from(pages)
    .sort((a, b) => a - b)
    .join(',');
}

export async function askPaperChat(params: {
  vault: VaultEngine;
  settings: PluginSettings;
  chatStore: PaperChatStore;
  paperId: string;
  question: string;
  currentPage?: number;
  quote?: PaperChatQuote;
}): Promise<{
  thread: PaperChatThread;
  replyMessage: PaperChatMessage;
  providerUsed: string;
}> {
  const { vault, settings, chatStore, paperId, question, currentPage, quote } = params;
  const cleanQuestion = question.trim();
  if (!cleanQuestion) {
    throw new Error('请输入要提问的内容。');
  }

  const paper = vault.getPaper(paperId);
  if (!paper) {
    throw new Error(`Paper not found: ${paperId}`);
  }

  const focusPage = quote?.page || currentPage || 1;
  const contextParts: string[] = [
    `Paper ID: ${paper.paperId}`,
    `Title: ${paper.title}`,
    paper.titleZh ? `Title (ZH): ${paper.titleZh}` : '',
    paper.authors.length ? `Authors: ${paper.authors.slice(0, 6).join(', ')}` : '',
    paper.year ? `Year: ${paper.year}` : '',
    paper.venue ? `Venue: ${paper.venue}` : '',
    paper.abstract ? `Abstract:\n${paper.abstract.slice(0, 1600)}` : '',
  ].filter(Boolean);

  // Include parsed visuals outline (compact 1-line per visual)
  const layout = vault.getPaperLayout(paperId);
  if (layout && layout.regions.length > 0) {
    const visuals = layout.regions
      .filter((r) => r.kind === 'figure' || r.kind === 'table')
      .slice(0, 20)
      .map(
        (r) =>
          `- [${r.id}] p.${r.page} ${r.label || r.kind}: ${(r.caption || r.content || '')
            .replace(/\s+/g, ' ')
            .slice(0, 160)}`
      );
    if (visuals.length > 0) {
      contextParts.push(`Parsed Figures & Tables:\n${visuals.join('\n')}`);
    }
    if (quote?.regionId) {
      const reg = layout.regions.find((r) => r.id === quote.regionId);
      if (reg) {
        const regDetail = [reg.caption, reg.content].filter(Boolean).join('\n').slice(0, 2200);
        if (regDetail) {
          contextParts.push(
            `Focused Region Detail (${reg.label || reg.id}, p.${reg.page}):\n${regDetail}`
          );
        }
      }
    }
  }

  // Include focused page + neighbors (bounded to ~12k chars for speed & zero bloat)
  if (paper.hasPdf && paper.pageCount > 0) {
    try {
      const range = buildPageRangeForFocus(focusPage, paper.pageCount);
      const pagesRes = vault.readPaperPages(paperId, range);
      let budget = 12_000;
      const pageBlocks: string[] = [];
      for (const p of pagesRes.pages) {
        if (budget <= 400) break;
        const text = p.text.slice(0, Math.min(4_500, budget));
        pageBlocks.push(`=== [p.${p.pageNum}] ===\n${text}`);
        budget -= text.length;
      }
      if (pageBlocks.length > 0) {
        contextParts.push(`Relevant Paper Pages (around p.${focusPage}):\n${pageBlocks.join('\n\n')}`);
      }
    } catch {
      // ignore if PDF text unreadable
    }
  }

  // Sliding window of recent conversation turns (last 6 messages, <= 5000 chars)
  const startEpoch = chatStore.getEpoch(paperId);
  const existingThread = chatStore.getThread(paperId);
  const recentTurns = existingThread.messages.slice(-6);
  let historyBlock = '';
  if (recentTurns.length > 0) {
    let histBudget = 5_000;
    const lines: string[] = [];
    for (const m of recentTurns) {
      const prefix = m.role === 'user' ? 'User' : 'Assistant';
      const qNote = m.quote
        ? ` [quoting p.${m.quote.page}${m.quote.regionLabel ? ` ${m.quote.regionLabel}` : ''}: "${m.quote.text.slice(0, 140)}"]`
        : '';
      const snippet = `${prefix}${qNote}: ${m.content.slice(0, 900)}`;
      if (histBudget - snippet.length < 0 && lines.length > 0) break;
      lines.push(snippet);
      histBudget -= snippet.length;
    }
    historyBlock = `Recent Conversation History:\n${lines.join('\n\n')}`;
  }

  const quoteBlock = quote
    ? [
        `User's Selected Excerpt (p.${quote.page}${quote.regionLabel ? ` · ${quote.regionLabel}` : ''}):`,
        `"""\n${quote.text.slice(0, 1800)}\n"""`,
      ].join('\n')
    : `User is currently viewing: p.${focusPage}`;

  const systemPrompt = [
    'You are PaperRead\'s inline academic reading assistant sitting directly beside the PDF.',
    'Answer the researcher\'s question directly, concisely, and accurately in Chinese (preserving standard English technical terms, symbols, and formulas).',
    'Rules:',
    '- Ground every claim and number strictly in the provided paper excerpts; if a detail is not present in the visible pages, state so plainly rather than fabricating.',
    '- Cite exact page numbers inline as clickable Markdown links `[p.N](paperread://jump?page=N)`.',
    '- Use `$...$` for inline math and `$$...$$` for display equations when clarifying formulas.',
    '- Skip filler openings ("好的", "这是一个很好的问题") and repetitive wrap-up summaries — start straight with the answer.',
  ].join('\n');

  const userPrompt = [
    contextParts.join('\n\n'),
    historyBlock,
    quoteBlock,
    `User Question:\n${cleanQuestion}`,
  ]
    .filter(Boolean)
    .join('\n\n---\n\n');

  const completion = await runAiCompletion({
    settings,
    systemPrompt,
    userPrompt,
    shortDirective:
      'Read the paper context, selected excerpt, and user question on stdin, then answer concisely in Chinese Markdown with [p.N](paperread://jump?page=N) citations.',
    timeoutMs: 90_000,
  });

  const now = new Date().toISOString();
  const userMsg: PaperChatMessage = {
    id: `msg-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}-u`,
    role: 'user',
    content: cleanQuestion,
    ...(quote ? { quote } : {}),
    createdAt: now,
  };
  const replyMsg: PaperChatMessage = {
    id: `msg-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}-a`,
    role: 'assistant',
    content: completion.text.trim(),
    providerUsed: completion.providerLabel,
    createdAt: new Date().toISOString(),
  };

  const { thread: saved } = await chatStore.appendMessagesIfEpochMatches(
    paperId,
    startEpoch,
    [userMsg, replyMsg]
  );

  return {
    thread: saved,
    replyMessage: replyMsg,
    providerUsed: completion.providerLabel,
  };
}

export async function saveChatAsQaNote(params: {
  vault: VaultEngine;
  chatStore: PaperChatStore;
  paperId: string;
  title?: string;
}): Promise<NoteDocument> {
  const { vault, chatStore, paperId, title } = params;
  const paper = vault.getPaper(paperId);
  if (!paper) {
    throw new Error(`Paper not found: ${paperId}`);
  }
  const thread = chatStore.getThread(paperId);
  if (thread.messages.length === 0) {
    throw new Error('当前对话为空，无法生成问答笔记。');
  }

  const displayTitle = (paper.titleZh || paper.title).slice(0, 40);
  const noteTitle = title?.trim() || `${displayTitle} · 阅读问答`;
  const lines: string[] = [`# ${noteTitle}`, ''];
  lines.push(
    `> 关联论文：[[${paper.paperId}|${paper.titleZh || paper.title}]]${paper.year ? ` (${paper.year})` : ''}`
  );
  lines.push('');

  let qIndex = 0;
  for (const msg of thread.messages) {
    if (msg.role === 'user') {
      qIndex++;
      lines.push(`## Q${qIndex}: ${msg.content.replace(/\s+/g, ' ').slice(0, 120)}`);
      if (msg.quote) {
        lines.push(
          `> ${msg.quote.text.replace(/\s+/g, ' ').slice(0, 320)} [p.${msg.quote.page}](paperread://jump?paper=${encodeURIComponent(paper.paperId)}&page=${msg.quote.page})`
        );
      }
      lines.push('');
    } else {
      // Rewrite single-paper jump links to include paper= so links also work from cross-paper notes
      const rewritten = msg.content.replace(
        /\(paperread:\/\/jump\?page=(\d+)\)/g,
        `(paperread://jump?paper=${encodeURIComponent(paper.paperId)}&page=$1)`
      );
      lines.push(rewritten, '');
    }
  }

  return vault.createVaultNote({
    title: noteTitle,
    kind: 'qa',
    papers: [paper.paperId],
    tags: paper.tags.slice(0, 4),
    content: lines.join('\n').trim(),
  });
}

export const WORKBENCH_CHAT_THREAD_ID = '__workbench__';

export async function askWorkbenchChat(params: {
  vault: VaultEngine;
  settings: PluginSettings;
  chatStore: PaperChatStore;
  question: string;
  paperIds?: string[];
}): Promise<{
  thread: PaperChatThread;
  replyMessage: PaperChatMessage;
  providerUsed: string;
}> {
  const { vault, settings, chatStore, question, paperIds = [] } = params;
  const cleanQuestion = question.trim();
  if (!cleanQuestion) {
    throw new Error('请输入要提问的内容。');
  }

  const attachedPapers = paperIds
    .slice(0, 8)
    .map((id) => vault.getPaper(id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p));

  const contextBlocks: string[] = [];
  if (attachedPapers.length > 0) {
    for (const p of attachedPapers) {
      const parts = [
        `### Paper: ${p.title}${p.titleZh ? ` / ${p.titleZh}` : ''} (${p.paperId})`,
        p.authors.length ? `Authors: ${p.authors.slice(0, 5).join(', ')}` : '',
        p.year || p.venue ? `Meta: ${[p.year, p.venue].filter(Boolean).join(' · ')}` : '',
        p.abstract ? `Abstract: ${p.abstract.slice(0, 1200)}` : '',
      ].filter(Boolean);
      const excerpt = vault.readPaperPages(p.paperId, '1,2');
      if (excerpt.pages.length > 0) {
        parts.push(
          excerpt.pages
            .map((pg) => `[p.${pg.pageNum}]\n${pg.text.slice(0, 2200)}`)
            .join('\n\n')
        );
      }
      contextBlocks.push(parts.join('\n'));
    }
  } else {
    // Lightweight vault overview so free-form questions still know what papers exist
    const allPapers = vault.listPapers().slice(0, 30);
    if (allPapers.length > 0) {
      contextBlocks.push(
        `Vault Papers Overview (${allPapers.length} shown):\n` +
          allPapers
            .map(
              (p) =>
                `- [${p.paperId}] ${p.title}${p.titleZh ? ` (${p.titleZh})` : ''}${p.year ? ` · ${p.year}` : ''}`
            )
            .join('\n')
      );
    }
  }

  const startEpoch = chatStore.getEpoch(WORKBENCH_CHAT_THREAD_ID);
  const prevThread = chatStore.getThread(WORKBENCH_CHAT_THREAD_ID);
  const recentHistory = prevThread.messages.slice(-8);
  const historyBlock =
    recentHistory.length > 0
      ? recentHistory
          .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 800)}`)
          .join('\n\n')
      : '';

  const systemPrompt = `You are PaperRead's unified academic research assistant.
Answer concisely, accurately, and in clear Simplified Chinese (unless the user writes in English).
Ground every factual claim in the attached paper context when papers are provided; cite pages using [p.N](paperread://jump?paper=<paperId>&page=N) when referencing a specific paper page.
Never fabricate numbers or citations not present in the provided context.`;

  const userPrompt = [
    contextBlocks.length > 0 ? `=== Vault / Attached Papers Context ===\n${contextBlocks.join('\n\n')}` : '',
    historyBlock ? `=== Recent Conversation ===\n${historyBlock}` : '',
    `=== User Question ===\n${cleanQuestion}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const completion = await runAiCompletion({
    settings,
    systemPrompt,
    userPrompt,
    shortDirective:
      'Read the attached paper context and user question on stdin, then answer concisely in Chinese Markdown with [p.N](paperread://jump?paper=<paperId>&page=N) citations.',
    timeoutMs: 90_000,
  });

  const now = new Date().toISOString();
  const userMsg: PaperChatMessage = {
    id: `u-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    role: 'user',
    content: cleanQuestion,
    createdAt: now,
  };
  const replyMessage: PaperChatMessage = {
    id: `a-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    role: 'assistant',
    content: completion.text.trim(),
    providerUsed: completion.providerLabel,
    createdAt: new Date().toISOString(),
  };

  const { thread: nextThread } = await chatStore.appendMessagesIfEpochMatches(
    WORKBENCH_CHAT_THREAD_ID,
    startEpoch,
    [userMsg, replyMessage]
  );

  return {
    thread: nextThread,
    replyMessage,
    providerUsed: completion.providerLabel,
  };
}
