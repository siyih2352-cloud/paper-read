import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { marked } from 'marked';
import {
  Check,
  ExternalLink,
  FileCode2,
  Paperclip,
  Plus,
  RefreshCw,
  Save,
  X,
} from 'lucide-react';
import type {
  NoteDocument,
  PaperRecord,
  ReadingState,
  WikilinkTarget,
} from '../../shared/types';
import type { HostCapabilitiesSummary, PaperReadHostBridge } from '../lib/mcp';

interface NotesPanelProps {
  paper?: PaperRecord;
  notePath?: string; // If editing a cross-paper vault note instead of paper NOTES.md
  bridge: PaperReadHostBridge;
  caps: HostCapabilitiesSummary;
  externalVersion: number;
  onJumpToPage?: (page: number, markId?: string) => void;
  onOpenPaper: (paperId: string) => void;
  onOpenVaultNote: (notePath: string) => void;
  onPaperUpdated?: (paper: PaperRecord) => void;
  onToast: (msg: string) => void;
}

function stripFrontmatter(md: string): string {
  return md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
}

function escapeHtmlAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderMarkdownWithLinks(
  markdown: string,
  links: WikilinkTarget[]
): string {
  const linkMap = new Map<string, WikilinkTarget>();
  for (const l of links) {
    linkMap.set(l.raw, l);
  }

  let body = stripFrontmatter(markdown);

  // Replace [[wikilinks]] with custom anchor tokens before marked parses
  body = body.replace(/\[\[([^\[\]\n]+)\]\]/g, (_match, rawInner: string) => {
    const raw = rawInner.trim();
    const resolved = linkMap.get(raw);
    const label = resolved?.alias || raw.split('|')[0].trim();
    const status = resolved?.resolvedType || 'missing';
    const targetId = resolved?.targetId || '';
    const cls = status === 'missing' ? 'wikilink-chip missing' : 'wikilink-chip';
    return `<a href="#wikilink" class="${cls}" data-wikilink-raw="${escapeHtmlAttr(
      raw
    )}" data-wikilink-type="${escapeHtmlAttr(status)}" data-wikilink-target="${escapeHtmlAttr(
      targetId
    )}">${escapeHtmlAttr(label)}</a>`;
  });

  // Replace [p.X](paperread://jump?page=X&mark=ID)
  body = body.replace(
    /\[([^\]]+)\]\(paperread:\/\/jump\?page=(\d+)(?:&amp;|&)?(?:mark=([a-zA-Z0-9_-]+))?\)/g,
    (_m, label: string, page: string, markId?: string) => {
      return `<a href="#jump" class="page-cite-chip" data-jump-page="${page}" data-jump-mark="${escapeHtmlAttr(
        markId || ''
      )}">${escapeHtmlAttr(label)}</a>`;
    }
  );

  const html = marked.parse(body, { gfm: true, breaks: true }) as string;
  return html;
}

export const NotesPanel: React.FC<NotesPanelProps> = ({
  paper,
  notePath,
  bridge,
  caps,
  externalVersion,
  onJumpToPage,
  onOpenPaper,
  onOpenVaultNote,
  onPaperUpdated,
  onToast,
}) => {
  const [doc, setDoc] = useState<NoteDocument | null>(null);
  const [draft, setDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [viewMode, setViewMode] = useState<'preview' | 'edit' | 'split'>('preview');
  const [tagInput, setTagInput] = useState('');
  const [addingTag, setAddingTag] = useState(false);
  const [panelWidth, setPanelWidth] = useState(520);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (typeof w === 'number' && w > 0) setPanelWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const revisionRef = useRef<string>('');
  revisionRef.current = doc?.revision || '';

  const loadNote = useCallback(
    async (silent = false) => {
      try {
        const args = paper
          ? { paper_id: paper.paperId }
          : notePath
            ? { note_path: notePath }
            : null;
        if (!args) return;
        const loaded = await bridge.callTool<NoteDocument>('read_note', args);
        if (silent && dirtyRef.current) {
          // Do not clobber active user edits during background refresh
          return;
        }
        if (!silent || loaded.revision !== revisionRef.current) {
          setDoc(loaded);
          setDraft(loaded.content);
          setDirty(false);
        }
      } catch (err) {
        if (!silent) {
          onToast(`读取笔记失败：${err instanceof Error ? err.message : String(err)}`);
        }
      }
    },
    [paper, notePath, bridge, onToast]
  );

  useEffect(() => {
    setDirty(false);
    loadNote(false);
  }, [paper?.paperId, notePath, externalVersion, loadNote]);

  // Poll gently for AI-initiated edits to NOTES.md when user is not editing
  useEffect(() => {
    const timer = setInterval(() => {
      if (!dirtyRef.current) {
        loadNote(true);
      }
    }, 4500);
    return () => clearInterval(timer);
  }, [loadNote]);

  const saveNote = useCallback(
    async (contentToSave: string) => {
      if (!doc) return;
      setSaving(true);
      try {
        const args: Record<string, unknown> = {
          mode: 'replace',
          content: contentToSave,
          expected_revision: doc.revision,
        };
        if (paper) args.paper_id = paper.paperId;
        else if (notePath) args.note_path = notePath;

        const updated = await bridge.callTool<NoteDocument>('update_note', args);
        setDoc(updated);
        setDirty(false);
      } catch (err) {
        onToast(`保存笔记失败：${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setSaving(false);
      }
    },
    [doc, paper, notePath, bridge, onToast]
  );

  // Debounced auto-save when typing
  useEffect(() => {
    if (!dirty || !doc) return;
    const t = setTimeout(() => {
      saveNote(draft);
    }, 900);
    return () => clearTimeout(t);
  }, [dirty, draft, doc, saveNote]);

  const previewRef = useRef<HTMLDivElement>(null);

  const renderedHtml = useMemo(() => {
    if (!doc) return '';
    return renderMarkdownWithLinks(draft, doc.links || []);
  }, [draft, doc]);

  // Hydrate relative Markdown images (e.g. ./assets/fig.png) via app_read_asset under CSP
  useEffect(() => {
    const container = previewRef.current;
    if (!container || !doc) return;
    const baseDir =
      doc.kind === 'paper_note'
        ? doc.targetId
        : doc.targetId.split('/').slice(0, -1).join('/') || 'notes';
    const imgs = container.querySelectorAll<HTMLImageElement>('img');
    imgs.forEach((img) => {
      const rawSrc = img.getAttribute('src') || '';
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
          if (res?.dataUri) {
            img.src = res.dataUri;
            img.style.maxWidth = '100%';
            img.style.borderRadius = '6px';
          }
        })
        .catch(() => {});
    });
  }, [renderedHtml, doc, bridge]);

  const handlePreviewClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    const target = (e.target as HTMLElement).closest('a');
    if (!target) return;

    const jumpPage = target.getAttribute('data-jump-page');
    if (jumpPage) {
      e.preventDefault();
      const pageNum = Number.parseInt(jumpPage, 10);
      const markId = target.getAttribute('data-jump-mark') || undefined;
      if (!Number.isNaN(pageNum)) {
        onJumpToPage?.(pageNum, markId);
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
        onOpenVaultNote(wikiTarget);
      } else {
        // Offer instant creation of missing cross-paper note
        const name = wikiRaw.split('|')[0].trim();
        try {
          const created = await bridge.callTool<NoteDocument>('app_create_note', {
            title: name,
          });
          onToast(`已新建双链笔记：${created.targetId}`);
          onOpenVaultNote(created.targetId);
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
      await loadNote(false);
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
      await loadNote(false);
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
      await loadNote(false);
    } catch (err) {
      onToast(`移除标签失败：${err instanceof Error ? err.message : String(err)}`);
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
        label: paper ? `笔记 · ${paper.title.slice(0, 22)}` : doc.title,
        description: doc.targetId,
        text: `[PaperRead Note]\nTarget: ${doc.targetId}\n\n${draft}`,
      });
      onToast('已将当前笔记挂载到对话上下文');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div ref={wrapRef} className="notes-editor-wrap">
      {/* Header */}
      <div className="panel-header" style={{ flexWrap: 'wrap' }}>
        <div className="segmented">
          <button
            className={viewMode === 'preview' ? 'active' : ''}
            onClick={() => setViewMode('preview')}
          >
            预览
          </button>
          <button
            className={viewMode === 'edit' ? 'active' : ''}
            onClick={() => setViewMode('edit')}
          >
            编辑
          </button>
          <button
            className={viewMode === 'split' ? 'active' : ''}
            onClick={() => setViewMode('split')}
          >
            双栏
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
            {saving ? '保存中…' : dirty ? '未保存' : '已同步'}
          </span>
          {dirty && (
            <button
              className="btn btn-primary btn-sm"
              onClick={() => saveNote(draft)}
              title="立即保存"
            >
              <Save size={12} />
            </button>
          )}
          <button
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => loadNote(false)}
            title="刷新笔记（同步 AI 修改）"
          >
            <RefreshCw size={13} />
          </button>
          {caps.canUpdateContext && (
            <button
              className="btn btn-ghost btn-icon btn-sm"
              onClick={handleAttachNoteContext}
              title="挂载整篇笔记到对话上下文"
            >
              <Paperclip size={13} />
            </button>
          )}
          <button
            className="btn btn-ghost btn-sm"
            onClick={handleOpenInHost}
            title="在反重力原生编辑器中打开 Markdown"
          >
            <FileCode2 size={13} />
            <ExternalLink size={11} />
          </button>
        </div>
      </div>

      {/* Metadata Bar (for paper notes) */}
      {paper && (
        <div
          style={{
            padding: '7px 12px',
            borderBottom: '1px solid var(--border-2)',
            background: 'var(--bg-1)',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 6,
          }}
        >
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
              <button type="submit" className="btn btn-primary btn-icon btn-sm" style={{ width: 22, height: 22 }}>
                <Check size={11} />
              </button>
            </form>
          ) : (
            <button
              className="btn btn-ghost btn-sm"
              style={{ height: 22, fontSize: 11 }}
              onClick={() => setAddingTag(true)}
            >
              <Plus size={11} /> 标签
            </button>
          )}
        </div>
      )}

      {/* Editor / Preview Body (auto-stacks vertically when panel is narrow in split mode) */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: viewMode === 'split' && panelWidth >= 520 ? 'row' : 'column',
          overflow: 'hidden',
        }}
      >
        {(viewMode === 'edit' || viewMode === 'split') && (
          <textarea
            className="notes-textarea"
            style={
              viewMode === 'split'
                ? panelWidth >= 520
                  ? { width: '50%', borderRight: '1px solid var(--border-2)' }
                  : { height: '48%', flex: 'none', borderBottom: '1px solid var(--border-2)' }
                : undefined
            }
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setDirty(true);
            }}
            placeholder="使用 Markdown 记笔记，支持 [[双链]] 与页码引用..."
          />
        )}

        {(viewMode === 'preview' || viewMode === 'split') && (
          <div
            ref={previewRef}
            className="markdown-preview"
            style={
              viewMode === 'split' && panelWidth >= 520
                ? { width: '50%' }
                : undefined
            }
            onClick={handlePreviewClick}
            dangerouslySetInnerHTML={{
              __html:
                renderedHtml ||
                '<p style="color:var(--text-3)">暂无笔记内容，点击上方「编辑」开始记录，或在对话中让反重力 AI 帮你整理。</p>',
            }}
          />
        )}
      </div>
    </div>
  );
};
