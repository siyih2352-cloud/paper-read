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
  Eye,
  FilePlus2,
  Languages,
  ListTree,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Paperclip,
  Plus,
  RotateCw,
  ScanText,
  Search,
  Send,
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
  PaperChatQuote,
  PaperLayout,
  PaperMark,
  PaperOverlayBlock,
  PaperOverlayDocument,
  PaperRecord,
  PaperRegion,
  ParseJobStatus,
  SearchHit,
  TranslateResult,
} from '../../shared/types';
import type { HostCapabilitiesSummary, PaperReadHostBridge } from '../lib/mcp';
import { uploadPdfChunked } from '../lib/upload';
import {
  buildStitchedParagraphText,
  collectLogicalParagraphChain,
  extractClickedParagraphBlock,
  extractClickedSentenceGroup,
  extractClickedWord,
  joinContinuedText,
  type SentenceNavigationGroup,
} from '../lib/sentence';
import { extractPaperToc, type TocItem } from '../lib/toc';
import { clearPdfCropCache } from '../lib/pdfCrop';
import {
  PdfTranslationOverlay,
  type OverflowHoverPayload,
} from './PdfTranslationOverlay';
import {
  buildLogicalOverlayUnits,
  extractSinglePageOverlay,
  type PageOverlayExtractionResult,
} from '../lib/overlayExtractor';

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
  onJumpHandled?: (nonce: string) => void;
  onPdfDocChange?: (doc: pdfjsLib.PDFDocumentProxy | null) => void;
  onBilibiliModelChange?: (model: BilibiliTranslateModel) => void;
  onTranslationFontSizeChange?: (size: number) => void;
  onPageChange?: (page: number) => void;
  onMarksChanged: () => void;
  onPaperAttached?: (paper: PaperRecord, msg: string) => void;
  onStartParse: (force?: boolean) => void;
  onInsertToNotes: (markdownSnippet: string) => Promise<void>;
  onSelectMark?: (mark: PaperMark) => void;
  onActiveQuoteChange?: (quote: PaperChatQuote | null) => void;
  onAskPaperChat?: (question: string, quote?: PaperChatQuote) => void;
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
  clickMode: ClickSelectMode;
  selectedRegionId?: string;
  activeSentenceRects?: MarkRect[];
  pulsingMarkId?: string;
  pulsingRegionId?: string;
  overlayEnabled?: boolean;
  overlayBlocks?: PaperOverlayBlock[];
  isTranslatingOverlayPage?: boolean;
  peekingOriginal?: boolean;
  activeOverlayBlockId?: string;
  onSelectMark?: (mark: PaperMark) => void;
  onClickOverlayBlock?: (block: PaperOverlayBlock, shiftKey: boolean) => void;
  onHoverOverlayOverflow?: (payload: OverflowHoverPayload | null) => void;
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
  let best: PaperRegion | null = null;
  let bestArea = Infinity;
  for (const r of regions) {
    if (r.kind === 'other') continue;
    const { x, y, w, h } = r.bbox;
    if (w <= 0 || h <= 0) continue;
    const pad = 0.005;
    if (nx >= x - pad && nx <= x + w + pad && ny >= y - pad && ny <= y + h + pad) {
      const area = w * h;
      if (area < bestArea) {
        bestArea = area;
        best = r;
      }
    }
  }
  return best;
}

const PdfPageCard: React.FC<PdfPageCardProps> = React.memo(
  ({
    pdfDoc,
    pageNum,
    scale,
    marks,
    regions,
    regionsById,
    clickMode,
    selectedRegionId,
    activeSentenceRects,
    pulsingMarkId,
    pulsingRegionId,
    overlayEnabled = false,
    overlayBlocks = [],
    isTranslatingOverlayPage = false,
    peekingOriginal = false,
    activeOverlayBlockId,
    onSelectMark,
    onClickOverlayBlock,
    onHoverOverlayOverflow,
    onClickPagePoint,
    onDoubleClickWord,
  }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const textLayerRef = useRef<HTMLDivElement>(null);
    const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
    const hoverRafRef = useRef<number | null>(null);
    const hoverCoordsRef = useRef<{ x: number; y: number } | null>(null);

    const [inRange, setInRange] = useState(pageNum <= 3);
    const [canvasReadyVersion, setCanvasReadyVersion] = useState(0);
    const [hoveredRegionId, setHoveredRegionId] = useState<string | null>(null);
    const [hoverPreviewRects, setHoverPreviewRects] = useState<MarkRect[]>([]);
    const hoverPreviewRectsRef = useRef<MarkRect[]>([]);
    hoverPreviewRectsRef.current = hoverPreviewRects;
    const [dims, setDims] = useState<{ w: number; h: number }>({
      w: Math.round(595 * scale),
      h: Math.round(842 * scale),
    });

    const showRegionOverlays = clickMode !== 'off';

    useEffect(() => {
      if (clickMode === 'off') {
        setHoveredRegionId(null);
        setHoverPreviewRects([]);
      } else {
        setHoverPreviewRects([]);
      }
    }, [clickMode]);

    useEffect(() => {
      return () => {
        if (hoverRafRef.current !== null) {
          cancelAnimationFrame(hoverRafRef.current);
        }
      };
    }, []);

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

      async function render() {
        const page = await pdfDoc.getPage(pageNum);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        setDims({ w: Math.round(viewport.width), h: Math.round(viewport.height) });

        const canvas = canvasRef.current;
        const textLayerDiv = textLayerRef.current;
        if (!canvas || !textLayerDiv) return;

        if (!inRange) {
          if (canvas.width !== 0) {
            canvas.width = 0;
            canvas.height = 0;
            textLayerDiv.innerHTML = '';
          }
          return;
        }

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
        setCanvasReadyVersion((v) => v + 1);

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
            // ignore cancellation
          }
        }
      }

      render();
      return () => {
        cancelled = true;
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
    }, [pdfDoc, pageNum, scale, inRange]);

    const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
      if (
        overlayEnabled &&
        !peekingOriginal &&
        (e.target as HTMLElement | null)?.closest('.overlay-block')
      ) {
        if (hoveredRegionId) setHoveredRegionId(null);
        if (hoverPreviewRectsRef.current.length > 0) setHoverPreviewRects([]);
        return;
      }
      if (clickMode === 'off') {
        if (hoveredRegionId) setHoveredRegionId(null);
        if (hoverPreviewRectsRef.current.length > 0) setHoverPreviewRects([]);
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
          setHoveredRegionId(hit.id);
          if (hoverPreviewRectsRef.current.length > 0) setHoverPreviewRects([]);
          return;
        }

        if (clickMode === 'paragraph') {
          if (hit) {
            setHoveredRegionId(hit.id);
            if (hoverPreviewRectsRef.current.length > 0) setHoverPreviewRects([]);
            return;
          }
          setHoveredRegionId(null);
          // Fast hit short-circuit if cursor is still inside current unparsed paragraph bbox
          const curRects = hoverPreviewRectsRef.current;
          if (
            curRects.length > 0 &&
            curRects.some(
              (r) =>
                nx >= r.x &&
                nx <= r.x + r.w &&
                ny >= r.y &&
                ny <= r.y + r.h
            )
          ) {
            return;
          }
          const block = extractClickedParagraphBlock({
            pageEl,
            clientX: coords.x,
            clientY: coords.y,
          });
          setHoverPreviewRects(block ? [block.bbox] : []);
          return;
        }

        if (clickMode === 'word') {
          setHoveredRegionId(null);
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
          setHoverPreviewRects(wordHit ? wordHit.rects : []);
          return;
        }

        // clickMode === 'sentence'
        setHoveredRegionId(null);
        const curRects = hoverPreviewRectsRef.current;
        if (
          curRects.length > 0 &&
          curRects.some(
            (r) =>
              nx >= r.x - 0.003 &&
              nx <= r.x + r.w + 0.003 &&
              ny >= r.y - 0.003 &&
              ny <= r.y + r.h + 0.003
          )
        ) {
          return;
        }
        const res = extractClickedSentenceGroup({
          pageEl,
          pageNum,
          clientX: coords.x,
          clientY: coords.y,
          region: hit || undefined,
          regionsById,
        });
        if (res) {
          setHoverPreviewRects(res.group.items[res.activeIndex]?.rects || []);
        } else if (hoverPreviewRectsRef.current.length > 0) {
          setHoverPreviewRects([]);
        }
      });
    };

    const handleMouseLeave = () => {
      hoverCoordsRef.current = null;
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
        className={`pdf-page-wrapper${hasHoverTarget ? ' hover-clickable' : ''}${
          overlayEnabled ? ' has-fulltext-overlay' : ''
        }`}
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

        {/* Full-Text In-Place Chinese Overlay Layer */}
        {overlayEnabled && inRange && onClickOverlayBlock && onHoverOverlayOverflow && (
          <PdfTranslationOverlay
            blocks={overlayBlocks}
            isTranslatingPage={isTranslatingOverlayPage}
            peekingOriginal={peekingOriginal}
            canvasRef={canvasRef}
            canvasReadyVersion={canvasReadyVersion}
            pageDims={dims}
            activeBlockId={activeOverlayBlockId}
            onClickBlock={onClickOverlayBlock}
            onHoverOverflow={onHoverOverlayOverflow}
          />
        )}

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
  onJumpHandled,
  onPdfDocChange,
  onBilibiliModelChange,
  onTranslationFontSizeChange,
  onPageChange,
  onMarksChanged,
  onPaperAttached,
  onStartParse,
  onInsertToNotes,
  onSelectMark,
  onActiveQuoteChange,
  onAskPaperChat,
  onToast,
}) => {
  const paneRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const attachFileRef = useRef<HTMLInputElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);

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
  const [dockQuestion, setDockQuestion] = useState('');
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

  const [showFind, setShowFind] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findHits, setFindHits] = useState<SearchHit[]>([]);
  const [findLoading, setFindLoading] = useState(false);

  // Full-text in-place Chinese overlay translation state & viewport-first scheduler refs
  const [overlayEnabled, setOverlayEnabled] = useState(false);
  const [hasSavedOverlay, setHasSavedOverlay] = useState(Boolean(paper.hasOverlay));
  const [overlayBlocksByPage, setOverlayBlocksByPage] = useState<
    Map<number, PaperOverlayBlock[]>
  >(() => new Map());
  const [overlayTranslatedPages, setOverlayTranslatedPages] = useState<Set<number>>(
    () => new Set()
  );
  const [overlayActivePages, setOverlayActivePages] = useState<Set<number>>(
    () => new Set()
  );
  const [overlayRunning, setOverlayRunning] = useState(false);
  const [peekingKeyHeld, setPeekingKeyHeld] = useState(false);
  const [peekingBtnHeld, setPeekingBtnHeld] = useState(false);
  const peekingOriginal = peekingKeyHeld || peekingBtnHeld;
  const [activeOverlayBlockId, setActiveOverlayBlockId] = useState<string | undefined>();
  const [overflowHover, setOverflowHover] = useState<OverflowHoverPayload | null>(null);

  const overlayRunTokenRef = useRef(0);
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const bilibiliModelRef = useRef(bilibiliModel);
  bilibiliModelRef.current = bilibiliModel;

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

  // Step cleanly to previous/next sentence in the current paragraph
  const stepSentence = useCallback(
    (delta: -1 | 1) => {
      if (
        !dockState?.sentenceGroup ||
        dockState.sentenceIndex === undefined
      ) {
        return;
      }
      const nextIdx = dockState.sentenceIndex + delta;
      const items = dockState.sentenceGroup.items;
      if (nextIdx < 0 || nextIdx >= items.length) return;
      const nextItem = items[nextIdx];
      setActiveHighlights([{ page: dockState.sentenceGroup.page, rects: nextItem.rects }]);
      triggerDockTranslation({
        text: nextItem.text,
        page: dockState.sentenceGroup.page,
        rects: nextItem.rects,
        region: dockState.sentenceGroup.region,
        isSentence: true,
        segments: [
          {
            text: nextItem.text,
            page: dockState.sentenceGroup.page,
            rects: nextItem.rects,
          },
        ],
        stitchedLabel: nextItem.stitchedLabel,
        sentenceGroup: dockState.sentenceGroup,
        sentenceIndex: nextIdx,
      });
    },
    [dockState, triggerDockTranslation]
  );

  // Keyboard shortcuts: Cmd+/-/0 zoom, Cmd+F find, ArrowUp/Down for sentence stepping
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (hidden) return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      const inInput = tag === 'input' || tag === 'textarea' || tag === 'select';

      if (e.key === 'Alt') {
        setPeekingKeyHeld(true);
        setOverflowHover(null);
      }

      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        setOverlayEnabled((v) => !v);
        return;
      }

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
  }, [hidden, dockState, stepSentence]);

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
      setReturnPage(null);
      overlayRunTokenRef.current++;
      setOverlayEnabled(false);
      setHasSavedOverlay(Boolean(paper.hasOverlay));
      setOverlayBlocksByPage(new Map());
      setOverlayTranslatedPages(new Set());
      setOverlayActivePages(new Set());
      setOverlayRunning(false);
      setActiveOverlayBlockId(undefined);
      setOverflowHover(null);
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
        programmaticScrollUntilRef.current = Date.now() + 450;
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
    [pdfDoc]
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
    if ((node as HTMLElement | null)?.closest('.fulltext-overlay-layer')) {
      // Preserve native text selection inside Chinese overlay blocks for Cmd+C copying
      return;
    }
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

  // Viewport-first (P0 currentPage -> P1 adjacent -> P2 remaining) full-text overlay scheduler.
  // Caps concurrent MCP batches at 2 to strictly respect Antigravity's 24-call host limit.
  useEffect(() => {
    if (!overlayEnabled || !pdfDoc) {
      overlayRunTokenRef.current++;
      setOverlayRunning(false);
      setOverlayActivePages(new Set());
      setOverflowHover(null);
      return;
    }

    const token = ++overlayRunTokenRef.current;
    const doc = pdfDoc;
    const totalPages = doc.numPages;
    const desiredLayoutSource: 'local' | 'paddle' =
      layout && layout.regions.length > 0 ? 'paddle' : 'local';

    let firstErrorNotified = false;

    const runScheduler = async () => {
      setOverlayRunning(true);
      const blocksMap = new Map<number, PaperOverlayBlock[]>();
      const completedPages = new Set<number>();
      const knownSliceIds = new Set<string>();

      try {
        const res = await bridge.callTool<{ overlay: PaperOverlayDocument | null }>(
          'app_get_paper_overlay',
          { paper_id: paper.paperId }
        );
        if (overlayRunTokenRef.current !== token) return;

        const persisted = res.overlay;
        if (persisted && persisted.blocks.length > 0) {
          setHasSavedOverlay(true);
        }

        if (persisted && persisted.layoutSource === desiredLayoutSource) {
          for (const blk of persisted.blocks) {
            const list = blocksMap.get(blk.page) || [];
            list.push(blk);
            blocksMap.set(blk.page, list);
            knownSliceIds.add(blk.id);
          }
          for (const p of persisted.translatedPages || []) {
            if (p >= 1 && p <= totalPages) completedPages.add(p);
          }
          setOverlayBlocksByPage(new Map(blocksMap));
          setOverlayTranslatedPages(new Set(completedPages));
        } else {
          // Layout upgraded (e.g. local -> paddle): server retains translationMap for fast re-mapping
          setOverlayBlocksByPage(new Map());
          setOverlayTranslatedPages(new Set());
        }
      } catch {
        // Proceed with fresh extraction if no persisted overlay exists
      }

      if (overlayRunTokenRef.current !== token) return;
      if (completedPages.size >= totalPages) {
        setOverlayRunning(false);
        setOverlayActivePages(new Set());
        return;
      }

      const inFlightPages = new Set<number>();
      const inFlightSliceIds = new Set<string>();
      const failedPages = new Set<number>();
      const extractedCache = new Map<number, Promise<PageOverlayExtractionResult>>();

      const getExtractedPage = (p: number): Promise<PageOverlayExtractionResult> => {
        const hit = extractedCache.get(p);
        if (hit) return hit;
        const job = extractSinglePageOverlay({
          pdfDoc: doc,
          pageNum: p,
          layout,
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
        setHasSavedOverlay(true);
      };

      const BATCH_SIZE = 7;
      const WORKER_COUNT = 2;

      const workerLoop = async () => {
        while (overlayRunTokenRef.current === token) {
          const pageNum = pickHighestPriorityPage();
          if (pageNum === null) break;

          inFlightPages.add(pageNum);
          setOverlayActivePages(new Set(inFlightPages));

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

            let pageHadError = false;
            for (let start = 0; start < pendingUnits.length; start += BATCH_SIZE) {
              if (overlayRunTokenRef.current !== token) break;
              const chunk = pendingUnits.slice(start, start + BATCH_SIZE);
              const chunkSliceIds: string[] = [];
              for (const u of chunk) {
                for (const s of u.slices) {
                  inFlightSliceIds.add(s.id);
                  chunkSliceIds.push(s.id);
                }
              }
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
                  items: chunk.map((u) => ({
                    logical_id: u.logicalId,
                    text: u.text,
                    kind: u.kind,
                    slices: u.slices.map((s) => ({
                      id: s.id,
                      page: s.page,
                      order: s.order,
                      bbox: s.bbox,
                      avg_line_height: s.avgLineHeight,
                      source_text: s.sourceText,
                      region_id: s.regionId,
                    })),
                  })),
                });
              } finally {
                for (const id of chunkSliceIds) {
                  inFlightSliceIds.delete(id);
                }
              }

              if (overlayRunTokenRef.current !== token) break;
              mergeIncomingBlocks(batchRes.blocks || []);
              if (batchRes.errors && batchRes.errors.length > 0) {
                pageHadError = true;
                if (!firstErrorNotified) {
                  firstErrorNotified = true;
                  onToast(`部分段落翻译暂未完成：${batchRes.errors[0].error}`);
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
      }
    };

    void runScheduler();
    return () => {
      overlayRunTokenRef.current++;
    };
  }, [overlayEnabled, pdfDoc, layout, paper.paperId, bridge, onToast]);

  const handleRetranslateCurrentOverlayPage = useCallback(async () => {
    if (!pdfDoc || !overlayEnabled) return;
    const pageNum = currentPage;
    const desiredLayoutSource: 'local' | 'paddle' =
      layout && layout.regions.length > 0 ? 'paddle' : 'local';

    setOverlayActivePages((prev) => new Set(prev).add(pageNum));
    try {
      const neighbors: PageOverlayExtractionResult[] = [
        await extractSinglePageOverlay({ pdfDoc, pageNum, layout }),
      ];
      if (pageNum < pdfDoc.numPages) {
        neighbors.push(
          await extractSinglePageOverlay({ pdfDoc, pageNum: pageNum + 1, layout })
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
            force_refresh: true,
            ...(start === 0 ? { replace_pages: [pageNum] } : {}),
            items: chunk.map((u) => ({
              logical_id: u.logicalId,
              text: u.text,
              kind: u.kind,
              slices: u.slices.map((s) => ({
                id: s.id,
                page: s.page,
                order: s.order,
                bbox: s.bbox,
                avg_line_height: s.avgLineHeight,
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
  }, [pdfDoc, overlayEnabled, currentPage, layout, bridge, paper.paperId, bilibiliModel, onToast]);

  const handleClickOverlayBlock = useCallback(
    (blk: PaperOverlayBlock, shiftKey: boolean) => {
      const shouldAppend = Boolean((appendMode || shiftKey) && dockState);
      if (shouldAppend) {
        appendSegmentIntoDock({
          text: blk.sourceText,
          page: blk.page,
          rects: [blk.bbox],
        });
        return;
      }

      const region = blk.regionId ? regionsById.get(blk.regionId) : undefined;
      const sourceText = blk.fullLogicalSource || blk.sourceText;
      const translationText = blk.fullLogicalTranslation || blk.translation;
      const translateRes: TranslateResult = {
        translation: translationText,
        providerUsed: blk.providerUsed || '全文译',
        sourceText,
        targetLang: 'zh-CN',
        cached: true,
      };

      translateCacheRef.current.set(
        `${bilibiliModel}::${sourceText.replace(/\s+/g, ' ').trim()}`,
        translateRes
      );

      setActiveOverlayBlockId(blk.id);
      setSelectedRegionId(region?.id);
      setActiveHighlights([{ page: blk.page, rects: [blk.bbox] }]);
      setDockState({
        text: sourceText,
        page: blk.page,
        rects: [blk.bbox],
        region,
        isSentence: false,
        segments: [{ text: sourceText, page: blk.page, rects: [blk.bbox] }],
        stitchedLabel: blk.fullLogicalSource ? '已拼接跨栏/跨页完整段' : undefined,
        translating: false,
        result: translateRes,
      });
    },
    [appendMode, dockState, appendSegmentIntoDock, regionsById, bilibiliModel]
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
          const block = extractClickedParagraphBlock({ pageEl, clientX, clientY });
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

      // clickMode === 'sentence': calm, zero-jump click -> gray highlight + auto-translate in fixed bottom dock
      const res = extractClickedSentenceGroup({
        pageEl,
        pageNum,
        clientX,
        clientY,
        region: region || undefined,
        regionsById,
      });

      if (res) {
        const item = res.group.items[res.activeIndex];
        if (shouldAppend) {
          appendSegmentIntoDock({ text: item.text, page: pageNum, rects: item.rects });
          return;
        }
        setSelectedRegionId(undefined);
        setActiveHighlights([{ page: pageNum, rects: item.rects }]);
        triggerDockTranslation({
          text: item.text,
          page: pageNum,
          rects: item.rects,
          region: region || undefined,
          isSentence: true,
          segments: [{ text: item.text, page: pageNum, rects: item.rects }],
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

  const askAntigravity = async (
    target: { page: number; text: string; region?: PaperRegion; isSentence?: boolean },
    promptPrefix = '请结合论文上下文，用中文清晰解释以下内容的核心含义、图表结论或公式逻辑：',
    targetMode: 'current' | 'new' = 'current'
  ) => {
    try {
      const tag =
        !target.isSentence && target.region?.label ? ` / ${target.region.label}` : '';
      const msg = `${promptPrefix}\n\n来源：《${paper.title}》（\`${paper.paperId}#p${target.page}\`${tag}）\n> ${target.text}`;
      await bridge.sendMessageToChat(msg, { target: targetMode });
      onToast(targetMode === 'new' ? '已在新会话发给反重力' : '已发送到反重力对话');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDockAskSubmit = async (
    questionText: string,
    route: 'auto' | 'current' | 'new' | 'local' = 'auto'
  ) => {
    if (!dockState) return;
    const q = questionText.trim();
    if (!q) return;
    const quote: PaperChatQuote = {
      page: dockState.page,
      text: dockState.text,
      regionId: dockState.region?.id,
      regionLabel: dockState.region?.label,
      isWord: dockState.isWord,
    };
    setDockQuestion('');
    if (route === 'local' || (route === 'auto' && !caps.canSendMessage)) {
      onAskPaperChat?.(q, quote);
      return;
    }
    await askAntigravity(dockState, q, route === 'new' ? 'new' : 'current');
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

          {paper.hasPdf && (
            <div className="overlay-toolbar-group">
              <button
                type="button"
                className={`btn btn-sm ${overlayEnabled ? 'btn-primary' : 'btn-ghost'}`}
                disabled={!pdfDoc}
                onClick={() => setOverlayEnabled((v) => !v)}
                title={
                  overlayEnabled
                    ? '关闭全文中文覆盖层，恢复原版英文 PDF（快捷键 Cmd+Shift+Y）'
                    : hasSavedOverlay
                      ? '开启一键全文中文覆盖（已有本地持久化译文，0 秒即显；快捷键 Cmd+Shift+Y）'
                      : '开启一键全文中文覆盖：按原排版盖住英文，自动保护图表/三线表/公式（快捷键 Cmd+Shift+Y）'
                }
              >
                {overlayEnabled && overlayRunning ? (
                  <Loader2 size={12} className="spin" />
                ) : (
                  <Languages size={13} />
                )}
                <span>
                  {overlayEnabled
                    ? overlayRunning && pdfDoc
                      ? `全文译 ${overlayTranslatedPages.size}/${pdfDoc.numPages}`
                      : '全文译 ✓'
                    : '全文译'}
                </span>
                {!overlayEnabled && hasSavedOverlay && (
                  <span className="overlay-cached-dot" title="已保存本地全文译文" />
                )}
              </button>

              {overlayEnabled && (
                <>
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
                </>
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
          onWheel={() => {
            programmaticScrollUntilRef.current = 0;
          }}
          onTouchStart={() => {
            programmaticScrollUntilRef.current = 0;
          }}
          onPointerDown={() => {
            programmaticScrollUntilRef.current = 0;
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
                  overlayEnabled={overlayEnabled}
                  overlayBlocks={overlayBlocksByPage.get(pageNum) || []}
                  isTranslatingOverlayPage={overlayActivePages.has(pageNum)}
                  peekingOriginal={peekingOriginal}
                  activeOverlayBlockId={activeOverlayBlockId}
                  onSelectMark={handleClickExistingMark}
                  onClickOverlayBlock={handleClickOverlayBlock}
                  onHoverOverlayOverflow={setOverflowHover}
                  onClickPagePoint={handleClickPagePoint}
                  onDoubleClickWord={handleDoubleClickWord}
                />
              ))}
            </div>
          )}
        </div>
      </div>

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
            <span>单击段落可在底部栏对照英文原文</span>
          </div>
          <div>{overflowHover.block.translation}</div>
        </div>
      )}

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
                    disabled={dockState.sentenceIndex <= 0}
                    onClick={() => stepSentence(-1)}
                    title="上一句 (↑)"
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
                      dockState.sentenceGroup.items.length - 1
                    }
                    onClick={() => stepSentence(1)}
                    title="下一句 (↓)"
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
                <>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() =>
                      askAntigravity(
                        dockState,
                        '请结合论文上下文，深入解读这句话的科研含义、专业术语与隐含逻辑：',
                        'current'
                      )
                    }
                    title="发给当前反重力对话深挖"
                  >
                    <Sparkles size={12} /> 问反重力
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() =>
                      askAntigravity(
                        dockState,
                        '请结合论文上下文，深入解读这句话的科研含义、专业术语与隐含逻辑：',
                        'new'
                      )
                    }
                    title="在新会话中发给反重力（推荐：避免超长旧会话膨胀）"
                  >
                    <MessageSquarePlus size={12} /> 新会话
                  </button>
                </>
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

          {/* Inline Quick-Ask Bar: Ask your own question right where you are reading */}
          <div className="sentence-dock-askbar">
            <div className="dock-quick-chips">
              {(dockState.region &&
              (dockState.region.kind === 'figure' || dockState.region.kind === 'table')
                ? [
                    ['解读数据', '解读这个图/表的关键数据变化与核心结论'],
                    ['对比方法', '对比这里各组/基线方法的差异与优劣'],
                    ['找局限', '指出这个图/表实验设计或证据上的潜在局限'],
                  ]
                : [
                    ['解释逻辑', '结合上下文用直白中文解释这句话的因果逻辑与核心含义'],
                    ['拆解术语', '解释这里的关键专业术语/公式符号在本研究中的具体含义'],
                    ['原文依据', '核对这句话在论文中的实验或理论依据，附页码引用'],
                  ]
              ).map(([label, prompt]) => (
                <button
                  key={label}
                  type="button"
                  className="dock-quick-chip"
                  onClick={() => void handleDockAskSubmit(prompt, 'auto')}
                >
                  {label}
                </button>
              ))}
            </div>
            <form
              className="dock-ask-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleDockAskSubmit(dockQuestion, 'auto');
              }}
            >
              <input
                className="input dock-ask-input"
                value={dockQuestion}
                onChange={(e) => setDockQuestion(e.target.value)}
                placeholder={
                  caps.canSendMessage
                    ? '围绕此处输入你的问题…（Enter 发反重力）'
                    : '围绕此处输入你的问题…（Enter 在右侧 AI 对话回答）'
                }
              />
              {caps.canSendMessage ? (
                <>
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={!dockQuestion.trim()}
                    title="发送到当前反重力对话"
                  >
                    <Send size={12} /> 发送
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!dockQuestion.trim()}
                    onClick={() => void handleDockAskSubmit(dockQuestion, 'new')}
                    title="开启全新反重力会话提问（避免长会话膨胀）"
                  >
                    <MessageSquarePlus size={12} /> 新会话
                  </button>
                </>
              ) : (
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={!dockQuestion.trim()}
                  title="在右侧 AI 对话栏中基于本文回答"
                >
                  <Sparkles size={12} /> 问 AI
                </button>
              )}
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
