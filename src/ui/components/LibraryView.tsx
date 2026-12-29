import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpDown,
  BookOpen,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Columns3,
  Compass,
  CopyCheck,
  FilePenLine,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Hash,
  Languages,
  LayoutGrid,
  Library,
  Lightbulb,
  Loader2,
  MessageCircleQuestion,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Scale,
  Search,
  Settings,
  Sparkles,
  Square,
  Table2,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import type {
  CustomSkillRecord,
  LibraryViewMode,
  NoteKind,
  PaperRecord,
  ReadingState,
  ResearchSkillId,
  SearchHit,
  TitleDisplayMode,
  VaultNoteSummary,
} from '../../shared/types';
import {
  NOTE_KIND_META,
  NOTE_KIND_ORDER,
  RESEARCH_SKILLS,
} from '../../shared/skills';
import type { HostCapabilitiesSummary, PaperReadHostBridge } from '../lib/mcp';
import { usePaperThumbnails } from '../lib/pdfThumb';

interface LibraryViewProps {
  papers: PaperRecord[];
  topics: string[];
  allTags: string[];
  notes: VaultNoteSummary[];
  skills?: CustomSkillRecord[];
  vaultPath: string;
  agenteroCatalogDetected: boolean;
  trashCount: number;
  duplicateGroupCount: number;
  isWide: boolean;
  titleDisplayMode: TitleDisplayMode;
  libraryViewMode: LibraryViewMode;
  uiFontSize: number;
  translatingTitleIds: Set<string>;
  bridge: PaperReadHostBridge;
  caps: HostCapabilitiesSummary;
  onTitleDisplayModeChange: (mode: TitleDisplayMode) => void;
  onLibraryViewModeChange: (mode: LibraryViewMode) => void;
  onUiFontSizeChange: (size: number) => void;
  onOpenPaper: (paperId: string, page?: number, markId?: string) => void;
  onOpenVaultNote: (notePath: string) => void;
  onOpenImport: () => void;
  onOpenSettings: () => void;
  onOpenTrash: () => void;
  onOpenDuplicates: () => void;
  onEditMetadata: (paper: PaperRecord) => void;
  onTrashPaper: (paper: PaperRecord) => Promise<void>;
  onTrashNote: (note: VaultNoteSummary) => Promise<void>;
  onRescan: () => Promise<void>;
  onCreateVaultNote: (title: string, kind?: NoteKind) => Promise<void>;
  onLaunchSkill: (skillId: ResearchSkillId, papers: PaperRecord[]) => void;
  onCreateSkill?: () => void;
  onEditSkill?: (skill: CustomSkillRecord) => void;
  onAttachPapersContext: (papers: PaperRecord[]) => Promise<void>;
  onFoldersChanged?: (message: string) => Promise<void>;
}

type SortKey = 'updated' | 'impact_factor' | 'year' | 'title';

interface FolderTreeNode {
  path: string;
  name: string;
  parentPath: string;
  children: FolderTreeNode[];
  directPapers: PaperRecord[];
  allPapers: PaperRecord[];
  previewPapers: PaperRecord[];
}

const STATE_LABEL: Record<ReadingState, string> = {
  unread: '未读',
  reading: '精读中',
  done: '已读完',
};

function buildFolderTree(
  topics: string[],
  papers: PaperRecord[]
): {
  roots: FolderTreeNode[];
  byPath: Map<string, FolderTreeNode>;
} {
  const allPaths = new Set<string>();
  const addPathWithAncestors = (raw: string) => {
    const clean = raw.replace(/^\/+|\/+$/g, '').trim();
    if (!clean) return;
    const parts = clean.split('/').filter(Boolean);
    let cur = '';
    for (const seg of parts) {
      cur = cur ? `${cur}/${seg}` : seg;
      allPaths.add(cur);
    }
  };
  for (const t of topics) addPathWithAncestors(t);
  for (const p of papers) {
    if (p.topic) addPathWithAncestors(p.topic);
  }

  const byPath = new Map<string, FolderTreeNode>();
  const sortedPaths = Array.from(allPaths).sort((a, b) => a.localeCompare(b));
  for (const fullPath of sortedPaths) {
    const idx = fullPath.lastIndexOf('/');
    const parentPath = idx >= 0 ? fullPath.slice(0, idx) : '';
    const name = idx >= 0 ? fullPath.slice(idx + 1) : fullPath;
    byPath.set(fullPath, {
      path: fullPath,
      name,
      parentPath,
      children: [],
      directPapers: [],
      allPapers: [],
      previewPapers: [],
    });
  }

  const roots: FolderTreeNode[] = [];
  for (const node of byPath.values()) {
    if (node.parentPath && byPath.has(node.parentPath)) {
      byPath.get(node.parentPath)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  for (const p of papers) {
    const clean = (p.topic || '').replace(/^\/+|\/+$/g, '').trim();
    if (!clean) continue;
    const direct = byPath.get(clean);
    if (direct) direct.directPapers.push(p);
    // Walk up ancestors to populate allPapers
    const parts = clean.split('/').filter(Boolean);
    let cur = '';
    for (const seg of parts) {
      cur = cur ? `${cur}/${seg}` : seg;
      const anc = byPath.get(cur);
      if (anc) anc.allPapers.push(p);
    }
  }

  for (const node of byPath.values()) {
    node.children.sort((a, b) => a.name.localeCompare(b.name));
    node.directPapers.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    node.allPapers.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const withPdf = node.allPapers.filter((p) => p.hasPdf);
    const withoutPdf = node.allPapers.filter((p) => !p.hasPdf);
    node.previewPapers = [...withPdf, ...withoutPdf].slice(0, 3);
  }

  return { roots, byPath };
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  papers,
  topics,
  allTags,
  notes,
  skills,
  vaultPath,
  agenteroCatalogDetected,
  trashCount,
  duplicateGroupCount,
  isWide,
  titleDisplayMode,
  libraryViewMode,
  uiFontSize,
  translatingTitleIds,
  bridge,
  caps,
  onTitleDisplayModeChange,
  onLibraryViewModeChange,
  onUiFontSizeChange,
  onOpenPaper,
  onOpenVaultNote,
  onOpenImport,
  onOpenSettings,
  onOpenTrash,
  onOpenDuplicates,
  onEditMetadata,
  onTrashPaper,
  onTrashNote,
  onRescan,
  onCreateVaultNote,
  onLaunchSkill,
  onCreateSkill,
  onEditSkill,
  onAttachPapersContext,
  onFoldersChanged,
}) => {
  const [selectedTopic, setSelectedTopic] = useState<string>('');
  const [selectedState, setSelectedState] = useState<ReadingState | 'all'>('all');
  const [selectedTag, setSelectedTag] = useState<string>('');
  const [sortBy, setSortBy] = useState<SortKey>('updated');
  const [section, setSection] = useState<'papers' | 'notes' | 'skills'>('papers');
  const [selectedNoteKind, setSelectedNoteKind] = useState<NoteKind | 'all'>('all');
  const [selectedPaperIds, setSelectedPaperIds] = useState<Set<string>>(() => new Set());
  const [searchText, setSearchText] = useState('');
  const [ftsHits, setFtsHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [autoTaggingBatch, setAutoTaggingBatch] = useState(false);
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [newNoteKind, setNewNoteKind] = useState<NoteKind>('general');
  const [creatingNote, setCreatingNote] = useState(false);

  // Sidebar folder tree expansion state
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());

  // Folder management state
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  const [renameFolderDraft, setRenameFolderDraft] = useState('');
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);

  // Move paper to folder modal state
  const [movingPaper, setMovingPaper] = useState<PaperRecord | null>(null);
  const [moveTargetFolder, setMoveTargetFolder] = useState('');

  // Drag-and-drop papers into folders state
  const [draggingPaperIds, setDraggingPaperIds] = useState<string[]>([]);
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);

  const availableSkills = useMemo<CustomSkillRecord[]>(() => {
    if (skills && skills.length > 0) return skills;
    return RESEARCH_SKILLS.map((s) => ({
      ...s,
      grillEnabled: true,
      source: 'builtin' as const,
      rawMarkdown: '',
      body: '',
    }));
  }, [skills]);

  const handlePaperDragStart = (e: React.DragEvent, paperId: string) => {
    const ids = selectedPaperIds.has(paperId)
      ? Array.from(selectedPaperIds)
      : [paperId];
    setDraggingPaperIds(ids);
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('application/x-paperread-papers', JSON.stringify(ids));
      e.dataTransfer.setData('text/plain', ids.join(','));
    } catch {
      // ignore sandbox dataTransfer quirks
    }
  };

  const handlePaperDragEnd = () => {
    setDraggingPaperIds([]);
    setDragOverTarget(null);
  };

  const handleFolderDragOver = (e: React.DragEvent, targetKey: string) => {
    const hasPayload =
      draggingPaperIds.length > 0 ||
      Array.from(e.dataTransfer.types || []).includes('application/x-paperread-papers');
    if (!hasPayload) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverTarget !== targetKey) setDragOverTarget(targetKey);
  };

  const handleFolderDragLeave = (e: React.DragEvent, targetKey: string) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    if (dragOverTarget === targetKey) setDragOverTarget(null);
  };

  const handleFolderDrop = async (e: React.DragEvent, targetTopic: string) => {
    e.preventDefault();
    e.stopPropagation();
    let ids = draggingPaperIds;
    if (ids.length === 0) {
      try {
        const raw = e.dataTransfer.getData('application/x-paperread-papers');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) ids = parsed.map(String);
        }
      } catch {
        // ignore
      }
    }
    setDraggingPaperIds([]);
    setDragOverTarget(null);
    if (!ids || ids.length === 0) return;

    setFolderBusy(true);
    try {
      const res = await bridge.callTool<{ movedCount: number; topic: string }>(
        'app_move_papers_batch',
        { paper_ids: ids, topic: targetTopic }
      );
      setSelectedPaperIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      await onFoldersChanged?.(
        res.movedCount > 0
          ? `已将 ${res.movedCount} 篇论文拖入「${targetTopic || '根目录 (papers/)'}」`
          : `所选论文已在「${targetTopic || '根目录 (papers/)'}」中`
      );
    } catch (err) {
      await onFoldersChanged?.(
        `移动失败：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setFolderBusy(false);
    }
  };

  const { roots: folderRoots, byPath: foldersByPath } = useMemo(
    () => buildFolderTree(topics, papers),
    [topics, papers]
  );

  const hasActiveFilter = Boolean(
    selectedState !== 'all' || selectedTag || searchText.trim()
  );

  const visibleSubfolders = useMemo<FolderTreeNode[]>(() => {
    if (hasActiveFilter || ftsHits !== null) return [];
    if (!selectedTopic) return folderRoots;
    return foldersByPath.get(selectedTopic)?.children || [];
  }, [hasActiveFilter, ftsHits, selectedTopic, folderRoots, foldersByPath]);

  const filteredPapers = useMemo(() => {
    const list = papers.filter((p) => {
      if (
        selectedTopic &&
        p.topic !== selectedTopic &&
        !p.topic.startsWith(`${selectedTopic}/`)
      ) {
        return false;
      }
      if (selectedState !== 'all' && p.state !== selectedState) return false;
      if (selectedTag && !p.tags.includes(selectedTag)) return false;
      if (searchText.trim() && ftsHits === null) {
        const q = searchText.trim().toLowerCase();
        return (
          p.title.toLowerCase().includes(q) ||
          (p.titleZh && p.titleZh.toLowerCase().includes(q)) ||
          p.authors.some((a) => a.toLowerCase().includes(q)) ||
          p.venue.toLowerCase().includes(q) ||
          p.arxivId.toLowerCase().includes(q) ||
          p.doi.toLowerCase().includes(q) ||
          p.tags.some((t) => t.toLowerCase().includes(q))
        );
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'impact_factor') {
        const af = a.impactFactor ?? a.journalMetrics?.impactFactor ?? -1;
        const bf = b.impactFactor ?? b.journalMetrics?.impactFactor ?? -1;
        if (bf !== af) return bf - af;
        return (b.year ?? 0) - (a.year ?? 0);
      }
      if (sortBy === 'year') {
        const ay = a.year ?? 0;
        const by = b.year ?? 0;
        if (by !== ay) return by - ay;
        return b.updatedAt.localeCompare(a.updatedAt);
      }
      if (sortBy === 'title') {
        const at =
          titleDisplayMode !== 'original' && a.titleZh ? a.titleZh : a.title;
        const bt =
          titleDisplayMode !== 'original' && b.titleZh ? b.titleZh : b.title;
        return at.localeCompare(bt);
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [
    papers,
    selectedTopic,
    selectedState,
    selectedTag,
    searchText,
    ftsHits,
    sortBy,
    titleDisplayMode,
  ]);

  // Papers shown directly below folder cards/rows in the current directory
  const displayedDirectoryPapers = useMemo(() => {
    if (hasActiveFilter || !selectedTopic) {
      // At root without filters: show root papers first if any exist; if all papers live in folders, show all papers below folders
      if (!hasActiveFilter && !selectedTopic && visibleSubfolders.length > 0) {
        const rootOnly = filteredPapers.filter((p) => !p.topic);
        return rootOnly.length > 0 ? rootOnly : filteredPapers;
      }
      return filteredPapers;
    }
    // Inside a folder with subfolders: prioritize direct papers, or all descendant papers if no direct papers
    if (visibleSubfolders.length > 0) {
      const direct = filteredPapers.filter((p) => p.topic === selectedTopic);
      return direct.length > 0 ? direct : filteredPapers;
    }
    return filteredPapers;
  }, [filteredPapers, hasActiveFilter, selectedTopic, visibleSubfolders.length]);

  const showingRootFallbackAll =
    !hasActiveFilter &&
    !selectedTopic &&
    visibleSubfolders.length > 0 &&
    filteredPapers.every((p) => Boolean(p.topic));

  // Collect paper IDs needing PDF page-1 thumbnails in Card View (folder previews + visible cards)
  const thumbPaperIds = useMemo(() => {
    if (section !== 'papers' || libraryViewMode !== 'cards' || ftsHits !== null) {
      return [];
    }
    const ids: string[] = [];
    const seen = new Set<string>();
    const push = (p: PaperRecord) => {
      if (!p.hasPdf || seen.has(p.paperId)) return;
      seen.add(p.paperId);
      ids.push(p.paperId);
    };
    for (const folder of visibleSubfolders) {
      for (const p of folder.previewPapers) push(p);
    }
    for (const p of displayedDirectoryPapers.slice(0, 36)) {
      push(p);
    }
    return ids;
  }, [section, libraryViewMode, ftsHits, visibleSubfolders, displayedDirectoryPapers]);

  const thumbnails = usePaperThumbnails(
    bridge,
    thumbPaperIds,
    section === 'papers' && libraryViewMode === 'cards' && ftsHits === null
  );

  const toggleExpandFolder = (folderPath: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  };

  const enterFolder = (folderPath: string) => {
    setSection('papers');
    setSelectedTopic(folderPath);
    setFtsHits(null);
    if (folderPath) {
      setExpandedFolders((prev) => {
        const next = new Set(prev);
        const parts = folderPath.split('/').filter(Boolean);
        let cur = '';
        for (const seg of parts) {
          cur = cur ? `${cur}/${seg}` : seg;
          next.add(cur);
        }
        return next;
      });
    }
  };

  const breadcrumbSegments = useMemo(() => {
    if (!selectedTopic) return [];
    const parts = selectedTopic.split('/').filter(Boolean);
    const segs: Array<{ label: string; path: string }> = [];
    let cur = '';
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      segs.push({ label: p, path: cur });
    }
    return segs;
  }, [selectedTopic]);

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = newFolderName.trim();
    if (!raw) return;
    const fullPath =
      selectedTopic && !raw.includes('/') ? `${selectedTopic}/${raw}` : raw;
    setFolderBusy(true);
    setFolderError(null);
    try {
      const res = await bridge.callTool<{ topic: string }>('app_manage_folder', {
        action: 'create',
        folder_path: fullPath,
      });
      setNewFolderName('');
      setCreatingFolder(false);
      await onFoldersChanged?.(`已新建文件夹「${res.topic}」`);
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : String(err));
    } finally {
      setFolderBusy(false);
    }
  };

  const handleRenameFolder = async (oldTopic: string) => {
    const next = renameFolderDraft.trim();
    if (!next || next === oldTopic) {
      setRenamingFolder(null);
      return;
    }
    setFolderBusy(true);
    setFolderError(null);
    try {
      const res = await bridge.callTool<{ newTopic: string; movedPapers: number }>(
        'app_manage_folder',
        {
          action: 'rename',
          folder_path: oldTopic,
          new_folder_path: next,
        }
      );
      if (selectedTopic === oldTopic) setSelectedTopic(res.newTopic);
      setRenamingFolder(null);
      await onFoldersChanged?.(
        `已重命名为「${res.newTopic}」${
          res.movedPapers > 0 ? `（含 ${res.movedPapers} 篇论文）` : ''
        }`
      );
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : String(err));
    } finally {
      setFolderBusy(false);
    }
  };

  const handleDeleteFolder = async (topic: string) => {
    setFolderBusy(true);
    setFolderError(null);
    try {
      await bridge.callTool('app_manage_folder', {
        action: 'delete',
        folder_path: topic,
      });
      if (selectedTopic === topic) setSelectedTopic('');
      await onFoldersChanged?.(`已删除空文件夹「${topic}」`);
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : String(err));
    } finally {
      setFolderBusy(false);
    }
  };

  const handleConfirmMovePaper = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!movingPaper) return;
    setFolderBusy(true);
    setFolderError(null);
    try {
      const target = moveTargetFolder.trim();
      await bridge.callTool('app_move_paper', {
        paper_id: movingPaper.paperId,
        topic: target,
      });
      setMovingPaper(null);
      await onFoldersChanged?.(
        `已将论文移动到「${target || '根目录 (papers/)'}」`
      );
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : String(err));
    } finally {
      setFolderBusy(false);
    }
  };

  const runFullTextSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchText.trim()) {
      setFtsHits(null);
      return;
    }
    setSearching(true);
    try {
      const res = await bridge.callTool<{ hits: SearchHit[] }>('search_vault', {
        query: searchText.trim(),
        scope: 'all',
        limit: 30,
      });
      setFtsHits(res.hits || []);
    } catch {
      setFtsHits([]);
    } finally {
      setSearching(false);
    }
  };

  const handleRescanClick = async () => {
    setRescanning(true);
    try {
      await onRescan();
    } finally {
      setRescanning(false);
    }
  };

  const untaggedCount = useMemo(
    () => papers.filter((p) => p.tags.length === 0).length,
    [papers]
  );

  const handleBatchAutoTag = async () => {
    if (autoTaggingBatch || untaggedCount === 0) return;
    setAutoTaggingBatch(true);
    try {
      const res = await bridge.callTool<{
        totalTargeted: number;
        updatedCount: number;
      }>('app_auto_tag_papers', { limit: 30 });
      await onFoldersChanged?.(
        res.updatedCount > 0
          ? `已自动为 ${res.updatedCount} 篇论文补齐标签`
          : '未能为无标签论文提取到新标签，请检查 AI 引擎或论文摘要'
      );
    } catch (err) {
      await onFoldersChanged?.(
        `自动补标失败：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setAutoTaggingBatch(false);
    }
  };

  const handleCreateNoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNoteTitle.trim()) return;
    await onCreateVaultNote(newNoteTitle.trim(), newNoteKind);
    setNewNoteTitle('');
    setNewNoteKind('general');
    setCreatingNote(false);
  };

  const paperById = useMemo(
    () => new Map(papers.map((p) => [p.paperId, p])),
    [papers]
  );

  const selectedPapers = useMemo(
    () =>
      Array.from(selectedPaperIds)
        .map((id) => paperById.get(id))
        .filter((p): p is PaperRecord => Boolean(p)),
    [selectedPaperIds, paperById]
  );

  const togglePaperSelection = (paperId: string) => {
    setSelectedPaperIds((prev) => {
      const next = new Set(prev);
      if (next.has(paperId)) next.delete(paperId);
      else next.add(paperId);
      return next;
    });
  };

  const allDisplayedSelected =
    displayedDirectoryPapers.length > 0 &&
    displayedDirectoryPapers.every((p) => selectedPaperIds.has(p.paperId));

  const toggleSelectAllDisplayed = () => {
    setSelectedPaperIds((prev) => {
      const next = new Set(prev);
      if (allDisplayedSelected) {
        for (const p of displayedDirectoryPapers) next.delete(p.paperId);
      } else {
        for (const p of displayedDirectoryPapers) next.add(p.paperId);
      }
      return next;
    });
  };

  const filteredNotes = useMemo(() => {
    if (selectedNoteKind === 'all') return notes;
    return notes.filter((n) => (n.kind || 'general') === selectedNoteKind);
  }, [notes, selectedNoteKind]);

  const getPaperDisplayTitle = (p: PaperRecord) => {
    const hasZh = Boolean(p.titleZh && p.titleZh.trim());
    const primary = titleDisplayMode !== 'original' && hasZh ? p.titleZh : p.title;
    const bilingualSub =
      titleDisplayMode === 'bilingual' &&
      hasZh &&
      p.titleZh.trim() !== p.title.trim()
        ? p.title
        : null;
    return { primary, bilingualSub, hasZh };
  };

  const renderSidebarFolderNode = (node: FolderTreeNode, depth: number) => {
    const isExpanded = expandedFolders.has(node.path);
    const isActive = section === 'papers' && selectedTopic === node.path;
    const hasExpandable =
      node.children.length > 0 || node.directPapers.length > 0;

    return (
      <div key={node.path} className="sidebar-tree-branch">
        <div
          className={`sidebar-tree-row${isActive ? ' active' : ''}${
            dragOverTarget === node.path ? ' drop-target-active' : ''
          }`}
          style={{ paddingLeft: 8 + depth * 14 }}
          onDragOver={(e) => handleFolderDragOver(e, node.path)}
          onDragLeave={(e) => handleFolderDragLeave(e, node.path)}
          onDrop={(e) => void handleFolderDrop(e, node.path)}
        >
          <button
            type="button"
            className={`sidebar-tree-chevron${hasExpandable ? '' : ' invisible'}`}
            onClick={(e) => {
              e.stopPropagation();
              toggleExpandFolder(node.path);
            }}
            title={isExpanded ? '收起文件夹' : '展开查看论文'}
          >
            {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
          <button
            type="button"
            className="sidebar-tree-btn"
            onClick={() => enterFolder(node.path)}
            title={`${node.path}（${node.allPapers.length} 篇）`}
          >
            {isExpanded || isActive ? (
              <FolderOpen size={14} className="sidebar-folder-icon" />
            ) : (
              <Folder size={14} className="sidebar-folder-icon" />
            )}
            <span className="sidebar-tree-label">{node.name}</span>
            <span className="sidebar-tree-count">{node.allPapers.length}</span>
          </button>
          <div className="folder-row-actions">
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              style={{ width: 22, height: 22 }}
              title="重命名文件夹"
              onClick={(e) => {
                e.stopPropagation();
                setRenamingFolder(node.path);
                setRenameFolderDraft(node.path);
                setFolderError(null);
              }}
            >
              <Pencil size={11} />
            </button>
            {node.allPapers.length === 0 && (
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                style={{ width: 22, height: 22, color: 'var(--danger)' }}
                title="删除空文件夹"
                disabled={folderBusy}
                onClick={(e) => {
                  e.stopPropagation();
                  handleDeleteFolder(node.path);
                }}
              >
                <Trash2 size={11} />
              </button>
            )}
          </div>
        </div>

        {isExpanded && (
          <div className="sidebar-tree-children">
            {node.children.map((child) =>
              renderSidebarFolderNode(child, depth + 1)
            )}
            {node.directPapers.map((p) => {
              const { primary } = getPaperDisplayTitle(p);
              return (
                <button
                  key={p.paperId}
                  type="button"
                  className="sidebar-tree-paper"
                  style={{ paddingLeft: 28 + depth * 14 }}
                  onClick={() => onOpenPaper(p.paperId)}
                  title={primary}
                >
                  <FileText size={12} className="sidebar-paper-icon" />
                  <span className="sidebar-tree-label">{primary}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const renderPaperCoverFallback = (p: PaperRecord, compact = false) => {
    const { primary } = getPaperDisplayTitle(p);
    return (
      <div className={`paper-cover-fallback${compact ? ' compact' : ''}`}>
        <div className="paper-cover-fallback-venue">
          {p.venue || (p.arxivId ? `arXiv:${p.arxivId}` : 'Academic Paper')}
        </div>
        <div className="paper-cover-fallback-title">{primary}</div>
        {!compact && p.authors.length > 0 && (
          <div className="paper-cover-fallback-authors">
            {p.authors.slice(0, 2).join(', ')}
            {p.authors.length > 2 ? ' et al.' : ''}
          </div>
        )}
        <div className="paper-cover-fallback-lines" aria-hidden="true">
          <span />
          <span />
          <span style={{ width: '74%' }} />
        </div>
      </div>
    );
  };

  return (
    <div className="library-layout view-enter">
      {isWide && (
        <aside className="library-sidebar">
          {/* Primary Workspace Navigation */}
          <nav className="sidebar-nav-group">
            <button
              type="button"
              className={`nav-item nav-item-primary ${
                section === 'papers' && !selectedTopic ? 'active' : ''
              }${dragOverTarget === '__ROOT__' ? ' drop-target-active' : ''}`}
              onDragOver={(e) => handleFolderDragOver(e, '__ROOT__')}
              onDragLeave={(e) => handleFolderDragLeave(e, '__ROOT__')}
              onDrop={(e) => void handleFolderDrop(e, '')}
              onClick={() => {
                setSection('papers');
                setSelectedTopic('');
                setSelectedState('all');
                setSelectedTag('');
                setFtsHits(null);
              }}
            >
              <span className="nav-item-label">
                <Library size={15} /> 论文库
              </span>
              <span className="badge">{papers.length}</span>
            </button>

            {/* Expandable Folder & Paper Tree */}
            <div className="sidebar-folder-tree">
              {folderRoots.map((node) => renderSidebarFolderNode(node, 0))}

              <button
                type="button"
                className="sidebar-action-link"
                onClick={() => {
                  setSection('papers');
                  setCreatingFolder((v) => !v);
                  setFolderError(null);
                }}
              >
                <FolderPlus size={14} /> 新建文件夹
              </button>
            </div>
          </nav>

          <div className="sidebar-divider" />

          {/* Knowledge Notes & AI Workbench */}
          <nav className="sidebar-nav-group">
            <button
              type="button"
              className={`nav-item ${section === 'notes' ? 'active' : ''}`}
              onClick={() => {
                setSection('notes');
                setFtsHits(null);
              }}
            >
              <span className="nav-item-label">
                <FileText size={15} /> 知识笔记
              </span>
              <span className="badge">{notes.length}</span>
            </button>
            <button
              type="button"
              className={`nav-item ${section === 'skills' ? 'active' : ''}`}
              onClick={() => {
                setSection('skills');
                setFtsHits(null);
              }}
            >
              <span className="nav-item-label">
                <Wand2 size={15} /> AI 研究工作台
              </span>
              <span className="badge badge-reading">{availableSkills.length}</span>
            </button>
          </nav>

          {/* Bottom Pinned Maintenance, Settings & Font Size */}
          <div className="sidebar-footer">
            <button
              type="button"
              className="nav-item"
              onClick={onOpenDuplicates}
            >
              <span className="nav-item-label">
                <CopyCheck size={14} /> 查重清理
              </span>
              {duplicateGroupCount > 0 && (
                <span
                  className="badge"
                  style={{
                    color: 'var(--warning)',
                    background:
                      'color-mix(in srgb, var(--warning) 14%, transparent)',
                    borderColor: 'transparent',
                  }}
                >
                  {duplicateGroupCount}
                </span>
              )}
            </button>
            <button type="button" className="nav-item" onClick={onOpenTrash}>
              <span className="nav-item-label">
                <Trash2 size={14} /> 回收站
              </span>
              {trashCount > 0 && <span className="badge">{trashCount}</span>}
            </button>
            <button type="button" className="nav-item" onClick={onOpenSettings}>
              <span className="nav-item-label">
                <Settings size={14} /> 设置
              </span>
            </button>

            <div className="sidebar-font-row" title="调节界面字体大小（不影响 PDF 原文清晰度）">
              <span className="sidebar-font-label">字号</span>
              <div className="sidebar-font-controls">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={uiFontSize <= 12}
                  onClick={() => onUiFontSizeChange(uiFontSize - 1)}
                  title="缩小界面字号"
                >
                  A-
                </button>
                <span className="sidebar-font-val">{uiFontSize}px</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={uiFontSize >= 18}
                  onClick={() => onUiFontSizeChange(uiFontSize + 1)}
                  title="放大界面字号"
                >
                  A+
                </button>
              </div>
            </div>

            <div className="sidebar-vault-foot" title={vaultPath}>
              <div>Vault: {vaultPath}</div>
              {agenteroCatalogDetected && (
                <div style={{ color: 'var(--success)', marginTop: 2 }}>
                  已兼容 Agentero Vault
                </div>
              )}
            </div>
          </div>
        </aside>
      )}

      {/* Main Content */}
      <div className="library-content">
        {/* Row 1: Search & Clear Labeled Primary Actions */}
        <div className="library-toolbar">
          <form onSubmit={runFullTextSearch} className="search-box">
            <Search size={15} />
            <input
              className="input"
              placeholder="搜索论文标题、作者、DOI，按回车全文检索 PDF 与笔记..."
              value={searchText}
              onChange={(e) => {
                setSearchText(e.target.value);
                if (!e.target.value.trim()) setFtsHits(null);
              }}
            />
          </form>

          <div className="library-toolbar-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={onOpenImport}
            >
              <Plus size={15} /> 导入论文
            </button>
            {section === 'papers' && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setCreatingFolder((v) => !v);
                  setFolderError(null);
                }}
              >
                <FolderPlus size={14} /> 新建文件夹
              </button>
            )}
            {section === 'notes' && (
              <button
                type="button"
                className="btn"
                onClick={() => setCreatingNote((v) => !v)}
              >
                <Plus size={14} /> 新建笔记
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost"
              onClick={handleRescanClick}
              disabled={rescanning}
              title="重新扫描本地 Vault 目录与索引"
            >
              <RefreshCw size={14} className={rescanning ? 'spin' : ''} />
              刷新
            </button>
            {!isWide && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={onOpenSettings}
              >
                <Settings size={14} /> 设置
              </button>
            )}
          </div>
        </div>

        {/* Inline New Folder Bar (discoverable in both wide & narrow modes) */}
        {creatingFolder && (
          <form onSubmit={handleCreateFolder} className="inline-create-bar">
            <FolderPlus size={15} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            <input
              className="input"
              placeholder={
                selectedTopic
                  ? `在「${selectedTopic}」下新建子文件夹，或输入完整路径如 bio/asthma`
                  : '输入新文件夹名称（支持子路径，如 11.23组会 或 llm/rag）'
              }
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              autoFocus
            />
            <button
              type="submit"
              className="btn btn-primary"
              disabled={folderBusy || !newFolderName.trim()}
            >
              创建
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setCreatingFolder(false);
                setFolderError(null);
              }}
            >
              取消
            </button>
            {folderError && (
              <span style={{ color: 'var(--danger)', fontSize: 'var(--fs-xs)' }}>
                {folderError}
              </span>
            )}
          </form>
        )}

        {/* Narrow-mode section switcher */}
        {!isWide && (
          <div className="narrow-filter-strip">
            <div className="segmented">
              <button
                type="button"
                className={section === 'papers' ? 'active' : ''}
                onClick={() => setSection('papers')}
              >
                论文 ({papers.length})
              </button>
              <button
                type="button"
                className={section === 'notes' ? 'active' : ''}
                onClick={() => setSection('notes')}
              >
                笔记 ({notes.length})
              </button>
              <button
                type="button"
                className={section === 'skills' ? 'active' : ''}
                onClick={() => setSection('skills')}
              >
                <Wand2 size={12} /> AI 工作台
              </button>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onOpenDuplicates}
            >
              <CopyCheck size={13} /> 查重
              {duplicateGroupCount > 0 ? ` (${duplicateGroupCount})` : ''}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onOpenTrash}
            >
              <Trash2 size={13} /> 回收站
              {trashCount > 0 ? ` (${trashCount})` : ''}
            </button>
          </div>
        )}

        {/* Row 2: View Switcher (Table / Cards) + Breadcrumb + Filters */}
        {section === 'papers' && ftsHits === null && (
          <div className="library-subbar">
            <div className="library-subbar-left">
              <div className="view-mode-switch" role="tablist" aria-label="视图切换">
                <button
                  type="button"
                  role="tab"
                  aria-selected={libraryViewMode === 'table'}
                  className={libraryViewMode === 'table' ? 'active' : ''}
                  onClick={() => onLibraryViewModeChange('table')}
                >
                  <Table2 size={14} /> 表格视图
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={libraryViewMode === 'cards'}
                  className={libraryViewMode === 'cards' ? 'active' : ''}
                  onClick={() => onLibraryViewModeChange('cards')}
                >
                  <LayoutGrid size={14} /> 卡片视图
                </button>
              </div>

              {selectedTopic && (
                <nav className="library-breadcrumb" aria-label="文件夹路径">
                  <button
                    type="button"
                    className={`breadcrumb-link${
                      dragOverTarget === '__ROOT__' ? ' drop-target-active' : ''
                    }`}
                    onDragOver={(e) => handleFolderDragOver(e, '__ROOT__')}
                    onDragLeave={(e) => handleFolderDragLeave(e, '__ROOT__')}
                    onDrop={(e) => void handleFolderDrop(e, '')}
                    onClick={() => enterFolder('')}
                  >
                    论文库
                  </button>
                  {breadcrumbSegments.map((seg, idx) => (
                    <React.Fragment key={seg.path}>
                      <ChevronRight size={13} className="breadcrumb-sep" />
                      <button
                        type="button"
                        className={`breadcrumb-link${
                          idx === breadcrumbSegments.length - 1 ? ' current' : ''
                        }${dragOverTarget === seg.path ? ' drop-target-active' : ''}`}
                        onDragOver={(e) => handleFolderDragOver(e, seg.path)}
                        onDragLeave={(e) => handleFolderDragLeave(e, seg.path)}
                        onDrop={(e) => void handleFolderDrop(e, seg.path)}
                        onClick={() => enterFolder(seg.path)}
                      >
                        {seg.label}
                      </button>
                    </React.Fragment>
                  ))}
                </nav>
              )}
            </div>

            <div className="library-subbar-right">
              {/* Reading state filter */}
              <div className="segmented">
                {(['all', 'unread', 'reading', 'done'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    className={selectedState === st ? 'active' : ''}
                    onClick={() => setSelectedState(st)}
                  >
                    {st === 'all' ? '全部' : STATE_LABEL[st]}
                  </button>
                ))}
              </div>

              {/* Tag filter select + auto-tag trigger */}
              {allTags.length > 0 && (
                <div className="subbar-select-wrap">
                  <Hash size={12} style={{ color: 'var(--text-3)' }} />
                  <select
                    className="select subbar-select"
                    value={selectedTag}
                    onChange={(e) => setSelectedTag(e.target.value)}
                    title="按标签筛选"
                  >
                    <option value="">全部标签</option>
                    {allTags.map((t) => (
                      <option key={t} value={t}>
                        #{t}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {untaggedCount > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={autoTaggingBatch}
                  onClick={handleBatchAutoTag}
                  title={`为 ${untaggedCount} 篇无标签论文自动生成标签`}
                >
                  {autoTaggingBatch ? (
                    <Loader2 size={12} className="spin" />
                  ) : (
                    <Sparkles size={12} />
                  )}
                  自动补标 ({untaggedCount})
                </button>
              )}

              {/* Title language switch */}
              <div
                className="segmented title-mode-switch"
                title="切换论文标题语言"
              >
                <button
                  type="button"
                  className={titleDisplayMode === 'original' ? 'active' : ''}
                  onClick={() => onTitleDisplayModeChange('original')}
                >
                  原文
                </button>
                <button
                  type="button"
                  className={titleDisplayMode === 'translated' ? 'active' : ''}
                  onClick={() => onTitleDisplayModeChange('translated')}
                >
                  {titleDisplayMode === 'translated' &&
                  translatingTitleIds.size > 0 ? (
                    <Loader2 size={11} className="spin" />
                  ) : (
                    <Languages size={11} />
                  )}
                  译文
                </button>
                <button
                  type="button"
                  className={titleDisplayMode === 'bilingual' ? 'active' : ''}
                  onClick={() => onTitleDisplayModeChange('bilingual')}
                >
                  双语
                </button>
              </div>

              {/* Sort select */}
              <div className="subbar-select-wrap">
                <ArrowUpDown size={13} style={{ color: 'var(--text-3)' }} />
                <select
                  className="select subbar-select"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortKey)}
                  title="论文排序方式"
                >
                  <option value="updated">最近更新</option>
                  <option value="impact_factor">影响因子 ↓</option>
                  <option value="year">发表年份 ↓</option>
                  <option value="title">标题 A-Z</option>
                </select>
              </div>

              {displayedDirectoryPapers.length > 0 && (
                <button
                  type="button"
                  className={`btn btn-sm ${
                    selectedPapers.length > 0 ? 'btn-primary' : 'btn-ghost'
                  }`}
                  onClick={toggleSelectAllDisplayed}
                  title="全选或取消全选当前论文，用于多篇对比、综述或提问"
                >
                  {allDisplayedSelected ? (
                    <CheckSquare size={13} />
                  ) : (
                    <Square size={13} />
                  )}
                  {selectedPapers.length > 0
                    ? `已选 ${selectedPapers.length}`
                    : '多选'}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Active FTS or Tag/State filter chips */}
        {(ftsHits !== null || selectedTag) && (
          <div className="active-filter-strip">
            {ftsHits !== null && (
              <span className="badge badge-reading">
                <Sparkles size={11} /> 全文检索「{searchText}」命中 {ftsHits.length} 条
                <button
                  type="button"
                  className="chip-close-btn"
                  onClick={() => {
                    setFtsHits(null);
                    setSearchText('');
                  }}
                >
                  <X size={11} />
                </button>
              </span>
            )}
            {selectedTag && (
              <span className="badge badge-reading">
                #{selectedTag}
                <button
                  type="button"
                  className="chip-close-btn"
                  onClick={() => setSelectedTag('')}
                >
                  <X size={11} />
                </button>
              </span>
            )}
          </div>
        )}

        <div className="library-scroll">
          {ftsHits !== null ? (
            searching ? (
              <div className="empty-state">正在全文检索...</div>
            ) : ftsHits.length === 0 ? (
              <div className="empty-state">
                <div>未找到包含「{searchText}」的论文段落、笔记或批注</div>
              </div>
            ) : (
              <div>
                {ftsHits.map((hit, idx) => (
                  <div
                    key={`${hit.cite}-${idx}`}
                    className="search-hit-card"
                    onClick={() => {
                      if (hit.sourceId.startsWith('notes/')) {
                        onOpenVaultNote(hit.sourceId);
                      } else {
                        onOpenPaper(hit.sourceId, hit.pageNum || 1, hit.markId);
                      }
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <span style={{ fontWeight: 600 }}>{hit.title}</span>
                      <span className="page-cite-chip">
                        {hit.sourceType === 'pdf_page'
                          ? `PDF · p.${hit.pageNum}`
                          : hit.sourceType === 'overlay_zh'
                            ? `全文译 · p.${hit.pageNum}`
                            : hit.sourceType === 'mark'
                              ? `批注 · p.${hit.pageNum}`
                              : '笔记'}
                      </span>
                    </div>
                    <div className="search-hit-snippet">{hit.snippet}</div>
                  </div>
                ))}
              </div>
            )
          ) : section === 'skills' ? (
            <div className="skills-workbench">
              <div className="skills-workbench-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 600 }}>
                    AI 研究工作台 · {availableSkills.length} 个技能
                  </span>
                  {selectedPapers.length > 0 && (
                    <>
                      <span className="selection-count-pill">
                        已选 {selectedPapers.length} 篇论文
                      </span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setSelectedPaperIds(new Set())}
                      >
                        清空
                      </button>
                    </>
                  )}
                </div>
                {onCreateSkill && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={onCreateSkill}
                  >
                    <Plus size={14} /> 新建 / 导入技能
                  </button>
                )}
              </div>

              <div className="skills-grid-minimal">
                {availableSkills.map((skill) => {
                  const IconComp =
                    skill.id === 'paper-deep-read'
                      ? BookOpen
                      : skill.id === 'paper-compare'
                        ? Columns3
                        : skill.id === 'paper-qa'
                          ? MessageCircleQuestion
                          : skill.id === 'literature-survey'
                            ? Compass
                            : skill.id === 'paper-critique'
                              ? Scale
                              : skill.id === 'idea-evaluator'
                                ? Lightbulb
                                : skill.id === 'academic-writing'
                                  ? FilePenLine
                                  : Sparkles;
                  return (
                    <div key={skill.id} className="skill-card-wrap">
                      <button
                        type="button"
                        className="skill-card-minimal"
                        onClick={() =>
                          onLaunchSkill(
                            skill.id,
                            skill.maxPapers === 1
                              ? selectedPapers.slice(0, 1)
                              : selectedPapers
                          )
                        }
                      >
                        <span
                          className={`skill-card-icon ${
                            (NOTE_KIND_META[skill.noteKind] || NOTE_KIND_META.general)
                              .badgeClass
                          }`}
                        >
                          <IconComp size={17} />
                        </span>
                        <span className="skill-card-text">
                          <span className="skill-card-title-row">
                            <span className="skill-card-title">{skill.titleZh}</span>
                            {skill.source === 'custom' && (
                              <span className="badge badge-done">自定义</span>
                            )}
                            {skill.source === 'builtin-overridden' && (
                              <span className="badge badge-reading">已修改</span>
                            )}
                          </span>
                          <span className="skill-card-sub">{skill.subtitleZh}</span>
                        </span>
                      </button>
                      {onEditSkill && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm skill-card-edit-btn"
                          title="编辑此技能的协议与指令"
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditSkill(skill);
                          }}
                        >
                          <Pencil size={12} /> 编辑
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : section === 'notes' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <span style={{ fontWeight: 600 }}>
                  知识库笔记 (notes/) · 共 {filteredNotes.length} 篇
                </span>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setCreatingNote((v) => !v)}
                >
                  <Plus size={14} /> 新建笔记
                </button>
              </div>

              <div className="note-kind-filter-strip">
                <button
                  type="button"
                  className={`badge ${selectedNoteKind === 'all' ? 'badge-reading' : ''}`}
                  style={{ cursor: 'pointer' }}
                  onClick={() => setSelectedNoteKind('all')}
                >
                  全部 ({notes.length})
                </button>
                {NOTE_KIND_ORDER.map((kind) => {
                  const count = notes.filter((n) => (n.kind || 'general') === kind).length;
                  if (count === 0 && selectedNoteKind !== kind) return null;
                  const meta = NOTE_KIND_META[kind];
                  return (
                    <button
                      key={kind}
                      type="button"
                      className={`badge ${
                        selectedNoteKind === kind ? 'badge-reading' : meta.badgeClass
                      }`}
                      style={{ cursor: 'pointer' }}
                      onClick={() =>
                        setSelectedNoteKind(selectedNoteKind === kind ? 'all' : kind)
                      }
                    >
                      {meta.labelZh} ({count})
                    </button>
                  );
                })}
              </div>

              {creatingNote && (
                <form
                  onSubmit={handleCreateNoteSubmit}
                  style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}
                >
                  <select
                    className="select"
                    style={{ width: 'auto', height: 34 }}
                    value={newNoteKind}
                    onChange={(e) => setNewNoteKind(e.target.value as NoteKind)}
                  >
                    {NOTE_KIND_ORDER.map((k) => (
                      <option key={k} value={k}>
                        {NOTE_KIND_META[k].labelZh}
                      </option>
                    ))}
                  </select>
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 180 }}
                    placeholder="输入笔记标题，例如：KV-Cache 压缩方法对比"
                    value={newNoteTitle}
                    onChange={(e) => setNewNoteTitle(e.target.value)}
                    autoFocus
                  />
                  <button type="submit" className="btn btn-primary">
                    创建笔记
                  </button>
                </form>
              )}

              {filteredNotes.length === 0 ? (
                <div className="empty-state">
                  <div>{notes.length === 0 ? '还没有知识库笔记' : '当前分类下暂无笔记'}</div>
                  <div style={{ color: 'var(--text-3)' }}>
                    你可以勾选论文运行「精读讲义 / 多篇对比 / 深度综述」自动生成，或点击上方「新建笔记」
                  </div>
                </div>
              ) : (
                filteredNotes.map((n) => {
                  const meta = NOTE_KIND_META[n.kind || 'general'];
                  return (
                    <div
                      key={n.notePath}
                      className="paper-card"
                      onClick={() => onOpenVaultNote(n.notePath)}
                    >
                      <div className="paper-card-header">
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 7,
                            minWidth: 0,
                            flex: 1,
                          }}
                        >
                          <span
                            className={`badge ${meta.badgeClass}`}
                            style={{ flexShrink: 0 }}
                          >
                            {meta.labelZh}
                          </span>
                          <div className="paper-card-title">{n.title}</div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          title="移入回收站"
                          onClick={(e) => {
                            e.stopPropagation();
                            onTrashNote(n);
                          }}
                        >
                          <Trash2 size={13} /> 删除
                        </button>
                      </div>
                      <div className="paper-card-meta">
                        <span>{n.notePath}</span>
                        <span>更新于 {new Date(n.updatedAt).toLocaleDateString()}</span>
                      </div>
                      {n.papers && n.papers.length > 0 && (
                        <div className="tag-row">
                          {n.papers.map((pid) => {
                            const linked = paperById.get(pid);
                            return (
                              <button
                                key={pid}
                                type="button"
                                className="badge note-linked-paper-badge"
                                title={`点击打开关联论文：${linked?.title || pid}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenPaper(pid);
                                }}
                              >
                                <BookOpen size={10} />
                                <span>
                                  {(linked?.titleZh || linked?.title || pid).slice(0, 34)}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          ) : papers.length === 0 && visibleSubfolders.length === 0 ? (
            <div className="empty-state">
              <BookOpen size={32} style={{ opacity: 0.45 }} />
              <div style={{ fontWeight: 600, fontSize: 'var(--fs-md)', color: 'var(--text-1)' }}>
                你的 PaperRead 论文库还是空的
              </div>
              <div style={{ maxWidth: 380 }}>
                点击「导入论文」粘贴 arXiv ID / DOI 或拖拽本地 PDF，或在设置中指向你现有的 Agentero Vault 目录。
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                <button type="button" className="btn btn-primary" onClick={onOpenImport}>
                  <Plus size={14} /> 导入第一篇论文
                </button>
                <button type="button" className="btn" onClick={onOpenSettings}>
                  <Settings size={14} /> 配置 Vault 路径
                </button>
              </div>
            </div>
          ) : displayedDirectoryPapers.length === 0 && visibleSubfolders.length === 0 ? (
            <div className="empty-state">
              <div style={{ fontWeight: 600, color: 'var(--text-1)' }}>
                当前目录或筛选条件下暂无论文
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                {(selectedState !== 'all' || selectedTag || searchText) && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setSelectedState('all');
                      setSelectedTag('');
                      setSearchText('');
                    }}
                  >
                    清空筛选
                  </button>
                )}
                <button type="button" className="btn btn-primary" onClick={onOpenImport}>
                  <Plus size={14} /> 导入论文
                </button>
              </div>
            </div>
          ) : libraryViewMode === 'cards' ? (
            /* =================== CARD VIEW (Folders + Cover Cards) =================== */
            <div className="library-cards-view">
              {visibleSubfolders.length > 0 && (
                <section className="library-section-block">
                  <div className="library-section-heading">
                    <span>文件夹</span>
                    <span className="library-section-count">
                      {visibleSubfolders.length}
                    </span>
                  </div>
                  <div className="folder-cards-grid">
                    {visibleSubfolders.map((folder) => (
                      <div
                        key={folder.path}
                        className={`folder-card${
                          dragOverTarget === folder.path ? ' drop-target-active' : ''
                        }`}
                        onDragOver={(e) => handleFolderDragOver(e, folder.path)}
                        onDragLeave={(e) => handleFolderDragLeave(e, folder.path)}
                        onDrop={(e) => void handleFolderDrop(e, folder.path)}
                        onClick={() => enterFolder(folder.path)}
                      >
                        {dragOverTarget === folder.path && draggingPaperIds.length > 0 && (
                          <div className="folder-drop-pill">
                            松开移入（{draggingPaperIds.length} 篇）
                          </div>
                        )}
                        <div className="folder-card-tab" aria-hidden="true" />
                        <div className="folder-card-body">
                          {/* Fanned miniature PDF covers peeking out of the folder */}
                          <div className="folder-card-fan">
                            {folder.previewPapers.length === 0 ? (
                              <div className="folder-fan-empty">空文件夹</div>
                            ) : (
                              folder.previewPapers.map((p, idx) => {
                                const thumb = thumbnails[p.paperId];
                                const total = folder.previewPapers.length;
                                const posClass =
                                  total === 1
                                    ? 'pos-center'
                                    : total === 2
                                      ? idx === 0
                                        ? 'pos-left'
                                        : 'pos-right'
                                      : idx === 0
                                        ? 'pos-left'
                                        : idx === 1
                                          ? 'pos-right'
                                          : 'pos-center';
                                return (
                                  <div
                                    key={p.paperId}
                                    className={`folder-fan-sheet ${posClass}`}
                                  >
                                    {thumb ? (
                                      <img
                                        src={thumb}
                                        alt=""
                                        loading="lazy"
                                        draggable={false}
                                      />
                                    ) : (
                                      renderPaperCoverFallback(p, true)
                                    )}
                                  </div>
                                );
                              })
                            )}
                          </div>

                          {/* Frosted translucent front pocket */}
                          <div className="folder-card-pocket">
                            <div className="folder-card-pocket-info">
                              <div className="folder-card-name" title={folder.path}>
                                {folder.name}
                              </div>
                              <div className="folder-card-meta">
                                {folder.allPapers.length} 篇论文
                              </div>
                            </div>
                            <div
                              className="folder-card-hover-actions"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                className="btn btn-ghost btn-icon btn-sm"
                                title="重命名文件夹"
                                onClick={() => {
                                  setRenamingFolder(folder.path);
                                  setRenameFolderDraft(folder.path);
                                  setFolderError(null);
                                }}
                              >
                                <Pencil size={12} />
                              </button>
                              {folder.allPapers.length === 0 && (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-icon btn-sm"
                                  style={{ color: 'var(--danger)' }}
                                  title="删除空文件夹"
                                  onClick={() => handleDeleteFolder(folder.path)}
                                >
                                  <Trash2 size={12} />
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {displayedDirectoryPapers.length > 0 && (
                <section className="library-section-block">
                  <div className="library-section-heading">
                    <span>
                      {showingRootFallbackAll
                        ? '全部论文'
                        : selectedTopic
                          ? '论文'
                          : visibleSubfolders.length > 0
                            ? '未归类论文'
                            : '全部论文'}
                    </span>
                    <span className="library-section-count">
                      {displayedDirectoryPapers.length}
                    </span>
                  </div>

                  <div className="paper-covers-grid">
                    {displayedDirectoryPapers.map((p) => {
                      const isSelected = selectedPaperIds.has(p.paperId);
                      const isTranslatingTitle = translatingTitleIds.has(p.paperId);
                      const { primary, bilingualSub, hasZh } =
                        getPaperDisplayTitle(p);
                      const thumb = thumbnails[p.paperId];
                      const ifVal =
                        p.impactFactor ?? p.journalMetrics?.impactFactor;

                      return (
                        <div
                          key={p.paperId}
                          draggable
                          onDragStart={(e) => handlePaperDragStart(e, p.paperId)}
                          onDragEnd={handlePaperDragEnd}
                          className={`paper-cover-card${isSelected ? ' selected' : ''}${
                            draggingPaperIds.includes(p.paperId) ? ' dragging-paper' : ''
                          }`}
                          onClick={() => onOpenPaper(p.paperId)}
                        >
                          <div className="paper-cover-stage">
                            {thumb ? (
                              <img
                                src={thumb}
                                alt={primary}
                                className="paper-cover-img"
                                loading="lazy"
                                draggable={false}
                              />
                            ) : (
                              renderPaperCoverFallback(p, false)
                            )}

                            <button
                              type="button"
                              className={`paper-cover-check${
                                isSelected ? ' checked' : ''
                              }`}
                              title={isSelected ? '取消勾选' : '勾选论文'}
                              onClick={(e) => {
                                e.stopPropagation();
                                togglePaperSelection(p.paperId);
                              }}
                            >
                              {isSelected ? <Check size={12} /> : null}
                            </button>

                            <div className="paper-cover-badges">
                              {!p.hasPdf && (
                                <span
                                  className="badge paper-cover-badge-warn"
                                  title="缺少有效 PDF"
                                >
                                  <AlertCircle size={10} /> 缺 PDF
                                </span>
                              )}
                              <span className={`badge badge-${p.state}`}>
                                {STATE_LABEL[p.state]}
                              </span>
                            </div>
                          </div>

                          <div className="paper-cover-info">
                            <div
                              className="paper-cover-title"
                              title={
                                titleDisplayMode === 'translated' && hasZh
                                  ? p.title
                                  : primary
                              }
                            >
                              {primary}
                              {titleDisplayMode !== 'original' &&
                                !hasZh &&
                                isTranslatingTitle && (
                                  <span className="title-translating-chip">
                                    <Loader2 size={10} className="spin" /> 翻译中
                                  </span>
                                )}
                            </div>
                            {bilingualSub && (
                              <div className="paper-cover-sub">{bilingualSub}</div>
                            )}

                            <div className="paper-cover-meta">
                              {p.authors.length > 0 && (
                                <span className="paper-cover-authors">
                                  {p.authors.slice(0, 2).join(', ')}
                                  {p.authors.length > 2 ? ' et al.' : ''}
                                </span>
                              )}
                              {p.year && <span>{p.year}</span>}
                            </div>

                            <div className="paper-cover-tags">
                              {typeof ifVal === 'number' && (
                                <span className="badge metric-badge-if">
                                  IF {ifVal.toFixed(1)}
                                </span>
                              )}
                              {p.journalMetrics?.casZone && (
                                <span className="badge metric-badge-rank">
                                  {p.journalMetrics.casZone}
                                </span>
                              )}
                              {p.journalMetrics?.ccf && (
                                <span className="badge metric-badge-rank">
                                  {p.journalMetrics.ccf}
                                </span>
                              )}
                              {p.venue && (
                                <span className="badge paper-cover-venue-pill" title={p.venue}>
                                  {p.venue}
                                </span>
                              )}
                              {p.tags.slice(0, 2).map((t) => (
                                <button
                                  key={t}
                                  type="button"
                                  className="badge"
                                  style={{ cursor: 'pointer' }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedTag(selectedTag === t ? '' : t);
                                  }}
                                >
                                  #{t}
                                </button>
                              ))}
                            </div>

                            <div
                              className="paper-cover-actions"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() => onEditMetadata(p)}
                              >
                                <Pencil size={12} /> 编辑
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() => {
                                  setMovingPaper(p);
                                  setMoveTargetFolder(p.topic || '');
                                  setFolderError(null);
                                }}
                              >
                                <FolderInput size={12} /> 移动
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                style={{ color: 'var(--danger)' }}
                                onClick={() => onTrashPaper(p)}
                              >
                                <Trash2 size={12} /> 删除
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          ) : (
            /* =================== TABLE VIEW (Folders + Papers Table) =================== */
            <div className="library-table-wrap">
              <table className="library-table">
                <thead>
                  <tr>
                    <th className="col-check">
                      <button
                        type="button"
                        className={`paper-select-box${
                          allDisplayedSelected ? ' checked' : ''
                        }`}
                        title={allDisplayedSelected ? '取消全选' : '全选'}
                        onClick={toggleSelectAllDisplayed}
                      >
                        {allDisplayedSelected ? <Check size={11} /> : null}
                      </button>
                    </th>
                    <th className="col-title">标题 / 作者</th>
                    <th className="col-venue">期刊 / 指标</th>
                    <th className="col-year">年份</th>
                    <th className="col-tags">标签</th>
                    <th className="col-state">状态</th>
                    <th className="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleSubfolders.map((folder) => (
                    <tr
                      key={`folder:${folder.path}`}
                      className={`table-folder-row${
                        dragOverTarget === folder.path ? ' drop-target-active' : ''
                      }`}
                      onDragOver={(e) => handleFolderDragOver(e, folder.path)}
                      onDragLeave={(e) => handleFolderDragLeave(e, folder.path)}
                      onDrop={(e) => void handleFolderDrop(e, folder.path)}
                      onClick={() => enterFolder(folder.path)}
                    >
                      <td className="col-check" />
                      <td className="col-title" colSpan={4}>
                        <div className="table-folder-cell">
                          <Folder size={16} className="sidebar-folder-icon" />
                          <span className="table-folder-name">{folder.name}</span>
                          <span className="badge">{folder.allPapers.length} 篇论文</span>
                        </div>
                      </td>
                      <td className="col-state">
                        <span style={{ color: 'var(--text-3)', fontSize: 'var(--fs-xs)' }}>
                          文件夹
                        </span>
                      </td>
                      <td
                        className="col-actions"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="table-row-actions">
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => {
                              setRenamingFolder(folder.path);
                              setRenameFolderDraft(folder.path);
                              setFolderError(null);
                            }}
                          >
                            重命名
                          </button>
                          {folder.allPapers.length === 0 && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ color: 'var(--danger)' }}
                              onClick={() => handleDeleteFolder(folder.path)}
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}

                  {displayedDirectoryPapers.map((p) => {
                    const isSelected = selectedPaperIds.has(p.paperId);
                    const isTranslatingTitle = translatingTitleIds.has(p.paperId);
                    const { primary, bilingualSub, hasZh } =
                      getPaperDisplayTitle(p);
                    const ifVal =
                      p.impactFactor ?? p.journalMetrics?.impactFactor;

                    return (
                      <tr
                        key={p.paperId}
                        draggable
                        onDragStart={(e) => handlePaperDragStart(e, p.paperId)}
                        onDragEnd={handlePaperDragEnd}
                        className={`table-paper-row${isSelected ? ' selected' : ''}${
                          draggingPaperIds.includes(p.paperId) ? ' dragging-paper' : ''
                        }`}
                        onClick={() => onOpenPaper(p.paperId)}
                      >
                        <td
                          className="col-check"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            className={`paper-select-box${
                              isSelected ? ' checked' : ''
                            }`}
                            onClick={() => togglePaperSelection(p.paperId)}
                          >
                            {isSelected ? <Check size={11} /> : null}
                          </button>
                        </td>
                        <td className="col-title">
                          <div className="table-paper-title">
                            {primary}
                            {titleDisplayMode !== 'original' &&
                              !hasZh &&
                              isTranslatingTitle && (
                                <span className="title-translating-chip">
                                  <Loader2 size={10} className="spin" /> 翻译中
                                </span>
                              )}
                          </div>
                          {bilingualSub && (
                            <div className="table-paper-sub">{bilingualSub}</div>
                          )}
                          <div className="table-paper-authors">
                            {p.authors.length > 0
                              ? `${p.authors.slice(0, 3).join(', ')}${
                                  p.authors.length > 3 ? ' et al.' : ''
                                }`
                              : p.arxivId
                                ? `arXiv:${p.arxivId}`
                                : p.doi || ''}
                            {p.linkedNotesCount > 0 && (
                              <span className="paper-notes-count-meta" style={{ marginLeft: 8 }}>
                                <FileText size={10} /> {p.linkedNotesCount} 篇笔记
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="col-venue">
                          {p.venue && (
                            <div className="table-venue-name" title={p.venue}>
                              {p.venue}
                            </div>
                          )}
                          <div className="table-metrics-row">
                            {typeof ifVal === 'number' && (
                              <span className="badge metric-badge-if">
                                IF {ifVal.toFixed(1)}
                              </span>
                            )}
                            {p.journalMetrics?.casZone && (
                              <span className="badge metric-badge-rank">
                                {p.journalMetrics.casZone}
                              </span>
                            )}
                            {p.journalMetrics?.ccf && (
                              <span className="badge metric-badge-rank">
                                {p.journalMetrics.ccf}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="col-year">{p.year || '—'}</td>
                        <td
                          className="col-tags"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="table-tags-wrap">
                            {p.tags.slice(0, 3).map((t) => (
                              <button
                                key={t}
                                type="button"
                                className="badge"
                                style={{ cursor: 'pointer' }}
                                onClick={() =>
                                  setSelectedTag(selectedTag === t ? '' : t)
                                }
                              >
                                #{t}
                              </button>
                            ))}
                            {p.tags.length > 3 && (
                              <span className="badge">+{p.tags.length - 3}</span>
                            )}
                          </div>
                        </td>
                        <td className="col-state">
                          <div className="table-state-wrap">
                            <span className={`badge badge-${p.state}`}>
                              {STATE_LABEL[p.state]}
                            </span>
                            {p.hasLayout && (
                              <span className="badge badge-done">已解析</span>
                            )}
                            {!p.hasPdf && (
                              <span className="badge paper-cover-badge-warn">
                                缺 PDF
                              </span>
                            )}
                          </div>
                        </td>
                        <td
                          className="col-actions"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="table-row-actions">
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => onEditMetadata(p)}
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => {
                                setMovingPaper(p);
                                setMoveTargetFolder(p.topic || '');
                                setFolderError(null);
                              }}
                            >
                              移动
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ color: 'var(--danger)' }}
                              onClick={() => onTrashPaper(p)}
                            >
                              删除
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Context-Aware Floating Skill Action Bar */}
        {section === 'papers' && selectedPapers.length > 0 && (
          <div className="selection-action-bar">
            <div className="selection-action-left">
              <span className="selection-count-pill">
                已选 {selectedPapers.length} 篇
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setSelectedPaperIds(new Set())}
              >
                清空
              </button>
            </div>
            <div className="selection-action-buttons">
              {selectedPapers.length === 1 ? (
                <>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => onLaunchSkill('paper-deep-read', selectedPapers)}
                  >
                    <Sparkles size={12} /> 精读讲义
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onLaunchSkill('paper-critique', selectedPapers)}
                  >
                    批判审稿
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onLaunchSkill('paper-qa', selectedPapers)}
                  >
                    原文问答
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => onLaunchSkill('idea-evaluator', selectedPapers)}
                  >
                    更多技能
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => onLaunchSkill('paper-compare', selectedPapers)}
                  >
                    <Sparkles size={12} /> 多篇对比
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onLaunchSkill('literature-survey', selectedPapers)}
                  >
                    深度综述
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onLaunchSkill('academic-writing', selectedPapers)}
                  >
                    Related Work
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onLaunchSkill('paper-qa', selectedPapers)}
                  >
                    多篇问答
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => onLaunchSkill('idea-evaluator', selectedPapers)}
                  >
                    更多
                  </button>
                </>
              )}
              {caps.canUpdateContext && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => onAttachPapersContext(selectedPapers)}
                  title="将选中的论文挂载为对话框上下文 Pill"
                >
                  <Paperclip size={12} /> 挂载上下文
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Rename Folder Modal (works consistently from sidebar, cards, table & narrow pane) */}
      {renamingFolder && (
        <div className="modal-backdrop" onClick={() => setRenamingFolder(null)}>
          <div
            className="modal-card"
            style={{ width: 'min(400px, calc(100vw - 24px))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Folder size={15} /> 重命名文件夹
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => setRenamingFolder(null)}
              >
                <X size={15} />
              </button>
            </div>
            <form
              className="modal-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleRenameFolder(renamingFolder);
              }}
            >
              <div className="modal-body">
                <div>
                  <label className="field-label">新文件夹路径</label>
                  <input
                    className="input"
                    value={renameFolderDraft}
                    onChange={(e) => setRenameFolderDraft(e.target.value)}
                    autoFocus
                  />
                </div>
                {folderError && (
                  <div style={{ color: 'var(--danger)' }}>{folderError}</div>
                )}
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setRenamingFolder(null)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={folderBusy || !renameFolderDraft.trim()}
                >
                  确认重命名
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Move Paper to Folder Modal */}
      {movingPaper && (
        <div className="modal-backdrop" onClick={() => setMovingPaper(null)}>
          <div
            className="modal-card"
            style={{ width: 'min(420px, calc(100vw - 24px))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <FolderInput size={15} /> 移动论文到文件夹
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => setMovingPaper(null)}
              >
                <X size={15} />
              </button>
            </div>
            <form className="modal-form" onSubmit={handleConfirmMovePaper}>
              <div className="modal-body">
                <div style={{ color: 'var(--text-2)' }}>
                  论文：<strong>{movingPaper.title}</strong>
                </div>
                <div>
                  <label className="field-label">目标文件夹（留空移回根目录 papers/）</label>
                  <input
                    className="input"
                    list="paperread-move-folders"
                    value={moveTargetFolder}
                    onChange={(e) => setMoveTargetFolder(e.target.value)}
                    placeholder="如 asthma 或 llm/agents（留空为根目录）"
                    autoFocus
                  />
                  <datalist id="paperread-move-folders">
                    {topics.map((t) => (
                      <option key={t} value={t} />
                    ))}
                  </datalist>
                </div>
                {topics.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    <button
                      type="button"
                      className={`badge ${moveTargetFolder === '' ? 'badge-reading' : ''}`}
                      style={{ cursor: 'pointer' }}
                      onClick={() => setMoveTargetFolder('')}
                    >
                      根目录 (papers/)
                    </button>
                    {topics.map((t) => (
                      <button
                        key={t}
                        type="button"
                        className={`badge ${moveTargetFolder === t ? 'badge-reading' : ''}`}
                        style={{ cursor: 'pointer' }}
                        onClick={() => setMoveTargetFolder(t)}
                      >
                        <Folder size={10} /> {t}
                      </button>
                    ))}
                  </div>
                )}
                {folderError && (
                  <div style={{ color: 'var(--danger)' }}>{folderError}</div>
                )}
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setMovingPaper(null)}
                >
                  取消
                </button>
                <button type="submit" className="btn btn-primary" disabled={folderBusy}>
                  确认移动
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
