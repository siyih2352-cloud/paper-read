import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import {
  Bold,
  BookOpen,
  Check,
  Code,
  ExternalLink,
  FileCode2,
  FilePlus2,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  ListOrdered,
  MapPin,
  Minus,
  Paperclip,
  Pilcrow,
  Plus,
  Quote,
  RefreshCw,
  Save,
  Strikethrough,
  Unlink,
  X,
} from 'lucide-react';
import type {
  NoteDocument,
  NoteKind,
  PaperLayout,
  PaperRecord,
  PaperRegion,
  ReadingState,
  VaultNoteSummary,
} from '../../shared/types';
import { NOTE_KIND_META, NOTE_KIND_ORDER } from '../../shared/skills';
import type { HostCapabilitiesSummary, PaperReadHostBridge } from '../lib/mcp';
import { renderPdfRegionCrop } from '../lib/pdfCrop';
import {
  joinFrontmatter,
  markdownBodyToRichHtml,
  richHtmlToMarkdownBody,
  splitFrontmatter,
} from '../lib/richMarkdown';

interface NotesPanelProps {
  paper?: PaperRecord;
  currentPage?: number;
  pdfDoc?: pdfjsLib.PDFDocumentProxy | null;
  layout?: PaperLayout | null;
  notePath?: string; // Standalone vault note path
  initialLinkedNotePath?: string | null; // Optional linked note to focus when viewing a paper
  allPapers: PaperRecord[];
  allNotes: VaultNoteSummary[];
  bridge: PaperReadHostBridge;
  caps: HostCapabilitiesSummary;
  externalVersion: number;
  onJumpToPage?: (page: number, markId?: string) => void;
  onOpenPaper: (paperId: string, page?: number, markId?: string) => void;
  onOpenVaultNote: (notePath: string) => void;
  onPaperUpdated?: (paper: PaperRecord) => void;
  onNotesChanged?: () => Promise<void> | void;
  onRegisterFlush?: (flushFn: (() => Promise<void>) | null) => void;
  onToast: (msg: string) => void;
}

interface ActiveFormatState {
  block: 'p' | 'h1' | 'h2' | 'h3' | 'blockquote';
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  ul: boolean;
  ol: boolean;
}

const DEFAULT_FORMAT_STATE: ActiveFormatState = {
  block: 'p',
  bold: false,
  italic: false,
  strike: false,
  code: false,
  ul: false,
  ol: false,
};

function findClosestBlockElement(
  node: Node | null,
  root: HTMLElement
): HTMLElement | null {
  let cur: Node | null = node;
  while (cur && cur !== root) {
    if (cur.nodeType === Node.ELEMENT_NODE) {
      const tag = (cur as HTMLElement).tagName.toLowerCase();
      if (/^(p|div|h1|h2|h3|h4|li|blockquote)$/.test(tag)) {
        return cur as HTMLElement;
      }
    }
    cur = cur.parentNode;
  }
  return null;
}

export const NotesPanel: React.FC<NotesPanelProps> = ({
  paper,
  currentPage = 1,
  pdfDoc,
  layout,
  notePath,
  initialLinkedNotePath,
  allPapers,
  allNotes,
  bridge,
  caps,
  externalVersion,
  onJumpToPage,
  onOpenPaper,
  onOpenVaultNote,
  onPaperUpdated,
  onNotesChanged,
  onRegisterFlush,
  onToast,
}) => {
  const [selectedSubNotePath, setSelectedSubNotePath] = useState<string | null>(
    initialLinkedNotePath || null
  );
  const [doc, setDoc] = useState<NoteDocument | null>(null);
  const [draft, setDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editorMode, setEditorMode] = useState<'rich' | 'source'>('rich');
  const [richSyncNonce, setRichSyncNonce] = useState(0);
  const [activeFmt, setActiveFmt] = useState<ActiveFormatState>(DEFAULT_FORMAT_STATE);
  const [tagInput, setTagInput] = useState('');
  const [addingTag, setAddingTag] = useState(false);
  const [lightboxImg, setLightboxImg] = useState<{
    src: string;
    caption: string;
    paperId?: string;
    page?: number;
  } | null>(null);

  // Multi-note creation / linking inline popovers
  const [showCreateLinked, setShowCreateLinked] = useState(false);
  const [newLinkedTitle, setNewLinkedTitle] = useState('');
  const [newLinkedKind, setNewLinkedKind] = useState<NoteKind>('general');
  const [creatingLinked, setCreatingLinked] = useState(false);

  const [showLinkExisting, setShowLinkExisting] = useState(false);
  const [linkFilter, setLinkFilter] = useState('');

  const [showLinkPaperPicker, setShowLinkPaperPicker] = useState(false);
  const [paperLinkFilter, setPaperLinkFilter] = useState('');

  const wrapRef = useRef<HTMLDivElement>(null);
  const richEditorRef = useRef<HTMLDivElement>(null);
  const frontmatterRef = useRef<string>('');
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const revisionRef = useRef<string>('');
  revisionRef.current = doc?.revision || '';
  const pendingSaveRef = useRef<{
    dirty: boolean;
    content: string;
    revision?: string;
    paperId?: string;
    notePath?: string | null;
  }>({ dirty: false, content: '' });
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const prevTargetKeyRef = useRef<string>('');
  const lastExternalVersionRef = useRef<number>(externalVersion);

  // Sync external initialLinkedNotePath (e.g. from open_paper_reader after skill finishes)
  useEffect(() => {
    if (paper) {
      setSelectedSubNotePath(initialLinkedNotePath || null);
    }
  }, [paper?.paperId, initialLinkedNotePath]);

  const linkedNotesForPaper = useMemo(() => {
    if (!paper) return [];
    return allNotes.filter((n) => n.papers.includes(paper.paperId));
  }, [allNotes, paper]);

  // Effective note target: standalone vault notePath, or selected linked note inside paper view, or paper's NOTES.md
  const effectiveVaultNotePath = paper ? selectedSubNotePath : notePath || null;
  const isViewingPrimaryPaperNote = Boolean(paper && !selectedSubNotePath);

  const hydrateRichCanvasFromMarkdown = useCallback(
    (md: string, links: NoteDocument['links'] | undefined) => {
      const { frontmatter, body } = splitFrontmatter(md);
      frontmatterRef.current = frontmatter;
      if (richEditorRef.current) {
        richEditorRef.current.innerHTML = markdownBodyToRichHtml(body, links || []);
      }
      setRichSyncNonce((n) => n + 1);
    },
    []
  );

  const loadNote = useCallback(
    async (silent = false) => {
      try {
        const args = effectiveVaultNotePath
          ? { note_path: effectiveVaultNotePath }
          : paper
            ? { paper_id: paper.paperId }
            : null;
        if (!args) return;
        const loaded = await bridge.callTool<NoteDocument>('read_note', args);
        if (silent && dirtyRef.current) {
          return;
        }
        if (!silent || loaded.revision !== revisionRef.current) {
          revisionRef.current = loaded.revision;
          pendingSaveRef.current = {
            dirty: false,
            content: loaded.content,
            revision: loaded.revision,
            paperId: paper?.paperId,
            notePath: effectiveVaultNotePath,
          };
          setDoc(loaded);
          setDraft(loaded.content);
          setDirty(false);
          const { frontmatter } = splitFrontmatter(loaded.content);
          frontmatterRef.current = frontmatter;
          if (editorMode === 'rich') {
            requestAnimationFrame(() => {
              hydrateRichCanvasFromMarkdown(loaded.content, loaded.links);
            });
          }
        }
      } catch (err) {
        if (!silent) {
          onToast(`读取笔记失败：${err instanceof Error ? err.message : String(err)}`);
        }
      }
    },
    [paper, effectiveVaultNotePath, bridge, onToast, editorMode, hydrateRichCanvasFromMarkdown]
  );

  // Serialized disk writer that also works on unmount or pre-append flush without revision races
  const persistNoteSnapshot = useCallback(
    (
      snap: {
        content: string;
        revision?: string;
        paperId?: string;
        notePath?: string | null;
      },
      options?: { silent?: boolean; updateState?: boolean }
    ): Promise<void> => {
      if (!snap.notePath && !snap.paperId) return Promise.resolve();
      const targetKey = snap.notePath ? `note:${snap.notePath}` : `paper:${snap.paperId}`;
      const updateState = options?.updateState !== false;

      const nextJob = saveChainRef.current.then(async () => {
        if (updateState) setSaving(true);
        try {
          const curTargetKey = effectiveVaultNotePath
            ? `note:${effectiveVaultNotePath}`
            : paper
              ? `paper:${paper.paperId}`
              : '';
          const expectedRev =
            curTargetKey === targetKey && revisionRef.current
              ? revisionRef.current
              : snap.revision;

          const args: Record<string, unknown> = {
            mode: 'replace',
            content: snap.content,
            ...(expectedRev ? { expected_revision: expectedRev } : {}),
          };
          if (snap.notePath) args.note_path = snap.notePath;
          else if (snap.paperId) args.paper_id = snap.paperId;

          let updated: NoteDocument;
          try {
            updated = await bridge.callTool<NoteDocument>('update_note', args);
          } catch (err) {
            // If an external append changed revision mid-flight, re-read and retry without losing user's draft
            const msg = err instanceof Error ? err.message : String(err);
            if (!msg.includes('Revision conflict')) throw err;
            const latestOnDisk = await bridge.callTool<NoteDocument>(
              'read_note',
              snap.notePath
                ? { note_path: snap.notePath }
                : { paper_id: snap.paperId! }
            );
            updated = await bridge.callTool<NoteDocument>('update_note', {
              ...(snap.notePath
                ? { note_path: snap.notePath }
                : { paper_id: snap.paperId }),
              mode: 'replace',
              content: snap.content,
              expected_revision: latestOnDisk.revision,
            });
          }

          if (curTargetKey === targetKey) {
            revisionRef.current = updated.revision;
            if (pendingSaveRef.current.content === snap.content) {
              pendingSaveRef.current.dirty = false;
              pendingSaveRef.current.revision = updated.revision;
            }
            if (updateState) {
              setDoc(updated);
              if (pendingSaveRef.current.content === snap.content) {
                setDirty(false);
              }
            }
          }
          await onNotesChanged?.();
        } catch (err) {
          if (!options?.silent) {
            onToast(`保存笔记失败：${err instanceof Error ? err.message : String(err)}`);
          }
        } finally {
          if (updateState) setSaving(false);
        }
      });

      saveChainRef.current = nextJob.catch(() => {});
      return nextJob;
    },
    [effectiveVaultNotePath, paper, bridge, onNotesChanged, onToast]
  );

  const flushPendingSave = useCallback(
    async (opts?: { silent?: boolean; updateState?: boolean }) => {
      // If currently in rich mode and DOM has un-synced edits, sync first
      if (pendingSaveRef.current.dirty) {
        const snap = { ...pendingSaveRef.current };
        pendingSaveRef.current.dirty = false;
        await persistNoteSnapshot(snap, opts);
      } else {
        await saveChainRef.current;
      }
    },
    [persistNoteSnapshot]
  );

  // Register flush callback with parent App so external "记笔记" appends flush user's draft FIRST
  useEffect(() => {
    onRegisterFlush?.(() => flushPendingSave({ silent: true, updateState: true }));
    return () => {
      onRegisterFlush?.(null);
    };
  }, [onRegisterFlush, flushPendingSave]);

  // Flush unsaved draft on unmount (e.g. switching to 表图/AI对话/批注 tab or returning to Library) and on page hide
  useEffect(() => {
    const onVisibilityOrUnload = () => {
      if (document.hidden && pendingSaveRef.current.dirty) {
        void flushPendingSave({ silent: true, updateState: false });
      }
    };
    document.addEventListener('visibilitychange', onVisibilityOrUnload);
    window.addEventListener('beforeunload', onVisibilityOrUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityOrUnload);
      window.removeEventListener('beforeunload', onVisibilityOrUnload);
      if (pendingSaveRef.current.dirty) {
        void flushPendingSave({ silent: true, updateState: false });
      }
    };
  }, [flushPendingSave]);

  // Target switch effect (paper or sub-note changed): flush previous dirty note BEFORE loading new target
  useEffect(() => {
    const nextTargetKey = effectiveVaultNotePath
      ? `note:${effectiveVaultNotePath}`
      : paper
        ? `paper:${paper.paperId}`
        : '';
    let cancelled = false;

    const switchAndLoad = async () => {
      if (
        prevTargetKeyRef.current &&
        prevTargetKeyRef.current !== nextTargetKey &&
        pendingSaveRef.current.dirty
      ) {
        await flushPendingSave({ silent: true, updateState: false });
      }
      prevTargetKeyRef.current = nextTargetKey;
      if (cancelled) return;
      setDirty(false);
      await loadNote(false);
    };

    void switchAndLoad();
    return () => {
      cancelled = true;
    };
  }, [paper?.paperId, effectiveVaultNotePath, flushPendingSave, loadNote]);

  // External append trigger (e.g. user clicked "记笔记" in PDF / Regions / Chat): flush any remaining dirty state first, never clobber!
  useEffect(() => {
    if (lastExternalVersionRef.current === externalVersion) return;
    lastExternalVersionRef.current = externalVersion;
    let cancelled = false;
    const syncExternal = async () => {
      if (pendingSaveRef.current.dirty) {
        await flushPendingSave({ silent: true, updateState: true });
      } else {
        await saveChainRef.current;
      }
      if (!cancelled) {
        await loadNote(false);
      }
    };
    void syncExternal();
    return () => {
      cancelled = true;
    };
  }, [externalVersion, flushPendingSave, loadNote]);

  // Populate rich editor whenever switching back from source mode -> rich mode
  useEffect(() => {
    if (editorMode === 'rich' && doc) {
      hydrateRichCanvasFromMarkdown(draft, doc.links);
    }
    // Intentionally triggered only on mode toggle or doc target change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorMode, doc?.targetId]);

  // Visibility-aware gentle polling for AI-initiated edits when user is not editing
  useEffect(() => {
    const timer = setInterval(() => {
      if (!dirtyRef.current && !pendingSaveRef.current.dirty && !document.hidden) {
        loadNote(true);
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [loadNote]);

  const saveNote = useCallback(
    async (contentToSave: string) => {
      if (!doc) return;
      pendingSaveRef.current = {
        dirty: false,
        content: contentToSave,
        revision: revisionRef.current || doc.revision,
        paperId: paper?.paperId,
        notePath: effectiveVaultNotePath,
      };
      await persistNoteSnapshot(
        {
          content: contentToSave,
          revision: revisionRef.current || doc.revision,
          paperId: paper?.paperId,
          notePath: effectiveVaultNotePath,
        },
        { silent: false, updateState: true }
      );
    },
    [doc, paper?.paperId, effectiveVaultNotePath, persistNoteSnapshot]
  );

  // Debounced auto-save when typing
  useEffect(() => {
    if (!dirty || !doc) return;
    const t = setTimeout(() => {
      void saveNote(draft);
    }, 900);
    return () => clearTimeout(t);
  }, [dirty, draft, doc, saveNote]);

  // Sync contentEditable DOM -> canonical Markdown draft (preserving YAML frontmatter)
  const syncRichDomToDraft = useCallback(() => {
    const el = richEditorRef.current;
    if (!el) return;
    const mdBody = richHtmlToMarkdownBody(el);
    const fullMd = joinFrontmatter(frontmatterRef.current, mdBody);
    pendingSaveRef.current = {
      dirty: true,
      content: fullMd,
      revision: revisionRef.current,
      paperId: paper?.paperId,
      notePath: effectiveVaultNotePath,
    };
    setDraft(fullMd);
    setDirty(true);
  }, [paper?.paperId, effectiveVaultNotePath]);

  // Hydrate both paperread://region inline crops and relative Markdown images under CSP
  useEffect(() => {
    const container = richEditorRef.current;
    if (!container || !doc || editorMode !== 'rich') return;
    let cancelled = false;

    const baseDir =
      doc.kind === 'paper_note'
        ? doc.targetId
        : doc.targetId.split('/').slice(0, -1).join('/') || 'notes';

    const imgs = container.querySelectorAll<HTMLImageElement>('img');
    imgs.forEach((img) => {
      const regionId = img.getAttribute('data-region-id') || '';
      const regionPaper =
        img.getAttribute('data-region-paper') || paper?.paperId || '';

      if (regionId && regionPaper) {
        const hydrateRegion = async () => {
          if (paper && regionPaper === paper.paperId && pdfDoc && layout) {
            const reg = layout.regions.find((r) => r.id === regionId);
            if (reg && reg.bbox.w > 0.01 && reg.bbox.h > 0.01) {
              img.setAttribute('data-region-page', String(reg.page));
              try {
                const cropped = await renderPdfRegionCrop({
                  pdfDoc,
                  cacheNamespace: regionPaper,
                  pageNum: reg.page,
                  bbox: reg.bbox,
                  targetWidth: 880,
                });
                if (!cancelled && cropped) {
                  img.src = cropped;
                  img.classList.add('loaded');
                  if (!reg.imageRelPath) {
                    bridge
                      .callTool('app_save_region_image', {
                        paper_id: regionPaper,
                        region_id: regionId,
                        data_uri: cropped,
                      })
                      .catch(() => {});
                  }
                  return;
                }
              } catch {
                // fall through to saved asset lookup
              }
            }
          }

          try {
            const res = await bridge.callTool<{ region: PaperRegion }>(
              'get_paper_region',
              { paper_id: regionPaper, region_id: regionId }
            );
            const reg = res?.region;
            if (!reg || cancelled) return;
            img.setAttribute('data-region-page', String(reg.page));
            if (reg.imageRelPath) {
              const asset = await bridge.callTool<{ dataUri: string }>(
                'app_read_asset',
                { base_dir: regionPaper, rel_path: reg.imageRelPath }
              );
              if (!cancelled && asset?.dataUri) {
                img.src = asset.dataUri;
                img.classList.add('loaded');
              }
            }
          } catch {
            // ignore missing region
          }
        };
        void hydrateRegion();
        return;
      }

      const rawSrc = img.getAttribute('data-md-src') || img.getAttribute('src') || '';
      if (
        !rawSrc ||
        rawSrc.startsWith('data:') ||
        rawSrc.startsWith('http://') ||
        rawSrc.startsWith('https://')
      ) {
        return;
      }
      bridge
        .callTool<{ dataUri: string }>('app_read_asset', {
          base_dir: baseDir,
          rel_path: rawSrc,
        })
        .then((res) => {
          if (!cancelled && res?.dataUri) {
            img.src = res.dataUri;
            img.classList.add('loaded');
          }
        })
        .catch(() => {});
    });

    return () => {
      cancelled = true;
    };
  }, [richSyncNonce, editorMode, doc, bridge, paper, pdfDoc, layout]);

  // Track active formatting under caret for WYSIWYG toolbar buttons
  const updateActiveFormats = useCallback(() => {
    const root = richEditorRef.current;
    if (!root || editorMode !== 'rich') return;
    const sel = window.getSelection();
    if (!sel || !sel.anchorNode || !root.contains(sel.anchorNode)) return;

    let block: ActiveFormatState['block'] = 'p';
    let inCode = false;
    let cur: Node | null = sel.anchorNode;
    while (cur && cur !== root) {
      if (cur.nodeType === Node.ELEMENT_NODE) {
        const tag = (cur as HTMLElement).tagName.toLowerCase();
        if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'blockquote') {
          block = tag;
        }
        if (tag === 'code') inCode = true;
      }
      cur = cur.parentNode;
    }

    setActiveFmt({
      block,
      bold: document.queryCommandState('bold'),
      italic: document.queryCommandState('italic'),
      strike: document.queryCommandState('strikeThrough'),
      code: inCode,
      ul: document.queryCommandState('insertUnorderedList'),
      ol: document.queryCommandState('insertOrderedList'),
    });
  }, [editorMode]);

  useEffect(() => {
    if (editorMode !== 'rich') return;
    document.addEventListener('selectionchange', updateActiveFormats);
    return () => document.removeEventListener('selectionchange', updateActiveFormats);
  }, [editorMode, updateActiveFormats]);

  const execRichCmd = useCallback(
    (cmd: string, value?: string) => {
      const root = richEditorRef.current;
      if (!root) return;
      root.focus();
      document.execCommand(cmd, false, value);
      updateActiveFormats();
      syncRichDomToDraft();
    },
    [updateActiveFormats, syncRichDomToDraft]
  );

  const applyBlockTag = useCallback(
    (tag: 'p' | 'h1' | 'h2' | 'h3' | 'blockquote') => {
      execRichCmd('formatBlock', `<${tag}>`);
    },
    [execRichCmd]
  );

  const toggleInlineCode = useCallback(() => {
    const root = richEditorRef.current;
    if (!root) return;
    root.focus();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;

    // If caret is already inside <code>, unwrap it cleanly
    let cur: Node | null = sel.anchorNode;
    while (cur && cur !== root) {
      if (cur.nodeType === Node.ELEMENT_NODE && (cur as HTMLElement).tagName.toLowerCase() === 'code') {
        const codeEl = cur as HTMLElement;
        const txt = document.createTextNode(codeEl.textContent || '');
        codeEl.parentNode?.replaceChild(txt, codeEl);
        const r = document.createRange();
        r.selectNodeContents(txt);
        r.collapse(false);
        sel.removeAllRanges();
        sel.addRange(r);
        updateActiveFormats();
        syncRichDomToDraft();
        return;
      }
      cur = cur.parentNode;
    }

    const range = sel.getRangeAt(0);
    const selectedText = range.toString();
    const code = document.createElement('code');
    code.textContent = selectedText || 'code';
    range.deleteContents();
    range.insertNode(code);
    const after = document.createRange();
    after.setStartAfter(code);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
    updateActiveFormats();
    syncRichDomToDraft();
  }, [updateActiveFormats, syncRichDomToDraft]);

  const insertPageCitationChip = useCallback(() => {
    const root = richEditorRef.current;
    if (!root) return;
    root.focus();
    const pageNum = Math.max(1, currentPage || 1);
    const a = document.createElement('a');
    a.href = `paperread://jump?page=${pageNum}`;
    a.className = 'page-cite-chip';
    a.setAttribute('data-jump-page', String(pageNum));
    a.textContent = `p.${pageNum}`;

    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && root.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const spaceAfter = document.createTextNode(' ');
      range.insertNode(spaceAfter);
      range.insertNode(a);
      const nextRange = document.createRange();
      nextRange.setStartAfter(spaceAfter);
      nextRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nextRange);
    } else {
      const p = document.createElement('p');
      p.appendChild(a);
      p.appendChild(document.createTextNode(' '));
      root.appendChild(p);
    }
    syncRichDomToDraft();
  }, [currentPage, syncRichDomToDraft]);

  // Smart WYSIWYG shortcuts: Cmd+B/I/E/S/1/2/3/0 and Markdown-style Space auto-formatting (# / ## / ### / - / 1. / >)
  const handleRichKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod) {
        const k = e.key.toLowerCase();
        if (k === 's') {
          e.preventDefault();
          void saveNote(draft);
          return;
        }
        if (k === 'b') {
          e.preventDefault();
          execRichCmd('bold');
          return;
        }
        if (k === 'i') {
          e.preventDefault();
          execRichCmd('italic');
          return;
        }
        if (k === 'e') {
          e.preventDefault();
          toggleInlineCode();
          return;
        }
        if (e.shiftKey && k === 'x') {
          e.preventDefault();
          execRichCmd('strikeThrough');
          return;
        }
        if (k === '1') {
          e.preventDefault();
          applyBlockTag('h1');
          return;
        }
        if (k === '2') {
          e.preventDefault();
          applyBlockTag('h2');
          return;
        }
        if (k === '3') {
          e.preventDefault();
          applyBlockTag('h3');
          return;
        }
        if (k === '0') {
          e.preventDefault();
          applyBlockTag('p');
          return;
        }
      }

      // Notion/Typora-style auto-format on Space at the start of a paragraph
      if (e.key === ' ' && !mod && !e.altKey) {
        const root = richEditorRef.current;
        const sel = window.getSelection();
        if (!root || !sel || !sel.isCollapsed || !sel.anchorNode) return;
        const blockEl = findClosestBlockElement(sel.anchorNode, root);
        if (!blockEl || blockEl.tagName.toLowerCase() === 'li') return;

        const range = document.createRange();
        range.setStart(blockEl, 0);
        range.setEnd(sel.anchorNode, sel.anchorOffset);
        const prefix = range.toString();

        const triggerMap: Record<string, () => void> = {
          '#': () => applyBlockTag('h1'),
          '##': () => applyBlockTag('h2'),
          '###': () => applyBlockTag('h3'),
          '>': () => applyBlockTag('blockquote'),
          '-': () => execRichCmd('insertUnorderedList'),
          '*': () => execRichCmd('insertUnorderedList'),
          '1.': () => execRichCmd('insertOrderedList'),
        };

        const action = triggerMap[prefix];
        if (action) {
          e.preventDefault();
          range.deleteContents();
          action();
        }
      }
    },
    [draft, saveNote, execRichCmd, toggleInlineCode, applyBlockTag]
  );

  // Clean plain-text paste so web snippets don't inject noisy inline CSS
  const handleRichPaste = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      e.preventDefault();
      const plain = e.clipboardData.getData('text/plain');
      if (!plain) return;
      document.execCommand('insertText', false, plain);
      syncRichDomToDraft();
    },
    [syncRichDomToDraft]
  );

  const handleRichClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    const imgEl = (e.target as HTMLElement).closest('img');
    if (imgEl && imgEl.getAttribute('src')) {
      e.preventDefault();
      const pageRaw = imgEl.getAttribute('data-region-page');
      const regPaper = imgEl.getAttribute('data-region-paper') || paper?.paperId;
      const pageNum = pageRaw ? Number.parseInt(pageRaw, 10) : undefined;
      setLightboxImg({
        src: imgEl.src,
        caption: imgEl.alt || '论文插图',
        paperId: regPaper || undefined,
        page: pageNum && !Number.isNaN(pageNum) ? pageNum : undefined,
      });
      return;
    }

    const target = (e.target as HTMLElement).closest('a');
    if (!target) return;

    const jumpPage = target.getAttribute('data-jump-page');
    if (jumpPage) {
      e.preventDefault();
      const pageNum = Number.parseInt(jumpPage, 10);
      const jumpPaper = target.getAttribute('data-jump-paper') || '';
      const markId = target.getAttribute('data-jump-mark') || undefined;
      if (!Number.isNaN(pageNum)) {
        if (jumpPaper && (!paper || jumpPaper !== paper.paperId)) {
          onOpenPaper(jumpPaper, pageNum, markId);
        } else {
          onJumpToPage?.(pageNum, markId);
        }
      }
      return;
    }

    const wikiRaw = target.getAttribute('data-wikilink-raw');
    if (wikiRaw) {
      e.preventDefault();
      const wikiType = target.getAttribute('data-wikilink-type');
      const wikiTarget = target.getAttribute('data-wikilink-target');
      if (wikiType === 'paper' && wikiTarget) {
        onOpenPaper(wikiTarget);
      } else if (wikiType === 'note' && wikiTarget) {
        if (paper) {
          setSelectedSubNotePath(wikiTarget);
        } else {
          onOpenVaultNote(wikiTarget);
        }
      } else {
        const name = wikiRaw.split('|')[0].trim();
        try {
          const created = await bridge.callTool<NoteDocument>('app_create_note', {
            title: name,
            paper_ids: paper ? [paper.paperId] : undefined,
          });
          await onNotesChanged?.();
          onToast(`已新建双链笔记：${created.targetId}`);
          if (paper) setSelectedSubNotePath(created.targetId);
          else onOpenVaultNote(created.targetId);
        } catch (err) {
          onToast(`无法跳转双链：${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return;
    }

    const href = target.getAttribute('href');
    if (href && /^https?:\/\//i.test(href)) {
      e.preventDefault();
      bridge.openExternalLink(href);
    }
  };

  const handleStateChange = async (nextState: ReadingState) => {
    if (!paper) return;
    try {
      const res = await bridge.callTool<{ paper: PaperRecord }>(
        'update_paper_metadata',
        { paper_id: paper.paperId, state: nextState }
      );
      if (res.paper) onPaperUpdated?.(res.paper);
      if (isViewingPrimaryPaperNote) await loadNote(false);
    } catch (err) {
      onToast(`更新状态失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleAddTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paper || !tagInput.trim()) return;
    const nextTags = Array.from(new Set([...paper.tags, tagInput.trim()]));
    try {
      const res = await bridge.callTool<{ paper: PaperRecord }>(
        'update_paper_metadata',
        { paper_id: paper.paperId, tags: nextTags }
      );
      if (res.paper) onPaperUpdated?.(res.paper);
      setTagInput('');
      setAddingTag(false);
      if (isViewingPrimaryPaperNote) await loadNote(false);
    } catch (err) {
      onToast(`添加标签失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRemoveTag = async (tag: string) => {
    if (!paper) return;
    const nextTags = paper.tags.filter((t) => t !== tag);
    try {
      const res = await bridge.callTool<{ paper: PaperRecord }>(
        'update_paper_metadata',
        { paper_id: paper.paperId, tags: nextTags }
      );
      if (res.paper) onPaperUpdated?.(res.paper);
      if (isViewingPrimaryPaperNote) await loadNote(false);
    } catch (err) {
      onToast(`移除标签失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleCreateLinkedNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paper || !newLinkedTitle.trim()) return;
    setCreatingLinked(true);
    try {
      const created = await bridge.callTool<NoteDocument>('create_note', {
        title: newLinkedTitle.trim(),
        kind: newLinkedKind,
        papers: [paper.paperId],
      });
      await onNotesChanged?.();
      setSelectedSubNotePath(created.targetId);
      setNewLinkedTitle('');
      setShowCreateLinked(false);
      onToast(`已新建关联笔记：${created.title}`);
    } catch (err) {
      onToast(`创建笔记失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCreatingLinked(false);
    }
  };

  const handleTogglePaperNoteLink = async (targetNotePath: string, linked: boolean) => {
    if (!paper) return;
    try {
      await bridge.callTool('link_note_papers', {
        note_path: targetNotePath,
        ...(linked
          ? { remove_paper_ids: [paper.paperId] }
          : { add_paper_ids: [paper.paperId] }),
      });
      await onNotesChanged?.();
      if (linked && selectedSubNotePath === targetNotePath) {
        setSelectedSubNotePath(null);
      } else if (!linked) {
        setSelectedSubNotePath(targetNotePath);
      }
      onToast(linked ? '已解除该笔记与本文的关联' : '已将笔记关联到本文');
    } catch (err) {
      onToast(`更新关联失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleTogglePaperOnActiveVaultNote = async (
    targetPaperId: string,
    alreadyLinked: boolean
  ) => {
    if (!effectiveVaultNotePath) return;
    try {
      const updated = await bridge.callTool<NoteDocument>('link_note_papers', {
        note_path: effectiveVaultNotePath,
        ...(alreadyLinked
          ? { remove_paper_ids: [targetPaperId] }
          : { add_paper_ids: [targetPaperId] }),
      });
      setDoc(updated);
      setDraft(updated.content);
      setDirty(false);
      if (editorMode === 'rich') {
        hydrateRichCanvasFromMarkdown(updated.content, updated.links);
      }
      await onNotesChanged?.();
      onToast(alreadyLinked ? '已解除文献关联' : '已关联文献到当前笔记');
    } catch (err) {
      onToast(`更新文献关联失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleOpenInHost = async () => {
    if (!doc?.absPath) return;
    const opened = await bridge.openFileInHost(doc.absPath);
    if (!opened) {
      onToast(`文件路径：${doc.absPath}`);
    }
  };

  const handleAttachNoteContext = async () => {
    if (!doc) return;
    try {
      await bridge.attachContextPill({
        label: `笔记 · ${doc.title.slice(0, 22)}`,
        description: doc.targetId,
        text: `[PaperRead Note]\nTarget: ${doc.targetId}\n\n${draft}`,
      });
      onToast('已将当前笔记挂载到对话上下文');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  };

  const filteredExistingNotes = useMemo(() => {
    const q = linkFilter.trim().toLowerCase();
    return allNotes.filter(
      (n) =>
        !q ||
        n.title.toLowerCase().includes(q) ||
        n.notePath.toLowerCase().includes(q)
    );
  }, [allNotes, linkFilter]);

  const activeLinkedPaperIds = useMemo(
    () => new Set((doc?.linkedPapers || []).map((p) => p.paperId)),
    [doc]
  );

  const filteredPapersToLink = useMemo(() => {
    const q = paperLinkFilter.trim().toLowerCase();
    return allPapers.filter(
      (p) =>
        !q ||
        p.title.toLowerCase().includes(q) ||
        (p.titleZh && p.titleZh.toLowerCase().includes(q)) ||
        p.paperId.toLowerCase().includes(q)
    );
  }, [allPapers, paperLinkFilter]);

  return (
    <div ref={wrapRef} className="notes-editor-wrap">
      {/* Multi-Note Switcher Bar (when viewing a paper) */}
      {paper && (
        <div className="paper-notes-strip">
          <div className="paper-notes-pills">
            <button
              type="button"
              className={`note-switch-pill ${selectedSubNotePath === null ? 'active' : ''}`}
              onClick={() => setSelectedSubNotePath(null)}
              title="论文自带主笔记 ({paper}/NOTES.md)"
            >
              主笔记
            </button>

            {linkedNotesForPaper.map((n) => {
              const kindMeta = NOTE_KIND_META[n.kind || 'general'];
              const isActive = selectedSubNotePath === n.notePath;
              return (
                <button
                  key={n.notePath}
                  type="button"
                  className={`note-switch-pill ${isActive ? 'active' : ''}`}
                  onClick={() => setSelectedSubNotePath(n.notePath)}
                  title={`${kindMeta.labelZh} · ${n.notePath}`}
                >
                  <span className={`note-kind-dot ${kindMeta.badgeClass}`}>
                    {kindMeta.labelZh}
                  </span>
                  <span className="note-switch-pill-title">{n.title}</span>
                </button>
              );
            })}
          </div>

          <div className="paper-notes-strip-actions">
            <button
              type="button"
              className={`btn btn-ghost btn-sm ${showCreateLinked ? 'active' : ''}`}
              onClick={() => {
                setShowCreateLinked((v) => !v);
                setShowLinkExisting(false);
              }}
              title="为当前论文新建一篇关联笔记"
            >
              <FilePlus2 size={12} /> 新建
            </button>
            <button
              type="button"
              className={`btn btn-ghost btn-sm ${showLinkExisting ? 'active' : ''}`}
              onClick={() => {
                setShowLinkExisting((v) => !v);
                setShowCreateLinked(false);
              }}
              title="关联或解绑已有笔记"
            >
              <Link2 size={12} /> 关联
            </button>
          </div>
        </div>
      )}

      {/* Inline Create Linked Note Popover */}
      {paper && showCreateLinked && (
        <form onSubmit={handleCreateLinkedNote} className="inline-note-popover">
          <select
            className="select"
            style={{ width: 'auto', height: 28, fontSize: 11.5 }}
            value={newLinkedKind}
            onChange={(e) => setNewLinkedKind(e.target.value as NoteKind)}
          >
            {NOTE_KIND_ORDER.map((k) => (
              <option key={k} value={k}>
                {NOTE_KIND_META[k].labelZh}
              </option>
            ))}
          </select>
          <input
            className="input"
            style={{ height: 28, fontSize: 12, flex: 1 }}
            placeholder="输入新笔记标题（自动关联到本文）"
            value={newLinkedTitle}
            onChange={(e) => setNewLinkedTitle(e.target.value)}
            autoFocus
          />
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={creatingLinked || !newLinkedTitle.trim()}
          >
            创建
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => setShowCreateLinked(false)}
          >
            <X size={13} />
          </button>
        </form>
      )}

      {/* Inline Link Existing Notes Popover */}
      {paper && showLinkExisting && (
        <div className="inline-link-picker">
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              className="input"
              style={{ height: 26, fontSize: 11.5, flex: 1 }}
              placeholder="搜索文库已有笔记以关联或解绑..."
              value={linkFilter}
              onChange={(e) => setLinkFilter(e.target.value)}
              autoFocus
            />
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              onClick={() => setShowLinkExisting(false)}
            >
              <X size={13} />
            </button>
          </div>
          <div className="inline-link-picker-list">
            {filteredExistingNotes.length === 0 ? (
              <div style={{ fontSize: 11.5, color: 'var(--text-3)', padding: '6px 4px' }}>
                暂无可关联的笔记，可点「新建」创建一篇。
              </div>
            ) : (
              filteredExistingNotes.slice(0, 20).map((n) => {
                const isLinked = n.papers.includes(paper.paperId);
                const meta = NOTE_KIND_META[n.kind || 'general'];
                return (
                  <div key={n.notePath} className="inline-link-picker-row">
                    <span className={`badge ${meta.badgeClass}`}>{meta.labelZh}</span>
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        fontSize: 12,
                      }}
                      title={n.notePath}
                    >
                      {n.title}
                    </span>
                    <button
                      type="button"
                      className={`btn btn-sm ${isLinked ? 'btn-ghost' : 'btn-primary'}`}
                      onClick={() => handleTogglePaperNoteLink(n.notePath, isLinked)}
                    >
                      {isLinked ? (
                        <>
                          <Unlink size={11} /> 解绑
                        </>
                      ) : (
                        <>
                          <Link2 size={11} /> 关联
                        </>
                      )}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Rich-Text Formatting Toolbar + Discreet Source Toggle */}
      <div className="panel-header notes-rich-toolbar-bar">
        {editorMode === 'rich' ? (
          <div className="notes-rich-toolbar" role="toolbar" aria-label="笔记排版工具栏">
            <button
              type="button"
              className={`rich-tb-btn${activeFmt.block === 'p' ? ' active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyBlockTag('p')}
              title="正文 (Cmd+0)"
            >
              <Pilcrow size={13} />
            </button>
            <button
              type="button"
              className={`rich-tb-btn${activeFmt.block === 'h1' ? ' active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyBlockTag('h1')}
              title="一级标题 (Cmd+1 或输入 # 加空格)"
            >
              <Heading1 size={14} />
            </button>
            <button
              type="button"
              className={`rich-tb-btn${activeFmt.block === 'h2' ? ' active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyBlockTag('h2')}
              title="二级标题 (Cmd+2 或输入 ## 加空格)"
            >
              <Heading2 size={14} />
            </button>
            <button
              type="button"
              className={`rich-tb-btn${activeFmt.block === 'h3' ? ' active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyBlockTag('h3')}
              title="三级标题 (Cmd+3 或输入 ### 加空格)"
            >
              <Heading3 size={14} />
            </button>

            <span className="rich-tb-sep" />

            <button
              type="button"
              className={`rich-tb-btn${activeFmt.bold ? ' active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execRichCmd('bold')}
              title="加粗 (Cmd+B)"
            >
              <Bold size={13} />
            </button>
            <button
              type="button"
              className={`rich-tb-btn${activeFmt.italic ? ' active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execRichCmd('italic')}
              title="斜体 (Cmd+I)"
            >
              <Italic size={13} />
            </button>
            <button
              type="button"
              className={`rich-tb-btn${activeFmt.strike ? ' active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execRichCmd('strikeThrough')}
              title="删除线 (Cmd+Shift+X)"
            >
              <Strikethrough size={13} />
            </button>
            <button
              type="button"
              className={`rich-tb-btn${activeFmt.code ? ' active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={toggleInlineCode}
              title="行内代码 (Cmd+E)"
            >
              <Code size={13} />
            </button>

            <span className="rich-tb-sep" />

            <button
              type="button"
              className={`rich-tb-btn${activeFmt.ul ? ' active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execRichCmd('insertUnorderedList')}
              title="无序列表（输入 - 加空格）"
            >
              <List size={13} />
            </button>
            <button
              type="button"
              className={`rich-tb-btn${activeFmt.ol ? ' active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execRichCmd('insertOrderedList')}
              title="有序列表（输入 1. 加空格）"
            >
              <ListOrdered size={13} />
            </button>
            <button
              type="button"
              className={`rich-tb-btn${activeFmt.block === 'blockquote' ? ' active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyBlockTag(activeFmt.block === 'blockquote' ? 'p' : 'blockquote')}
              title="引用（输入 > 加空格）"
            >
              <Quote size={13} />
            </button>
            <button
              type="button"
              className="rich-tb-btn"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execRichCmd('insertHorizontalRule')}
              title="插入分割线"
            >
              <Minus size={13} />
            </button>

            {paper && (
              <>
                <span className="rich-tb-sep" />
                <button
                  type="button"
                  className="rich-tb-btn is-labeled"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={insertPageCitationChip}
                  title={`在光标处插入可点击的页码引用 p.${currentPage}`}
                >
                  <MapPin size={12} /> p.{currentPage}
                </button>
              </>
            )}
          </div>
        ) : (
          <span style={{ fontSize: 11.5, color: 'var(--text-2)', fontWeight: 500 }}>
            Markdown 源码模式
          </span>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
            {saving ? '保存中…' : dirty ? '未保存' : '已同步'}
          </span>
          {dirty && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => saveNote(draft)}
              title="立即保存 (Cmd+S)"
            >
              <Save size={12} />
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => loadNote(false)}
            title="刷新笔记（同步磁盘或 AI 修改）"
          >
            <RefreshCw size={13} />
          </button>
          {caps.canUpdateContext && (
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              onClick={handleAttachNoteContext}
              title="挂载整篇笔记到对话上下文"
            >
              <Paperclip size={13} />
            </button>
          )}
          <button
            type="button"
            className={`btn btn-sm ${editorMode === 'source' ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() =>
              setEditorMode((prev) => (prev === 'rich' ? 'source' : 'rich'))
            }
            title={
              editorMode === 'rich'
                ? '切换到 Markdown 源码视图'
                : '返回可视化富文本编辑视图'
            }
          >
            <FileCode2 size={12} />
            {editorMode === 'source' ? '富文本' : '源码'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            onClick={handleOpenInHost}
            title="在反重力原生编辑器中打开 Markdown 文件"
          >
            <ExternalLink size={12} />
          </button>
        </div>
      </div>

      {/* Metadata Bar: Paper state/tags when viewing primary NOTES.md */}
      {isViewingPrimaryPaperNote && paper && (
        <div className="notes-meta-bar">
          <select
            className="select"
            value={paper.state}
            onChange={(e) => handleStateChange(e.target.value as ReadingState)}
            style={{ width: 'auto', height: 24, padding: '0 8px', fontSize: 11.5 }}
          >
            <option value="unread">未读</option>
            <option value="reading">精读中</option>
            <option value="done">已读完</option>
          </select>

          {paper.tags.map((tag) => (
            <span key={tag} className="badge">
              #{tag}
              <button
                type="button"
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  cursor: 'pointer',
                  color: 'var(--text-3)',
                  display: 'inline-flex',
                }}
                onClick={() => handleRemoveTag(tag)}
              >
                <X size={10} />
              </button>
            </span>
          ))}

          {addingTag ? (
            <form
              onSubmit={handleAddTag}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <input
                className="input"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                placeholder="标签名"
                style={{ width: 86, height: 22, padding: '0 6px', fontSize: 11.5 }}
                autoFocus
                onBlur={() => {
                  if (!tagInput.trim()) setAddingTag(false);
                }}
              />
              <button
                type="submit"
                className="btn btn-primary btn-icon btn-sm"
                style={{ width: 22, height: 22 }}
              >
                <Check size={11} />
              </button>
            </form>
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ height: 22, fontSize: 11 }}
              onClick={() => setAddingTag(true)}
            >
              <Plus size={11} /> 标签
            </button>
          )}
        </div>
      )}

      {/* Metadata Bar: Kind & Linked Papers Chips when viewing any vault note */}
      {effectiveVaultNotePath && doc && (
        <div className="notes-meta-bar">
          <span
            className={`badge ${NOTE_KIND_META[doc.noteKind || 'general'].badgeClass}`}
          >
            {NOTE_KIND_META[doc.noteKind || 'general'].labelZh}
          </span>
          {(doc.linkedPapers || []).map((lp) => {
            const isCurrent = paper?.paperId === lp.paperId;
            return (
              <span
                key={lp.paperId}
                className={`linked-paper-chip ${isCurrent ? 'current' : ''}`}
              >
                <button
                  type="button"
                  className="linked-paper-chip-btn"
                  onClick={() => onOpenPaper(lp.paperId)}
                  title={`打开论文：${lp.title} (${lp.paperId})`}
                >
                  <BookOpen size={10} />
                  <span>{lp.titleZh || lp.title}</span>
                </button>
                <button
                  type="button"
                  className="linked-paper-chip-x"
                  title="解除此文献关联"
                  onClick={() => handleTogglePaperOnActiveVaultNote(lp.paperId, true)}
                >
                  <X size={10} />
                </button>
              </span>
            );
          })}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ height: 22, fontSize: 11 }}
            onClick={() => setShowLinkPaperPicker((v) => !v)}
          >
            <Plus size={11} /> 关联文献
          </button>
        </div>
      )}

      {effectiveVaultNotePath && showLinkPaperPicker && (
        <div className="inline-link-picker">
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              className="input"
              style={{ height: 26, fontSize: 11.5, flex: 1 }}
              placeholder="搜索文库论文并关联到当前笔记..."
              value={paperLinkFilter}
              onChange={(e) => setPaperLinkFilter(e.target.value)}
              autoFocus
            />
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              onClick={() => setShowLinkPaperPicker(false)}
            >
              <X size={13} />
            </button>
          </div>
          <div className="inline-link-picker-list">
            {filteredPapersToLink.slice(0, 18).map((p) => {
              const linked = activeLinkedPaperIds.has(p.paperId);
              return (
                <div key={p.paperId} className="inline-link-picker-row">
                  <span
                    style={{
                      flex: 1,
                      minWidth: 0,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      fontSize: 12,
                    }}
                    title={p.title}
                  >
                    {p.titleZh || p.title}
                  </span>
                  <button
                    type="button"
                    className={`btn btn-sm ${linked ? 'btn-ghost' : 'btn-primary'}`}
                    onClick={() => handleTogglePaperOnActiveVaultNote(p.paperId, linked)}
                  >
                    {linked ? '已关联' : '关联'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Main Editor Body: WYSIWYG Rich Text (default) or Markdown Source */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {editorMode === 'source' ? (
          <textarea
            className="notes-textarea"
            value={draft}
            onChange={(e) => {
              const nextVal = e.target.value;
              pendingSaveRef.current = {
                dirty: true,
                content: nextVal,
                revision: revisionRef.current,
                paperId: paper?.paperId,
                notePath: effectiveVaultNotePath,
              };
              setDraft(nextVal);
              setDirty(true);
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                void saveNote(draft);
              }
            }}
            placeholder="Markdown 源码模式，支持 LaTeX 公式（$...$ / $$...$$）、[[双链]] 与页码引用..."
          />
        ) : (
          <div className="markdown-preview notes-rich-scroll" onClick={handleRichClick}>
            <div
              ref={richEditorRef}
              className="markdown-reading-column notes-rich-editor"
              contentEditable
              suppressContentEditableWarning
              spellCheck={false}
              data-placeholder="直接输入记录笔记，支持 Cmd+B 加粗、Cmd+I 斜体、Cmd+1/2/3 标题，或输入 # / - / > 加空格自动排版…"
              onInput={syncRichDomToDraft}
              onKeyDown={handleRichKeyDown}
              onPaste={handleRichPaste}
              onBlur={updateActiveFormats}
            />
          </div>
        )}
      </div>

      {/* HD Image Lightbox Zoom */}
      {lightboxImg && (
        <div className="modal-backdrop" onClick={() => setLightboxImg(null)}>
          <div
            className="modal-card note-img-lightbox"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <span
                style={{
                  fontSize: 13,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {lightboxImg.caption}
              </span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {lightboxImg.page && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const targetPaper = lightboxImg.paperId;
                      const targetPage = lightboxImg.page!;
                      setLightboxImg(null);
                      if (targetPaper && (!paper || targetPaper !== paper.paperId)) {
                        onOpenPaper(targetPaper, targetPage);
                      } else {
                        onJumpToPage?.(targetPage);
                      }
                    }}
                  >
                    <MapPin size={12} /> 跳到第 {lightboxImg.page} 页
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  onClick={() => setLightboxImg(null)}
                >
                  <X size={15} />
                </button>
              </div>
            </div>
            <div className="note-img-lightbox-body">
              <img src={lightboxImg.src} alt={lightboxImg.caption} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
