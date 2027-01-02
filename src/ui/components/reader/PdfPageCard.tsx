import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { ArrowUpRight, Undo2 } from 'lucide-react';
import type {
  MarkRect,
  OverlayFontFamily,
  PaperMark,
  PaperOverlayBlock,
  PaperRegion,
} from '../../../shared/types';
import { formatFigureDisplayLabel } from '../../../shared/figure-label';
import {
  extractClickedSentenceGroup,
  extractClickedWord,
} from '../../lib/sentence';
import {
  computePageMarginRefAnchors,
  type VisualRefTarget,
} from '../../lib/visualRefs';
import {
  PdfTranslationOverlay,
  type OverflowHoverPayload,
  type OverlayFailedMarker,
  type OverlayPendingMarker,
  type OverlaySentenceSelection,
  type ResolvedPaperTheme,
  type SourcePeekPayload,
} from '../PdfTranslationOverlay';

export type ClickSelectMode = 'word' | 'sentence' | 'paragraph' | 'off';

export const KIND_LABEL: Record<PaperRegion['kind'], string> = {
  paragraph: '段落',
  heading: '标题',
  figure: '图',
  table: '表',
  formula: '公式',
  caption: '题注',
  other: '区块',
};

// Cache PDF.js getTextContent() per (doc, pageNum) so resizes/zooms never re-parse streams
const pageTextContentCache = new WeakMap<
  pdfjsLib.PDFDocumentProxy,
  Map<number, Promise<unknown>>
>();

export function getCachedPageTextContent(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  page: pdfjsLib.PDFPageProxy,
  pageNum: number
): Promise<unknown> {
  let docMap = pageTextContentCache.get(pdfDoc);
  if (!docMap) {
    docMap = new Map();
    pageTextContentCache.set(pdfDoc, docMap);
  }
  const hit = docMap.get(pageNum);
  if (hit) return hit;
  const job = page.getTextContent();
  docMap.set(pageNum, job);
  return job;
}

export interface PdfPageCardProps {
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
  pulsingTargetBbox?: MarkRect;
  pulsingTargetNonce?: number;
  jumpBackAnchor?: { fromPage: number; targetBbox: MarkRect };
  visualRefTargets?: Map<string, VisualRefTarget>;
  overlayEnabled?: boolean;
  overlayBlocks?: PaperOverlayBlock[];
  overlayPendingMarkers?: OverlayPendingMarker[];
  overlayFailedMarkers?: OverlayFailedMarker[];
  isTranslatingOverlayPage?: boolean;
  peekingOriginal?: boolean;
  activeOverlayBlockId?: string;
  pairedHoverBlockId?: string | null;
  pairedHoverBbox?: MarkRect | null;
  paperTheme?: ResolvedPaperTheme;
  documentBodyLineHeight?: number;
  overlayFontFamily?: OverlayFontFamily;
  overlayFontScale?: number;
  onSelectMark?: (mark: PaperMark) => void;
  onSelectOverlaySentence?: (selection: OverlaySentenceSelection) => void;
  onHoverOverlayOverflow?: (payload: OverflowHoverPayload | null) => void;
  onHoverOverlayBlockId?: (blockId: string | null) => void;
  onPeekOverlaySource?: (payload: SourcePeekPayload) => void;
  onRetryOverlayUnit?: (logicalId: string) => void;
  onJumpToVisualRef?: (
    fromPage: number,
    target: VisualRefTarget,
    sourceBbox: MarkRect
  ) => void;
  onJumpBackFromTarget?: () => void;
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

export const PdfPageCard: React.FC<PdfPageCardProps> = React.memo(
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
    pulsingTargetBbox,
    pulsingTargetNonce,
    jumpBackAnchor,
    visualRefTargets,
    overlayEnabled = false,
    overlayBlocks = [],
    overlayPendingMarkers = [],
    overlayFailedMarkers = [],
    isTranslatingOverlayPage = false,
    peekingOriginal = false,
    activeOverlayBlockId,
    pairedHoverBlockId,
    pairedHoverBbox,
    paperTheme = 'white',
    documentBodyLineHeight,
    overlayFontFamily = 'serif',
    overlayFontScale = 1.0,
    onSelectMark,
    onSelectOverlaySentence,
    onHoverOverlayOverflow,
    onHoverOverlayBlockId,
    onPeekOverlaySource,
    onRetryOverlayUnit,
    onJumpToVisualRef,
    onJumpBackFromTarget,
    onClickPagePoint,
    onDoubleClickWord,
  }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const figureProtectCanvasRef = useRef<HTMLCanvasElement>(null);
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
    const baseDimsRef = useRef<{ w: number; h: number } | null>(null);
    const renderedScaleRef = useRef<number>(0);

    // Keep container & canvas CSS dimensions immediately synced on scale change so
    // the previous rendered frame stretches smoothly with ZERO white flash.
    useEffect(() => {
      if (!baseDimsRef.current) return;
      const w = Math.round(baseDimsRef.current.w * scale);
      const h = Math.round(baseDimsRef.current.h * scale);
      setDims({ w, h });
      const canvas = canvasRef.current;
      if (canvas && canvas.width > 0) {
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
      }
      const fgCanvas = figureProtectCanvasRef.current;
      if (fgCanvas && fgCanvas.width > 0) {
        fgCanvas.style.width = `${w}px`;
        fgCanvas.style.height = `${h}px`;
      }
    }, [scale]);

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
        const baseVp = page.getViewport({ scale: 1 });
        baseDimsRef.current = { w: baseVp.width, h: baseVp.height };

        const viewport = page.getViewport({ scale });
        const targetW = Math.round(viewport.width);
        const targetH = Math.round(viewport.height);
        setDims({ w: targetW, h: targetH });

        const canvas = canvasRef.current;
        const textLayerDiv = textLayerRef.current;
        if (!canvas || !textLayerDiv) return;

        if (!inRange) {
          if (canvas.width !== 0) {
            canvas.width = 0;
            canvas.height = 0;
            renderedScaleRef.current = 0;
            textLayerDiv.innerHTML = '';
          }
          return;
        }

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const pixelW = Math.floor(viewport.width * dpr);
        const pixelH = Math.floor(viewport.height * dpr);

        // Stretch existing visible frame smoothly while rendering crisp new frame offscreen
        if (canvas.width > 0) {
          canvas.style.width = `${viewport.width}px`;
          canvas.style.height = `${viewport.height}px`;
        }

        // Double-buffered offscreen canvas prevents blank white flicker during resize/zoom
        const offscreen = document.createElement('canvas');
        offscreen.width = pixelW;
        offscreen.height = pixelH;
        const offCtx = offscreen.getContext('2d');
        if (!offCtx) return;
        offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

        renderTask = page.render({ canvas: offscreen, canvasContext: offCtx, viewport });
        try {
          await renderTask.promise;
        } catch {
          return;
        }
        if (cancelled) return;

        // Atomic 1-frame blit onto visible canvas (zero blank frame)
        canvas.width = pixelW;
        canvas.height = pixelH;
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.drawImage(offscreen, 0, 0);
        }
        renderedScaleRef.current = scale;
        setCanvasReadyVersion((v) => v + 1);

        const textContent = await getCachedPageTextContent(pdfDoc, page, pageNum);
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
          const frag = document.createElement('div');
          frag.style.setProperty('--total-scale-factor', String(viewport.scale));
          frag.style.setProperty('--scale-factor', String(viewport.scale));
          const tl = new TextLayerCtor({
            textContentSource: textContent,
            container: frag,
            viewport,
          });
          textLayerInstance = tl;
          try {
            await tl.render();
          } catch {
            return;
          }
          if (cancelled) return;
          textLayerDiv.style.setProperty('--total-scale-factor', String(viewport.scale));
          textLayerDiv.style.setProperty('--scale-factor', String(viewport.scale));
          textLayerDiv.replaceChildren(...Array.from(frag.childNodes));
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

    const figureRegions = useMemo(
      () => regions.filter((r) => r.kind === 'figure' && r.bbox.w > 0.02 && r.bbox.h > 0.02),
      [regions]
    );

    // Dark-mode true-color figure protection: copy un-inverted raw pixels for PaddleOCR figure boxes
    useEffect(() => {
      const dst = figureProtectCanvasRef.current;
      const src = canvasRef.current;
      if (!dst) return;
      if (
        paperTheme !== 'dark' ||
        !inRange ||
        canvasReadyVersion <= 0 ||
        figureRegions.length === 0 ||
        !src ||
        src.width < 8 ||
        src.height < 8
      ) {
        if (dst.width !== 0) {
          dst.width = 0;
          dst.height = 0;
        }
        return;
      }

      dst.width = src.width;
      dst.height = src.height;
      dst.style.width = src.style.width;
      dst.style.height = src.style.height;
      const ctx = dst.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, dst.width, dst.height);
      for (const fg of figureRegions) {
        const sx = Math.max(0, Math.floor(fg.bbox.x * src.width));
        const sy = Math.max(0, Math.floor(fg.bbox.y * src.height));
        const sw = Math.min(src.width - sx, Math.ceil(fg.bbox.w * src.width));
        const sh = Math.min(src.height - sy, Math.ceil(fg.bbox.h * src.height));
        if (sw > 4 && sh > 4) {
          ctx.drawImage(src, sx, sy, sw, sh, sx, sy, sw, sh);
        }
      }
    }, [paperTheme, inRange, canvasReadyVersion, figureRegions]);

    const marginRefAnchors = useMemo(() => {
      if (!inRange || !visualRefTargets || visualRefTargets.size === 0) return [];
      return computePageMarginRefAnchors({
        pageNum,
        pageRegions: regions,
        overlayEnabled,
        overlayBlocks,
        targetsByKey: visualRefTargets,
      });
    }, [inRange, pageNum, regions, overlayEnabled, overlayBlocks, visualRefTargets]);

    const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest('.margin-ref-chip, .target-jump-back-btn')) {
        if (hoveredRegionId) setHoveredRegionId(null);
        if (hoverPreviewRectsRef.current.length > 0) setHoverPreviewRects([]);
        return;
      }
      if (
        overlayEnabled &&
        !peekingOriginal &&
        targetEl?.closest('.overlay-block')
      ) {
        if (hoveredRegionId) setHoveredRegionId(null);
        if (hoverPreviewRectsRef.current.length > 0) setHoverPreviewRects([]);
        return;
      }
      if (clickMode === 'off' || (clickMode === 'paragraph' && regions.length === 0)) {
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

        // Cross-pane hover pairing in Compare mode (when hovering original left pane)
        if (!overlayEnabled && onHoverOverlayBlockId && overlayBlocks.length > 0) {
          const matchedBlk = overlayBlocks.find(
            (b) =>
              nx >= b.bbox.x - 0.005 &&
              nx <= b.bbox.x + b.bbox.w + 0.005 &&
              ny >= b.bbox.y - 0.005 &&
              ny <= b.bbox.y + b.bbox.h + 0.005
          );
          onHoverOverlayBlockId(matchedBlk ? matchedBlk.id : null);
        }

        const hit = regions.length > 0 ? hitTestRegion(regions, nx, ny) : null;
        if (!hit && (regions.length > 0 || clickMode === 'paragraph')) {
          setHoveredRegionId(null);
          if (hoverPreviewRectsRef.current.length > 0) setHoverPreviewRects([]);
          return;
        }
        const isVisualHit = Boolean(
          hit && (hit.kind === 'figure' || hit.kind === 'table' || hit.kind === 'formula')
        );

        if (hit && (isVisualHit || clickMode === 'paragraph')) {
          setHoveredRegionId(hit.id);
          if (hoverPreviewRectsRef.current.length > 0) setHoverPreviewRects([]);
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
            region: hit ?? undefined,
            regionsById,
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
          region: hit ?? undefined,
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
      if (!overlayEnabled && onHoverOverlayBlockId) onHoverOverlayBlockId(null);
    };

    const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
      pointerDownRef.current = { x: e.clientX, y: e.clientY };
    };

    const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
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
      const hit = clickMode !== 'off' && regions.length > 0 ? hitTestRegion(regions, nx, ny) : null;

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
        className={`pdf-page-wrapper paper-theme-${paperTheme}${
          hasHoverTarget ? ' hover-clickable' : ''
        }${overlayEnabled ? ' has-fulltext-overlay' : ''}`}
        data-page-num={pageNum}
        style={{ width: dims.w, height: dims.h }}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
      >
        <div className="pdf-page-number-badge">p.{pageNum}</div>
        <canvas ref={canvasRef} className="pdf-page-canvas" />
        {(paperTheme === 'beige' || paperTheme === 'green') && (
          <div className={`pdf-paper-tint-layer tint-${paperTheme}`} aria-hidden="true" />
        )}
        {paperTheme === 'dark' && figureRegions.length > 0 && (
          <canvas
            ref={figureProtectCanvasRef}
            className="pdf-dark-figure-protect"
            aria-hidden="true"
          />
        )}

        {/* Full-Text In-Place Chinese Overlay Layer (Two-Layer Split: Paper Backing z:3 + Crisp Text z:6) */}
        {overlayEnabled && inRange && onSelectOverlaySentence && onHoverOverlayOverflow && (
          <PdfTranslationOverlay
            blocks={overlayBlocks}
            visualRegions={regions.filter(
              (r) => r.kind === 'figure' || r.kind === 'table' || r.kind === 'formula'
            )}
            pendingMarkers={overlayPendingMarkers}
            failedMarkers={overlayFailedMarkers}
            isTranslatingPage={isTranslatingOverlayPage}
            peekingOriginal={peekingOriginal}
            paperTheme={paperTheme}
            clickMode={clickMode}
            documentBodyLineHeight={documentBodyLineHeight}
            overlayFontFamily={overlayFontFamily}
            overlayFontScale={overlayFontScale}
            canvasRef={canvasRef}
            canvasReadyVersion={canvasReadyVersion}
            pageDims={dims}
            activeBlockId={activeOverlayBlockId}
            pairedHoverBlockId={pairedHoverBlockId}
            onSelectSentence={onSelectOverlaySentence}
            onHoverRects={setHoverPreviewRects}
            onHoverBlockId={onHoverOverlayBlockId}
            onHoverOverflow={onHoverOverlayOverflow}
            onPeekSource={onPeekOverlaySource}
            onRetryFailedUnit={onRetryOverlayUnit}
          />
        )}

        {/* Compare Mode Cross-Pane Paired Highlight on Original Left Pane */}
        {!overlayEnabled && pairedHoverBbox && (
          <div
            className="compare-paired-highlight"
            style={{
              left: `${Math.max(0, pairedHoverBbox.x - 0.004) * 100}%`,
              top: `${Math.max(0, pairedHoverBbox.y - 0.003) * 100}%`,
              width: `${Math.min(1, pairedHoverBbox.w + 0.008) * 100}%`,
              height: `${Math.min(1, pairedHoverBbox.h + 0.006) * 100}%`,
            }}
          />
        )}

        {/* Unified Text-Side Margin Figure/Table Jump Chips (English + Chinese Overlay) */}
        {inRange && marginRefAnchors.length > 0 && onJumpToVisualRef && (
          <div className="margin-ref-layer">
            {marginRefAnchors.map((anchor) => (
              <div
                key={anchor.id}
                className={`margin-ref-group side-${anchor.side}`}
                style={{
                  top: `${anchor.y * 100}%`,
                  ...(anchor.side === 'left' ? { left: 4 } : { right: 4 }),
                }}
              >
                {anchor.refs.map((ref) => (
                  <button
                    key={`${anchor.id}-${ref.refKey}`}
                    type="button"
                    className="margin-ref-chip"
                    title={`跳转到 ${ref.label}（p.${ref.targetPage}）`}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onJumpToVisualRef(pageNum, ref, anchor.sourceBbox);
                    }}
                  >
                    <ArrowUpRight size={9} />
                    <span>{ref.shortLabel}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}

        {/* Pulse highlight frame for Figure/Table jump target or return-back source */}
        {pulsingTargetBbox && (
          <div
            key={`pulse-${pulsingTargetNonce || 0}`}
            className="visual-target-pulse"
            style={{
              left: `${Math.max(0, pulsingTargetBbox.x - 0.006) * 100}%`,
              top: `${Math.max(0, pulsingTargetBbox.y - 0.005) * 100}%`,
              width: `${Math.min(1, pulsingTargetBbox.w + 0.012) * 100}%`,
              height: `${Math.min(1, pulsingTargetBbox.h + 0.01) * 100}%`,
            }}
          />
        )}

        {/* Target-Anchored Return-Back Button beside jumped Figure/Table */}
        {jumpBackAnchor && onJumpBackFromTarget && (
          <button
            type="button"
            className="target-jump-back-btn"
            style={{
              top: `max(6px, calc(${Math.max(0.01, jumpBackAnchor.targetBbox.y) * 100}% - 26px))`,
              right: `max(8px, ${(1 - Math.min(0.98, jumpBackAnchor.targetBbox.x + jumpBackAnchor.targetBbox.w)) * 100}%)`,
            }}
            title={`返回原阅读位置（p.${jumpBackAnchor.fromPage}）`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onJumpBackFromTarget();
            }}
          >
            <Undo2 size={11} />
            <span>返回 p.{jumpBackAnchor.fromPage}</span>
          </button>
        )}

        {/* Highlight Marks Layer (renders overlayRects in Translated view, and English PDF rects in Original/Peek view) */}
        <div className="marks-layer">
          {marks.map((mk) => {
            const displayRects =
              overlayEnabled &&
              !peekingOriginal &&
              mk.overlayRects &&
              mk.overlayRects.length > 0
                ? mk.overlayRects
                : mk.rects;
            return displayRects.map((r, idx) => (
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
            ));
          })}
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
                      {rg.kind === 'figure'
                        ? formatFigureDisplayLabel(rg)
                        : rg.label || KIND_LABEL[rg.kind]}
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
