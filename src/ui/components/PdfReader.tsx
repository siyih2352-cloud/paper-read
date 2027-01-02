import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import * as pdfjsWorker from 'pdfjs-dist/build/pdf.worker.mjs';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FilePlus2,
  Languages,
  ListTree,
  Loader2,
  Maximize2,
  Paperclip,
  Pin,
  PinOff,
  Plus,
  RotateCw,
  ScanText,
  Search,
  Sparkles,
  Undo2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  OVERLAY_EXTRACTOR_VERSION,
  type BilibiliTranslateModel,
  type HighlightColor,
  type InstallableFontId,
  type InstallableFontInfo,
  type MarkRect,
  type OverlayFontFamily,
  type PaperChatQuote,
  type PaperLayout,
  type PaperMark,
  type PaperOverlayBlock,
  type PaperOverlayDocument,
  type PaperRecord,
  type PaperRegion,
  type ParseJobStatus,
  type PdfPaperTheme,
  type PdfReadViewMode,
  type SearchHit,
  type TranslateResult,
} from '../../shared/types';
import type { HostCapabilitiesSummary, PaperReadHostBridge } from '../lib/mcp';
import { useAcademicFonts } from '../lib/useAcademicFonts';
import { uploadPdfChunked } from '../lib/upload';
import {
  buildPdfCacheKey,
  getCachedPdfBytes,
  putCachedPdfBytes,
} from '../lib/pdfCache';
import {
  buildStitchedParagraphText,
  collectLogicalParagraphChain,
  extractClickedSentenceGroup,
  extractClickedWord,
  joinContinuedText,
  splitAcademicSentences,
  type SentenceNavigationGroup,
} from '../lib/sentence';
import { extractPaperToc, type TocItem } from '../lib/toc';
import { clearPdfCropCache } from '../lib/pdfCrop';
import {
  PdfTranslationOverlay,
  type OverflowHoverPayload,
  type OverlayFailedMarker,
  type OverlayPendingMarker,
  type OverlaySentenceSelection,
  type ResolvedPaperTheme,
  type SourcePeekPayload,
} from './PdfTranslationOverlay';
import {
  BilingualReaderView,
  type BilingualPendingUnit,
} from './BilingualReaderView';
import {
  buildLogicalOverlayUnits,
  extractSinglePageOverlay,
  type PageOverlayExtractionResult,
} from '../lib/overlayExtractor';
import { computeUniformBodyLineHeight } from '../../shared/overlay-layout';
import { formatFigureDisplayLabel } from '../../shared/figure-label';

type LogicalOverlayUnit = ReturnType<typeof buildLogicalOverlayUnits>[number];
import {
  buildVisualRefTargetsFromLayout,
  type VisualRefTarget,
} from '../lib/visualRefs';
import {
  KIND_LABEL,
  PdfPageCard,
  getCachedPageTextContent,
  type ClickSelectMode,
} from './reader/PdfPageCard';
import {
  ReaderTypographyPopover,
  detectHostDarkMode,
} from './reader/ReaderTypographyPopover';
import {
  COLOR_LABEL,
  SentenceTranslationDock,
  type DockSegment,
  type DockedReadingState,
} from './reader/SentenceTranslationDock';

// Register bundled worker on globalThis so pdf.js runs in-thread without `new Worker()`
// (strictly required under Antigravity MCP App CSP `default-src 'none'`).
(globalThis as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = pdfjsWorker;

const MIN_SCALE = 0.5;
const MAX_SCALE = 3.0;
const L1_CACHE_MAX_ENTRIES = 200;

const EMPTY_MARKS: PaperMark[] = [];
const EMPTY_REGIONS: PaperRegion[] = [];
const EMPTY_OVERLAY_BLOCKS: PaperOverlayBlock[] = [];
const EMPTY_PENDING_MARKERS: OverlayPendingMarker[] = [];
const EMPTY_FAILED_MARKERS: OverlayFailedMarker[] = [];

class LruCache<K, V> {
  private readonly map = new Map<K, V>();
  constructor(private readonly maxSize: number) {}

  get(key: K): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: K, val: V): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    }
    this.map.set(key, val);
    while (this.map.size > this.maxSize) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
      else break;
    }
  }

  delete(key: K): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

function normalizeForMarkMatch(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .trim();
}

function rectsIoU(a: MarkRect[], b: MarkRect[]): number {
  const bbox = (rs: MarkRect[]) => {
    if (!rs || rs.length === 0) return null;
    let x1 = Infinity;
    let y1 = Infinity;
    let x2 = -Infinity;
    let y2 = -Infinity;
    for (const r of rs) {
      x1 = Math.min(x1, r.x);
      y1 = Math.min(y1, r.y);
      x2 = Math.max(x2, r.x + r.w);
      y2 = Math.max(y2, r.y + r.h);
    }
    return { x1, y1, x2, y2, area: Math.max(0, x2 - x1) * Math.max(0, y2 - y1) };
  };
  const ba = bbox(a);
  const bb = bbox(b);
  if (!ba || !bb || ba.area <= 0 || bb.area <= 0) return 0;
  const ix = Math.max(0, Math.min(ba.x2, bb.x2) - Math.max(ba.x1, bb.x1));
  const iy = Math.max(0, Math.min(ba.y2, bb.y2) - Math.max(ba.y1, bb.y1));
  const inter = ix * iy;
  const union = ba.area + bb.area - inter;
  return union > 0 ? inter / union : 0;
}

function findMatchingMark(
  pageMarks: PaperMark[],
  text: string,
  rects: MarkRect[]
): PaperMark | null {
  const norm = normalizeForMarkMatch(text);
  for (const m of pageMarks) {
    const mNorm = normalizeForMarkMatch(m.text);
    const mTransNorm = m.translation ? normalizeForMarkMatch(m.translation) : '';
    if (norm.length >= 4 && (mNorm === norm || mTransNorm === norm)) return m;
    if (rects.length > 0 && m.rects.length > 0 && rectsIoU(rects, m.rects) >= 0.72) {
      return m;
    }
    if (
      rects.length > 0 &&
      m.overlayRects &&
      m.overlayRects.length > 0 &&
      rectsIoU(rects, m.overlayRects) >= 0.72
    ) {
      return m;
    }
  }
  return null;
}

const cloudOverlayPrivacyNotifiedPapers = new Set<string>();

interface PdfReaderProps {
  paper: PaperRecord;
  marks: PaperMark[];
  layout: PaperLayout | null;
  parseJob: ParseJobStatus | null;
  hasParserToken?: boolean;
  justImported?: boolean;
  bilibiliModel: BilibiliTranslateModel;
  translationProvider?: string;
  translationSettingsKey?: string;
  pdfPaperTheme?: PdfPaperTheme;
  onPdfPaperThemeChange?: (nextTheme: PdfPaperTheme) => void;
  overlayFontFamily?: OverlayFontFamily;
  overlayFontScale?: number;
  overlayPreserveCitations?: boolean;
  onOverlayFontFamilyChange?: (nextFamily: OverlayFontFamily) => void;
  onOverlayFontScaleChange?: (nextScale: number) => void;
  onOverlayPreserveCitationsChange?: (nextVal: boolean) => void;
  onCompareModeChange?: (isCompare: boolean) => void;
  translationFontSize?: number;
  hidden?: boolean;
  bridge: PaperReadHostBridge;
  caps: HostCapabilitiesSummary;
  jumpRequest?: {
    page: number;
    highlightId?: string;
    regionId?: string;
    nonce: string;
  };
  onJumpHandled?: (nonce: string) => void;
  onPdfDocChange?: (doc: pdfjsLib.PDFDocumentProxy | null) => void;
  onTranslationFontSizeChange?: (size: number) => void;
  onPageChange?: (page: number) => void;
  onMarksChanged: () => void;
  onPaperAttached?: (paper: PaperRecord, msg: string) => void;
  onStartParse: (force?: boolean) => void;
  onOpenParserSettings?: () => void;
  onDismissImportPrompt?: () => void;
  onInsertToNotes: (markdownSnippet: string) => Promise<void>;
  onSelectMark?: (mark: PaperMark) => void;
  onActiveQuoteChange?: (quote: PaperChatQuote | null) => void;
  onFocusPaperChat?: (quote?: PaperChatQuote) => void;
  onAskPaperChat?: (question: string, quote?: PaperChatQuote) => void;
  onToast: (msg: string) => void;
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export const PdfReader: React.FC<PdfReaderProps> = ({
  paper,
  marks,
  layout,
  parseJob,
  hasParserToken = false,
  justImported = false,
  bilibiliModel,
  translationProvider = 'bilibili_index',
  translationSettingsKey = '',
  pdfPaperTheme = 'auto',
  onPdfPaperThemeChange,
  overlayFontFamily = 'serif',
  overlayFontScale = 1.0,
  overlayPreserveCitations = false,
  onOverlayFontFamilyChange,
  onOverlayFontScaleChange,
  onOverlayPreserveCitationsChange,
  onCompareModeChange,
  translationFontSize = 14,
  onTranslationFontSizeChange,
  hidden = false,
  bridge,
  caps,
  jumpRequest,
  onJumpHandled,
  onPdfDocChange,
  onPageChange,
  onMarksChanged,
  onPaperAttached,
  onStartParse,
  onOpenParserSettings,
  onDismissImportPrompt,
  onInsertToNotes,
  onSelectMark,
  onActiveQuoteChange,
  onFocusPaperChat,
  onToast,
}) => {
  const isParsed = Boolean(layout && layout.regions.length > 0);
  const paneRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const compareLeftScrollRef = useRef<HTMLDivElement>(null);
  const compareRightScrollRef = useRef<HTMLDivElement>(null);
  const compareLeftStackRef = useRef<HTMLDivElement>(null);
  const compareRightStackRef = useRef<HTMLDivElement>(null);
  const compareSyncLockRef = useRef<{ source: 'left' | 'right'; until: number } | null>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const attachFileRef = useRef<HTMLInputElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const overlayPopoverRef = useRef<HTMLDivElement>(null);
  const sourcePeekRef = useRef<HTMLDivElement>(null);

  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
  const onPdfDocChangeRef = useRef(onPdfDocChange);
  onPdfDocChangeRef.current = onPdfDocChange;
  const onActiveQuoteChangeRef = useRef(onActiveQuoteChange);
  onActiveQuoteChangeRef.current = onActiveQuoteChange;
  const onJumpHandledRef = useRef(onJumpHandled);
  onJumpHandledRef.current = onJumpHandled;
  const handledJumpNonceRef = useRef<string | null>(null);
  const programmaticScrollUntilRef = useRef<number>(0);
  const lastScrollTopRef = useRef<number>(0);
  const wasHiddenRef = useRef<boolean>(hidden);

  const [readerWidth, setReaderWidth] = useState(640);
  const [showToc, setShowToc] = useState(false);
  const [tocItems, setTocItems] = useState<TocItem[]>([]);
  const [autoSyncContext, setAutoSyncContext] = useState(true);
  const [tocLoading, setTocLoading] = useState(false);
  const [activeTocId, setActiveTocId] = useState<string | null>(null);

  const [dockHeight, setDockHeight] = useState<number | null>(null);
  const [resizingDock, setResizingDock] = useState(false);
  const [dockPinned, setDockPinned] = useState(false);
  const [hostIsDark, setHostIsDark] = useState<boolean>(() => detectHostDarkMode());
  const [showPaperThemeMenu, setShowPaperThemeMenu] = useState(false);
  const paperThemeMenuRef = useRef<HTMLDivElement>(null);
  const { installableFonts, installingFontId, installFont } = useAcademicFonts(
    bridge,
    showPaperThemeMenu
  );

  const handleInstallAcademicFont = useCallback(
    async (fontId: InstallableFontId) => {
      try {
        const res = await installFont(fontId);
        if (!res) return;
        onOverlayFontFamilyChange?.(fontId);
        onToast(`已安装字体「${res?.font?.labelZh || fontId}」到系统字体目录，切换生效`);
      } catch (err) {
        onToast(`字体安装失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [installFont, onOverlayFontFamilyChange, onToast]
  );

  const resolvedPaperTheme: ResolvedPaperTheme =
    pdfPaperTheme === 'auto' ? (hostIsDark ? 'dark' : 'white') : pdfPaperTheme;

  // Keep 'auto' PDF paper theme synced live with host Antigravity theme / preset changes
  useEffect(() => {
    const syncDark = () => setHostIsDark(detectHostDarkMode());
    syncDark();
    const obs = new MutationObserver(syncDark);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-preset'],
    });
    const mql = window.matchMedia?.('(prefers-color-scheme: dark)');
    mql?.addEventListener?.('change', syncDark);
    return () => {
      obs.disconnect();
      mql?.removeEventListener?.('change', syncDark);
    };
  }, []);

  // Dismiss paper theme popover on outside click
  useEffect(() => {
    if (!showPaperThemeMenu) return;
    const onDown = (e: MouseEvent) => {
      if (paperThemeMenuRef.current?.contains(e.target as Node)) return;
      setShowPaperThemeMenu(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [showPaperThemeMenu]);

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadProgress, setLoadProgress] = useState(0);
  const [attachingPct, setAttachingPct] = useState<number | null>(null);
  const [attachDragover, setAttachDragover] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [scale, setScale] = useState(1.15);
  const [autoFitWidth, setAutoFitWidth] = useState(true);
  const firstPageBaseWidthRef = useRef<number>(595);
  const resizeFitTimerRef = useRef<number | null>(null);
  const [displayScalePct, setDisplayScalePct] = useState(115);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [pulsingMarkId, setPulsingMarkId] = useState<string | undefined>();
  const [pulsingRegionId, setPulsingRegionId] = useState<string | undefined>();
  const [selectedRegionId, setSelectedRegionId] = useState<string | undefined>();
  const [activeHighlights, setActiveHighlights] = useState<
    Array<{ page: number; rects: MarkRect[] }>
  >([]);

  const [clickMode, setClickMode] = useState<ClickSelectMode>('sentence');
  const [appendMode, setAppendMode] = useState(false);
  const [jumpBackState, setJumpBackState] = useState<{
    fromPage: number;
    fromScrollTop: number;
    fromBbox?: MarkRect;
    targetPage: number;
    targetRegionId?: string;
    targetBbox: MarkRect;
    targetLabel: string;
  } | null>(null);
  const [pulsingTarget, setPulsingTarget] = useState<{
    page: number;
    bbox: MarkRect;
    nonce: number;
  } | null>(null);
  const pulsingTargetTimerRef = useRef<number | null>(null);
  const [overlayPopover, setOverlayPopover] = useState<{
    page: number;
    text: string;
    rects: MarkRect[];
    anchorRect: DOMRect;
    block?: PaperOverlayBlock;
  } | null>(null);

  // Calm fixed bottom reading & translation dock (bounded L1 LRU cache + L2 SQLite cache on server)
  const [dockState, setDockState] = useState<DockedReadingState | null>(null);
  const dockStateRef = useRef<DockedReadingState | null>(dockState);
  dockStateRef.current = dockState;
  const translateSeqRef = useRef(0);
  const translateCacheRef = useRef(
    new LruCache<string, TranslateResult>(L1_CACHE_MAX_ENTRIES)
  );
  const prevTranslationSettingsKeyRef = useRef(translationSettingsKey);

  // Clear L1 translation memory cache whenever provider / model / custom prompt changes
  useEffect(() => {
    if (prevTranslationSettingsKeyRef.current !== translationSettingsKey) {
      prevTranslationSettingsKeyRef.current = translationSettingsKey;
      translateCacheRef.current.clear();
    }
  }, [translationSettingsKey]);

  const dismissDock = useCallback(() => {
    setDockState(null);
    setActiveHighlights([]);
    setSelectedRegionId(undefined);
    setAppendMode(false);
  }, []);

  // Naturally dismiss unpinned bottom dock when clicking external blank areas
  useEffect(() => {
    if (!dockState || dockPinned) return;
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (dockRef.current?.contains(target)) return;
      if (target.closest('.pdf-page-wrapper')) return;
      if (target.closest('.overlay-selection-popover')) return;
      dismissDock();
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [dockState, dockPinned, dismissDock]);

  const [showFind, setShowFind] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findHits, setFindHits] = useState<SearchHit[]>([]);
  const [findLoading, setFindLoading] = useState(false);

  // Full-text Agentero-inspired 4-view reading mode: 原文 / 译文 / 对照 / 双语
  const [viewMode, setViewMode] = useState<PdfReadViewMode>('original');
  const overlayEnabled = viewMode !== 'original';
  const [hasSavedOverlay, setHasSavedOverlay] = useState(Boolean(paper.hasOverlay));
  const [overlayBlocksByPage, setOverlayBlocksByPage] = useState<
    Map<number, PaperOverlayBlock[]>
  >(() => new Map());
  const [overlayPendingByPage, setOverlayPendingByPage] = useState<
    Map<number, OverlayPendingMarker[]>
  >(() => new Map());
  const [bilingualPendingUnits, setBilingualPendingUnits] = useState<BilingualPendingUnit[]>(
    []
  );
  const [compareHoveredBlockId, setCompareHoveredBlockId] = useState<string | null>(null);
  const [sourcePeek, setSourcePeek] = useState<SourcePeekPayload | null>(null);
  const [sourcePeekRetranslating, setSourcePeekRetranslating] = useState(false);
  const [sourcePeekCopied, setSourcePeekCopied] = useState(false);

  // Notify parent when entering/leaving Compare view so right drawer auto-collapses for 50/50 split
  const onCompareModeChangeRef = useRef(onCompareModeChange);
  onCompareModeChangeRef.current = onCompareModeChange;
  useEffect(() => {
    onCompareModeChangeRef.current?.(viewMode === 'compare');
  }, [viewMode]);

  useEffect(() => {
    return () => {
      onCompareModeChangeRef.current?.(false);
    };
  }, []);

  // Compute ONE single uniform body font size across the entire paper so every page & paragraph matches
  const documentBodyLineHeight = useMemo(() => {
    const allBlocks: PaperOverlayBlock[] = [];
    for (const list of overlayBlocksByPage.values()) {
      for (const b of list) allBlocks.push(b);
    }
    if (allBlocks.length === 0) return undefined;
    return computeUniformBodyLineHeight(allBlocks);
  }, [overlayBlocksByPage]);
  const [overlayTranslatedPages, setOverlayTranslatedPages] = useState<Set<number>>(
    () => new Set()
  );
  const [overlayActivePages, setOverlayActivePages] = useState<Set<number>>(
    () => new Set()
  );
  const [overlayRunning, setOverlayRunning] = useState(false);
  const [overlayFailedUnits, setOverlayFailedUnits] = useState<
    Map<string, LogicalOverlayUnit>
  >(() => new Map());
  const [retryingFailedOverlay, setRetryingFailedOverlay] = useState(false);
  const [peekingKeyHeld, setPeekingKeyHeld] = useState(false);
  const [peekingBtnHeld, setPeekingBtnHeld] = useState(false);
  const peekingOriginal = peekingKeyHeld || peekingBtnHeld;
  const [activeOverlayBlockId, setActiveOverlayBlockId] = useState<string | undefined>();
  const [overflowHover, setOverflowHover] = useState<OverflowHoverPayload | null>(null);

  const failedMarkersByPage = useMemo(() => {
    const map = new Map<number, OverlayFailedMarker[]>();
    for (const u of overlayFailedUnits.values()) {
      for (const sl of u.slices) {
        const list = map.get(sl.page) || [];
        list.push({
          id: sl.id,
          logicalId: u.logicalId,
          bbox: sl.bbox,
        });
        map.set(sl.page, list);
      }
    }
    return map;
  }, [overlayFailedUnits]);

  const compareHoveredBlock = useMemo(() => {
    if (!compareHoveredBlockId) return null;
    for (const list of overlayBlocksByPage.values()) {
      const hit = list.find((b) => b.id === compareHoveredBlockId);
      if (hit) return hit;
    }
    return null;
  }, [compareHoveredBlockId, overlayBlocksByPage]);

  const overlayRunTokenRef = useRef(0);
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const bilibiliModelRef = useRef(bilibiliModel);
  bilibiliModelRef.current = bilibiliModel;
  const preserveCitationsRef = useRef(overlayPreserveCitations);
  const prevPreserveCitationsRef = useRef(overlayPreserveCitations);
  const skipPersistedOnceRef = useRef(false);
  const forceRefreshOverlayRunRef = useRef(false);
  const [overlayRestartNonce, setOverlayRestartNonce] = useState(0);
  preserveCitationsRef.current = overlayPreserveCitations;

  useEffect(() => {
    if (prevPreserveCitationsRef.current !== overlayPreserveCitations) {
      prevPreserveCitationsRef.current = overlayPreserveCitations;
      skipPersistedOnceRef.current = true;
    }
  }, [overlayPreserveCitations]);

  const committedScaleRef = useRef(scale);
  committedScaleRef.current = scale;
  const pendingScaleRef = useRef(scale);
  const zoomCommitTimerRef = useRef<number | null>(null);
  const zoomAnchorRef = useRef<{
    clientX: number;
    clientY: number;
    contentX: number;
    contentY: number;
  } | null>(null);
  const scrollRafRef = useRef<number | null>(null);

  useEffect(() => {
    pendingScaleRef.current = scale;
    setDisplayScalePct(Math.round(scale * 100));
  }, [scale]);

  // Track reader pane width so left TOC sidebar splits on wide viewports and overlays on narrow side-panes
  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (typeof w === 'number' && w > 0) setReaderWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Auto-Fit Width ResizeObserver: smoothly GPU-scales during window/pane resize drag,
  // then commits a crisp offscreen-buffered redraw after 120ms settle with ZERO flicker.
  // Automatically adapts to 50/50 split width in Compare mode.
  useEffect(() => {
    const container =
      viewMode === 'compare' ? compareLeftScrollRef.current : scrollRef.current;
    if (!container || !pdfDoc || !autoFitWidth || hidden || viewMode === 'bilingual') return;

    const computeFitScale = (clientW: number): number => {
      const baseW = firstPageBaseWidthRef.current || 595;
      const avail = Math.max(200, clientW - 28);
      return Number(
        Math.max(MIN_SCALE, Math.min(MAX_SCALE, avail / baseW)).toFixed(3)
      );
    };

    const syncWidth = (clientW: number, immediate: boolean) => {
      if (clientW <= 60) return;
      const targetScale = computeFitScale(clientW);
      if (Math.abs(targetScale - committedScaleRef.current) < 0.012) {
        if (stackRef.current) stackRef.current.style.transform = '';
        return;
      }

      if (immediate) {
        if (resizeFitTimerRef.current) {
          window.clearTimeout(resizeFitTimerRef.current);
          resizeFitTimerRef.current = null;
        }
        if (stackRef.current) stackRef.current.style.transform = '';
        setScale(targetScale);
        return;
      }

      // Live 60fps GPU preview while dragging split-pane or window edge
      if (stackRef.current && viewMode !== 'compare') {
        const ratio = targetScale / committedScaleRef.current;
        stackRef.current.style.transformOrigin = 'top center';
        stackRef.current.style.transform = `scale(${ratio})`;
      }
      setDisplayScalePct(Math.round(targetScale * 100));

      if (resizeFitTimerRef.current) {
        window.clearTimeout(resizeFitTimerRef.current);
      }
      resizeFitTimerRef.current = window.setTimeout(() => {
        resizeFitTimerRef.current = null;
        const latestEl =
          viewMode === 'compare' ? compareLeftScrollRef.current : scrollRef.current;
        const latestW = latestEl?.clientWidth || clientW;
        const finalScale = computeFitScale(latestW);
        if (stackRef.current) {
          stackRef.current.style.transform = '';
          stackRef.current.style.transformOrigin = '';
        }
        if (Math.abs(finalScale - committedScaleRef.current) >= 0.008) {
          setScale(finalScale);
        } else {
          setDisplayScalePct(Math.round(committedScaleRef.current * 100));
        }
      }, 120);
    };

    // Fit immediately when autoFitWidth is turned on, switching into Compare, or returning from hidden tab
    let lastObservedWidth = container.clientWidth;
    syncWidth(lastObservedWidth, true);

    const ro = new ResizeObserver(() => {
      // Always measure clientWidth consistently (contentRect.width excludes padding) and
      // ignore height-only resizes so opening/resizing bottom UI never bounces the PDF stack.
      const nextW = container.clientWidth;
      if (nextW <= 60 || Math.abs(nextW - lastObservedWidth) < 1) return;
      lastObservedWidth = nextW;
      syncWidth(nextW, false);
    });
    ro.observe(container);
    return () => {
      ro.disconnect();
      if (resizeFitTimerRef.current) {
        window.clearTimeout(resizeFitTimerRef.current);
        resizeFitTimerRef.current = null;
      }
      if (stackRef.current) {
        stackRef.current.style.transform = '';
        stackRef.current.style.transformOrigin = '';
      }
    };
  }, [pdfDoc, autoFitWidth, hidden, viewMode]);

  // Extract multi-level Table of Contents (H1 / H2 / H3) from PDF outline, font hierarchy, and layout headings
  useEffect(() => {
    if (!pdfDoc && !layout) {
      setTocItems([]);
      setActiveTocId(null);
      return;
    }
    let cancelled = false;
    setTocLoading(true);
    extractPaperToc(pdfDoc, layout)
      .then((items) => {
        if (!cancelled) {
          setTocItems(items);
          setActiveTocId(items[0]?.id || null);
        }
      })
      .catch(() => {
        if (!cancelled) setTocItems([]);
      })
      .finally(() => {
        if (!cancelled) setTocLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, layout]);

  const marksByPage = useMemo(() => {
    const map = new Map<number, PaperMark[]>();
    for (const m of marks) {
      const list = map.get(m.page) || [];
      list.push(m);
      map.set(m.page, list);
    }
    return map;
  }, [marks]);

  const regionsByPage = useMemo(() => {
    const map = new Map<number, PaperRegion[]>();
    for (const r of layout?.regions || []) {
      const list = map.get(r.page) || [];
      list.push(r);
      map.set(r.page, list);
    }
    return map;
  }, [layout]);

  const regionsById = useMemo(() => {
    const map = new Map<string, PaperRegion>();
    for (const r of layout?.regions || []) {
      map.set(r.id, r);
    }
    return map;
  }, [layout]);

  const visualRefTargets = useMemo(
    () => buildVisualRefTargetsFromLayout(layout),
    [layout]
  );

  const activeHighlightsByPage = useMemo(() => {
    const map = new Map<number, MarkRect[]>();
    for (const h of activeHighlights) {
      if (h.rects.length === 0) continue;
      const list = map.get(h.page);
      if (list) list.push(...h.rects);
      else map.set(h.page, [...h.rects]);
    }
    return map;
  }, [activeHighlights]);

  const selectedRegionPage = useMemo(
    () => (selectedRegionId ? regionsById.get(selectedRegionId)?.page : undefined),
    [selectedRegionId, regionsById]
  );

  const jumpBackAnchorObj = useMemo(
    () =>
      jumpBackState
        ? {
            fromPage: jumpBackState.fromPage,
            targetBbox: jumpBackState.targetBbox,
          }
        : undefined,
    [jumpBackState]
  );

  const overlayPopoverMark = useMemo(() => {
    if (!overlayPopover) return null;
    const pageMarks = marksByPage.get(overlayPopover.page) || [];
    return findMatchingMark(pageMarks, overlayPopover.text, overlayPopover.rects);
  }, [overlayPopover, marksByPage]);

  const activeMark = useMemo(() => {
    if (!dockState) return null;
    const pageMarks = marksByPage.get(dockState.page) || [];
    return findMatchingMark(pageMarks, dockState.text, dockState.rects);
  }, [dockState, marksByPage]);

  // Translate text cleanly into the fixed bottom dock (L1 bounded LRU + L2 SQLite LRU + stale-request protection)
  const triggerDockTranslation = useCallback(
    async (
      nextDock: Omit<DockedReadingState, 'translating' | 'result' | 'error'>,
      opts?: { modelOverride?: BilibiliTranslateModel; forceRefresh?: boolean }
    ) => {
      const modelOverride = opts?.modelOverride;
      const forceRefresh = Boolean(opts?.forceRefresh);
      const effectiveModel = modelOverride || bilibiliModel;
      const normText = nextDock.text.replace(/\s+/g, ' ').trim();
      const ctxTag =
        nextDock.isWord && nextDock.context
          ? `::ctx:${nextDock.context.replace(/\s+/g, ' ').trim().slice(0, 100)}`
          : '';
      const cacheKey = `${effectiveModel}::${normText}${ctxTag}`;

      if (!forceRefresh) {
        const cached = translateCacheRef.current.get(cacheKey);
        if (cached) {
          setDockState({
            ...nextDock,
            translating: false,
            result: { ...cached, cached: true },
            error: undefined,
          });
          return;
        }
      } else {
        translateCacheRef.current.delete(cacheKey);
      }

      const seq = ++translateSeqRef.current;
      setDockState({
        ...nextDock,
        translating: true,
        result: undefined,
        error: undefined,
      });

      try {
        const result = await bridge.callTool<TranslateResult>('app_translate', {
          text: normText.slice(0, 3000),
          ...(nextDock.context ? { context: nextDock.context.slice(0, 750) } : {}),
          ...(modelOverride ? { bilibili_model: modelOverride } : {}),
          ...(forceRefresh ? { force_refresh: true } : {}),
        });
        translateCacheRef.current.set(cacheKey, result);
        if (translateSeqRef.current === seq) {
          setDockState((prev) =>
            prev ? { ...prev, translating: false, result, error: undefined } : prev
          );
        }
      } catch (err) {
        if (translateSeqRef.current === seq) {
          setDockState((prev) =>
            prev
              ? {
                  ...prev,
                  translating: false,
                  error: err instanceof Error ? err.message : String(err),
                }
              : prev
          );
        }
      }
    },
    [bridge, bilibiliModel]
  );

  // Smooth two-phase GPU trackpad pinch-to-zoom across Original, Translated, and Dual-Pane Compare views
  useEffect(() => {
    if (viewMode === 'bilingual') return;

    const pairs: Array<{
      container: HTMLDivElement;
      stackGetter: () => HTMLDivElement | null;
      peerContainerGetter?: () => HTMLDivElement | null;
    }> = [];

    if (viewMode === 'compare') {
      if (compareLeftScrollRef.current) {
        pairs.push({
          container: compareLeftScrollRef.current,
          stackGetter: () => compareLeftStackRef.current,
          peerContainerGetter: () => compareRightScrollRef.current,
        });
      }
      if (compareRightScrollRef.current) {
        pairs.push({
          container: compareRightScrollRef.current,
          stackGetter: () => compareRightStackRef.current,
          peerContainerGetter: () => compareLeftScrollRef.current,
        });
      }
    } else if (scrollRef.current) {
      pairs.push({
        container: scrollRef.current,
        stackGetter: () => stackRef.current,
      });
    }

    if (pairs.length === 0) return;

    const getAllActiveStacks = (): HTMLDivElement[] =>
      viewMode === 'compare'
        ? [compareLeftStackRef.current, compareRightStackRef.current].filter(
            (el): el is HTMLDivElement => Boolean(el)
          )
        : stackRef.current
          ? [stackRef.current]
          : [];

    const applyLiveZoom = (
      activeContainer: HTMLDivElement,
      activeStack: HTMLDivElement | null,
      peerContainer: HTMLDivElement | null,
      nextScale: number,
      clientX: number,
      clientY: number
    ) => {
      const clamped = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));
      const baseScale = committedScaleRef.current;
      if (!activeStack) return;

      if (!zoomAnchorRef.current) {
        const cRect = activeContainer.getBoundingClientRect();
        const sRect = activeStack.getBoundingClientRect();
        zoomAnchorRef.current = {
          clientX: clientX - cRect.left,
          clientY: clientY - cRect.top,
          contentX: clientX - sRect.left,
          contentY: clientY - sRect.top,
        };
      }

      pendingScaleRef.current = clamped;
      setAutoFitWidth(false);
      const ratio = clamped / baseScale;
      for (const st of getAllActiveStacks()) {
        st.style.transform = `scale(${ratio})`;
      }
      setDisplayScalePct(Math.round(clamped * 100));

      const anchor = zoomAnchorRef.current;
      if (anchor) {
        const nextLeft = Math.max(0, anchor.contentX * ratio - anchor.clientX + 12);
        const nextTop = Math.max(0, anchor.contentY * ratio - anchor.clientY + 16);
        activeContainer.scrollLeft = nextLeft;
        activeContainer.scrollTop = nextTop;
        if (peerContainer) {
          peerContainer.scrollLeft = nextLeft;
          peerContainer.scrollTop = nextTop;
        }
      }

      if (zoomCommitTimerRef.current) {
        window.clearTimeout(zoomCommitTimerRef.current);
      }
      zoomCommitTimerRef.current = window.setTimeout(() => {
        const finalScale = Number(pendingScaleRef.current.toFixed(3));
        const finalRatio = finalScale / committedScaleRef.current;
        const savedAnchor = zoomAnchorRef.current;
        for (const st of getAllActiveStacks()) {
          st.style.transform = '';
        }
        zoomAnchorRef.current = null;
        if (Math.abs(finalScale - committedScaleRef.current) > 0.004) {
          setScale(finalScale);
          if (savedAnchor) {
            requestAnimationFrame(() => {
              const nextLeft = Math.max(
                0,
                savedAnchor.contentX * finalRatio - savedAnchor.clientX + 12
              );
              const nextTop = Math.max(
                0,
                savedAnchor.contentY * finalRatio - savedAnchor.clientY + 16
              );
              activeContainer.scrollLeft = nextLeft;
              activeContainer.scrollTop = nextTop;
              if (peerContainer) {
                peerContainer.scrollLeft = nextLeft;
                peerContainer.scrollTop = nextTop;
              }
            });
          }
        }
      }, 150);
    };

    const cleanups: Array<() => void> = [];

    for (const pair of pairs) {
      const { container, stackGetter, peerContainerGetter } = pair;

      const onWheel = (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0085);
        applyLiveZoom(
          container,
          stackGetter(),
          peerContainerGetter?.() || null,
          pendingScaleRef.current * factor,
          e.clientX,
          e.clientY
        );
      };

      let gestureBaseScale = committedScaleRef.current;
      const onGestureStart = (e: Event) => {
        e.preventDefault();
        gestureBaseScale = pendingScaleRef.current;
      };
      const onGestureChange = (e: Event) => {
        e.preventDefault();
        const ge = e as unknown as { scale?: number; clientX?: number; clientY?: number };
        if (typeof ge.scale === 'number') {
          const cRect = container.getBoundingClientRect();
          applyLiveZoom(
            container,
            stackGetter(),
            peerContainerGetter?.() || null,
            gestureBaseScale * ge.scale,
            ge.clientX ?? cRect.left + cRect.width / 2,
            ge.clientY ?? cRect.top + cRect.height / 2
          );
        }
      };
      const onGestureEnd = (e: Event) => {
        e.preventDefault();
      };

      container.addEventListener('wheel', onWheel, { passive: false });
      container.addEventListener('gesturestart', onGestureStart, { passive: false });
      container.addEventListener('gesturechange', onGestureChange, { passive: false });
      container.addEventListener('gestureend', onGestureEnd, { passive: false });

      cleanups.push(() => {
        container.removeEventListener('wheel', onWheel);
        container.removeEventListener('gesturestart', onGestureStart);
        container.removeEventListener('gesturechange', onGestureChange);
        container.removeEventListener('gestureend', onGestureEnd);
      });
    }

    return () => {
      for (const fn of cleanups) fn();
      if (zoomCommitTimerRef.current) {
        window.clearTimeout(zoomCommitTimerRef.current);
      }
    };
  }, [viewMode, Boolean(pdfDoc)]);

  // Close bottom dock automatically whenever entering any translated view; clean popovers on mode switch
  useEffect(() => {
    setSourcePeek(null);
    setOverflowHover(null);
    setCompareHoveredBlockId(null);
    if (viewMode === 'translated' || viewMode === 'bilingual') {
      setDockState(null);
      setAppendMode(false);
    } else if (viewMode === 'original') {
      setOverlayPopover(null);
      setActiveOverlayBlockId(undefined);
    }
  }, [viewMode]);

  // Dismiss overlay sentence popover & right-click source peek card on outside click
  useEffect(() => {
    if (!overlayPopover && !sourcePeek) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (overlayPopover && !overlayPopoverRef.current?.contains(target)) {
        if (!target?.closest('.overlay-block')) {
          setOverlayPopover(null);
          setActiveHighlights([]);
          setActiveOverlayBlockId(undefined);
        }
      }
      if (sourcePeek && !sourcePeekRef.current?.contains(target)) {
        setSourcePeek(null);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [overlayPopover, sourcePeek]);

  const handleSelectViewMode = useCallback(
    (nextMode: PdfReadViewMode) => {
      if (nextMode !== 'original' && !isParsed) {
        if (hasParserToken) {
          onToast('全文翻译视图需要基于版面解析结果，正在为你启动 PaddleOCR 解析…');
          onStartParse(false);
        } else {
          onToast('请先配置百度 PaddleOCR Access Token 并解析版面后再启用全文翻译视图');
          onOpenParserSettings?.();
        }
        return;
      }
      if (
        nextMode !== 'original' &&
        !hasSavedOverlay &&
        translationProvider !== 'ollama' &&
        !paper.doi?.trim() &&
        !paper.arxivId?.trim() &&
        !cloudOverlayPrivacyNotifiedPapers.has(paper.paperId)
      ) {
        cloudOverlayPrivacyNotifiedPapers.add(paper.paperId);
        onToast(
          '提示：全文翻译会将未含 DOI/arXiv 的本地文稿发送至云端翻译接口；未发表或涉密稿件可在「设置 → 翻译」切换本地 Ollama'
        );
      }
      setViewMode(nextMode);
    },
    [
      isParsed,
      hasParserToken,
      hasSavedOverlay,
      translationProvider,
      paper.paperId,
      paper.doi,
      paper.arxivId,
      onStartParse,
      onOpenParserSettings,
      onToast,
    ]
  );

  const handleToggleOverlayMode = useCallback(() => {
    handleSelectViewMode(viewMode === 'original' ? 'translated' : 'original');
  }, [viewMode, handleSelectViewMode]);

  // Keyboard shortcuts: Cmd+/-/0 zoom, Cmd+F find, Cmd+Shift+Y full-text overlay, Esc dismiss
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (hidden) return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      const inInput = tag === 'input' || tag === 'textarea' || tag === 'select';

      if (e.key === 'Alt') {
        setPeekingKeyHeld(true);
        setOverflowHover(null);
        setOverlayPopover(null);
      }

      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleToggleOverlayMode();
        return;
      }

      if (e.metaKey || e.ctrlKey) {
        if (e.key === '=' || e.key === '+') {
          e.preventDefault();
          setAutoFitWidth(false);
          setScale((s) => Math.min(MAX_SCALE, Number((s + 0.15).toFixed(2))));
        } else if (e.key === '-') {
          e.preventDefault();
          setAutoFitWidth(false);
          setScale((s) => Math.max(MIN_SCALE, Number((s - 0.15).toFixed(2))));
        } else if (e.key === '0') {
          e.preventDefault();
          setAutoFitWidth(true);
        } else if (e.key.toLowerCase() === 'f') {
          e.preventDefault();
          setShowFind(true);
        }
        return;
      }

      if (!inInput && e.key === 'Escape') {
        if (sourcePeek) {
          setSourcePeek(null);
        } else if (overlayPopover) {
          setOverlayPopover(null);
          setActiveHighlights([]);
          setActiveOverlayBlockId(undefined);
        } else if (dockState) {
          setDockState(null);
          setActiveHighlights([]);
          setSelectedRegionId(undefined);
          setAppendMode(false);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') {
        setPeekingKeyHeld(false);
      }
    };
    const resetPeek = () => {
      setPeekingKeyHeld(false);
      setPeekingBtnHeld(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', resetPeek);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', resetPeek);
    };
  }, [hidden, dockState, overlayPopover, sourcePeek, handleToggleOverlayMode]);

  // Load PDF in chunks over app-only MCP tools
  useEffect(() => {
    let cancelled = false;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;

    async function loadPdf() {
      setPdfDoc(null);
      onPdfDocChangeRef.current?.(null);
      clearPdfCropCache();
      setError(null);
      setDockState(null);
      setAppendMode(false);
      setSelectedRegionId(undefined);
      setActiveHighlights([]);
      setJumpBackState(null);
      setPulsingTarget(null);
      overlayRunTokenRef.current++;
      setViewMode('original');
      setHasSavedOverlay(Boolean(paper.hasOverlay));
      setOverlayBlocksByPage(new Map());
      setOverlayPendingByPage(new Map());
      setBilingualPendingUnits([]);
      setOverlayTranslatedPages(new Set());
      setOverlayActivePages(new Set());
      setOverlayRunning(false);
      setOverlayFailedUnits(new Map());
      setRetryingFailedOverlay(false);
      setActiveOverlayBlockId(undefined);
      setCompareHoveredBlockId(null);
      setSourcePeek(null);
      setOverflowHover(null);
      setOverlayPopover(null);
      handledJumpNonceRef.current = null;
      programmaticScrollUntilRef.current = 0;
      lastScrollTopRef.current = 0;

      if (!paper.hasPdf) {
        setError('该论文目录尚未包含有效 PDF 文件，可直接将本地 PDF 拖拽到下方补挂。');
        return;
      }

      setLoading(true);
      setLoadProgress(5);

      try {
        const cacheKey = buildPdfCacheKey({
          paperId: paper.paperId,
          pdfSizeBytes: paper.pdfSizeBytes,
          pdfSha256: paper.pdfSha256,
        });
        let pdfBytes = getCachedPdfBytes(cacheKey);

        if (pdfBytes) {
          setLoadProgress(92);
        } else {
          const info = await bridge.callTool<{
            totalBytes: number;
            chunkSize: number;
            totalChunks: number;
            filename: string;
          }>('app_read_pdf_info', { paper_id: paper.paperId });

          if (cancelled) return;

          const chunks: Uint8Array[] = new Array(info.totalChunks);
          const concurrency = 6;
          let completed = 0;

          for (let start = 0; start < info.totalChunks; start += concurrency) {
            const batch: Promise<void>[] = [];
            for (
              let idx = start;
              idx < Math.min(start + concurrency, info.totalChunks);
              idx++
            ) {
              batch.push(
                bridge
                  .callTool<{ dataBase64: string }>('app_read_pdf_chunk', {
                    paper_id: paper.paperId,
                    chunk_index: idx,
                    chunk_size: info.chunkSize,
                  })
                  .then((res) => {
                    chunks[idx] = base64ToUint8Array(res.dataBase64);
                    completed++;
                    if (!cancelled) {
                      setLoadProgress(
                        Math.round(10 + (completed / info.totalChunks) * 80)
                      );
                    }
                  })
              );
            }
            await Promise.all(batch);
            if (cancelled) return;
          }

          const merged = new Uint8Array(info.totalBytes);
          let offset = 0;
          for (const c of chunks) {
            if (!c) continue;
            merged.set(c, offset);
            offset += c.length;
          }
          putCachedPdfBytes(cacheKey, merged);
          pdfBytes = merged;
        }

        const task = pdfjsLib.getDocument({
          data: pdfBytes,
          useSystemFonts: true,
        });
        loadedDoc = await task.promise;
        if (cancelled) {
          await loadedDoc.destroy();
          return;
        }

        const firstPage = await loadedDoc.getPage(1);
        const vp = firstPage.getViewport({ scale: 1 });
        firstPageBaseWidthRef.current = vp.width || 595;
        const containerW = scrollRef.current?.clientWidth || 640;
        const ideal = Math.max(
          MIN_SCALE,
          Math.min(MAX_SCALE, (containerW - 28) / firstPageBaseWidthRef.current)
        );
        setScale(Number(ideal.toFixed(3)));
        setPdfDoc(loadedDoc);
        onPdfDocChangeRef.current?.(loadedDoc);
        setCurrentPage(1);
        setPageInput('1');
        setLoadProgress(100);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadPdf();
    return () => {
      cancelled = true;
      onPdfDocChangeRef.current?.(null);
      if (loadedDoc) {
        loadedDoc.destroy().catch(() => {});
      }
    };
  }, [paper.paperId, paper.hasPdf, paper.pdfSizeBytes, paper.pdfSha256, bridge]);

  const handleAttachLocalPdf = async (file: File) => {
    setAttachingPct(1);
    setError(null);
    try {
      const res = await uploadPdfChunked(
        bridge,
        file,
        { targetPaperId: paper.paperId },
        (pct) => setAttachingPct(pct)
      );
      if (res.paper) {
        onPaperAttached?.(res.paper, res.message);
      }
    } catch (err) {
      onToast(`补挂 PDF 失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setAttachingPct(null);
    }
  };

  const scrollToPage = useCallback(
    (pageNum: number, highlightId?: string, regionId?: string, yNorm?: number) => {
      if (!pdfDoc) return;
      const clamped = Math.max(1, Math.min(pdfDoc.numPages, pageNum));

      const scrollSingleContainer = (container: HTMLDivElement | null) => {
        if (!container) return;
        const target = container.querySelector<HTMLElement>(
          `[data-page-num="${clamped}"]`
        );
        if (!target) return;
        const containerRect = container.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const pageTopInContainer =
          container.scrollTop + (targetRect.top - containerRect.top);
        if (typeof yNorm === 'number' && yNorm > 0.02) {
          const offsetWithinPage = Math.max(0, target.offsetHeight * yNorm - 24);
          container.scrollTo({
            top: Math.max(0, pageTopInContainer + offsetWithinPage),
            behavior: 'smooth',
          });
        } else {
          container.scrollTo({
            top: Math.max(0, pageTopInContainer - 12),
            behavior: 'smooth',
          });
        }
      };

      programmaticScrollUntilRef.current = Date.now() + 450;
      if (viewMode === 'compare') {
        compareSyncLockRef.current = { source: 'left', until: Date.now() + 500 };
        scrollSingleContainer(compareLeftScrollRef.current);
        scrollSingleContainer(compareRightScrollRef.current);
      } else if (viewMode === 'bilingual') {
        const el = bodyRef.current?.querySelector<HTMLElement>(
          `[data-bilingual-page="${clamped}"]`
        );
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        scrollSingleContainer(scrollRef.current);
      }

      setCurrentPage(clamped);
      setPageInput(String(clamped));
      onPageChangeRef.current?.(clamped);

      if (highlightId) {
        setPulsingMarkId(highlightId);
        setTimeout(() => setPulsingMarkId(undefined), 3200);
      }
      if (regionId) {
        setPulsingRegionId(regionId);
        setTimeout(() => setPulsingRegionId(undefined), 3200);
      }
    },
    [pdfDoc, viewMode]
  );

  const handleComparePaneScroll = useCallback(
    (source: 'left' | 'right') => {
      setOverflowHover((prev) => (prev ? null : prev));
      setOverlayPopover((prev) => (prev ? null : prev));
      setSourcePeek((prev) => (prev ? null : prev));

      const lock = compareSyncLockRef.current;
      if (lock && lock.source !== source && Date.now() < lock.until) {
        return;
      }
      const srcEl =
        source === 'left' ? compareLeftScrollRef.current : compareRightScrollRef.current;
      const dstEl =
        source === 'left' ? compareRightScrollRef.current : compareLeftScrollRef.current;
      if (!srcEl || !dstEl) return;

      compareSyncLockRef.current = { source, until: Date.now() + 80 };
      const srcMax = Math.max(1, srcEl.scrollHeight - srcEl.clientHeight);
      const dstMax = Math.max(1, dstEl.scrollHeight - dstEl.clientHeight);
      const ratio = srcEl.scrollTop / srcMax;
      const targetTop = Math.round(ratio * dstMax);
      if (Math.abs(dstEl.scrollTop - targetTop) > 1) {
        dstEl.scrollTop = targetTop;
      }

      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const pages = srcEl.querySelectorAll<HTMLElement>('.pdf-page-wrapper');
        const cRect = srcEl.getBoundingClientRect();
        let bestPage = currentPageRef.current;
        let bestOverlap = -1;
        pages.forEach((el) => {
          const r = el.getBoundingClientRect();
          const ov = Math.max(
            0,
            Math.min(r.bottom, cRect.bottom) - Math.max(r.top, cRect.top)
          );
          if (ov > bestOverlap) {
            bestOverlap = ov;
            bestPage = Number(el.dataset.pageNum || 1);
          }
        });
        if (bestPage !== currentPageRef.current) {
          setCurrentPage(bestPage);
          setPageInput(String(bestPage));
          onPageChangeRef.current?.(bestPage);
        }
      });
    },
    []
  );

  // Execute each jumpRequest at most once (keyed by nonce) so re-renders, scrolling,
  // or tab switches never snap the viewport back to an earlier jumped page.
  useEffect(() => {
    if (!jumpRequest || !pdfDoc || hidden) return;
    const { nonce, page, highlightId, regionId } = jumpRequest;
    if (handledJumpNonceRef.current === nonce) return;
    const timer = window.setTimeout(() => {
      if (handledJumpNonceRef.current === nonce) return;
      handledJumpNonceRef.current = nonce;
      scrollToPage(page, highlightId, regionId);
      onJumpHandledRef.current?.(nonce);
    }, 100);
    return () => window.clearTimeout(timer);
  }, [jumpRequest, pdfDoc, hidden, scrollToPage]);

  useEffect(() => {
    const wasHidden = wasHiddenRef.current;
    wasHiddenRef.current = hidden;
    if (
      wasHidden &&
      !hidden &&
      !jumpRequest &&
      scrollRef.current &&
      lastScrollTopRef.current > 0
    ) {
      const targetTop = lastScrollTopRef.current;
      requestAnimationFrame(() => {
        if (scrollRef.current && scrollRef.current.scrollTop === 0) {
          scrollRef.current.scrollTop = targetTop;
        }
      });
    }
  }, [hidden, jumpRequest]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  const handleScroll = useCallback(() => {
    setOverflowHover((prev) => (prev ? null : prev));
    setOverlayPopover((prev) => (prev ? null : prev));
    setSourcePeek((prev) => (prev ? null : prev));
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const container = scrollRef.current;
      if (!container) return;
      if (!hidden) {
        lastScrollTopRef.current = container.scrollTop;
      }
      if (Date.now() < programmaticScrollUntilRef.current) return;
      const pages = container.querySelectorAll<HTMLElement>('.pdf-page-wrapper');
      const containerRect = container.getBoundingClientRect();
      const containerTop = containerRect.top;
      const containerBottom = containerRect.bottom;
      let bestPage = currentPage;
      let bestOverlap = -1;
      let bestDist = Infinity;
      let bestPageEl: HTMLElement | null = null;
      pages.forEach((el) => {
        const rect = el.getBoundingClientRect();
        const overlap = Math.max(
          0,
          Math.min(rect.bottom, containerBottom) - Math.max(rect.top, containerTop)
        );
        const dist = Math.abs(rect.top - containerTop - 16);
        if (
          overlap > bestOverlap + 1 ||
          (Math.abs(overlap - bestOverlap) <= 1 && dist < bestDist)
        ) {
          bestOverlap = overlap;
          bestDist = dist;
          bestPage = Number(el.dataset.pageNum || 1);
          bestPageEl = el;
        }
      });
      if (bestPage !== currentPage) {
        setCurrentPage(bestPage);
        setPageInput(String(bestPage));
        onPageChangeRef.current?.(bestPage);
      }

      if (tocItems.length > 0 && bestPageEl) {
        const rect = (bestPageEl as HTMLElement).getBoundingClientRect();
        const yNorm =
          rect.height > 0
            ? Math.max(0, Math.min(1, (containerTop - rect.top + 36) / rect.height))
            : 0;
        let currentToc: TocItem | null = null;
        for (const item of tocItems) {
          if (
            item.page < bestPage ||
            (item.page === bestPage && item.yNorm <= yNorm + 0.08)
          ) {
            currentToc = item;
          } else {
            break;
          }
        }
        const nextId = currentToc?.id || tocItems[0]?.id || null;
        if (nextId !== activeTocId) setActiveTocId(nextId);
      }
    });
  }, [currentPage, hidden, tocItems, activeTocId]);

  // Append a new fragment to the existing dock segments (heals line-break hyphens & supports cross-column/page stitching)
  const appendSegmentIntoDock = useCallback(
    (incoming: DockSegment) => {
      const currentDock = dockStateRef.current;
      if (!currentDock) {
        setSelectedRegionId(undefined);
        setActiveHighlights([{ page: incoming.page, rects: incoming.rects }]);
        triggerDockTranslation({
          text: incoming.text,
          page: incoming.page,
          rects: incoming.rects,
          isSentence: false,
          segments: [incoming],
        });
        return;
      }

      const prevSegments: DockSegment[] =
        currentDock.segments && currentDock.segments.length > 0
          ? currentDock.segments
          : [{ text: currentDock.text, page: currentDock.page, rects: currentDock.rects }];
      const nextSegments = [...prevSegments, incoming];
      let combinedText = '';
      for (const seg of nextSegments) {
        combinedText = joinContinuedText(combinedText, seg.text);
      }
      const pages = Array.from(new Set(nextSegments.map((s) => s.page)));
      const pageTag =
        pages.length > 1 ? ` · p.${pages[0]}→p.${pages[pages.length - 1]}` : '';

      setSelectedRegionId(undefined);
      setActiveHighlights(nextSegments.map((s) => ({ page: s.page, rects: s.rects })));
      triggerDockTranslation({
        text: combinedText,
        page: nextSegments[0].page,
        rects: nextSegments[0].rects,
        isSentence: false,
        segments: nextSegments,
        stitchedLabel: `已拼接 ${nextSegments.length} 段${pageTag}`,
      });
    },
    [triggerDockTranslation]
  );

  const handleUndoAppend = useCallback(() => {
    if (!dockState?.segments || dockState.segments.length <= 1) return;
    const nextSegments = dockState.segments.slice(0, -1);
    let combinedText = '';
    for (const seg of nextSegments) {
      combinedText = joinContinuedText(combinedText, seg.text);
    }
    const pages = Array.from(new Set(nextSegments.map((s) => s.page)));
    const pageTag =
      pages.length > 1 ? ` · p.${pages[0]}→p.${pages[pages.length - 1]}` : '';
    setActiveHighlights(nextSegments.map((s) => ({ page: s.page, rects: s.rects })));
    triggerDockTranslation({
      text: combinedText,
      page: nextSegments[0].page,
      rects: nextSegments[0].rects,
      isSentence: false,
      segments: nextSegments,
      stitchedLabel:
        nextSegments.length > 1 ? `已拼接 ${nextSegments.length} 段${pageTag}` : undefined,
    });
  }, [dockState, triggerDockTranslation]);

  // Manual drag-to-select -> floating popover in full-text overlay mode, or bottom translation dock in English mode
  const handleMouseUp = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (!text || text.length < 2) return;

    const range = sel.getRangeAt(0);
    let node: Node | null = range.commonAncestorContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    const pageEl = (node as HTMLElement | null)?.closest<HTMLElement>(
      '.pdf-page-wrapper'
    );
    if (!pageEl) return;

    const pageNum = Number(pageEl.dataset.pageNum || 1);
    const pageRect = pageEl.getBoundingClientRect();
    const clientRects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 2 && r.height > 2
    );

    const rects: MarkRect[] = clientRects.map((r) => ({
      x: Math.max(0, (r.left - pageRect.left) / pageRect.width),
      y: Math.max(0, (r.top - pageRect.top) / pageRect.height),
      w: Math.min(1, r.width / pageRect.width),
      h: Math.min(1, r.height / pageRect.height),
    }));

    if ((node as HTMLElement | null)?.closest('.fulltext-overlay-layer')) {
      // Keep native selection intact for Cmd+C copying while popping up Highlight / Ask AI / Note toolbar
      const blockEl = (node as HTMLElement | null)?.closest<HTMLElement>('.overlay-block');
      const blockId = blockEl?.dataset.overlayBlockId;
      const pageBlocks = overlayBlocksByPage.get(pageNum) || [];
      const matchedBlock = blockId ? pageBlocks.find((b) => b.id === blockId) : undefined;
      const anchorRect = range.getBoundingClientRect();
      if (anchorRect.width > 0 && rects.length > 0) {
        setActiveOverlayBlockId(matchedBlock?.id);
        setOverlayPopover({
          page: pageNum,
          text,
          rects,
          anchorRect,
          block: matchedBlock,
        });
      }
      return;
    }

    sel.removeAllRanges();
    if (appendMode && dockState) {
      appendSegmentIntoDock({ text, page: pageNum, rects });
      return;
    }

    setSelectedRegionId(undefined);
    setActiveHighlights([{ page: pageNum, rects }]);
    triggerDockTranslation({
      text,
      page: pageNum,
      rects,
      isSentence: false,
      segments: [{ text, page: pageNum, rects }],
    });
  }, [appendMode, dockState, appendSegmentIntoDock, triggerDockTranslation, overlayBlocksByPage]);

  const selectParagraphIntoDock = useCallback(
    (region: PaperRegion, shouldAppend = false) => {
      const chain = collectLogicalParagraphChain(region, regionsById);
      const { text, pagesLabel, isStitched } = buildStitchedParagraphText(chain);
      const finalText =
        text ||
        [region.label, region.caption, region.content].filter(Boolean).join('\n').trim() ||
        `${region.label || KIND_LABEL[region.kind]} (p.${region.page})`;

      if (shouldAppend && dockStateRef.current) {
        appendSegmentIntoDock({ text: finalText, page: region.page, rects: [region.bbox] });
        return;
      }

      setSelectedRegionId(region.id);
      setActiveHighlights([]);
      triggerDockTranslation({
        text: finalText,
        page: region.page,
        rects: [region.bbox],
        region,
        isSentence: false,
        segments: [{ text: finalText, page: region.page, rects: [region.bbox] }],
        stitchedLabel: isStitched ? `已拼接完整段 (${pagesLabel})` : undefined,
      });
    },
    [regionsById, appendSegmentIntoDock, triggerDockTranslation]
  );

  // Viewport-first (P0 currentPage -> P1 adjacent -> P2 remaining) full-text overlay scheduler (OCR-only).
  // Caps concurrent MCP batches at 1 worker to strictly respect Antigravity's 24-call host limit.
  useEffect(() => {
    if (!overlayEnabled || !pdfDoc || !isParsed) {
      overlayRunTokenRef.current++;
      setOverlayRunning(false);
      setOverlayActivePages(new Set());
      setOverlayPendingByPage(new Map());
      setBilingualPendingUnits([]);
      setOverlayFailedUnits(new Map());
      setOverflowHover(null);
      return;
    }

    const token = ++overlayRunTokenRef.current;
    const doc = pdfDoc;
    const totalPages = doc.numPages;
    const desiredLayoutSource = 'paddle' as const;
    const preserveCitations = preserveCitationsRef.current;
    const forceRefreshRun = forceRefreshOverlayRunRef.current;
    forceRefreshOverlayRunRef.current = false;

    let firstErrorNotified = false;

    const runScheduler = async () => {
      setOverlayRunning(true);
      const blocksMap = new Map<number, PaperOverlayBlock[]>();
      const completedPages = new Set<number>();
      const knownSliceIds = new Set<string>();
      const pendingByLogicalId = new Map<string, BilingualPendingUnit>();

      const publishBilingualPending = () => {
        if (overlayRunTokenRef.current !== token) return;
        setBilingualPendingUnits(Array.from(pendingByLogicalId.values()));
      };

      try {
        const res = await bridge.callTool<{
          overlay: PaperOverlayDocument | null;
          settingsMatch?: boolean;
        }>('app_get_paper_overlay', { paper_id: paper.paperId });
        if (overlayRunTokenRef.current !== token) return;

        const persisted = res.overlay;
        const settingsMatch = res.settingsMatch !== false;
        if (persisted && persisted.blocks.length > 0 && settingsMatch && !forceRefreshRun) {
          setHasSavedOverlay(true);
        }

        const forceReextractForToggle = skipPersistedOnceRef.current || forceRefreshRun;
        skipPersistedOnceRef.current = false;

        if (
          !forceReextractForToggle &&
          settingsMatch &&
          persisted &&
          persisted.layoutSource === desiredLayoutSource &&
          (persisted.extractorVersion ?? 1) === OVERLAY_EXTRACTOR_VERSION
        ) {
          for (const blk of persisted.blocks) {
            const list = blocksMap.get(blk.page) || [];
            list.push(blk);
            blocksMap.set(blk.page, list);
            knownSliceIds.add(blk.id);
          }
          // NEVER blindly mark persisted.translatedPages as completed: a page with even 1
          // stitched or partial-batch block would otherwise permanently skip its remaining
          // paragraphs! Every page is verified in <3ms against knownSliceIds below, skipping
          // fully-covered pages with 0 network calls and automatically finishing partial pages.
          setOverlayBlocksByPage(new Map(blocksMap));
          setOverlayTranslatedPages(new Set());
        } else {
          // Layout or extractor upgraded: server retains translationMap for zero-cost re-mapping
          setOverlayBlocksByPage(new Map());
          setOverlayTranslatedPages(new Set());
        }
      } catch {
        // Proceed with fresh extraction if no persisted overlay exists
      }

      if (overlayRunTokenRef.current !== token) return;

      const inFlightPages = new Set<number>();
      const inFlightSliceIds = new Set<string>();
      const inFlightMarkersBySliceId = new Map<
        string,
        { page: number; marker: OverlayPendingMarker }
      >();
      const failedPages = new Set<number>();
      const extractedCache = new Map<number, Promise<PageOverlayExtractionResult>>();

      const publishPendingMarkers = () => {
        if (overlayRunTokenRef.current !== token) return;
        const map = new Map<number, OverlayPendingMarker[]>();
        for (const entry of inFlightMarkersBySliceId.values()) {
          const list = map.get(entry.page) || [];
          list.push(entry.marker);
          map.set(entry.page, list);
        }
        setOverlayPendingByPage(map);
      };

      const getExtractedPage = (p: number): Promise<PageOverlayExtractionResult> => {
        const hit = extractedCache.get(p);
        if (hit) return hit;
        const job = extractSinglePageOverlay({
          pdfDoc: doc,
          pageNum: p,
          layout,
          preserveCitations,
        });
        extractedCache.set(p, job);
        return job;
      };

      const pickHighestPriorityPage = (): number | null => {
        const cur = Math.max(1, Math.min(totalPages, currentPageRef.current));
        const candidates: number[] = [cur];
        if (cur + 1 <= totalPages) candidates.push(cur + 1);
        if (cur - 1 >= 1) candidates.push(cur - 1);
        for (let p = cur + 2; p <= totalPages; p++) candidates.push(p);
        for (let p = cur - 2; p >= 1; p--) candidates.push(p);

        for (const p of candidates) {
          if (
            !completedPages.has(p) &&
            !inFlightPages.has(p) &&
            !failedPages.has(p)
          ) {
            return p;
          }
        }
        return null;
      };

      const mergeIncomingBlocks = (incoming: PaperOverlayBlock[]) => {
        if (incoming.length === 0) return;
        for (const blk of incoming) {
          knownSliceIds.add(blk.id);
          if (blk.logicalGroupId) pendingByLogicalId.delete(blk.logicalGroupId);
          pendingByLogicalId.delete(blk.id);
          const list = blocksMap.get(blk.page) || [];
          const existIdx = list.findIndex((x) => x.id === blk.id);
          if (existIdx >= 0) {
            list[existIdx] = blk;
          } else {
            list.push(blk);
          }
          list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.bbox.y - b.bbox.y);
          blocksMap.set(blk.page, list);
        }
        setOverlayBlocksByPage(new Map(blocksMap));
        publishBilingualPending();
        setHasSavedOverlay(true);
      };

      const BATCH_SIZE = 5;
      const WORKER_COUNT = 1;

      const workerLoop = async () => {
        while (overlayRunTokenRef.current === token) {
          const pageNum = pickHighestPriorityPage();
          if (pageNum === null) break;

          inFlightPages.add(pageNum);

          try {
            const neighborPages: PageOverlayExtractionResult[] = [];
            if (pageNum > 1 && extractedCache.has(pageNum - 1)) {
              neighborPages.push(await getExtractedPage(pageNum - 1));
            }
            const curExtracted = await getExtractedPage(pageNum);
            neighborPages.push(curExtracted);
            if (pageNum < totalPages) {
              neighborPages.push(await getExtractedPage(pageNum + 1));
            }

            if (overlayRunTokenRef.current !== token) break;

            const allUnits = buildLogicalOverlayUnits(neighborPages);
            const pendingUnits = allUnits.filter(
              (u) =>
                u.slices.some((s) => s.page === pageNum) &&
                u.slices.some((s) => !knownSliceIds.has(s.id)) &&
                u.slices.every((s) => !inFlightSliceIds.has(s.id))
            );

            if (pendingUnits.length === 0) {
              const stillInFlightOnPage = allUnits.some(
                (u) =>
                  u.slices.some((s) => s.page === pageNum) &&
                  u.slices.some((s) => inFlightSliceIds.has(s.id))
              );
              if (stillInFlightOnPage) {
                await new Promise((resolve) => setTimeout(resolve, 150));
              } else {
                completedPages.add(pageNum);
                setOverlayTranslatedPages(new Set(completedPages));
              }
              continue;
            }

            setOverlayActivePages((prev) => new Set(prev).add(pageNum));

            for (const u of pendingUnits) {
              const firstSlice = u.slices[0];
              if (!pendingByLogicalId.has(u.logicalId)) {
                pendingByLogicalId.set(u.logicalId, {
                  logicalId: u.logicalId,
                  page: firstSlice.page,
                  order: firstSlice.order,
                  kind: u.kind,
                  headingLevel: u.headingLevel,
                  sourceText: u.text,
                  regionId: firstSlice.regionId,
                  status: 'pending',
                });
              }
            }
            publishBilingualPending();

            let pageHadError = false;
            for (let start = 0; start < pendingUnits.length; start += BATCH_SIZE) {
              if (overlayRunTokenRef.current !== token) break;
              const chunk = pendingUnits.slice(start, start + BATCH_SIZE);
              const chunkSliceIds: string[] = [];
              for (const u of chunk) {
                const existing = pendingByLogicalId.get(u.logicalId);
                if (existing) existing.status = 'running';
                for (const s of u.slices) {
                  inFlightSliceIds.add(s.id);
                  inFlightMarkersBySliceId.set(s.id, {
                    page: s.page,
                    marker: { id: s.id, bbox: s.bbox },
                  });
                  chunkSliceIds.push(s.id);
                }
              }
              publishPendingMarkers();
              publishBilingualPending();

              let batchRes: {
                blocks: PaperOverlayBlock[];
                translatedPages: number[];
                errors?: Array<{ logicalId: string; error: string }>;
              };
              try {
                batchRes = await bridge.callTool<{
                  blocks: PaperOverlayBlock[];
                  translatedPages: number[];
                  errors?: Array<{ logicalId: string; error: string }>;
                }>('app_translate_overlay_batch', {
                  paper_id: paper.paperId,
                  layout_source: desiredLayoutSource,
                  total_pages: totalPages,
                  bilibili_model: bilibiliModelRef.current,
                  preserve_citations: preserveCitations,
                  ...(forceRefreshRun ? { force_refresh: true } : {}),
                  items: chunk.map((u) => ({
                    logical_id: u.logicalId,
                    text: u.text,
                    kind: u.kind,
                    heading_level: u.headingLevel,
                    is_bold: u.isBold,
                    is_italic: u.isItalic,
                    slices: u.slices.map((s) => ({
                      id: s.id,
                      page: s.page,
                      order: s.order,
                      heading_level: s.headingLevel,
                      is_bold: s.isBold,
                      is_italic: s.isItalic,
                      bbox: s.bbox,
                      avg_line_height: s.avgLineHeight,
                      source_font_size: s.sourceFontSize,
                      source_line_height: s.sourceLineHeight,
                      first_line_indent: s.firstLineIndent,
                      text_align: s.textAlign,
                      column_x1: s.columnX1,
                      column_x2: s.columnX2,
                      source_text: s.sourceText,
                      region_id: s.regionId,
                    })),
                  })),
                });
              } catch (batchErr) {
                pageHadError = true;
                const errMsg =
                  batchErr instanceof Error ? batchErr.message : String(batchErr);
                setOverlayFailedUnits((prev) => {
                  const next = new Map(prev);
                  for (const u of chunk) {
                    next.set(u.logicalId, u);
                    const pEntry = pendingByLogicalId.get(u.logicalId);
                    if (pEntry) {
                      pEntry.status = 'failed';
                      pEntry.error = errMsg;
                    }
                  }
                  return next;
                });
                publishBilingualPending();
                if (!firstErrorNotified && overlayRunTokenRef.current === token) {
                  firstErrorNotified = true;
                  onToast(`部分段落翻译失败，可点击段尾「重译」按钮补译：${errMsg}`);
                }
                continue;
              } finally {
                for (const id of chunkSliceIds) {
                  inFlightSliceIds.delete(id);
                  inFlightMarkersBySliceId.delete(id);
                }
                publishPendingMarkers();
              }

              if (overlayRunTokenRef.current !== token) break;
              mergeIncomingBlocks(batchRes.blocks || []);

              const errById = new Map(
                (batchRes.errors || []).map((e) => [e.logicalId, e.error])
              );
              setOverlayFailedUnits((prev) => {
                let changed = false;
                const next = new Map(prev);
                for (const u of chunk) {
                  if (errById.has(u.logicalId)) {
                    next.set(u.logicalId, u);
                    const pEntry = pendingByLogicalId.get(u.logicalId);
                    if (pEntry) {
                      pEntry.status = 'failed';
                      pEntry.error = errById.get(u.logicalId);
                    }
                    changed = true;
                  } else if (next.has(u.logicalId)) {
                    next.delete(u.logicalId);
                    changed = true;
                  }
                }
                return changed ? next : prev;
              });
              publishBilingualPending();

              if (batchRes.errors && batchRes.errors.length > 0) {
                pageHadError = true;
                if (!firstErrorNotified) {
                  firstErrorNotified = true;
                  onToast(
                    `有段落翻译暂未成功（可点段尾或顶部重译）：${batchRes.errors[0].error}`
                  );
                }
              }
            }

            if (overlayRunTokenRef.current !== token) break;
            if (pageHadError) {
              failedPages.add(pageNum);
            } else {
              completedPages.add(pageNum);
              setOverlayTranslatedPages(new Set(completedPages));
            }
          } catch (err) {
            failedPages.add(pageNum);
            if (!firstErrorNotified && overlayRunTokenRef.current === token) {
              firstErrorNotified = true;
              onToast(
                `全文翻译请求异常：${err instanceof Error ? err.message : String(err)}`
              );
            }
          } finally {
            inFlightPages.delete(pageNum);
            if (overlayRunTokenRef.current === token) {
              setOverlayActivePages(new Set(inFlightPages));
            }
          }
        }
      };

      await Promise.all(Array.from({ length: WORKER_COUNT }, () => workerLoop()));
      if (overlayRunTokenRef.current === token) {
        setOverlayRunning(false);
        setOverlayActivePages(new Set());
        setOverlayPendingByPage(new Map());
      }
    };

    void runScheduler();
    return () => {
      overlayRunTokenRef.current++;
    };
  }, [
    overlayEnabled,
    pdfDoc,
    layout,
    paper.paperId,
    overlayPreserveCitations,
    translationSettingsKey,
    bilibiliModel,
    overlayRestartNonce,
    bridge,
    onToast,
  ]);

  const handleRetryFailedOverlayUnits = useCallback(async () => {
    if (!pdfDoc || !overlayEnabled || !isParsed || retryingFailedOverlay) return;
    const targets = Array.from(overlayFailedUnits.values());
    if (targets.length === 0) return;

    setRetryingFailedOverlay(true);
    const remainingFailed = new Map<string, LogicalOverlayUnit>(overlayFailedUnits);
    let recoveredCount = 0;

    try {
      const BATCH_SIZE = 4;
      for (let start = 0; start < targets.length; start += BATCH_SIZE) {
        const chunk = targets.slice(start, start + BATCH_SIZE);
        try {
          const res = await bridge.callTool<{
            blocks: PaperOverlayBlock[];
            errors?: Array<{ logicalId: string; error: string }>;
          }>('app_translate_overlay_batch', {
            paper_id: paper.paperId,
            layout_source: 'paddle',
            total_pages: pdfDoc.numPages,
            bilibili_model: bilibiliModel,
            preserve_citations: overlayPreserveCitations,
            force_refresh: true,
            items: chunk.map((u) => ({
              logical_id: u.logicalId,
              text: u.text,
              kind: u.kind,
              heading_level: u.headingLevel,
              is_bold: u.isBold,
              is_italic: u.isItalic,
              slices: u.slices.map((s) => ({
                id: s.id,
                page: s.page,
                order: s.order,
                heading_level: s.headingLevel,
                is_bold: s.isBold,
                is_italic: s.isItalic,
                bbox: s.bbox,
                avg_line_height: s.avgLineHeight,
                source_font_size: s.sourceFontSize,
                source_line_height: s.sourceLineHeight,
                first_line_indent: s.firstLineIndent,
                text_align: s.textAlign,
                column_x1: s.columnX1,
                column_x2: s.columnX2,
                source_text: s.sourceText,
                region_id: s.regionId,
              })),
            })),
          });

          const incoming = res.blocks || [];
          if (incoming.length > 0) {
            setOverlayBlocksByPage((prev) => {
              const next = new Map(prev);
              for (const blk of incoming) {
                const list = [...(next.get(blk.page) || [])];
                const idx = list.findIndex((x) => x.id === blk.id);
                if (idx >= 0) list[idx] = blk;
                else list.push(blk);
                list.sort(
                  (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.bbox.y - b.bbox.y
                );
                next.set(blk.page, list);
              }
              return next;
            });
            setHasSavedOverlay(true);
          }

          const stillErrIds = new Set((res.errors || []).map((e) => e.logicalId));
          for (const u of chunk) {
            if (!stillErrIds.has(u.logicalId)) {
              remainingFailed.delete(u.logicalId);
              recoveredCount++;
            }
          }
          setOverlayFailedUnits(new Map(remainingFailed));
          setBilingualPendingUnits((prev) =>
            prev.filter((p) => remainingFailed.has(p.logicalId))
          );
        } catch {
          // keep chunk in remainingFailed
        }
      }

      if (remainingFailed.size === 0) {
        onToast(`已补译全部 ${recoveredCount} 个失败段落`);
      } else if (recoveredCount > 0) {
        onToast(`已补译 ${recoveredCount} 段，仍有 ${remainingFailed.size} 段失败，可再次重试`);
      } else {
        onToast(`仍有 ${remainingFailed.size} 段翻译失败，请检查网络或切换翻译引擎后重试`);
      }
    } finally {
      setRetryingFailedOverlay(false);
    }
  }, [
    pdfDoc,
    overlayEnabled,
    isParsed,
    retryingFailedOverlay,
    overlayFailedUnits,
    overlayPreserveCitations,
    bridge,
    paper.paperId,
    bilibiliModel,
    onToast,
  ]);

  const handleRetrySingleFailedUnit = useCallback(
    async (logicalId: string) => {
      if (!pdfDoc || !isParsed) return;
      const unit = overlayFailedUnits.get(logicalId);
      if (!unit) return;

      // Show tail spinner on this unit while retrying
      setOverlayPendingByPage((prev) => {
        const next = new Map(prev);
        for (const s of unit.slices) {
          const list = [...(next.get(s.page) || []), { id: s.id, bbox: s.bbox }];
          next.set(s.page, list);
        }
        return next;
      });

      try {
        const res = await bridge.callTool<{
          blocks: PaperOverlayBlock[];
          errors?: Array<{ logicalId: string; error: string }>;
        }>('app_translate_overlay_batch', {
          paper_id: paper.paperId,
          layout_source: 'paddle',
          total_pages: pdfDoc.numPages,
          bilibili_model: bilibiliModel,
          preserve_citations: overlayPreserveCitations,
          force_refresh: true,
          items: [
            {
              logical_id: unit.logicalId,
              text: unit.text,
              kind: unit.kind,
              heading_level: unit.headingLevel,
              is_bold: unit.isBold,
              is_italic: unit.isItalic,
              slices: unit.slices.map((s) => ({
                id: s.id,
                page: s.page,
                order: s.order,
                heading_level: s.headingLevel,
                is_bold: s.isBold,
                is_italic: s.isItalic,
                bbox: s.bbox,
                avg_line_height: s.avgLineHeight,
                source_font_size: s.sourceFontSize,
                source_line_height: s.sourceLineHeight,
                first_line_indent: s.firstLineIndent,
                text_align: s.textAlign,
                column_x1: s.columnX1,
                column_x2: s.columnX2,
                source_text: s.sourceText,
                region_id: s.regionId,
              })),
            },
          ],
        });

        const incoming = res.blocks || [];
        if (incoming.length > 0) {
          setOverlayBlocksByPage((prev) => {
            const next = new Map(prev);
            for (const blk of incoming) {
              const list = [...(next.get(blk.page) || [])];
              const idx = list.findIndex((x) => x.id === blk.id);
              if (idx >= 0) list[idx] = blk;
              else list.push(blk);
              list.sort(
                (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.bbox.y - b.bbox.y
              );
              next.set(blk.page, list);
            }
            return next;
          });
          setOverlayFailedUnits((prev) => {
            const next = new Map(prev);
            next.delete(logicalId);
            return next;
          });
          setBilingualPendingUnits((prev) =>
            prev.filter((p) => p.logicalId !== logicalId)
          );
          setHasSavedOverlay(true);
          onToast('已重新翻译该段落');
        } else {
          onToast(
            `单段重译失败：${res.errors?.[0]?.error || '请稍后再试'}`
          );
        }
      } catch (err) {
        onToast(`单段重译失败：${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setOverlayPendingByPage((prev) => {
          const next = new Map(prev);
          const rmIds = new Set(unit.slices.map((s) => s.id));
          for (const [p, list] of next.entries()) {
            const filtered = list.filter((m) => !rmIds.has(m.id));
            if (filtered.length === 0) next.delete(p);
            else next.set(p, filtered);
          }
          return next;
        });
      }
    },
    [
      pdfDoc,
      isParsed,
      overlayFailedUnits,
      overlayPreserveCitations,
      bridge,
      paper.paperId,
      bilibiliModel,
      onToast,
    ]
  );

  const handleRetranslateSingleBlock = useCallback(
    async (block: PaperOverlayBlock) => {
      if (!pdfDoc || !isParsed) return;
      // Collect all sibling slices if part of a stitched cross-column/cross-page logical group
      const groupSlices: PaperOverlayBlock[] = [];
      if (block.logicalGroupId) {
        for (const list of overlayBlocksByPage.values()) {
          for (const b of list) {
            if (b.logicalGroupId === block.logicalGroupId) {
              groupSlices.push(b);
            }
          }
        }
        groupSlices.sort(
          (a, b) => a.page - b.page || (a.order ?? 0) - (b.order ?? 0)
        );
      }
      const slicesToRun = groupSlices.length > 0 ? groupSlices : [block];
      const logicalText = block.fullLogicalSource || block.sourceText;
      const logicalId = block.logicalGroupId || block.id;

      try {
        const res = await bridge.callTool<{ blocks: PaperOverlayBlock[] }>(
          'app_translate_overlay_batch',
          {
            paper_id: paper.paperId,
            layout_source: 'paddle',
            total_pages: pdfDoc.numPages,
            bilibili_model: bilibiliModel,
            preserve_citations: overlayPreserveCitations,
            force_refresh: true,
            items: [
              {
                logical_id: logicalId,
                text: logicalText,
                kind: block.kind,
                heading_level: block.headingLevel,
                is_bold: block.isBold,
                is_italic: block.isItalic,
                slices: slicesToRun.map((s) => ({
                  id: s.id,
                  page: s.page,
                  order: s.order,
                  heading_level: s.headingLevel,
                  is_bold: s.isBold,
                  is_italic: s.isItalic,
                  bbox: s.bbox,
                  avg_line_height: s.avgLineHeight,
                  source_font_size: s.sourceFontSize,
                  source_line_height: s.sourceLineHeight,
                  first_line_indent: s.firstLineIndent,
                  text_align: s.textAlign,
                  column_x1: s.columnX1,
                  column_x2: s.columnX2,
                  source_text: s.sourceText,
                  region_id: s.regionId,
                })),
              },
            ],
          }
        );

        const incoming = res.blocks || [];
        if (incoming.length > 0) {
          setOverlayBlocksByPage((prev) => {
            const next = new Map(prev);
            for (const blk of incoming) {
              const list = [...(next.get(blk.page) || [])];
              const idx = list.findIndex((x) => x.id === blk.id);
              if (idx >= 0) list[idx] = blk;
              else list.push(blk);
              list.sort(
                (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.bbox.y - b.bbox.y
              );
              next.set(blk.page, list);
            }
            return next;
          });
          setSourcePeek((prev) => {
            if (!prev) return null;
            const updated = incoming.find((b) => b.id === prev.block.id);
            return updated ? { ...prev, block: updated } : prev;
          });
          onToast('已用当前模型重新翻译本段');
        }
      } catch (err) {
        onToast(`单段重译失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [
      pdfDoc,
      isParsed,
      overlayBlocksByPage,
      overlayPreserveCitations,
      bridge,
      paper.paperId,
      bilibiliModel,
      onToast,
    ]
  );

  const handleRetranslateCurrentOverlayPage = useCallback(async () => {
    if (!pdfDoc || !overlayEnabled || !isParsed) return;
    const pageNum = currentPage;
    const desiredLayoutSource = 'paddle' as const;

    setOverlayActivePages((prev) => new Set(prev).add(pageNum));
    try {
      const neighbors: PageOverlayExtractionResult[] = [
        await extractSinglePageOverlay({
          pdfDoc,
          pageNum,
          layout,
          preserveCitations: overlayPreserveCitations,
        }),
      ];
      if (pageNum < pdfDoc.numPages) {
        neighbors.push(
          await extractSinglePageOverlay({
            pdfDoc,
            pageNum: pageNum + 1,
            layout,
            preserveCitations: overlayPreserveCitations,
          })
        );
      }
      const units = buildLogicalOverlayUnits(neighbors).filter((u) =>
        u.slices.some((s) => s.page === pageNum)
      );
      if (units.length === 0) {
        onToast(`第 ${pageNum} 页没有需要覆盖翻译的正文区块`);
        return;
      }

      const newPageBlocks: PaperOverlayBlock[] = [];
      for (let start = 0; start < units.length; start += 7) {
        const chunk = units.slice(start, start + 7);
        const res = await bridge.callTool<{ blocks: PaperOverlayBlock[] }>(
          'app_translate_overlay_batch',
          {
            paper_id: paper.paperId,
            layout_source: desiredLayoutSource,
            total_pages: pdfDoc.numPages,
            bilibili_model: bilibiliModel,
            preserve_citations: overlayPreserveCitations,
            force_refresh: true,
            ...(start === 0 ? { replace_pages: [pageNum] } : {}),
            items: chunk.map((u) => ({
              logical_id: u.logicalId,
              text: u.text,
              kind: u.kind,
              heading_level: u.headingLevel,
              is_bold: u.isBold,
              is_italic: u.isItalic,
              slices: u.slices.map((s) => ({
                id: s.id,
                page: s.page,
                order: s.order,
                heading_level: s.headingLevel,
                is_bold: s.isBold,
                is_italic: s.isItalic,
                bbox: s.bbox,
                avg_line_height: s.avgLineHeight,
                source_font_size: s.sourceFontSize,
                source_line_height: s.sourceLineHeight,
                first_line_indent: s.firstLineIndent,
                text_align: s.textAlign,
                column_x1: s.columnX1,
                column_x2: s.columnX2,
                source_text: s.sourceText,
                region_id: s.regionId,
              })),
            })),
          }
        );
        newPageBlocks.push(...(res.blocks || []));
      }

      setOverlayBlocksByPage((prev) => {
        const next = new Map(prev);
        const byPage = new Map<number, PaperOverlayBlock[]>();
        for (const blk of newPageBlocks) {
          const list = byPage.get(blk.page) || [];
          list.push(blk);
          byPage.set(blk.page, list);
        }
        for (const [p, list] of byPage.entries()) {
          list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.bbox.y - b.bbox.y);
          if (p === pageNum) {
            next.set(p, list);
          } else {
            const existing = (next.get(p) || []).filter(
              (x) => !list.some((nb) => nb.id === x.id)
            );
            next.set(p, [...existing, ...list]);
          }
        }
        return next;
      });
      setOverlayTranslatedPages((prev) => new Set(prev).add(pageNum));
      setOverlayFailedUnits((prev) => {
        if (prev.size === 0) return prev;
        const next = new Map(prev);
        let changed = false;
        for (const [lid, u] of next.entries()) {
          if (u.slices.some((s) => s.page === pageNum)) {
            next.delete(lid);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setHasSavedOverlay(true);
      onToast(`已重新翻译第 ${pageNum} 页`);
    } catch (err) {
      onToast(`重译本页失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setOverlayActivePages((prev) => {
        const next = new Set(prev);
        next.delete(pageNum);
        return next;
      });
    }
  }, [
    pdfDoc,
    overlayEnabled,
    isParsed,
    currentPage,
    layout,
    overlayPreserveCitations,
    bridge,
    paper.paperId,
    bilibiliModel,
    onToast,
  ]);

  const handleRetranslateEntirePaperOverlay = useCallback(async () => {
    if (!pdfDoc || !overlayEnabled || !isParsed) return;
    try {
      await bridge.callTool('app_clear_paper_overlay', {
        paper_id: paper.paperId,
      });
      setHasSavedOverlay(false);
      setOverlayBlocksByPage(new Map());
      setOverlayTranslatedPages(new Set());
      setOverlayFailedUnits(new Map());
      skipPersistedOnceRef.current = true;
      forceRefreshOverlayRunRef.current = true;
      setOverlayRestartNonce((n) => n + 1);
      onToast('已清除本篇旧译文缓存，正在从当前页开始重新翻译整篇论文…');
    } catch (err) {
      onToast(`清除本篇译文失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [pdfDoc, overlayEnabled, isParsed, bridge, paper.paperId, onToast]);

  // Full-text overlay single-click -> recognize clicked Chinese sentence & open floating Highlight / Ask AI / Note popover (never opens bottom dock)
  const handleSelectOverlaySentence = useCallback(
    (sel: OverlaySentenceSelection) => {
      setDockState(null);
      setActiveOverlayBlockId(sel.block.id);
      setActiveHighlights([{ page: sel.block.page, rects: sel.rects }]);
      setOverlayPopover({
        page: sel.block.page,
        text: sel.sentenceText,
        rects: sel.rects,
        anchorRect: sel.anchorRect,
        block: sel.block,
      });
    },
    []
  );

  const handleClickExistingMark = useCallback(
    (mk: PaperMark) => {
      setSelectedRegionId(undefined);
      setActiveHighlights([{ page: mk.page, rects: mk.rects }]);
      if (mk.translation) {
        setDockState({
          text: mk.text,
          page: mk.page,
          rects: mk.rects,
          isSentence: false,
          segments: [{ text: mk.text, page: mk.page, rects: mk.rects }],
          translating: false,
          result: {
            translation: mk.translation,
            providerUsed: '已存译文',
            sourceText: mk.text,
            targetLang: 'zh-CN',
            cached: true,
          },
        });
      } else {
        triggerDockTranslation({
          text: mk.text,
          page: mk.page,
          rects: mk.rects,
          isSentence: false,
          segments: [{ text: mk.text, page: mk.page, rects: mk.rects }],
        });
      }
      onSelectMark?.(mk);
    },
    [triggerDockTranslation, onSelectMark]
  );

  const buildSurroundingSentenceContext = useCallback(
    (
      group: SentenceNavigationGroup,
      activeIndex: number,
      region?: PaperRegion
    ): string | undefined => {
      const cleanRegionText = (raw: string) =>
        (raw || '')
          .replace(/^#+\s*/gm, '')
          .replace(/\s+/g, ' ')
          .trim();

      const splitRoughSentences = (txt: string): string[] =>
        txt
          .split(/(?<=[.!?。！？])\s+(?=[A-Z0-9"“(\[\u4e00-\u9fff])/)
          .map((s) => s.trim())
          .filter((s) => s.length >= 8);

      let prevSentence = activeIndex > 0 ? group.items[activeIndex - 1]?.text?.trim() : '';
      let nextSentence =
        activeIndex < group.items.length - 1
          ? group.items[activeIndex + 1]?.text?.trim()
          : '';

      if ((!prevSentence || !nextSentence) && region && layout?.regions?.length) {
        const textRegions = layout.regions
          .filter((r) => r.kind === 'paragraph' || r.kind === 'caption')
          .sort((a, b) => a.page - b.page || a.order - b.order);
        const rIdx = textRegions.findIndex((r) => r.id === region.id);
        if (rIdx >= 0) {
          if (!prevSentence && rIdx > 0) {
            const prevSents = splitRoughSentences(cleanRegionText(textRegions[rIdx - 1].content));
            if (prevSents.length > 0) prevSentence = prevSents[prevSents.length - 1];
          }
          if (!nextSentence && rIdx < textRegions.length - 1) {
            const nextSents = splitRoughSentences(cleanRegionText(textRegions[rIdx + 1].content));
            if (nextSents.length > 0) nextSentence = nextSents[0];
          }
        }
      }

      const parts: string[] = [];
      if (prevSentence) parts.push(`前句：${prevSentence.slice(-300)}`);
      if (nextSentence) parts.push(`后句：${nextSentence.slice(0, 300)}`);
      return parts.length > 0 ? parts.join('\n') : undefined;
    },
    [layout]
  );

  const handleDoubleClickWord = useCallback(
    (params: {
      pageEl: HTMLElement;
      pageNum: number;
      clientX: number;
      clientY: number;
      region: PaperRegion | null;
    }) => {
      if (overlayEnabled && !peekingOriginal) return;
      const wordRes = extractClickedWord({
        pageEl: params.pageEl,
        pageNum: params.pageNum,
        clientX: params.clientX,
        clientY: params.clientY,
        region: params.region ?? undefined,
        regionsById,
        includeContext: true,
      });
      if (!wordRes) return;
      window.getSelection()?.removeAllRanges();
      setSelectedRegionId(undefined);
      setActiveHighlights([{ page: params.pageNum, rects: wordRes.rects }]);
      triggerDockTranslation({
        text: wordRes.word,
        page: params.pageNum,
        rects: wordRes.rects,
        region: params.region ?? undefined,
        isSentence: false,
        isWord: true,
        context: wordRes.context,
        segments: [{ text: wordRes.word, page: params.pageNum, rects: wordRes.rects }],
      });
    },
    [overlayEnabled, peekingOriginal, regionsById, triggerDockTranslation]
  );

  const handleClickPagePoint = useCallback(
    (params: {
      pageEl: HTMLElement;
      pageNum: number;
      clientX: number;
      clientY: number;
      region: PaperRegion | null;
      shiftKey: boolean;
    }) => {
      if (overlayEnabled && !peekingOriginal) return;
      const { pageEl, pageNum, clientX, clientY, region, shiftKey } = params;
      const hasDock = Boolean(dockStateRef.current);
      if (clickMode === 'off' || (isParsed && !region)) {
        if (hasDock && !dockPinned && !appendMode) {
          dismissDock();
        }
        return;
      }
      const shouldAppend = Boolean((appendMode || shiftKey) && hasDock);

      // Visual Figure/Table/Formula block -> opens calmly in the bottom dock
      if (
        region &&
        (region.kind === 'figure' ||
          region.kind === 'table' ||
          region.kind === 'formula')
      ) {
        const text = [region.label, region.caption, region.content]
          .filter(Boolean)
          .join('\n')
          .trim();
        setSelectedRegionId(region.id);
        setActiveHighlights([]);
        triggerDockTranslation({
          text: text || `${region.label || KIND_LABEL[region.kind]} (p.${region.page})`,
          page: region.page,
          rects: [region.bbox],
          region,
          isSentence: false,
        });
        return;
      }

      if (clickMode === 'word') {
        const wordRes = extractClickedWord({
          pageEl,
          pageNum,
          clientX,
          clientY,
          region: region ?? undefined,
          regionsById,
          includeContext: !shouldAppend,
        });
        if (!wordRes) {
          if (hasDock && !dockPinned && !appendMode) {
            dismissDock();
          }
          return;
        }
        if (shouldAppend) {
          appendSegmentIntoDock({ text: wordRes.word, page: pageNum, rects: wordRes.rects });
          return;
        }
        setSelectedRegionId(undefined);
        setActiveHighlights([{ page: pageNum, rects: wordRes.rects }]);
        triggerDockTranslation({
          text: wordRes.word,
          page: pageNum,
          rects: wordRes.rects,
          region: region ?? undefined,
          isSentence: false,
          isWord: true,
          context: wordRes.context,
          segments: [{ text: wordRes.word, page: pageNum, rects: wordRes.rects }],
        });
        return;
      }

      if (clickMode === 'paragraph') {
        if (!region) {
          onToast(
            hasParserToken
              ? '按整段点选需先点击顶部「解析版面」；未解析时可直接鼠标拖选或使用「按词 / 按句」'
              : '按整段点选需配置百度 PaddleOCR 解析版面；零配置下可直接鼠标拖选或使用「按词 / 按句」免费翻译'
          );
          return;
        }
        selectParagraphIntoDock(region, shouldAppend);
        return;
      }

      // clickMode === 'sentence': works zero-config via PDF.js textLayer column geometry, and upgrades to cross-column stitching when PaddleOCR layout is present
      const res = extractClickedSentenceGroup({
        pageEl,
        pageNum,
        clientX,
        clientY,
        region: region ?? undefined,
        regionsById,
      });

      if (res) {
        const item = res.group.items[res.activeIndex];
        if (shouldAppend) {
          appendSegmentIntoDock({ text: item.text, page: pageNum, rects: item.rects });
          return;
        }
        const surroundingContext = buildSurroundingSentenceContext(
          res.group,
          res.activeIndex,
          region ?? undefined
        );
        setSelectedRegionId(undefined);
        setActiveHighlights([{ page: pageNum, rects: item.rects }]);
        triggerDockTranslation({
          text: item.text,
          page: pageNum,
          rects: item.rects,
          region: region ?? undefined,
          isSentence: true,
          context: surroundingContext,
          segments: [{ text: item.text, page: pageNum, rects: item.rects }],
          stitchedLabel: item.stitchedLabel,
          sentenceGroup: res.group,
          sentenceIndex: res.activeIndex,
        });
      } else if (region) {
        selectParagraphIntoDock(region, shouldAppend);
      } else if (hasDock && !dockPinned && !appendMode) {
        dismissDock();
      }
    },
    [
      isParsed,
      hasParserToken,
      overlayEnabled,
      peekingOriginal,
      clickMode,
      appendMode,
      dockPinned,
      dismissDock,
      regionsById,
      appendSegmentIntoDock,
      selectParagraphIntoDock,
      buildSurroundingSentenceContext,
      triggerDockTranslation,
      onToast,
    ]
  );

  const handleRetryOverlayUnit = useCallback(
    (lid: string) => {
      void handleRetrySingleFailedUnit(lid);
    },
    [handleRetrySingleFailedUnit]
  );

  const triggerTargetPulse = useCallback((page: number, bbox: MarkRect) => {
    if (pulsingTargetTimerRef.current !== null) {
      window.clearTimeout(pulsingTargetTimerRef.current);
    }
    setPulsingTarget({ page, bbox, nonce: Date.now() });
    pulsingTargetTimerRef.current = window.setTimeout(() => {
      pulsingTargetTimerRef.current = null;
      setPulsingTarget(null);
    }, 2600);
  }, []);

  const handleJumpToVisualRef = useCallback(
    (fromPage: number, target: VisualRefTarget, sourceBbox: MarkRect) => {
      const activeContainer =
        viewMode === 'compare' ? compareLeftScrollRef.current : scrollRef.current;
      const fromScrollTop = activeContainer?.scrollTop ?? 0;
      setJumpBackState({
        fromPage,
        fromScrollTop,
        fromBbox: sourceBbox,
        targetPage: target.targetPage,
        targetRegionId: target.targetRegionId,
        targetBbox: target.targetBbox,
        targetLabel: target.label,
      });
      setSelectedRegionId(undefined);
      setActiveHighlights([]);
      triggerTargetPulse(target.targetPage, target.targetBbox);
      scrollToPage(
        target.targetPage,
        undefined,
        target.targetRegionId,
        Math.max(0, target.targetBbox.y - 0.04)
      );
    },
    [viewMode, scrollToPage, triggerTargetPulse]
  );

  const handleJumpBack = useCallback(() => {
    if (!jumpBackState) return;
    const { fromPage, fromScrollTop, fromBbox } = jumpBackState;
    setJumpBackState(null);
    if (viewMode === 'compare') {
      if (
        compareLeftScrollRef.current &&
        compareRightScrollRef.current &&
        fromScrollTop > 0
      ) {
        programmaticScrollUntilRef.current = Date.now() + 450;
        compareSyncLockRef.current = { source: 'left', until: Date.now() + 500 };
        compareLeftScrollRef.current.scrollTo({ top: fromScrollTop, behavior: 'smooth' });
        compareRightScrollRef.current.scrollTo({ top: fromScrollTop, behavior: 'smooth' });
        setCurrentPage(fromPage);
        setPageInput(String(fromPage));
        onPageChangeRef.current?.(fromPage);
      } else {
        scrollToPage(
          fromPage,
          undefined,
          undefined,
          fromBbox ? Math.max(0, fromBbox.y - 0.08) : undefined
        );
      }
    } else if (scrollRef.current && fromScrollTop > 0) {
      programmaticScrollUntilRef.current = Date.now() + 450;
      scrollRef.current.scrollTo({
        top: fromScrollTop,
        behavior: 'smooth',
      });
      setCurrentPage(fromPage);
      setPageInput(String(fromPage));
      onPageChangeRef.current?.(fromPage);
    } else {
      scrollToPage(
        fromPage,
        undefined,
        undefined,
        fromBbox ? Math.max(0, fromBbox.y - 0.08) : undefined
      );
    }
    if (fromBbox) {
      triggerTargetPulse(fromPage, fromBbox);
    }
  }, [jumpBackState, viewMode, scrollToPage, triggerTargetPulse]);

  // Map a Chinese sentence selected in Translated overlay view back to its English original sentence & PDF .textLayer rects
  const mapOverlaySentenceToEnglishSource = useCallback(
    (
      pageNum: number,
      zhText: string,
      zhRects: MarkRect[],
      block?: PaperOverlayBlock
    ): {
      englishText: string;
      pdfRects: MarkRect[];
      overlayRects: MarkRect[];
    } => {
      const cleanZh = zhText.replace(/\s+/g, ' ').trim();
      if (!block || !block.sourceText?.trim()) {
        return { englishText: cleanZh, pdfRects: zhRects, overlayRects: zhRects };
      }

      const fullZh = (block.translation || '').replace(/\s+/g, ' ').trim();
      const fullEn = (block.sourceText || '').replace(/\s+/g, ' ').trim();
      const zhSentences =
        fullZh
          .match(/[^。！？!?；;\n]+[。！？!?；;]?/g)
          ?.map((s) => s.trim())
          .filter(Boolean) || [fullZh];
      const enSentences = splitAcademicSentences(fullEn);

      let sentIdx = zhSentences.findIndex(
        (s) => s === cleanZh || s.includes(cleanZh) || cleanZh.includes(s)
      );
      let charRatio = 0.5;
      if (fullZh.length > 0) {
        const pos = fullZh.indexOf(cleanZh);
        if (pos >= 0) {
          charRatio = Math.max(
            0,
            Math.min(1, (pos + cleanZh.length * 0.5) / fullZh.length)
          );
        } else if (sentIdx >= 0 && zhSentences.length > 1) {
          charRatio = (sentIdx + 0.5) / zhSentences.length;
        }
      }
      if (sentIdx < 0 && zhSentences.length > 0) {
        sentIdx = Math.min(
          zhSentences.length - 1,
          Math.floor(charRatio * zhSentences.length)
        );
      }

      const targetEnIdx =
        enSentences.length > 0
          ? zhSentences.length === enSentences.length && sentIdx >= 0
            ? sentIdx
            : Math.min(
                enSentences.length - 1,
                Math.max(0, Math.round(charRatio * (enSentences.length - 1)))
              )
          : -1;

      let englishText =
        targetEnIdx >= 0 ? enSentences[targetEnIdx].text.trim() : fullEn;

      // Attempt exact letter-level English .textLayer rects from the mounted page card
      let pdfRects: MarkRect[] = [];
      const pageEl = bodyRef.current?.querySelector<HTMLElement>(
        `.pdf-page-wrapper[data-page-num="${pageNum}"]`
      );
      const region = block.regionId ? regionsById.get(block.regionId) : undefined;
      if (pageEl) {
        const pageRect = pageEl.getBoundingClientRect();
        if (pageRect.width > 0 && pageRect.height > 0) {
          const probeX = pageRect.left + (block.bbox.x + block.bbox.w * 0.35) * pageRect.width;
          const probeY =
            pageRect.top +
            (block.bbox.y + Math.max(0.05, Math.min(0.95, charRatio)) * block.bbox.h) *
              pageRect.height;
          const groupRes = extractClickedSentenceGroup({
            pageEl,
            pageNum,
            clientX: probeX,
            clientY: probeY,
            region,
            regionsById,
          });
          if (groupRes && groupRes.group.items.length > 0) {
            const items = groupRes.group.items;
            const normTarget = normalizeForMarkMatch(englishText);
            const exactItem =
              items.find((it) => normalizeForMarkMatch(it.text) === normTarget) ||
              items[
                Math.min(
                  items.length - 1,
                  Math.max(
                    0,
                    zhSentences.length === items.length && sentIdx >= 0
                      ? sentIdx
                      : groupRes.activeIndex
                  )
                )
              ];
            if (exactItem && exactItem.rects.length > 0) {
              englishText = exactItem.text || englishText;
              pdfRects = exactItem.rects;
            }
          }
        }
      }

      if (pdfRects.length === 0) {
        const total = Math.max(1, enSentences.length);
        const idx = Math.max(0, targetEnIdx);
        const yStart = block.bbox.y + (idx / total) * block.bbox.h;
        const hBand = Math.max(0.014, block.bbox.h / total);
        pdfRects = [
          {
            x: block.bbox.x,
            y: Math.min(0.98, yStart),
            w: block.bbox.w,
            h: Math.min(1 - yStart, hBand),
          },
        ];
      }

      return {
        englishText: englishText || cleanZh,
        pdfRects,
        overlayRects: zhRects,
      };
    },
    [regionsById]
  );

  // Deduplicated highlight toggle & recolor (works for both bottom dock and full-text overlay popover)
  const handleToggleHighlightColor = async (
    target: {
      page: number;
      rects: MarkRect[];
      overlayRects?: MarkRect[];
      text: string;
      translation?: string;
    },
    color: HighlightColor
  ) => {
    try {
      const pageMarks = marksByPage.get(target.page) || [];
      const existing = findMatchingMark(
        pageMarks,
        target.text,
        target.overlayRects?.length ? target.overlayRects : target.rects
      );
      if (existing && existing.color === color) {
        await bridge.callTool('app_delete_mark', {
          paper_id: paper.paperId,
          mark_id: existing.id,
        });
        onMarksChanged();
        onToast(`已取消高亮（p.${target.page}）`);
        return;
      }

      await bridge.callTool('app_save_mark', {
        paper_id: paper.paperId,
        id: existing?.id,
        kind: existing?.kind || (target.translation ? 'translation' : 'highlight'),
        page: target.page,
        rects: existing?.rects?.length ? existing.rects : target.rects,
        ...(target.overlayRects?.length
          ? { overlay_rects: target.overlayRects }
          : existing?.overlayRects?.length
            ? { overlay_rects: existing.overlayRects }
            : {}),
        text: target.text.slice(0, 2000),
        color,
        translation: target.translation ?? existing?.translation,
      });
      onMarksChanged();
      onToast(
        existing
          ? `已切换为${COLOR_LABEL[color]}高亮（p.${target.page}）`
          : `已添加${COLOR_LABEL[color]}高亮（p.${target.page}）`
      );
    } catch (err) {
      onToast(`操作失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const attachContext = async (
    target: {
      page: number;
      text: string;
      region?: PaperRegion;
      isSentence?: boolean;
    },
    silent = false
  ) => {
    try {
      const shortTitle =
        paper.title.length > 24 ? `${paper.title.slice(0, 24)}…` : paper.title;
      const suffix =
        !target.isSentence && target.region?.label
          ? ` · ${target.region.label}`
          : ` · p.${target.page}`;
      const excerpt = target.text.replace(/\s+/g, ' ').trim().slice(0, 420);
      await bridge.attachContextPill({
        label: `${shortTitle}${suffix}`,
        description: excerpt.slice(0, 120),
        text: `[PaperRead Focus]\npaper_id: ${paper.paperId}\ntitle: ${paper.title}\ncite: ${paper.paperId}#p${target.page}${
          target.region ? ` (${target.region.label || target.region.kind}, region: ${target.region.id})` : ''
        }\nexcerpt: "${excerpt}"`,
      });
      if (!silent) {
        onToast(`已挂载到下一条对话上下文（p.${target.page}）`);
      }
    } catch (err) {
      if (!silent) onToast(err instanceof Error ? err.message : String(err));
    }
  };

  // Sync currently clicked quote to parent PaperChatPanel & optionally auto-sync lightweight pill to Antigravity
  useEffect(() => {
    if (!dockState) {
      onActiveQuoteChangeRef.current?.(null);
      return;
    }
    const quote: PaperChatQuote = {
      page: dockState.page,
      text: dockState.text,
      regionId: dockState.region?.id,
      regionLabel: dockState.region?.label,
      isWord: dockState.isWord,
    };
    onActiveQuoteChangeRef.current?.(quote);
    if (caps.canUpdateContext && autoSyncContext && dockState.text.trim()) {
      void attachContext(dockState, true);
    }
  }, [
    dockState?.page,
    dockState?.text,
    dockState?.region?.id,
    dockState?.isWord,
    caps.canUpdateContext,
    autoSyncContext,
  ]);

  const sendQuoteToSideChat = useCallback(
    (quote: PaperChatQuote) => {
      onFocusPaperChat?.(quote);
    },
    [onFocusPaperChat]
  );

  const insertToNotes = async (
    target: { page: number; text: string; region?: PaperRegion; isSentence?: boolean },
    translation?: string
  ) => {
    const lines: string[] = [];
    if (!target.isSentence && target.region && target.region.kind === 'figure') {
      const label = formatFigureDisplayLabel(target.region);
      lines.push(
        `### ${label} [p.${target.page}](paperread://jump?page=${target.page})`
      );
      if (target.region.imageRelPath) {
        lines.push(`![${label}](./${target.region.imageRelPath})`);
      } else {
        lines.push(
          `![${label}](paperread://region?paper=${encodeURIComponent(
            paper.paperId
          )}&id=${encodeURIComponent(target.region.id)})`
        );
      }
    } else if (!target.isSentence && target.region && target.region.kind === 'table') {
      const label = target.region.label || 'Table';
      lines.push(
        `### ${label} [p.${target.page}](paperread://jump?page=${target.page})`
      );
      if (target.region.imageRelPath) {
        lines.push(`![${label}](./${target.region.imageRelPath})`);
      } else if (!target.region.content) {
        lines.push(
          `![${label}](paperread://region?paper=${encodeURIComponent(
            paper.paperId
          )}&id=${encodeURIComponent(target.region.id)})`
        );
      }
      if (target.region.caption) lines.push(`> ${target.region.caption}`);
      if (target.region.content) lines.push('', target.region.content);
    } else {
      lines.push(`> ${target.text} [p.${target.page}](paperread://jump?page=${target.page})`);
    }
    if (translation) {
      lines.push(`- 译文：${translation}`);
    }
    await onInsertToNotes(lines.join('\n'));
    onToast(`已插入到 NOTES.md（p.${target.page}）`);
  };

  const handleForceRetranslate = () => {
    if (!dockState) return;
    triggerDockTranslation(
      {
        text: dockState.text,
        page: dockState.page,
        rects: dockState.rects,
        region: dockState.region,
        isSentence: dockState.isSentence,
        isWord: dockState.isWord,
        context: dockState.context,
        segments: dockState.segments,
        stitchedLabel: dockState.stitchedLabel,
        sentenceGroup: dockState.sentenceGroup,
        sentenceIndex: dockState.sentenceIndex,
      },
      { forceRefresh: true }
    );
  };

  const runInPaperSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!findQuery.trim()) {
      setFindHits([]);
      return;
    }
    setFindLoading(true);
    try {
      const res = await bridge.callTool<{ hits: SearchHit[] }>('search_vault', {
        query: findQuery.trim(),
        scope: 'papers',
        paper_id: paper.paperId,
        limit: 20,
      });
      setFindHits(res.hits || []);
    } catch {
      setFindHits([]);
    } finally {
      setFindLoading(false);
    }
  };

  const toggleAutoFitWidth = async () => {
    if (autoFitWidth) {
      setAutoFitWidth(false);
      return;
    }
    setAutoFitWidth(true);
    const activeScroll =
      viewMode === 'compare' ? compareLeftScrollRef.current : scrollRef.current;
    if (!pdfDoc || !activeScroll) return;
    const p = await pdfDoc.getPage(currentPage);
    const vp = p.getViewport({ scale: 1 });
    firstPageBaseWidthRef.current = vp.width || firstPageBaseWidthRef.current;
    const next = Math.max(
      MIN_SCALE,
      Math.min(MAX_SCALE, (activeScroll.clientWidth - 28) / firstPageBaseWidthRef.current)
    );
    setScale(Number(next.toFixed(3)));
  };

  const handleStartResizeDock = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = dockRef.current?.getBoundingClientRect().height || dockHeight || 130;
    const paneH = paneRef.current?.getBoundingClientRect().height || 680;
    const maxH = Math.max(160, Math.round(paneH * 0.55));
    setResizingDock(true);
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      const next = Math.max(84, Math.min(maxH, Math.round(startH + (startY - ev.clientY))));
      setDockHeight(next);
    };
    const onUp = () => {
      setResizingDock(false);
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const isNarrowReader = readerWidth < 700;

  const isParsing =
    parseJob &&
    (parseJob.status === 'submitting' ||
      parseJob.status === 'pending' ||
      parseJob.status === 'running' ||
      parseJob.status === 'saving');

  return (
    <div ref={paneRef} className="reader-pane" style={hidden ? { display: 'none' } : undefined}>
      {/* PDF Controls Toolbar */}
      <div className="pdf-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            className={`btn btn-sm ${showToc ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setShowToc((v) => !v)}
            title={showToc ? '收起文章目录' : '展开左侧文章目录（自动识别大小标题）'}
          >
            <ListTree size={14} />
            目录
            {tocItems.length > 0 && (
              <span style={{ opacity: 0.78, fontSize: 10.5 }}>({tocItems.length})</span>
            )}
          </button>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            disabled={!pdfDoc || currentPage <= 1}
            onClick={() => scrollToPage(currentPage - 1)}
            title="上一页"
          >
            <ChevronLeft size={15} />
          </button>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const n = Number.parseInt(pageInput, 10);
              if (!Number.isNaN(n)) scrollToPage(n);
            }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
          >
            <input
              className="input"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              style={{ width: 42, height: 24, padding: '0 6px', textAlign: 'center' }}
            />
            <span style={{ fontSize: 11.5, color: 'var(--text-2)' }}>
              / {pdfDoc?.numPages || paper.pageCount || '-'}
            </span>
          </form>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            disabled={!pdfDoc || currentPage >= pdfDoc.numPages}
            onClick={() => scrollToPage(currentPage + 1)}
            title="下一页"
          >
            <ChevronRight size={15} />
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          {paper.hasPdf && (
            <button
              className={`btn btn-sm ${layout ? 'btn-ghost' : 'btn-primary'}`}
              disabled={Boolean(isParsing)}
              onClick={() => onStartParse(Boolean(layout))}
              title={
                layout
                  ? `已解析（${layout.summary.figures}图 ${layout.summary.tables}表），点击重新解析`
                  : '调用百度 AI Studio PaddleOCR 解析页面版面与表图'
              }
            >
              {isParsing ? (
                <>
                  <Loader2 size={12} className="spin" />
                  {parseJob?.totalPages && parseJob?.extractedPages !== undefined
                    ? `解析 ${parseJob.extractedPages}/${parseJob.totalPages}`
                    : '解析中…'}
                </>
              ) : (
                <>
                  <ScanText size={12} />
                  {layout ? '重解析' : '解析版面'}
                </>
              )}
            </button>
          )}

          {paper.hasPdf && (
            <div className="overlay-toolbar-group">
              <div
                className="segmented view-mode-segmented"
                title="切换阅读视图：原文 / 译文（原版面覆盖）/ 对照（左右同步）/ 双语（逐段流式）；快捷键 Cmd+Shift+Y"
              >
                {(
                  [
                    { id: 'original', label: '原文' },
                    { id: 'translated', label: '译文' },
                    { id: 'compare', label: '对照' },
                    { id: 'bilingual', label: '双语' },
                  ] as Array<{ id: PdfReadViewMode; label: string }>
                ).map((m) => {
                  const needsOcr = m.id !== 'original' && !isParsed;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      className={viewMode === m.id ? 'active' : ''}
                      disabled={!pdfDoc}
                      style={needsOcr ? { opacity: 0.72 } : undefined}
                      title={
                        needsOcr
                          ? `${m.label}视图需先解析版面（点击${
                              hasParserToken ? '立即启动解析' : '配置 PaddleOCR'
                            }）`
                          : undefined
                      }
                      onClick={() => handleSelectViewMode(m.id)}
                    >
                      {m.label}
                      {m.id === 'translated' && viewMode === 'original' && hasSavedOverlay && (
                        <span className="overlay-cached-dot" title="已有本地持久化译文" />
                      )}
                    </button>
                  );
                })}
              </div>

              {overlayEnabled && overlayRunning && pdfDoc && (
                <span className="overlay-progress-badge" title="正在后台逐页翻译">
                  <Loader2 size={11} className="spin" />
                  {overlayTranslatedPages.size}/{pdfDoc.numPages}
                </span>
              )}

              {overlayEnabled && (
                <>
                  {(viewMode === 'translated' || viewMode === 'compare') && (
                    <button
                      type="button"
                      className={`btn btn-sm ${peekingOriginal ? 'btn-primary' : 'btn-ghost'}`}
                      onPointerDown={() => {
                        setPeekingBtnHeld(true);
                        setOverflowHover(null);
                      }}
                      onPointerUp={() => setPeekingBtnHeld(false)}
                      onPointerLeave={() => setPeekingBtnHeld(false)}
                      onPointerCancel={() => setPeekingBtnHeld(false)}
                      title="按住此按钮（或按住键盘 Option / Alt 键）临时透视底下原版英文"
                    >
                      <Eye size={12} />
                      透视
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    disabled={overlayActivePages.has(currentPage)}
                    onClick={handleRetranslateCurrentOverlayPage}
                    title={`用当前翻译模型重新翻译第 ${currentPage} 页`}
                  >
                    <RotateCw
                      size={12}
                      className={overlayActivePages.has(currentPage) ? 'spin' : ''}
                    />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={overlayRunning && overlayTranslatedPages.size === 0}
                    onClick={handleRetranslateEntirePaperOverlay}
                    title="清除本篇已缓存的全文译文，使用当前模型与提示词重新翻译整篇论文"
                  >
                    重译整篇
                  </button>
                </>
              )}

              {overlayEnabled && overlayFailedUnits.size > 0 && (
                <button
                  type="button"
                  className="btn btn-sm overlay-retry-failed-btn"
                  disabled={retryingFailedOverlay}
                  onClick={handleRetryFailedOverlayUnits}
                  title="仅重新翻译未成功的段落（不重复翻译已成功段落）"
                >
                  {retryingFailedOverlay ? (
                    <Loader2 size={12} className="spin" />
                  ) : (
                    <AlertCircle size={12} />
                  )}
                  <span>
                    {retryingFailedOverlay
                      ? '补译中…'
                      : `${overlayFailedUnits.size} 段失败 · 补译`}
                  </span>
                </button>
              )}
            </div>
          )}

          {caps.canUpdateContext && (
            <button
              type="button"
              className={`btn btn-sm ${autoSyncContext ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => setAutoSyncContext((v) => !v)}
              title={
                autoSyncContext
                  ? '已开启：点击任意句子/图表时自动同步轻量定位 Pill 到反重力输入框（直接打字就能问）'
                  : '点击开启自动同步选中句/图到反重力上下文'
              }
            >
              <Paperclip size={12} />
              {autoSyncContext ? '同步中' : '同步上下文'}
            </button>
          )}

          <div
            className="segmented"
            title="点选直译粒度：按词 / 按句（双击可临时查词）/ 按段 / 关（按住 Shift 点击可叠加拼接）"
          >
            <button
              className={clickMode === 'word' ? 'active' : ''}
              onClick={() => {
                setClickMode('word');
                setSelectedRegionId(undefined);
              }}
            >
              按词
            </button>
            <button
              className={clickMode === 'sentence' ? 'active' : ''}
              onClick={() => {
                setClickMode('sentence');
                setSelectedRegionId(undefined);
              }}
            >
              按句
            </button>
            <button
              className={clickMode === 'paragraph' ? 'active' : ''}
              style={!isParsed ? { opacity: 0.68 } : undefined}
              title={
                !isParsed
                  ? '按整段点选需先解析版面；未解析时可直接鼠标拖选或使用「按词 / 按句」'
                  : '点击整段并自动拼接跨栏/跨页段落'
              }
              onClick={() => {
                if (!isParsed) {
                  onToast(
                    hasParserToken
                      ? '按整段点选需先点击顶部「解析版面」；未解析时可直接鼠标拖选或使用「按词 / 按句」'
                      : '按整段点选需配置百度 PaddleOCR 解析版面；零配置下可直接鼠标拖选或使用「按词 / 按句」免费翻译'
                  );
                  return;
                }
                setClickMode('paragraph');
                setActiveHighlights([]);
              }}
            >
              按段
            </button>
            <button
              className={clickMode === 'off' ? 'active' : ''}
              onClick={() => {
                setClickMode('off');
                setSelectedRegionId(undefined);
                setActiveHighlights([]);
              }}
            >
              关
            </button>
          </div>

          <button
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => {
              setAutoFitWidth(false);
              setScale((s) => Math.max(MIN_SCALE, Number((s - 0.15).toFixed(2))));
            }}
            title="缩小（支持触摸板双指捏合）"
          >
            <ZoomOut size={14} />
          </button>
          <button
            className={`btn btn-sm ${autoFitWidth ? 'btn-primary' : 'btn-ghost'}`}
            onClick={toggleAutoFitWidth}
            title={
              autoFitWidth
                ? '已开启自适应铺满页面（跟随窗口与单/双栏自动缩放；点击关闭）'
                : '开启自适应铺满页面（Cmd+0）'
            }
            style={{ minWidth: 56 }}
          >
            自适应 {displayScalePct}%
          </button>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => {
              setAutoFitWidth(false);
              setScale((s) => Math.min(MAX_SCALE, Number((s + 0.15).toFixed(2))));
            }}
            title="放大（支持触摸板双指捏合）"
          >
            <ZoomIn size={14} />
          </button>

          <button
            className={`btn btn-sm ${showFind ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setShowFind((v) => !v)}
            title="篇内搜索 (Cmd+F)"
          >
            <Search size={13} />
          </button>

          <ReaderTypographyPopover
            open={showPaperThemeMenu}
            onToggleOpen={() => setShowPaperThemeMenu((v) => !v)}
            menuRef={paperThemeMenuRef}
            pdfPaperTheme={pdfPaperTheme}
            onPdfPaperThemeChange={onPdfPaperThemeChange}
            showDockFontStepper={!overlayEnabled || viewMode === 'compare'}
            translationFontSize={translationFontSize}
            onTranslationFontSizeChange={onTranslationFontSizeChange}
            overlayFontScale={overlayFontScale}
            onOverlayFontScaleChange={onOverlayFontScaleChange}
            overlayPreserveCitations={overlayPreserveCitations}
            onOverlayPreserveCitationsChange={onOverlayPreserveCitationsChange}
            overlayFontFamily={overlayFontFamily}
            onOverlayFontFamilyChange={onOverlayFontFamilyChange}
            installableFonts={installableFonts}
            installingFontId={installingFontId}
            onInstallAcademicFont={(fontId) => void handleInstallAcademicFont(fontId)}
          />

          <input
            ref={attachFileRef}
            type="file"
            accept="application/pdf,.pdf"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleAttachLocalPdf(f);
              e.target.value = '';
            }}
          />
          {!paper.hasPdf && (
            <button
              className="btn btn-ghost btn-sm"
              disabled={attachingPct !== null}
              onClick={() => attachFileRef.current?.click()}
              title="补挂本地 PDF 文件"
            >
              <Upload size={13} /> 补挂 PDF
            </button>
          )}

          {paper.arxivId && (
            <button
              className="btn btn-ghost btn-sm"
              onClick={() =>
                bridge.openExternalLink(`https://arxiv.org/abs/${paper.arxivId}`)
              }
              title="在浏览器打开 arXiv 页面"
            >
              <ExternalLink size={13} />
            </button>
          )}
        </div>
      </div>

      {/* In-paper search drawer */}
      {showFind && (
        <div
          style={{
            padding: '8px 10px',
            borderBottom: '1px solid var(--border-1)',
            background: 'var(--bg-1)',
          }}
        >
          <form onSubmit={runInPaperSearch} style={{ display: 'flex', gap: 6 }}>
            <input
              className="input"
              placeholder="在本文内检索关键词，回车跳转命中页..."
              value={findQuery}
              onChange={(e) => setFindQuery(e.target.value)}
              autoFocus
            />
            <button type="submit" className="btn btn-primary btn-sm">
              {findLoading ? <Loader2 size={13} className="spin" /> : '搜索'}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              onClick={() => {
                setShowFind(false);
                setFindHits([]);
              }}
            >
              <X size={14} />
            </button>
          </form>
          {findHits.length > 0 && (
            <div
              style={{
                maxHeight: 150,
                overflowY: 'auto',
                marginTop: 6,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              {findHits.map((h, i) => (
                <button
                  key={`${h.cite}-${i}`}
                  className="nav-item"
                  style={{
                    background: 'var(--bg-2)',
                    flexDirection: 'column',
                    alignItems: 'flex-start',
                    gap: 2,
                  }}
                  onClick={() => h.pageNum && scrollToPage(h.pageNum)}
                >
                  <span style={{ fontWeight: 600, fontSize: 11.5, color: 'var(--accent)' }}>
                    p.{h.pageNum || 1}
                  </span>
                  <span style={{ fontSize: 11.5, color: 'var(--text-2)' }}>
                    {h.snippet}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Reader Body: Optional Left TOC Sidebar + 4-Mode Reading Canvas */}
      <div ref={bodyRef} className="pdf-reader-body">
        {showToc && isNarrowReader && (
          <div className="pdf-toc-backdrop" onClick={() => setShowToc(false)} />
        )}

        {showToc && (
          <aside className={`pdf-toc-sidebar${isNarrowReader ? ' overlay' : ''}`}>
            <div className="pdf-toc-header">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <ListTree size={13} style={{ color: 'var(--accent)' }} />
                文章目录
              </span>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => setShowToc(false)}
                title="收起目录"
              >
                <X size={13} />
              </button>
            </div>

            <div className="pdf-toc-list">
              {tocLoading ? (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '16px 10px',
                    fontSize: 12,
                    color: 'var(--text-3)',
                  }}
                >
                  <Loader2 size={13} className="spin" /> 正在识别大小标题...
                </div>
              ) : tocItems.length === 0 ? (
                <div style={{ padding: '16px 10px', fontSize: 12, color: 'var(--text-3)' }}>
                  未识别到章节标题（可点击顶部「解析版面」补充识别）
                </div>
              ) : (
                tocItems.map((item) => (
                  <button
                    key={item.id}
                    className={`pdf-toc-item level-${item.level}${
                      activeTocId === item.id ? ' active' : ''
                    }`}
                    title={`${item.title} (p.${item.page})`}
                    onClick={() => {
                      setActiveTocId(item.id);
                      scrollToPage(item.page, undefined, item.regionId, item.yNorm);
                      if (isNarrowReader) setShowToc(false);
                    }}
                  >
                    <span className="pdf-toc-title">{item.title}</span>
                    <span className="pdf-toc-page">p.{item.page}</span>
                  </button>
                ))
              )}
            </div>
          </aside>
        )}

        {/* View Mode Content: Bilingual Flowing / Side-by-Side Compare / Single PDF Stack */}
        {viewMode === 'bilingual' ? (
          <BilingualReaderView
            paperId={paper.paperId}
            paperTitle={paper.title}
            paperTitleZh={paper.titleZh}
            pdfDoc={pdfDoc}
            layout={layout}
            overlayBlocksByPage={overlayBlocksByPage}
            pendingUnits={bilingualPendingUnits}
            currentPage={currentPage}
            paperTheme={resolvedPaperTheme}
            overlayFontFamily={overlayFontFamily}
            overlayFontScale={overlayFontScale}
            isTranslating={overlayRunning}
            onCurrentPageChange={(p) => {
              if (p !== currentPage) {
                setCurrentPage(p);
                setPageInput(String(p));
                onPageChangeRef.current?.(p);
              }
            }}
            onJumpToPage={(page, regionId) => {
              setViewMode('translated');
              requestAnimationFrame(() => {
                scrollToPage(page, undefined, regionId);
              });
            }}
            onRetranslateBlock={(blk) => void handleRetranslateSingleBlock(blk)}
            onRetryFailedUnit={(lid) => void handleRetrySingleFailedUnit(lid)}
            onAskAi={(quote) => sendQuoteToSideChat(quote)}
            onInsertToNotes={async ({ page, text, translation }) => {
              await insertToNotes({ page, text, isSentence: false }, translation);
            }}
            onToast={onToast}
          />
        ) : viewMode === 'compare' ? (
          <div className={`pdf-compare-split paper-theme-${resolvedPaperTheme}`}>
            {/* Left Pane: Original English PDF (Synchronized Scroll + Paired Hover) */}
            <div className="pdf-compare-column">
              <div className="pdf-compare-pane-label">原文</div>
              <div
                ref={compareLeftScrollRef}
                className={`pdf-scroll-container pdf-compare-scroll paper-theme-${resolvedPaperTheme}`}
                onScroll={() => handleComparePaneScroll('left')}
                onMouseUp={handleMouseUp}
              >
                {pdfDoc && (
                  <div ref={compareLeftStackRef} className="pdf-pages-stack">
                    {Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1).map(
                      (pageNum) => (
                        <PdfPageCard
                          key={`${paper.paperId}-cmp-l-p${pageNum}`}
                          pdfDoc={pdfDoc}
                          pageNum={pageNum}
                          scale={scale}
                          marks={marksByPage.get(pageNum) || EMPTY_MARKS}
                          regions={regionsByPage.get(pageNum) || EMPTY_REGIONS}
                          regionsById={regionsById}
                          clickMode={clickMode}
                          selectedRegionId={
                            selectedRegionPage === pageNum ? selectedRegionId : undefined
                          }
                          activeSentenceRects={activeHighlightsByPage.get(pageNum)}
                          pulsingMarkId={pulsingMarkId}
                          pulsingRegionId={pulsingRegionId}
                          pulsingTargetBbox={
                            pulsingTarget?.page === pageNum ? pulsingTarget.bbox : undefined
                          }
                          pulsingTargetNonce={
                            pulsingTarget?.page === pageNum ? pulsingTarget.nonce : undefined
                          }
                          jumpBackAnchor={
                            jumpBackState?.targetPage === pageNum ? jumpBackAnchorObj : undefined
                          }
                          visualRefTargets={visualRefTargets}
                          overlayEnabled={false}
                          overlayBlocks={overlayBlocksByPage.get(pageNum) || EMPTY_OVERLAY_BLOCKS}
                          pairedHoverBbox={
                            compareHoveredBlock?.page === pageNum
                              ? compareHoveredBlock.bbox
                              : null
                          }
                          paperTheme={resolvedPaperTheme}
                          onHoverOverlayBlockId={setCompareHoveredBlockId}
                          onSelectMark={handleClickExistingMark}
                          onJumpToVisualRef={handleJumpToVisualRef}
                          onJumpBackFromTarget={handleJumpBack}
                          onClickPagePoint={handleClickPagePoint}
                          onDoubleClickWord={handleDoubleClickWord}
                        />
                      )
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="pdf-compare-divider" aria-hidden="true" />

            {/* Right Pane: Translated PDF Overlay (Synchronized Scroll + Paired Hover) */}
            <div className="pdf-compare-column">
              <div className="pdf-compare-pane-label">译文</div>
              <div
                ref={compareRightScrollRef}
                className={`pdf-scroll-container pdf-compare-scroll paper-theme-${resolvedPaperTheme}`}
                onScroll={() => handleComparePaneScroll('right')}
                onMouseUp={handleMouseUp}
              >
                {pdfDoc && (
                  <div ref={compareRightStackRef} className="pdf-pages-stack">
                    {Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1).map(
                      (pageNum) => (
                        <PdfPageCard
                          key={`${paper.paperId}-cmp-r-p${pageNum}`}
                          pdfDoc={pdfDoc}
                          pageNum={pageNum}
                          scale={scale}
                          marks={marksByPage.get(pageNum) || EMPTY_MARKS}
                          regions={regionsByPage.get(pageNum) || EMPTY_REGIONS}
                          regionsById={regionsById}
                          clickMode={clickMode}
                          selectedRegionId={
                            selectedRegionPage === pageNum ? selectedRegionId : undefined
                          }
                          activeSentenceRects={activeHighlightsByPage.get(pageNum)}
                          pulsingMarkId={pulsingMarkId}
                          pulsingRegionId={pulsingRegionId}
                          pulsingTargetBbox={
                            pulsingTarget?.page === pageNum ? pulsingTarget.bbox : undefined
                          }
                          pulsingTargetNonce={
                            pulsingTarget?.page === pageNum ? pulsingTarget.nonce : undefined
                          }
                          jumpBackAnchor={
                            jumpBackState?.targetPage === pageNum ? jumpBackAnchorObj : undefined
                          }
                          visualRefTargets={visualRefTargets}
                          overlayEnabled={true}
                          overlayBlocks={overlayBlocksByPage.get(pageNum) || EMPTY_OVERLAY_BLOCKS}
                          overlayPendingMarkers={
                            overlayPendingByPage.get(pageNum) || EMPTY_PENDING_MARKERS
                          }
                          overlayFailedMarkers={
                            failedMarkersByPage.get(pageNum) || EMPTY_FAILED_MARKERS
                          }
                          isTranslatingOverlayPage={overlayActivePages.has(pageNum)}
                          peekingOriginal={peekingOriginal}
                          activeOverlayBlockId={activeOverlayBlockId}
                          pairedHoverBlockId={compareHoveredBlockId}
                          paperTheme={resolvedPaperTheme}
                          documentBodyLineHeight={documentBodyLineHeight}
                          overlayFontFamily={overlayFontFamily}
                          overlayFontScale={overlayFontScale}
                          onSelectMark={handleClickExistingMark}
                          onSelectOverlaySentence={handleSelectOverlaySentence}
                          onHoverOverlayOverflow={setOverflowHover}
                          onHoverOverlayBlockId={setCompareHoveredBlockId}
                          onPeekOverlaySource={setSourcePeek}
                          onRetryOverlayUnit={handleRetryOverlayUnit}
                          onJumpToVisualRef={handleJumpToVisualRef}
                          onJumpBackFromTarget={handleJumpBack}
                          onClickPagePoint={handleClickPagePoint}
                          onDoubleClickWord={handleDoubleClickWord}
                        />
                      )
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
        /* Scrollable PDF canvas stack (Original or In-Place Translated) */
        <div
          ref={scrollRef}
          className={`pdf-scroll-container paper-theme-${resolvedPaperTheme}`}
          onScroll={handleScroll}
          onWheel={() => {
            programmaticScrollUntilRef.current = 0;
          }}
          onTouchStart={() => {
            programmaticScrollUntilRef.current = 0;
          }}
          onPointerDown={() => {
            programmaticScrollUntilRef.current = 0;
          }}
          onClick={(e) => {
            if (
              dockState &&
              !dockPinned &&
              !(e.target as HTMLElement | null)?.closest('.pdf-page-wrapper')
            ) {
              dismissDock();
            }
          }}
          onMouseUp={handleMouseUp}
        >
          {loading && (
            <div className="empty-state">
              <Loader2 size={24} className="spin" />
              <div>正在加载 PDF（{loadProgress}%）...</div>
            </div>
          )}

          {error && !loading && (
            <div className="empty-state" style={{ maxWidth: 420 }}>
              <div style={{ color: 'var(--warning)', fontWeight: 600 }}>
                {paper.hasPdf ? '无法打开当前 PDF' : '当前条目还没有关联 PDF 文件'}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{error}</div>
              <div
                className={`dropzone ${attachDragover ? 'dragover' : ''}`}
                style={{ width: '100%', marginTop: 6 }}
                onClick={() => attachFileRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setAttachDragover(true);
                }}
                onDragLeave={() => setAttachDragover(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setAttachDragover(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) handleAttachLocalPdf(f);
                }}
              >
                {attachingPct !== null ? (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Loader2 size={15} className="spin" /> 正在上传并建索引 ({attachingPct}%)...
                  </div>
                ) : (
                  <>
                    <Upload size={18} style={{ marginBottom: 4 }} />
                    <div style={{ fontWeight: 500, fontSize: 12.5 }}>
                      点击选择或拖拽本地 PDF 到此处，直接补挂到本条目
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          {paper.hasPdf && !isParsed && (
            <div className={`ocr-required-banner${justImported ? ' is-highlighted' : ''}`}>
              <div className="ocr-required-banner-text">
                {isParsing ? (
                  <>
                    <Loader2 size={13} className="spin" />
                    <span>
                      {parseJob?.totalPages && parseJob?.extractedPages !== undefined
                        ? `正在进行 PaddleOCR 版面解析（${parseJob.extractedPages}/${parseJob.totalPages} 页）…`
                        : parseJob?.message || '正在提交 PaddleOCR 版面解析…'}
                    </span>
                  </>
                ) : hasParserToken ? (
                  <>
                    <ScanText size={13} />
                    <span>
                      {justImported
                        ? '论文已录入，建议立即完成版面解析以启用精准点选翻译、全文译与页边图表跳转。'
                        : '本文尚未完成版面解析，解析后即可使用点选翻译、全文译与页边图表跳转。'}
                    </span>
                  </>
                ) : (
                  <>
                    <ScanText size={13} />
                    <span>
                      尚未配置百度 PaddleOCR Key，请先设置 Key 并解析版面以启用点选翻译、全文译与图表跳转。
                    </span>
                  </>
                )}
              </div>
              <div className="ocr-required-banner-actions">
                {!isParsing && hasParserToken && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => onStartParse(false)}
                  >
                    <ScanText size={12} /> 立即解析
                  </button>
                )}
                {!isParsing && !hasParserToken && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => onOpenParserSettings?.()}
                  >
                    去设置 Key
                  </button>
                )}
                {justImported && !isParsing && onDismissImportPrompt && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    onClick={onDismissImportPrompt}
                    title="稍后提醒"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            </div>
          )}

          {pdfDoc && (
            <div ref={stackRef} className="pdf-pages-stack">
              {Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1).map((pageNum) => (
                <PdfPageCard
                  key={`${paper.paperId}-p${pageNum}`}
                  pdfDoc={pdfDoc}
                  pageNum={pageNum}
                  scale={scale}
                  marks={marksByPage.get(pageNum) || EMPTY_MARKS}
                  regions={regionsByPage.get(pageNum) || EMPTY_REGIONS}
                  regionsById={regionsById}
                  clickMode={clickMode}
                  selectedRegionId={
                    selectedRegionPage === pageNum ? selectedRegionId : undefined
                  }
                  activeSentenceRects={activeHighlightsByPage.get(pageNum)}
                  pulsingMarkId={pulsingMarkId}
                  pulsingRegionId={pulsingRegionId}
                  pulsingTargetBbox={
                    pulsingTarget?.page === pageNum ? pulsingTarget.bbox : undefined
                  }
                  pulsingTargetNonce={
                    pulsingTarget?.page === pageNum ? pulsingTarget.nonce : undefined
                  }
                  jumpBackAnchor={
                    jumpBackState?.targetPage === pageNum ? jumpBackAnchorObj : undefined
                  }
                  visualRefTargets={visualRefTargets}
                  overlayEnabled={viewMode === 'translated'}
                  overlayBlocks={overlayBlocksByPage.get(pageNum) || EMPTY_OVERLAY_BLOCKS}
                  overlayPendingMarkers={
                    overlayPendingByPage.get(pageNum) || EMPTY_PENDING_MARKERS
                  }
                  overlayFailedMarkers={
                    failedMarkersByPage.get(pageNum) || EMPTY_FAILED_MARKERS
                  }
                  isTranslatingOverlayPage={overlayActivePages.has(pageNum)}
                  peekingOriginal={peekingOriginal}
                  activeOverlayBlockId={activeOverlayBlockId}
                  paperTheme={resolvedPaperTheme}
                  documentBodyLineHeight={documentBodyLineHeight}
                  overlayFontFamily={overlayFontFamily}
                  overlayFontScale={overlayFontScale}
                  onSelectMark={handleClickExistingMark}
                  onSelectOverlaySentence={handleSelectOverlaySentence}
                  onHoverOverlayOverflow={setOverflowHover}
                  onPeekOverlaySource={setSourcePeek}
                  onRetryOverlayUnit={handleRetryOverlayUnit}
                  onJumpToVisualRef={handleJumpToVisualRef}
                  onJumpBackFromTarget={handleJumpBack}
                  onClickPagePoint={handleClickPagePoint}
                  onDoubleClickWord={handleDoubleClickWord}
                />
              ))}
            </div>
          )}
        </div>
        )}
      </div>

      {/* Agentero Right-Click Source Peek Card (Original English + Copy + Single-Block Retranslate + Ask AI) */}
      {overlayEnabled && !peekingOriginal && sourcePeek && (
        <div
          ref={sourcePeekRef}
          className="overlay-source-peek-card"
          style={(() => {
            const winH = window.innerHeight || 720;
            const winW = window.innerWidth || 1024;
            const cardW = Math.min(440, Math.max(280, winW - 32));
            const left = Math.max(12, Math.min(winW - cardW - 12, sourcePeek.clientX - 24));
            const spaceBelow = winH - sourcePeek.clientY;
            if (spaceBelow < 220 && sourcePeek.clientY > 220) {
              return {
                left,
                width: cardW,
                bottom: Math.max(12, winH - sourcePeek.clientY + 8),
              };
            }
            return {
              left,
              width: cardW,
              top: Math.min(winH - 120, sourcePeek.clientY + 8),
            };
          })()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="overlay-source-peek-header">
            <span>原文对照 · p.{sourcePeek.block.page}</span>
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              onClick={() => setSourcePeek(null)}
              title="关闭 (Esc)"
            >
              <X size={12} />
            </button>
          </div>
          <div className="overlay-source-peek-body">
            {sourcePeek.block.fullLogicalSource || sourcePeek.block.sourceText}
          </div>
          <div className="overlay-source-peek-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={async () => {
                const txt =
                  sourcePeek.block.fullLogicalSource || sourcePeek.block.sourceText;
                try {
                  await navigator.clipboard.writeText(txt);
                  setSourcePeekCopied(true);
                  setTimeout(() => setSourcePeekCopied(false), 1400);
                } catch {
                  onToast('复制失败');
                }
              }}
            >
              {sourcePeekCopied ? <Check size={11} /> : <Copy size={11} />}
              {sourcePeekCopied ? '已复制' : '复制英文'}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={sourcePeekRetranslating}
              onClick={async () => {
                setSourcePeekRetranslating(true);
                try {
                  await handleRetranslateSingleBlock(sourcePeek.block);
                } finally {
                  setSourcePeekRetranslating(false);
                }
              }}
            >
              <RotateCw size={11} className={sourcePeekRetranslating ? 'spin' : ''} />
              {sourcePeekRetranslating ? '重译中…' : '重译此段'}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                sendQuoteToSideChat({
                  page: sourcePeek.block.page,
                  text:
                    sourcePeek.block.fullLogicalSource || sourcePeek.block.sourceText,
                  regionId: sourcePeek.block.regionId,
                });
                setSourcePeek(null);
              }}
            >
              <Sparkles size={11} /> 问 AI
            </button>
          </div>
        </div>
      )}

      {/* Floating Full-Translation Card for Extreme Overflow Overlay Blocks (Rendered outside page overflow:hidden) */}
      {overlayEnabled && !peekingOriginal && overflowHover && (
        <div
          className="overlay-overflow-floating-card"
          style={(() => {
            const r = overflowHover.anchorRect;
            const winH = window.innerHeight || 720;
            const winW = window.innerWidth || 1024;
            const cardW = Math.min(440, Math.max(240, r.width + 48));
            const left = Math.max(12, Math.min(winW - cardW - 12, r.left));
            const spaceBelow = winH - r.bottom;
            if (spaceBelow < 180 && r.top > 180) {
              return {
                left,
                width: cardW,
                bottom: Math.max(12, winH - r.top + 6),
              };
            }
            return {
              left,
              width: cardW,
              top: Math.min(winH - 100, r.bottom + 6),
            };
          })()}
        >
          <div className="overlay-overflow-floating-meta">
            <span>完整译文 · p.{overflowHover.block.page}</span>
            <span>单击句子可高亮 / 问 AI，按住 Option 透视原文</span>
          </div>
          <div>{overflowHover.block.translation}</div>
        </div>
      )}

      {/* Full-Text Overlay Sentence Action Popover (4-color highlighter + Ask AI + Note, replaces bottom dock) */}
      {overlayEnabled && !peekingOriginal && overlayPopover && (
        <div
          ref={overlayPopoverRef}
          className="overlay-selection-popover"
          style={(() => {
            const r = overlayPopover.anchorRect;
            const winW = window.innerWidth || 1024;
            const popW = 286;
            const centerX = r.left + r.width / 2;
            const left = Math.max(12, Math.min(winW - popW - 12, centerX - popW / 2));
            const top = r.top > 56 ? r.top - 44 : Math.min((window.innerHeight || 720) - 52, r.bottom + 8);
            return { left, top };
          })()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="dock-color-group" title="用荧光笔高亮当前中文单句（再点同色取消）">
            {(['yellow', 'green', 'blue', 'pink'] as HighlightColor[]).map((c) => {
              const isActive = overlayPopoverMark?.color === c;
              return (
                <button
                  key={c}
                  type="button"
                  className={`color-dot ${c}${isActive ? ' active' : ''}`}
                  title={
                    isActive
                      ? `取消${COLOR_LABEL[c]}高亮`
                      : overlayPopoverMark
                        ? `切换为${COLOR_LABEL[c]}高亮`
                        : `${COLOR_LABEL[c]}荧光笔高亮`
                  }
                  onClick={async () => {
                    const mapped = mapOverlaySentenceToEnglishSource(
                      overlayPopover.page,
                      overlayPopover.text,
                      overlayPopover.rects,
                      overlayPopover.block
                    );
                    await handleToggleHighlightColor(
                      {
                        page: overlayPopover.page,
                        rects: mapped.pdfRects,
                        overlayRects: mapped.overlayRects,
                        text: mapped.englishText,
                        translation:
                          mapped.englishText.trim() !== overlayPopover.text.trim()
                            ? overlayPopover.text
                            : undefined,
                      },
                      c
                    );
                    setOverlayPopover(null);
                    setActiveHighlights([]);
                    setActiveOverlayBlockId(undefined);
                    window.getSelection()?.removeAllRanges();
                  }}
                />
              );
            })}
          </div>
          <span className="overlay-popover-divider" />
          <button
            type="button"
            className="dock-action-btn"
            title="将选中单句挂载到右侧 AI 对话并聚焦输入"
            onClick={() => {
              const region = overlayPopover.block?.regionId
                ? regionsById.get(overlayPopover.block.regionId)
                : undefined;
              sendQuoteToSideChat({
                page: overlayPopover.page,
                text: overlayPopover.text,
                regionId: region?.id,
                regionLabel: region?.label,
              });
              setOverlayPopover(null);
              window.getSelection()?.removeAllRanges();
            }}
          >
            <Sparkles size={12} /> 问 AI
          </button>
          <button
            type="button"
            className="dock-action-btn"
            title="附带英文原句、中文译文与页码引用插入 NOTES.md"
            onClick={async () => {
              const region = overlayPopover.block?.regionId
                ? regionsById.get(overlayPopover.block.regionId)
                : undefined;
              const mapped = mapOverlaySentenceToEnglishSource(
                overlayPopover.page,
                overlayPopover.text,
                overlayPopover.rects,
                overlayPopover.block
              );
              await insertToNotes(
                {
                  page: overlayPopover.page,
                  text: mapped.englishText,
                  region,
                  isSentence: true,
                },
                mapped.englishText.trim() !== overlayPopover.text.trim()
                  ? overlayPopover.text
                  : undefined
              );
              setOverlayPopover(null);
              setActiveHighlights([]);
              window.getSelection()?.removeAllRanges();
            }}
          >
            <FilePlus2 size={12} /> 记笔记
          </button>
        </div>
      )}

      {/* Floating Jump-Back Pill after clicking Figure/Table reference */}
      {jumpBackState !== null && (
        <button
          className="jump-back-pill"
          style={
            dockState && !overlayEnabled
              ? { bottom: (dockHeight ?? 148) + 14 }
              : undefined
          }
          onClick={handleJumpBack}
          title={`返回原阅读位置（p.${jumpBackState.fromPage}）`}
        >
          <Undo2 size={13} />
          返回 p.{jumpBackState.fromPage}
        </button>
      )}

      {/* Streamlined Fixed Bottom Translation Dock (English reading mode only; auto-hidden in full-text overlay mode) */}
      {dockState && !overlayEnabled && (
        <SentenceTranslationDock
          dockRef={dockRef}
          dockState={dockState}
          dockHeight={dockHeight}
          onResetDockHeight={() => setDockHeight(null)}
          resizingDock={resizingDock}
          onStartResizeDock={handleStartResizeDock}
          appendMode={appendMode}
          onToggleAppendMode={() => setAppendMode((v) => !v)}
          onUndoAppend={handleUndoAppend}
          onSelectFullParagraph={(region) => selectParagraphIntoDock(region)}
          activeMark={activeMark}
          onToggleHighlightColor={(c) =>
            void handleToggleHighlightColor(
              { ...dockState, translation: dockState.result?.translation },
              c
            )
          }
          onForceRetranslate={handleForceRetranslate}
          onInsertToNotes={() => void insertToNotes(dockState, dockState.result?.translation)}
          onSendQuoteToChat={sendQuoteToSideChat}
          dockPinned={dockPinned}
          onToggleDockPinned={() => setDockPinned((v) => !v)}
          onDismiss={dismissDock}
          translationFontSize={translationFontSize}
        />
      )}
    </div>
  );
};
