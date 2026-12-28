import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import * as pdfjsWorker from 'pdfjs-dist/build/pdf.worker.mjs';
import {
  ArrowUpRight,
  BookmarkPlus,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  FilePlus2,
  Languages,
  ListTree,
  Loader2,
  Maximize2,
  Paperclip,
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
import type {
  BilibiliTranslateModel,
  HighlightColor,
  MarkRect,
  PaperLayout,
  PaperMark,
  PaperRecord,
  PaperRegion,
  ParseJobStatus,
  SearchHit,
  TranslateResult,
} from '../../shared/types';
import type { HostCapabilitiesSummary, PaperReadHostBridge } from '../lib/mcp';
import { uploadPdfChunked } from '../lib/upload';
import {
  buildPageNavigationGroup,
  buildPageSentenceIndex,
  buildStitchedParagraphText,
  collectLogicalParagraphChain,
  computeRegionsLayoutKey,
  extractClickedParagraphBlock,
  extractClickedSentenceGroup,
  extractClickedWord,
  hitTestPageParagraph,
  hitTestPageSentence,
  joinContinuedText,
  resolveIndexedSentence,
  type PageSentenceIndex,
  type SentenceNavigationGroup,
} from '../lib/sentence';
import {
  createPdfRenderScheduler,
  type PdfRenderScheduler,
} from '../lib/renderScheduler';
import { extractPaperToc, type TocItem } from '../lib/toc';
import { clearPdfCropCache } from '../lib/pdfCrop';

// Register bundled worker on globalThis so pdf.js runs in-thread without `new Worker()`
// (strictly required under Antigravity MCP App CSP `default-src 'none'`).
(globalThis as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = pdfjsWorker;

const MIN_SCALE = 0.5;
const MAX_SCALE = 3.0;
const L1_CACHE_MAX_ENTRIES = 200;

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
    if (norm.length >= 4 && mNorm === norm) return m;
    if (rects.length > 0 && m.rects.length > 0 && rectsIoU(rects, m.rects) >= 0.72) {
      return m;
    }
  }
  return null;
}

const COLOR_LABEL: Record<HighlightColor, string> = {
  yellow: '黄色',
  green: '绿色',
  blue: '蓝色',
  pink: '粉色',
};

type ClickSelectMode = 'word' | 'sentence' | 'paragraph' | 'off';

const KIND_LABEL: Record<PaperRegion['kind'], string> = {
  paragraph: '段落',
  heading: '标题',
  figure: '图',
  table: '表',
  formula: '公式',
  caption: '题注',
  other: '区块',
};

interface PdfReaderProps {
  paper: PaperRecord;
  marks: PaperMark[];
  layout: PaperLayout | null;
  parseJob: ParseJobStatus | null;
  bilibiliModel: BilibiliTranslateModel;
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
  onPdfDocChange?: (doc: pdfjsLib.PDFDocumentProxy | null) => void;
  onBilibiliModelChange?: (model: BilibiliTranslateModel) => void;
  onTranslationFontSizeChange?: (size: number) => void;
  onPageChange?: (page: number) => void;
  onMarksChanged: () => void;
  onPaperAttached?: (paper: PaperRecord, msg: string) => void;
  onStartParse: (force?: boolean) => void;
  onInsertToNotes: (markdownSnippet: string) => Promise<void>;
  onSelectMark?: (mark: PaperMark) => void;
  onToast: (msg: string) => void;
}

interface DockSegment {
  text: string;
  page: number;
  rects: MarkRect[];
}

interface DockedReadingState {
  text: string;
  page: number;
  rects: MarkRect[];
  region?: PaperRegion;
  isSentence: boolean;
  isWord?: boolean;
  context?: string;
  segments?: DockSegment[];
  stitchedLabel?: string;
  sentenceGroup?: SentenceNavigationGroup;
  sentenceIndex?: number;
  translating: boolean;
  result?: TranslateResult;
  error?: string;
}

interface PdfPageCardProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNum: number;
  scale: number;
  marks: PaperMark[];
  regions: PaperRegion[];
  regionsById: Map<string, PaperRegion>;
  scheduler: PdfRenderScheduler;
  pageIndicesRef: React.MutableRefObject<Map<number, PageSentenceIndex>>;
  clickMode: ClickSelectMode;
  selectedRegionId?: string;
  activeSentenceRects?: MarkRect[];
  pulsingMarkId?: string;
  pulsingRegionId?: string;
  onSelectMark?: (mark: PaperMark) => void;
  onClickPagePoint: (params: {
    pageEl: HTMLElement;
    pageNum: number;
    clientX: number;
    clientY: number;
    region: PaperRegion | null;
    shiftKey: boolean;
  }) => void;
  onDoubleClickWord: (params: {
    pageEl: HTMLElement;
    pageNum: number;
    clientX: number;
    clientY: number;
    region: PaperRegion | null;
  }) => void;
}

function hitTestRegion(
  regions: PaperRegion[],
  nx: number,
  ny: number
): PaperRegion | null {
  let bestStrict: PaperRegion | null = null;
  let bestStrictArea = Infinity;
  let bestPadded: PaperRegion | null = null;
  let bestPaddedArea = Infinity;

  for (const r of regions) {
    if (r.kind === 'other') continue;
    const { x, y, w, h } = r.bbox;
    if (w <= 0 || h <= 0) continue;
    const area = w * h;

    if (nx >= x && nx <= x + w && ny >= y && ny <= y + h) {
      if (area < bestStrictArea) {
        bestStrictArea = area;
        bestStrict = r;
      }
      continue;
    }

    const isVisual = r.kind === 'figure' || r.kind === 'table' || r.kind === 'formula';
    const pad = isVisual ? 0.002 : 0.004;
    if (nx >= x - pad && nx <= x + w + pad && ny >= y - pad && ny <= y + h + pad) {
      if (area < bestPaddedArea) {
        bestPaddedArea = area;
        bestPadded = r;
      }
    }
  }
  return bestStrict || bestPadded;
}

const PdfPageCard: React.FC<PdfPageCardProps> = React.memo(
  ({
    pdfDoc,
    pageNum,
    scale,
    marks,
    regions,
    regionsById,
    scheduler,
    pageIndicesRef,
    clickMode,
    selectedRegionId,
    activeSentenceRects,
    pulsingMarkId,
    pulsingRegionId,
    onSelectMark,
    onClickPagePoint,
    onDoubleClickWord,
  }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const textLayerRef = useRef<HTMLDivElement>(null);
    const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
    const hoverRafRef = useRef<number | null>(null);
    const hoverCoordsRef = useRef<{ x: number; y: number } | null>(null);
    const hoveredTargetKeyRef = useRef<string | null>(null);
    const textLayerReadyRef = useRef(false);
    const idleIndexHandleRef = useRef<number | null>(null);
    const regionsRef = useRef(regions);
    regionsRef.current = regions;

    const [inRange, setInRange] = useState(pageNum <= 3);
    const [hoveredRegionId, setHoveredRegionId] = useState<string | null>(null);
    const [hoverPreviewRects, setHoverPreviewRects] = useState<MarkRect[]>([]);
    const hoverPreviewRectsRef = useRef<MarkRect[]>([]);
    hoverPreviewRectsRef.current = hoverPreviewRects;
    const [dims, setDims] = useState<{ w: number; h: number }>({
      w: Math.round(595 * scale),
      h: Math.round(842 * scale),
    });

    const showRegionOverlays = clickMode !== 'off';

    const cancelIdleIndexBuild = useCallback(() => {
      if (idleIndexHandleRef.current === null) return;
      const win = window as Window & {
        cancelIdleCallback?: (id: number) => void;
      };
      if (typeof win.cancelIdleCallback === 'function') {
        win.cancelIdleCallback(idleIndexHandleRef.current);
      } else {
        window.clearTimeout(idleIndexHandleRef.current);
      }
      idleIndexHandleRef.current = null;
    }, []);

    const ensurePageIndex = useCallback((): PageSentenceIndex | null => {
      const pageEl = containerRef.current;
      if (!pageEl || !textLayerReadyRef.current) return null;
      const curRegions = regionsRef.current;
      const expectedKey = computeRegionsLayoutKey(curRegions);
      const cached = pageIndicesRef.current.get(pageNum);
      if (cached && cached.layoutKey === expectedKey) {
        return cached;
      }
      const built = buildPageSentenceIndex({
        pageEl,
        pageNum,
        pageRegions: curRegions,
      });
      if (built) {
        pageIndicesRef.current.set(pageNum, built);
      }
      return built;
    }, [pageIndicesRef, pageNum]);

    const scheduleIdleIndexBuild = useCallback(() => {
      cancelIdleIndexBuild();
      const run = () => {
        idleIndexHandleRef.current = null;
        ensurePageIndex();
      };
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      };
      if (typeof win.requestIdleCallback === 'function') {
        idleIndexHandleRef.current = win.requestIdleCallback(run, { timeout: 280 });
      } else {
        idleIndexHandleRef.current = window.setTimeout(run, 16);
      }
    }, [cancelIdleIndexBuild, ensurePageIndex]);

    useEffect(() => {
      hoveredTargetKeyRef.current = null;
      if (clickMode === 'off') {
        setHoveredRegionId(null);
        setHoverPreviewRects([]);
      } else {
        setHoverPreviewRects([]);
      }
    }, [clickMode]);

    // Rebuild page spatial index cleanly when PaddleOCR layout regions arrive or update
    useEffect(() => {
      if (!textLayerReadyRef.current) return;
      pageIndicesRef.current.delete(pageNum);
      hoveredTargetKeyRef.current = null;
      scheduleIdleIndexBuild();
    }, [regions, pageNum, pageIndicesRef, scheduleIdleIndexBuild]);

    useEffect(() => {
      return () => {
        if (hoverRafRef.current !== null) {
          cancelAnimationFrame(hoverRafRef.current);
        }
        cancelIdleIndexBuild();
        pageIndicesRef.current.delete(pageNum);
      };
    }, [cancelIdleIndexBuild, pageIndicesRef, pageNum]);

    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const io = new IntersectionObserver(
        (entries) => {
          const visible = entries.some((e) => e.isIntersecting);
          setInRange(visible);
        },
        { rootMargin: '950px 0px' }
      );
      io.observe(el);
      return () => io.disconnect();
    }, []);

    useEffect(() => {
      let cancelled = false;
      let renderTask: pdfjsLib.RenderTask | null = null;
      let textLayerInstance: { cancel?: () => void } | null = null;

      textLayerReadyRef.current = false;
      cancelIdleIndexBuild();
      pageIndicesRef.current.delete(pageNum);
      hoveredTargetKeyRef.current = null;

      if (!inRange) {
        // Still keep accurate page placeholder dimensions for smooth scrollbar geometry
        pdfDoc
          .getPage(pageNum)
          .then((page) => {
            if (cancelled) return;
            const vp = page.getViewport({ scale });
            setDims({ w: Math.round(vp.width), h: Math.round(vp.height) });
          })
          .catch(() => {});

        const canvas = canvasRef.current;
        const textLayerDiv = textLayerRef.current;
        if (canvas && canvas.width !== 0) {
          canvas.width = 0;
          canvas.height = 0;
        }
        if (textLayerDiv && textLayerDiv.childNodes.length > 0) {
          textLayerDiv.innerHTML = '';
        }
        return () => {
          cancelled = true;
        };
      }

      const cancelScheduled = scheduler.schedule(pageNum, async () => {
        if (cancelled) return;
        const page = await pdfDoc.getPage(pageNum);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        setDims({ w: Math.round(viewport.width), h: Math.round(viewport.height) });

        const canvas = canvasRef.current;
        const textLayerDiv = textLayerRef.current;
        if (!canvas || !textLayerDiv) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        renderTask = page.render({ canvas, canvasContext: ctx, viewport });
        try {
          await renderTask.promise;
        } catch {
          return;
        }
        if (cancelled) return;

        textLayerDiv.innerHTML = '';
        textLayerDiv.style.setProperty('--total-scale-factor', String(viewport.scale));
        textLayerDiv.style.setProperty('--scale-factor', String(viewport.scale));
        const textContent = await page.getTextContent();
        if (cancelled) return;

        const TextLayerCtor = (
          pdfjsLib as unknown as {
            TextLayer?: new (opts: {
              textContentSource: unknown;
              container: HTMLElement;
              viewport: unknown;
            }) => { render: () => Promise<void>; cancel?: () => void };
          }
        ).TextLayer;

        if (TextLayerCtor) {
          const tl = new TextLayerCtor({
            textContentSource: textContent,
            container: textLayerDiv,
            viewport,
          });
          textLayerInstance = tl;
          try {
            await tl.render();
          } catch {
            return;
          }
        }

        if (!cancelled) {
          textLayerReadyRef.current = true;
          scheduleIdleIndexBuild();
        }
      });

      return () => {
        cancelled = true;
        cancelScheduled();
        cancelIdleIndexBuild();
        try {
          renderTask?.cancel();
        } catch {
          // ignore
        }
        try {
          textLayerInstance?.cancel?.();
        } catch {
          // ignore
        }
      };
    }, [
      pdfDoc,
      pageNum,
      scale,
      inRange,
      scheduler,
      pageIndicesRef,
      cancelIdleIndexBuild,
      scheduleIdleIndexBuild,
    ]);

    const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
      if (clickMode === 'off') {
        if (hoveredRegionId) setHoveredRegionId(null);
        if (hoverPreviewRectsRef.current.length > 0) {
          hoveredTargetKeyRef.current = null;
          setHoverPreviewRects([]);
        }
        return;
      }
      // Pause hover preview while user is dragging to select text
      if (e.buttons !== 0) return;

      hoverCoordsRef.current = { x: e.clientX, y: e.clientY };
      if (hoverRafRef.current !== null) return;

      hoverRafRef.current = requestAnimationFrame(() => {
        hoverRafRef.current = null;
        const coords = hoverCoordsRef.current;
        const pageEl = containerRef.current;
        if (!coords || !pageEl) return;

        const rect = pageEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const nx = (coords.x - rect.left) / rect.width;
        const ny = (coords.y - rect.top) / rect.height;

        const hit = regions.length > 0 ? hitTestRegion(regions, nx, ny) : null;
        const isVisualHit =
          hit &&
          (hit.kind === 'figure' || hit.kind === 'table' || hit.kind === 'formula');

        if (isVisualHit) {
          if (hoveredRegionId !== hit.id) setHoveredRegionId(hit.id);
          if (hoverPreviewRectsRef.current.length > 0) {
            hoveredTargetKeyRef.current = null;
            setHoverPreviewRects([]);
          }
          return;
        }

        if (clickMode === 'paragraph') {
          if (hit) {
            if (hoveredRegionId !== hit.id) setHoveredRegionId(hit.id);
            if (hoverPreviewRectsRef.current.length > 0) {
              hoveredTargetKeyRef.current = null;
              setHoverPreviewRects([]);
            }
            return;
          }
          if (hoveredRegionId !== null) setHoveredRegionId(null);
          const idx = ensurePageIndex();
          const paraHit = idx ? hitTestPageParagraph(idx, nx, ny) : null;
          const nextKey = paraHit ? `para:${paraHit.id}` : null;
          if (nextKey === hoveredTargetKeyRef.current) return;
          hoveredTargetKeyRef.current = nextKey;
          setHoverPreviewRects(paraHit ? [paraHit.bbox] : []);
          return;
        }

        if (clickMode === 'word') {
          if (hoveredRegionId !== null) setHoveredRegionId(null);
          const curRects = hoverPreviewRectsRef.current;
          if (
            curRects.length > 0 &&
            curRects.some(
              (r) =>
                nx >= r.x - 0.002 &&
                nx <= r.x + r.w + 0.002 &&
                ny >= r.y - 0.002 &&
                ny <= r.y + r.h + 0.002
            )
          ) {
            return;
          }
          const wordHit = extractClickedWord({
            pageEl,
            pageNum,
            clientX: coords.x,
            clientY: coords.y,
            includeContext: false,
          });
          const nextKey = wordHit ? `word:${wordHit.word}:${wordHit.rects[0]?.x.toFixed(3)}` : null;
          if (nextKey === hoveredTargetKeyRef.current) return;
          hoveredTargetKeyRef.current = nextKey;
          setHoverPreviewRects(wordHit ? wordHit.rects : []);
          return;
        }

        // clickMode === 'sentence': pure-memory O(1) lookup against PageSentenceIndex (<0.05ms!)
        if (hoveredRegionId !== null) setHoveredRegionId(null);
        const idx = ensurePageIndex();
        const sentHit = idx ? hitTestPageSentence(idx, nx, ny) : null;
        if (!sentHit || !idx) {
          if (hoveredTargetKeyRef.current !== null) {
            hoveredTargetKeyRef.current = null;
            setHoverPreviewRects([]);
          }
          return;
        }

        const canonicalKey =
          sentHit.stitchedRole === 'tail' && sentHit.stitchedPartnerId
            ? `sent:${sentHit.stitchedPartnerId}`
            : `sent:${sentHit.id}`;
        if (canonicalKey === hoveredTargetKeyRef.current) {
          return;
        }
        hoveredTargetKeyRef.current = canonicalKey;
        const resolved = resolveIndexedSentence({
          sentence: sentHit,
          pageIndex: idx,
          allPageIndices: pageIndicesRef.current,
          regionsById,
        });
        setHoverPreviewRects(resolved.rects);
      });
    };

    const handleMouseLeave = () => {
      hoverCoordsRef.current = null;
      hoveredTargetKeyRef.current = null;
      if (hoverRafRef.current !== null) {
        cancelAnimationFrame(hoverRafRef.current);
        hoverRafRef.current = null;
      }
      setHoveredRegionId(null);
      if (hoverPreviewRectsRef.current.length > 0) setHoverPreviewRects([]);
    };

    const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
      pointerDownRef.current = { x: e.clientX, y: e.clientY };
    };

    const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      if (clickMode === 'off') return;
      const down = pointerDownRef.current;
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;

      const pageEl = containerRef.current;
      if (!pageEl) return;
      const rect = pageEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      const hit = regions.length > 0 ? hitTestRegion(regions, nx, ny) : null;

      onClickPagePoint({
        pageEl,
        pageNum,
        clientX: e.clientX,
        clientY: e.clientY,
        region: hit,
        shiftKey: e.shiftKey,
      });
    };

    const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      if (clickMode !== 'sentence') return;
      const pageEl = containerRef.current;
      if (!pageEl) return;
      const rect = pageEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      const hit = regions.length > 0 ? hitTestRegion(regions, nx, ny) : null;
      onDoubleClickWord({
        pageEl,
        pageNum,
        clientX: e.clientX,
        clientY: e.clientY,
        region: hit,
      });
    };

    const hasHoverTarget =
      clickMode !== 'off' && (hoverPreviewRects.length > 0 || hoveredRegionId !== null);

    return (
      <div
        ref={containerRef}
        className={`pdf-page-wrapper${hasHoverTarget ? ' hover-clickable' : ''}`}
        data-page-num={pageNum}
        style={{ width: dims.w, height: dims.h }}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
      >
        <div className="pdf-page-number-badge">p.{pageNum}</div>
        <canvas ref={canvasRef} />

        {/* Highlight Marks Layer */}
        <div className="marks-layer">
          {marks.map((mk) =>
            mk.rects.map((r, idx) => (
              <div
                key={`${mk.id}-${idx}`}
                className={`mark-rect color-${mk.color}${
                  pulsingMarkId === mk.id ? ' pulsing' : ''
                }`}
                style={{
                  left: `${r.x * 100}%`,
                  top: `${r.y * 100}%`,
                  width: `${r.w * 100}%`,
                  height: `${r.h * 100}%`,
                }}
                title={mk.translation || mk.note || mk.text}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectMark?.(mk);
                }}
              />
            ))
          )}
        </div>

        {/* Soft gray hover preview layer (sentence or unparsed paragraph under cursor) */}
        {hoverPreviewRects.length > 0 && (
          <div className="hover-preview-layer">
            {hoverPreviewRects.map((r, idx) => (
              <div
                key={`hover-${idx}`}
                className={`hover-preview-rect${
                  clickMode === 'paragraph' ? ' is-paragraph' : ''
                }`}
                style={{
                  left: `${r.x * 100}%`,
                  top: `${r.y * 100}%`,
                  width: `${r.w * 100}%`,
                  height: `${r.h * 100}%`,
                }}
              />
            ))}
          </div>
        )}

        {/* Calm, letter-exact active sentence highlight */}
        {activeSentenceRects && activeSentenceRects.length > 0 && (
          <div className="active-sentence-layer">
            {activeSentenceRects.map((r, idx) => (
              <div
                key={`sent-${idx}`}
                className="active-sentence-rect"
                style={{
                  left: `${r.x * 100}%`,
                  top: `${r.y * 100}%`,
                  width: `${r.w * 100}%`,
                  height: `${r.h * 100}%`,
                }}
              />
            ))}
          </div>
        )}

        {/* Parsed Layout Regions Layer */}
        {(showRegionOverlays || pulsingRegionId) && regions.length > 0 && (
          <div className="regions-layer">
            {regions.map((rg) => {
              if (rg.kind === 'other' && rg.id !== pulsingRegionId) return null;
              const isVisual =
                rg.kind === 'figure' || rg.kind === 'table' || rg.kind === 'formula';
              const isHovered =
                showRegionOverlays &&
                hoveredRegionId === rg.id &&
                (clickMode === 'paragraph' || isVisual);
              const isSelected = selectedRegionId === rg.id;
              const isPulsing = pulsingRegionId === rg.id;
              if (!isVisual && !isHovered && !isSelected && !isPulsing) return null;
              if (!showRegionOverlays && !isPulsing && !isSelected) return null;
              return (
                <div
                  key={rg.id}
                  className={`region-box kind-${rg.kind}${isHovered ? ' hovered' : ''}${
                    isSelected ? ' selected' : ''
                  }${isPulsing ? ' pulsing' : ''}`}
                  style={{
                    left: `${rg.bbox.x * 100}%`,
                    top: `${rg.bbox.y * 100}%`,
                    width: `${rg.bbox.w * 100}%`,
                    height: `${rg.bbox.h * 100}%`,
                  }}
                >
                  {(isPulsing || (isVisual && (isHovered || isSelected))) && (
                    <span className="region-badge">
                      {rg.label || KIND_LABEL[rg.kind]}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Selectable PDF.js TextLayer */}
        <div ref={textLayerRef} className="textLayer" />
      </div>
    );
  }
);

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
  bilibiliModel,
  translationFontSize = 14,
  hidden = false,
  bridge,
  caps,
  jumpRequest,
  onPdfDocChange,
  onBilibiliModelChange,
  onTranslationFontSizeChange,
  onPageChange,
  onMarksChanged,
  onPaperAttached,
  onStartParse,
  onInsertToNotes,
  onSelectMark,
  onToast,
}) => {
  const paneRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const attachFileRef = useRef<HTMLInputElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);

  const [readerWidth, setReaderWidth] = useState(640);
  const [showToc, setShowToc] = useState(false);
  const [tocItems, setTocItems] = useState<TocItem[]>([]);
  const [tocLoading, setTocLoading] = useState(false);
  const [activeTocId, setActiveTocId] = useState<string | null>(null);

  const [dockHeight, setDockHeight] = useState<number | null>(null);
  const [resizingDock, setResizingDock] = useState(false);

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadProgress, setLoadProgress] = useState(0);
  const [attachingPct, setAttachingPct] = useState<number | null>(null);
  const [attachDragover, setAttachDragover] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [scale, setScale] = useState(1.15);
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
  const [returnPage, setReturnPage] = useState<number | null>(null);

  // Calm fixed bottom reading & translation dock (bounded L1 LRU cache + L2 SQLite cache on server)
  const [dockState, setDockState] = useState<DockedReadingState | null>(null);
  const translateSeqRef = useRef(0);
  const translateCacheRef = useRef(
    new LruCache<string, TranslateResult>(L1_CACHE_MAX_ENTRIES)
  );
  const renderSchedulerRef = useRef<PdfRenderScheduler>(createPdfRenderScheduler());
  const pageIndicesRef = useRef<Map<number, PageSentenceIndex>>(new Map());

  useEffect(() => {
    renderSchedulerRef.current.setActivePage(currentPage);
  }, [currentPage]);

  const [showFind, setShowFind] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findHits, setFindHits] = useState<SearchHit[]>([]);
  const [findLoading, setFindLoading] = useState(false);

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
      if (typeof w === 'number' && w > 0) setReaderWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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

  const refTargetsByKey = useMemo(() => {
    const map = new Map<string, { label: string; targetPage: number; targetRegionId: string }>();
    for (const r of layout?.regions || []) {
      if (r.refKey && !map.has(r.refKey)) {
        map.set(r.refKey, {
          label: r.label || r.refKey,
          targetPage: r.page,
          targetRegionId: r.id,
        });
      }
    }
    return map;
  }, [layout]);

  const dockRefs = useMemo(() => {
    if (!dockState || refTargetsByKey.size === 0) return [];
    const found: Array<{
      refKey: string;
      label: string;
      targetPage: number;
      targetRegionId: string;
    }> = [];
    const seen = new Set<string>();
    const addKey = (key: string) => {
      if (seen.has(key)) return;
      const target = refTargetsByKey.get(key);
      if (target) {
        seen.add(key);
        found.push({ refKey: key, ...target });
      }
    };

    // Match explicit figure/table mentions inside the currently clicked sentence or paragraph
    const text = dockState.text || '';
    const patterns: Array<[RegExp, (m: RegExpExecArray) => string]> = [
      [/\b(?:Extended\s+Data\s+Fig(?:ure)?\.?)\s*(\d+)/gi, (m) => `ext-fig:${m[1]}`],
      [/\b(?:Supplement(?:al|ary)\s+Fig(?:ure)?\.?)\s*(\d+)/gi, (m) => `supp-fig:${m[1]}`],
      [/\b(?:Supplement(?:al|ary)\s+Tab(?:le)?\.?)\s*(\d+)/gi, (m) => `supp-table:${m[1]}`],
      [/\b(?:Fig(?:ures?|s)?\.?)\s*(\d+)/gi, (m) => `fig:${m[1]}`],
      [/\b(?:Tables?|Tabs?\.?)\s*(\d+)/gi, (m) => `table:${m[1]}`],
    ];
    for (const [re, keyFn] of patterns) {
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        addKey(keyFn(m));
      }
    }

    // Fallback to region.refs when reading a full paragraph
    if (!dockState.isSentence && found.length === 0 && dockState.region?.refs) {
      for (const r of dockState.region.refs) {
        if (r.targetPage && r.targetRegionId && !seen.has(r.refKey)) {
          seen.add(r.refKey);
          found.push({
            refKey: r.refKey,
            label: r.label,
            targetPage: r.targetPage,
            targetRegionId: r.targetRegionId,
          });
        }
      }
    }
    return found.slice(0, 4);
  }, [dockState, refTargetsByKey]);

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
          ...(nextDock.context ? { context: nextDock.context.slice(0, 500) } : {}),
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

  // Smooth two-phase GPU trackpad pinch-to-zoom
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    const applyLiveZoom = (nextScale: number, clientX: number, clientY: number) => {
      const clamped = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));
      const baseScale = committedScaleRef.current;
      const stack = stackRef.current;
      if (!stack) return;

      if (!zoomAnchorRef.current) {
        const cRect = container.getBoundingClientRect();
        const sRect = stack.getBoundingClientRect();
        zoomAnchorRef.current = {
          clientX: clientX - cRect.left,
          clientY: clientY - cRect.top,
          contentX: clientX - sRect.left,
          contentY: clientY - sRect.top,
        };
      }

      pendingScaleRef.current = clamped;
      const ratio = clamped / baseScale;
      stack.style.transform = `scale(${ratio})`;
      setDisplayScalePct(Math.round(clamped * 100));

      const anchor = zoomAnchorRef.current;
      if (anchor) {
        container.scrollLeft = Math.max(0, anchor.contentX * ratio - anchor.clientX + 12);
        container.scrollTop = Math.max(0, anchor.contentY * ratio - anchor.clientY + 16);
      }

      if (zoomCommitTimerRef.current) {
        window.clearTimeout(zoomCommitTimerRef.current);
      }
      zoomCommitTimerRef.current = window.setTimeout(() => {
        const finalScale = Number(pendingScaleRef.current.toFixed(3));
        const finalRatio = finalScale / committedScaleRef.current;
        const savedAnchor = zoomAnchorRef.current;
        if (stackRef.current) {
          stackRef.current.style.transform = '';
        }
        zoomAnchorRef.current = null;
        if (Math.abs(finalScale - committedScaleRef.current) > 0.004) {
          setScale(finalScale);
          if (savedAnchor) {
            requestAnimationFrame(() => {
              if (!scrollRef.current) return;
              scrollRef.current.scrollLeft = Math.max(
                0,
                savedAnchor.contentX * finalRatio - savedAnchor.clientX + 12
              );
              scrollRef.current.scrollTop = Math.max(
                0,
                savedAnchor.contentY * finalRatio - savedAnchor.clientY + 16
              );
            });
          }
        }
      }, 150);
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0085);
      applyLiveZoom(pendingScaleRef.current * factor, e.clientX, e.clientY);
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

    return () => {
      container.removeEventListener('wheel', onWheel);
      container.removeEventListener('gesturestart', onGestureStart);
      container.removeEventListener('gesturechange', onGestureChange);
      container.removeEventListener('gestureend', onGestureEnd);
      if (zoomCommitTimerRef.current) {
        window.clearTimeout(zoomCommitTimerRef.current);
      }
    };
  }, []);

  // Gently scroll active sentence into comfortable reading viewport (above the bottom dock)
  const ensureSentenceVisible = useCallback(
    (pageNum: number, rects: MarkRect[]) => {
      const container = scrollRef.current;
      if (!container || rects.length === 0) return;
      const pageEl = container.querySelector<HTMLElement>(
        `[data-page-num="${pageNum}"]`
      );
      if (!pageEl) return;

      const cRect = container.getBoundingClientRect();
      const pRect = pageEl.getBoundingClientRect();
      const topRect = rects[0];
      const botRect = rects[rects.length - 1];
      const sentTop = pRect.top + topRect.y * pRect.height;
      const sentBottom = pRect.top + (botRect.y + botRect.h) * pRect.height;

      const visibleTop = cRect.top + 28;
      const visibleBottom = cRect.bottom - 28;
      if (sentTop < visibleTop) {
        container.scrollBy({
          top: sentTop - visibleTop - 36,
          behavior: 'smooth',
        });
      } else if (sentBottom > visibleBottom) {
        container.scrollBy({
          top: sentBottom - visibleBottom + 44,
          behavior: 'smooth',
        });
      }
    },
    []
  );

  // Step cleanly across paragraphs, columns, and seamlessly into neighboring pages!
  const stepSentence = useCallback(
    (delta: -1 | 1) => {
      if (
        !dockState?.sentenceGroup ||
        dockState.sentenceIndex === undefined
      ) {
        return;
      }

      const curGroup = dockState.sentenceGroup;
      const nextIdx = dockState.sentenceIndex + delta;
      const items = curGroup.items;

      if (nextIdx >= 0 && nextIdx < items.length) {
        const nextItem = items[nextIdx];
        setActiveHighlights(nextItem.highlights);
        ensureSentenceVisible(nextItem.page, nextItem.rects);
        triggerDockTranslation({
          text: nextItem.text,
          page: nextItem.page,
          rects: nextItem.rects,
          region: nextItem.region,
          isSentence: true,
          segments: [
            {
              text: nextItem.text,
              page: nextItem.page,
              rects: nextItem.rects,
            },
          ],
          stitchedLabel: nextItem.stitchedLabel,
          sentenceGroup: curGroup,
          sentenceIndex: nextIdx,
        });
        return;
      }

      // Cross-page seamless step when reaching start/end of current page
      const targetPage = curGroup.page + delta;
      if (!pdfDoc || targetPage < 1 || targetPage > pdfDoc.numPages) return;

      let neighborIndex = pageIndicesRef.current.get(targetPage) || null;
      if (!neighborIndex && scrollRef.current) {
        const pageEl = scrollRef.current.querySelector<HTMLElement>(
          `[data-page-num="${targetPage}"]`
        );
        if (pageEl) {
          neighborIndex = buildPageSentenceIndex({
            pageEl,
            pageNum: targetPage,
            pageRegions: regionsByPage.get(targetPage) || [],
          });
          if (neighborIndex) {
            pageIndicesRef.current.set(targetPage, neighborIndex);
          }
        }
      }
      if (!neighborIndex || neighborIndex.sentences.length === 0) {
        // Neighbor page is outside current render window; scroll it into view so it renders
        const targetEl = scrollRef.current?.querySelector<HTMLElement>(
          `[data-page-num="${targetPage}"]`
        );
        if (targetEl && scrollRef.current) {
          const cRect = scrollRef.current.getBoundingClientRect();
          const tRect = targetEl.getBoundingClientRect();
          scrollRef.current.scrollTo({
            top: Math.max(0, scrollRef.current.scrollTop + (tRect.top - cRect.top) - 12),
            behavior: 'smooth',
          });
        }
        return;
      }

      const curItem = items[dockState.sentenceIndex];
      const seedSentence =
        delta > 0
          ? neighborIndex.sentences[0]
          : neighborIndex.sentences[neighborIndex.sentences.length - 1];
      const nextNav = buildPageNavigationGroup({
        pageIndex: neighborIndex,
        activeSentence: seedSentence,
        allPageIndices: pageIndicesRef.current,
        regionsById,
      });

      // Avoid repeating the same cross-page stitched sentence twice when crossing the page boundary
      let targetItemIdx = nextNav.activeIndex;
      if (
        curItem &&
        nextNav.group.items[targetItemIdx]?.text === curItem.text &&
        nextNav.group.items.length > 1
      ) {
        const shifted = targetItemIdx + delta;
        if (shifted >= 0 && shifted < nextNav.group.items.length) {
          targetItemIdx = shifted;
        }
      }

      const nextItem = nextNav.group.items[targetItemIdx];
      if (!nextItem) return;

      setActiveHighlights(nextItem.highlights);
      ensureSentenceVisible(nextItem.page, nextItem.rects);
      triggerDockTranslation({
        text: nextItem.text,
        page: nextItem.page,
        rects: nextItem.rects,
        region: nextItem.region,
        isSentence: true,
        segments: [
          {
            text: nextItem.text,
            page: nextItem.page,
            rects: nextItem.rects,
          },
        ],
        stitchedLabel: nextItem.stitchedLabel,
        sentenceGroup: nextNav.group,
        sentenceIndex: targetItemIdx,
      });
    },
    [
      dockState,
      pdfDoc,
      regionsByPage,
      regionsById,
      ensureSentenceVisible,
      triggerDockTranslation,
    ]
  );

  // Keyboard shortcuts: Cmd+/-/0 zoom, Cmd+F find, ArrowUp/Down for sentence stepping
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (hidden) return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      const inInput = tag === 'input' || tag === 'textarea' || tag === 'select';

      if (e.metaKey || e.ctrlKey) {
        if (e.key === '=' || e.key === '+') {
          e.preventDefault();
          setScale((s) => Math.min(MAX_SCALE, Number((s + 0.15).toFixed(2))));
        } else if (e.key === '-') {
          e.preventDefault();
          setScale((s) => Math.max(MIN_SCALE, Number((s - 0.15).toFixed(2))));
        } else if (e.key === '0') {
          e.preventDefault();
          setScale(1.15);
        } else if (e.key.toLowerCase() === 'f') {
          e.preventDefault();
          setShowFind(true);
        }
        return;
      }

      if (!inInput && dockState?.sentenceGroup && dockState.isSentence) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
          e.preventDefault();
          stepSentence(1);
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
          e.preventDefault();
          stepSentence(-1);
        } else if (e.key === 'Escape') {
          setDockState(null);
          setActiveHighlights([]);
          setAppendMode(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hidden, dockState, stepSentence]);

  // Load PDF in chunks over app-only MCP tools
  useEffect(() => {
    let cancelled = false;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;

    async function loadPdf() {
      renderSchedulerRef.current.clear();
      pageIndicesRef.current.clear();
      setPdfDoc(null);
      onPdfDocChange?.(null);
      clearPdfCropCache();
      setError(null);
      setDockState(null);
      setAppendMode(false);
      setSelectedRegionId(undefined);
      setActiveHighlights([]);
      setReturnPage(null);

      if (!paper.hasPdf) {
        setError('该论文目录尚未包含有效 PDF 文件，可直接将本地 PDF 拖拽到下方补挂。');
        return;
      }

      setLoading(true);
      setLoadProgress(5);

      try {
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

        const task = pdfjsLib.getDocument({
          data: merged,
          useSystemFonts: true,
        });
        loadedDoc = await task.promise;
        if (cancelled) {
          await loadedDoc.destroy();
          return;
        }

        const firstPage = await loadedDoc.getPage(1);
        const vp = firstPage.getViewport({ scale: 1 });
        const containerW = scrollRef.current?.clientWidth || 640;
        const ideal = Math.max(0.7, Math.min(1.6, (containerW - 36) / vp.width));
        setScale(Number(ideal.toFixed(2)));
        setPdfDoc(loadedDoc);
        onPdfDocChange?.(loadedDoc);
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
      renderSchedulerRef.current.clear();
      pageIndicesRef.current.clear();
      onPdfDocChange?.(null);
      if (loadedDoc) {
        loadedDoc.destroy().catch(() => {});
      }
    };
  }, [paper.paperId, paper.hasPdf, paper.pdfSizeBytes, paper.pdfSha256, bridge, onPdfDocChange]);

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
      if (!scrollRef.current || !pdfDoc) return;
      const clamped = Math.max(1, Math.min(pdfDoc.numPages, pageNum));
      const target = scrollRef.current.querySelector<HTMLElement>(
        `[data-page-num="${clamped}"]`
      );
      if (target) {
        const containerRect = scrollRef.current.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const pageTopInContainer =
          scrollRef.current.scrollTop + (targetRect.top - containerRect.top);
        if (typeof yNorm === 'number' && yNorm > 0.02) {
          const offsetWithinPage = Math.max(0, target.offsetHeight * yNorm - 24);
          scrollRef.current.scrollTo({
            top: Math.max(0, pageTopInContainer + offsetWithinPage),
            behavior: 'smooth',
          });
        } else {
          scrollRef.current.scrollTo({
            top: Math.max(0, pageTopInContainer - 12),
            behavior: 'smooth',
          });
        }
      }
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      onPageChange?.(clamped);

      if (highlightId) {
        setPulsingMarkId(highlightId);
        setTimeout(() => setPulsingMarkId(undefined), 3200);
      }
      if (regionId) {
        setPulsingRegionId(regionId);
        setTimeout(() => setPulsingRegionId(undefined), 3200);
      }
    },
    [pdfDoc, onPageChange]
  );

  useEffect(() => {
    if (!jumpRequest || !pdfDoc || hidden) return;
    const timer = setTimeout(() => {
      scrollToPage(jumpRequest.page, jumpRequest.highlightId, jumpRequest.regionId);
    }, 100);
    return () => clearTimeout(timer);
  }, [jumpRequest, pdfDoc, hidden, scrollToPage]);

  const handleScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const container = scrollRef.current;
      if (!container) return;
      const pages = container.querySelectorAll<HTMLElement>('.pdf-page-wrapper');
      const containerTop = container.getBoundingClientRect().top;
      let bestPage = currentPage;
      let bestDist = Infinity;
      let bestPageEl: HTMLElement | null = null;
      pages.forEach((el) => {
        const rect = el.getBoundingClientRect();
        const dist = Math.abs(rect.top - containerTop - 16);
        if (dist < bestDist) {
          bestDist = dist;
          bestPage = Number(el.dataset.pageNum || 1);
          bestPageEl = el;
        }
      });
      if (bestPage !== currentPage) {
        setCurrentPage(bestPage);
        setPageInput(String(bestPage));
        onPageChange?.(bestPage);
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
  }, [currentPage, onPageChange, tocItems, activeTocId]);

  // Append a new fragment to the existing dock segments (heals line-break hyphens & supports cross-column/page stitching)
  const appendSegmentIntoDock = useCallback(
    (incoming: DockSegment) => {
      if (!dockState) {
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
        dockState.segments && dockState.segments.length > 0
          ? dockState.segments
          : [{ text: dockState.text, page: dockState.page, rects: dockState.rects }];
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
    [dockState, triggerDockTranslation]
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

  // Manual drag-to-select -> opens directly in the calm bottom reading dock (or appends when +拼接 is active)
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
  }, [appendMode, dockState, appendSegmentIntoDock, triggerDockTranslation]);

  const selectParagraphIntoDock = useCallback(
    (region: PaperRegion, shouldAppend = false) => {
      const chain = collectLogicalParagraphChain(region, regionsById);
      const { text, pagesLabel, isStitched } = buildStitchedParagraphText(chain);
      const finalText =
        text ||
        [region.label, region.caption, region.content].filter(Boolean).join('\n').trim() ||
        `${region.label || KIND_LABEL[region.kind]} (p.${region.page})`;

      if (shouldAppend && dockState) {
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
    [regionsById, dockState, appendSegmentIntoDock, triggerDockTranslation]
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

  const handleDoubleClickWord = useCallback(
    (params: {
      pageEl: HTMLElement;
      pageNum: number;
      clientX: number;
      clientY: number;
      region: PaperRegion | null;
    }) => {
      const wordRes = extractClickedWord({
        pageEl: params.pageEl,
        pageNum: params.pageNum,
        clientX: params.clientX,
        clientY: params.clientY,
        region: params.region || undefined,
        regionsById,
        pageIndex: pageIndicesRef.current.get(params.pageNum) || null,
        allPageIndices: pageIndicesRef.current,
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
        region: params.region || undefined,
        isSentence: false,
        isWord: true,
        context: wordRes.context,
        segments: [{ text: wordRes.word, page: params.pageNum, rects: wordRes.rects }],
      });
    },
    [regionsById, triggerDockTranslation]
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
      const { pageEl, pageNum, clientX, clientY, region, shiftKey } = params;
      const shouldAppend = Boolean((appendMode || shiftKey) && dockState);
      const pageRegions = regionsByPage.get(pageNum) || [];
      let pageIndex = pageIndicesRef.current.get(pageNum) || null;
      if (!pageIndex) {
        pageIndex = buildPageSentenceIndex({ pageEl, pageNum, pageRegions });
        if (pageIndex) pageIndicesRef.current.set(pageNum, pageIndex);
      }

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
          region: region || undefined,
          regionsById,
          pageIndex,
          allPageIndices: pageIndicesRef.current,
          includeContext: !shouldAppend,
        });
        if (!wordRes) return;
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
          region: region || undefined,
          isSentence: false,
          isWord: true,
          context: wordRes.context,
          segments: [{ text: wordRes.word, page: pageNum, rects: wordRes.rects }],
        });
        return;
      }

      if (clickMode === 'paragraph') {
        if (region) {
          selectParagraphIntoDock(region, shouldAppend);
        } else {
          const block = extractClickedParagraphBlock({
            pageEl,
            pageNum,
            clientX,
            clientY,
            pageIndex,
          });
          if (block) {
            if (shouldAppend) {
              appendSegmentIntoDock({ text: block.text, page: pageNum, rects: [block.bbox] });
              return;
            }
            setSelectedRegionId(undefined);
            setActiveHighlights([{ page: pageNum, rects: [block.bbox] }]);
            triggerDockTranslation({
              text: block.text,
              page: pageNum,
              rects: [block.bbox],
              isSentence: false,
              segments: [{ text: block.text, page: pageNum, rects: [block.bbox] }],
            });
          }
        }
        return;
      }

      // clickMode === 'sentence': calm, zero-jump click -> gray highlight (including cross-column/cross-page!) + auto-translate
      const res = extractClickedSentenceGroup({
        pageEl,
        pageNum,
        clientX,
        clientY,
        region: region || undefined,
        pageRegions,
        regionsById,
        pageIndex,
        allPageIndices: pageIndicesRef.current,
      });

      if (res) {
        const item = res.group.items[res.activeIndex];
        if (shouldAppend) {
          appendSegmentIntoDock({ text: item.text, page: pageNum, rects: item.rects });
          return;
        }
        setSelectedRegionId(undefined);
        setActiveHighlights(item.highlights);
        triggerDockTranslation({
          text: item.text,
          page: item.page,
          rects: item.rects,
          region: item.region || region || undefined,
          isSentence: true,
          segments: [{ text: item.text, page: item.page, rects: item.rects }],
          stitchedLabel: item.stitchedLabel,
          sentenceGroup: res.group,
          sentenceIndex: res.activeIndex,
        });
      } else if (region) {
        selectParagraphIntoDock(region, shouldAppend);
      }
    },
    [
      clickMode,
      appendMode,
      dockState,
      regionsByPage,
      regionsById,
      appendSegmentIntoDock,
      selectParagraphIntoDock,
      triggerDockTranslation,
    ]
  );

  const handleJumpToRef = useCallback(
    (fromPage: number, targetPage: number, targetRegionId: string) => {
      if (fromPage !== targetPage) {
        setReturnPage(fromPage);
      }
      setSelectedRegionId(undefined);
      setActiveHighlights([]);
      scrollToPage(targetPage, undefined, targetRegionId);
    },
    [scrollToPage]
  );

  // Deduplicated highlight toggle & recolor:
  // - If not marked yet: create highlight in chosen color
  // - If marked with a different color: recolor existing mark in place (never duplicates!)
  // - If marked with the SAME color: remove highlight cleanly
  const handleToggleHighlightColor = async (
    target: { page: number; rects: MarkRect[]; text: string; translation?: string },
    color: HighlightColor
  ) => {
    try {
      if (activeMark && activeMark.color === color) {
        await bridge.callTool('app_delete_mark', {
          paper_id: paper.paperId,
          mark_id: activeMark.id,
        });
        onMarksChanged();
        onToast(`已取消高亮（p.${target.page}）`);
        return;
      }

      await bridge.callTool('app_save_mark', {
        paper_id: paper.paperId,
        id: activeMark?.id,
        kind: activeMark?.kind || (target.translation ? 'translation' : 'highlight'),
        page: target.page,
        rects: activeMark?.rects?.length ? activeMark.rects : target.rects,
        text: target.text.slice(0, 2000),
        color,
        translation: target.translation ?? activeMark?.translation,
      });
      onMarksChanged();
      onToast(
        activeMark
          ? `已切换为${COLOR_LABEL[color]}高亮（p.${target.page}）`
          : `已添加${COLOR_LABEL[color]}高亮（p.${target.page}）`
      );
    } catch (err) {
      onToast(`操作失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const saveTranslationMark = async (target: {
    page: number;
    rects: MarkRect[];
    text: string;
    translation?: string;
  }) => {
    try {
      await bridge.callTool('app_save_mark', {
        paper_id: paper.paperId,
        id: activeMark?.id,
        kind: 'translation',
        page: target.page,
        rects: activeMark?.rects?.length ? activeMark.rects : target.rects,
        text: target.text.slice(0, 2000),
        color: activeMark?.color || 'blue',
        translation: target.translation,
      });
      onMarksChanged();
      onToast(
        activeMark
          ? `已更新批注译文（p.${target.page}）`
          : `译文已存为批注（p.${target.page}）`
      );
    } catch (err) {
      onToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const attachContext = async (target: {
    page: number;
    text: string;
    region?: PaperRegion;
    isSentence?: boolean;
  }) => {
    try {
      const shortTitle =
        paper.title.length > 24 ? `${paper.title.slice(0, 24)}…` : paper.title;
      const suffix =
        !target.isSentence && target.region?.label
          ? ` · ${target.region.label}`
          : ` · p.${target.page}`;
      await bridge.attachContextPill({
        label: `${shortTitle}${suffix}`,
        description: target.text.slice(0, 140),
        text: `[PaperRead ${
          target.isSentence
            ? 'Sentence'
            : target.region
              ? `Region (${target.region.kind})`
              : 'Excerpt'
        }]\nPaper: ${paper.title}\nCite: ${paper.paperId}#p${target.page}${
          target.region ? ` (region: ${target.region.id})` : ''
        }\n\n"""\n${target.text}\n"""`,
      });
      onToast(`已挂载到下一条对话上下文（p.${target.page}）`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  };

  const askAntigravity = async (
    target: { page: number; text: string; region?: PaperRegion; isSentence?: boolean },
    promptPrefix = '请结合论文上下文，用中文清晰解释以下内容的核心含义、图表结论或公式逻辑：'
  ) => {
    try {
      const tag =
        !target.isSentence && target.region?.label ? ` / ${target.region.label}` : '';
      const msg = `${promptPrefix}\n\n来源：《${paper.title}》（\`${paper.paperId}#p${target.page}\`${tag}）\n> ${target.text}`;
      await bridge.sendMessageToChat(msg);
      onToast('已发送到反重力对话');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  };

  const insertToNotes = async (
    target: { page: number; text: string; region?: PaperRegion; isSentence?: boolean },
    translation?: string
  ) => {
    const lines: string[] = [];
    if (!target.isSentence && target.region && target.region.kind === 'figure') {
      lines.push(
        `### ${target.region.label || 'Figure'} [p.${target.page}](paperread://jump?page=${target.page})`
      );
      if (target.region.imageRelPath) {
        lines.push(`![${target.region.label || 'Figure'}](./${target.region.imageRelPath})`);
      }
      if (target.region.caption) lines.push(`> ${target.region.caption}`);
    } else if (!target.isSentence && target.region && target.region.kind === 'table') {
      lines.push(
        `### ${target.region.label || 'Table'} [p.${target.page}](paperread://jump?page=${target.page})`
      );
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

  const handleSwitchBilibiliModel = async (nextModel: BilibiliTranslateModel) => {
    onBilibiliModelChange?.(nextModel);
    bridge
      .callTool('app_update_settings', {
        translation: { bilibiliModel: nextModel },
      })
      .catch(() => {});
    if (dockState) {
      triggerDockTranslation(
        {
          text: dockState.text,
          page: dockState.page,
          rects: dockState.rects,
          region: dockState.region,
          isSentence: dockState.isSentence,
          stitchedLabel: dockState.stitchedLabel,
          sentenceGroup: dockState.sentenceGroup,
          sentenceIndex: dockState.sentenceIndex,
        },
        { modelOverride: nextModel }
      );
    }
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

  const fitWidth = async () => {
    if (!pdfDoc || !scrollRef.current) return;
    const p = await pdfDoc.getPage(currentPage);
    const vp = p.getViewport({ scale: 1 });
    const next = Math.max(
      MIN_SCALE,
      Math.min(MAX_SCALE, (scrollRef.current.clientWidth - 36) / vp.width)
    );
    setScale(Number(next.toFixed(2)));
  };

  const handleChangeFontSize = (delta: -1 | 1) => {
    const nextSize = Math.max(12, Math.min(22, translationFontSize + delta));
    if (nextSize === translationFontSize) return;
    onTranslationFontSizeChange?.(nextSize);
    bridge
      .callTool('app_update_settings', { translationFontSize: nextSize })
      .catch(() => {});
  };

  const handleStartResizeDock = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = dockRef.current?.getBoundingClientRect().height || dockHeight || 200;
    const paneH = paneRef.current?.getBoundingClientRect().height || 680;
    const maxH = Math.max(200, Math.round(paneH * 0.65));
    setResizingDock(true);
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      const next = Math.max(118, Math.min(maxH, Math.round(startH + (startY - ev.clientY))));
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
              onClick={() => {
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
            onClick={() =>
              setScale((s) => Math.max(MIN_SCALE, Number((s - 0.15).toFixed(2))))
            }
            title="缩小（支持触摸板双指捏合）"
          >
            <ZoomOut size={14} />
          </button>
          <button
            className="btn btn-ghost btn-sm"
            onClick={fitWidth}
            title="适应宽度（支持触摸板捏合与 Cmd+/-/0）"
            style={{ minWidth: 46 }}
          >
            {displayScalePct}%
          </button>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() =>
              setScale((s) => Math.min(MAX_SCALE, Number((s + 0.15).toFixed(2))))
            }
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
          <button
            className="btn btn-ghost btn-sm"
            disabled={attachingPct !== null}
            onClick={() => attachFileRef.current?.click()}
            title={paper.hasPdf ? '替换本篇 PDF 文件' : '补挂本地 PDF 文件'}
          >
            <Upload size={13} />
          </button>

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

      {/* Reader Body: Optional Left TOC Sidebar + Scrollable PDF Canvas Stack */}
      <div className="pdf-reader-body">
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

        {/* Scrollable PDF canvas stack */}
        <div
          ref={scrollRef}
          className="pdf-scroll-container"
          onScroll={handleScroll}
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

          {pdfDoc && (
            <div ref={stackRef} className="pdf-pages-stack">
              {Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1).map((pageNum) => (
                <PdfPageCard
                  key={`${paper.paperId}-p${pageNum}`}
                  pdfDoc={pdfDoc}
                  pageNum={pageNum}
                  scale={scale}
                  marks={marksByPage.get(pageNum) || []}
                  regions={regionsByPage.get(pageNum) || []}
                  regionsById={regionsById}
                  scheduler={renderSchedulerRef.current}
                  pageIndicesRef={pageIndicesRef}
                  clickMode={clickMode}
                  selectedRegionId={selectedRegionId}
                  activeSentenceRects={(() => {
                    const rects = activeHighlights
                      .filter((h) => h.page === pageNum)
                      .flatMap((h) => h.rects);
                    return rects.length > 0 ? rects : undefined;
                  })()}
                  pulsingMarkId={pulsingMarkId}
                  pulsingRegionId={pulsingRegionId}
                  onSelectMark={handleClickExistingMark}
                  onClickPagePoint={handleClickPagePoint}
                  onDoubleClickWord={handleDoubleClickWord}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Floating Jump-Back Pill after clicking Figure/Table reference */}
      {returnPage !== null && (
        <button
          className="jump-back-pill"
          style={dockState ? { bottom: (dockHeight ?? 200) + 14 } : undefined}
          onClick={() => {
            const p = returnPage;
            setReturnPage(null);
            scrollToPage(p);
          }}
        >
          <Undo2 size={13} />
          返回 p.{returnPage}
        </button>
      )}

      {/* Calm Fixed Bottom Sentence-by-Sentence Reading & Translation Dock (Resizable) */}
      {dockState && (
        <div
          ref={dockRef}
          className="sentence-dock"
          style={dockHeight ? { height: dockHeight } : undefined}
        >
          <div
            className={`sentence-dock-resizer${resizingDock ? ' dragging' : ''}`}
            onPointerDown={handleStartResizeDock}
            onDoubleClick={() => setDockHeight(null)}
            title="上下拖拽调整翻译区高度（双击恢复默认）"
          >
            <span className="sentence-dock-grip" />
          </div>

          <div className="sentence-dock-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontWeight: 600,
                  fontSize: 12,
                }}
              >
                <Languages size={13} style={{ color: 'var(--accent)' }} />
                p.{dockState.page}
              </span>

              {dockState.sentenceGroup && dockState.sentenceIndex !== undefined && (
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                  <button
                    className="btn btn-ghost btn-icon btn-sm"
                    disabled={
                      dockState.sentenceIndex <= 0 &&
                      dockState.sentenceGroup.page <= 1
                    }
                    onClick={() => stepSentence(-1)}
                    title="上一句 (↑，支持跨段/跨栏/跨页连续步进)"
                  >
                    <ChevronUp size={14} />
                  </button>
                  <span style={{ fontSize: 11, color: 'var(--text-2)', minWidth: 28, textAlign: 'center' }}>
                    {dockState.sentenceIndex + 1}/{dockState.sentenceGroup.items.length}
                  </span>
                  <button
                    className="btn btn-ghost btn-icon btn-sm"
                    disabled={
                      dockState.sentenceIndex >=
                        dockState.sentenceGroup.items.length - 1 &&
                      (!pdfDoc || dockState.sentenceGroup.page >= pdfDoc.numPages)
                    }
                    onClick={() => stepSentence(1)}
                    title="下一句 (↓，支持跨段/跨栏/跨页连续步进)"
                  >
                    <ChevronDown size={14} />
                  </button>
                </div>
              )}

              {/* Quick 2B / 35B Bilibili Index-Translate Switcher */}
              <div className="segmented" title="B站免费 Index-Translate 模型尺寸切换">
                <button
                  className={bilibiliModel === 'Index-Translate-2B' ? 'active' : ''}
                  onClick={() => handleSwitchBilibiliModel('Index-Translate-2B')}
                >
                  2B
                </button>
                <button
                  className={bilibiliModel === 'Index-Translate-35B-A3B' ? 'active' : ''}
                  onClick={() => handleSwitchBilibiliModel('Index-Translate-35B-A3B')}
                >
                  35B
                </button>
              </div>

              <button
                className="btn btn-ghost btn-icon btn-sm"
                disabled={dockState.translating}
                onClick={handleForceRetranslate}
                title="绕过缓存重新翻译"
              >
                <RotateCw size={12} className={dockState.translating ? 'spin' : ''} />
              </button>

              <button
                className={`btn btn-sm ${appendMode ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setAppendMode((v) => !v)}
                title={
                  appendMode
                    ? '拼接模式已开启：点击下一句/跨页半句将追加到当前原文合并翻译（再次点击关闭）'
                    : '开启拼接模式（或按住 Shift 直接点击下一句追加拼接翻译）'
                }
              >
                <Plus size={12} /> 拼接
              </button>

              {dockState.segments && dockState.segments.length > 1 && (
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={handleUndoAppend}
                  title="撤销上一次追加拼接的片段"
                >
                  <Undo2 size={11} /> 撤销
                </button>
              )}

              {dockState.isWord && (
                <span className="badge" style={{ fontSize: 10 }}>
                  语境查词
                </span>
              )}

              {dockState.result && (
                <span className="badge" style={{ fontSize: 10 }}>
                  {dockState.result.providerUsed}
                  {dockState.result.cached ? ' · 缓存' : ''}
                </span>
              )}
              {dockState.stitchedLabel && (
                <span className="badge badge-done" style={{ fontSize: 10 }}>
                  {dockState.stitchedLabel}
                </span>
              )}
              {dockRefs.map((ref) => (
                <button
                  key={`dock-ref-${ref.refKey}`}
                  className="dock-ref-pill"
                  title={`跳转到 ${ref.label}（p.${ref.targetPage}）`}
                  onClick={() =>
                    handleJumpToRef(dockState.page, ref.targetPage, ref.targetRegionId)
                  }
                >
                  <ArrowUpRight size={11} />
                  {ref.label} · p.{ref.targetPage}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              {/* 4-Color Deduplicated Highlighter (click other color to recolor, click active color again to remove) */}
              <div
                className="dock-color-group"
                title={
                  activeMark
                    ? `当前${COLOR_LABEL[activeMark.color]}高亮：点击其他颜色原地换色，再点同色取消高亮`
                    : '选择荧光笔颜色高亮当前内容'
                }
              >
                {(['yellow', 'green', 'blue', 'pink'] as HighlightColor[]).map((c) => {
                  const isActive = activeMark?.color === c;
                  return (
                    <button
                      key={c}
                      className={`color-dot ${c}${isActive ? ' active' : ''}`}
                      title={
                        isActive
                          ? `当前为${COLOR_LABEL[c]}高亮（再次点击取消高亮）`
                          : activeMark
                            ? `切换为${COLOR_LABEL[c]}高亮`
                            : `用${COLOR_LABEL[c]}荧光笔高亮`
                      }
                      onClick={() =>
                        handleToggleHighlightColor(
                          { ...dockState, translation: dockState.result?.translation },
                          c
                        )
                      }
                    />
                  );
                })}
              </div>

              {/* Translation Font Size Stepper (12px–22px, auto-saved) */}
              <div className="font-size-stepper" title="调节译文字号（自动记住设置）">
                <button
                  disabled={translationFontSize <= 12}
                  onClick={() => handleChangeFontSize(-1)}
                  title="缩小译文字号"
                >
                  A-
                </button>
                <span>{translationFontSize}</span>
                <button
                  disabled={translationFontSize >= 22}
                  onClick={() => handleChangeFontSize(1)}
                  title="增大译文字号"
                >
                  A+
                </button>
              </div>

              {dockState.isSentence && dockState.region && (
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => selectParagraphIntoDock(dockState.region!)}
                  title="扩展到完整逻辑段落（含跨栏/跨页续接）"
                >
                  <Maximize2 size={12} /> 整段
                </button>
              )}
              <button
                className={`btn btn-sm ${appendMode ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setAppendMode((v) => !v)}
                title={
                  appendMode
                    ? '拼接模式已开启：点击下一句/跨页半句将追加到当前原文合并翻译（再次点击关闭）'
                    : '开启拼接模式（或按住 Shift 直接点击下一句追加拼接翻译）'
                }
              >
                <Plus size={12} /> 拼接
              </button>

              {dockState.segments && dockState.segments.length > 1 && (
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={handleUndoAppend}
                  title="撤销上一次追加拼接的片段"
                >
                  <Undo2 size={11} /> 撤销
                </button>
              )}

              {dockState.isWord && (
                <span className="badge" style={{ fontSize: 10 }}>
                  语境查词
                </span>
              )}

              {dockState.result && (
                <button
                  className="btn btn-ghost btn-icon btn-sm"
                  onClick={() =>
                    saveTranslationMark({
                      ...dockState,
                      translation: dockState.result?.translation,
                    })
                  }
                  title={activeMark ? '更新当前高亮的译文批注' : '保存原文+译文到批注'}
                >
                  <BookmarkPlus size={13} />
                </button>
              )}
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => insertToNotes(dockState, dockState.result?.translation)}
                title="附带页码引用与译文插入 NOTES.md"
              >
                <FilePlus2 size={12} /> 记笔记
              </button>
              {caps.canUpdateContext && (
                <button
                  className="btn btn-ghost btn-icon btn-sm"
                  onClick={() => attachContext(dockState)}
                  title="挂载为下一条反重力对话上下文"
                >
                  <Paperclip size={13} />
                </button>
              )}
              {caps.canSendMessage && (
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() =>
                    askAntigravity(
                      dockState,
                      '请结合论文上下文，深入解读这句话的科研含义、专业术语与隐含逻辑：'
                    )
                  }
                  title="发给反重力深挖"
                >
                  <Sparkles size={12} /> 问反重力
                </button>
              )}
              <button
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => {
                  setDockState(null);
                  setActiveHighlights([]);
                  setSelectedRegionId(undefined);
                  setAppendMode(false);
                }}
                title="关闭逐句栏 (Esc)"
              >
                <X size={14} />
              </button>
            </div>
          </div>

          <div className="sentence-dock-body">
            <div
              className="sentence-dock-source"
              title={dockState.text}
              style={{ fontSize: Math.max(11, translationFontSize - 2) }}
            >
              {dockState.text}
            </div>
            {dockState.translating ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  color: 'var(--text-2)',
                  fontSize: Math.max(12, translationFontSize - 1),
                }}
              >
                <Loader2 size={13} className="spin" /> 正在翻译...
              </div>
            ) : dockState.error ? (
              <div style={{ color: 'var(--danger)', fontSize: 12 }}>{dockState.error}</div>
            ) : (
              <div
                className="sentence-dock-translation"
                style={{ fontSize: translationFontSize }}
              >
                {dockState.result?.translation}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
