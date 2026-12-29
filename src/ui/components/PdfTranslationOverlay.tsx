import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { MarkRect, PaperOverlayBlock } from '../../shared/types';
import { estimateInitialOverlayTypography } from '../../shared/overlay-layout';

interface SampledBoxPalette {
  bg: string;
  fg: string;
  isDarkBg: boolean;
}

const DEFAULT_PALETTE: SampledBoxPalette = {
  bg: '#ffffff',
  fg: '#111827',
  isDarkBg: false,
};

/**
 * Sample 16 perimeter pixels around `bbox` on the rendered PDF `<canvas>` so
 * shaded medical journal callout boxes (e.g. Lancet / Circulation blue Summary boxes)
 * receive their exact background tint instead of a jarring white patch.
 */
function sampleCanvasPaperPalette(
  canvas: HTMLCanvasElement | null,
  bbox: MarkRect
): SampledBoxPalette {
  if (!canvas || canvas.width < 8 || canvas.height < 8) {
    return DEFAULT_PALETTE;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) || canvas.getContext('2d');
  if (!ctx) return DEFAULT_PALETTE;

  const cw = canvas.width;
  const ch = canvas.height;
  const x0 = Math.max(0, Math.min(cw - 1, Math.round(bbox.x * cw) - 2));
  const y0 = Math.max(0, Math.min(ch - 1, Math.round(bbox.y * ch) - 2));
  const x1 = Math.max(0, Math.min(cw - 1, Math.round((bbox.x + bbox.w) * cw) + 2));
  const y1 = Math.max(0, Math.min(ch - 1, Math.round((bbox.y + bbox.h) * ch) + 2));

  const coords: Array<[number, number]> = [
    [x0, y0],
    [Math.round((x0 + x1) * 0.25), y0],
    [Math.round((x0 + x1) * 0.5), y0],
    [Math.round((x0 + x1) * 0.75), y0],
    [x1, y0],
    [x0, y1],
    [Math.round((x0 + x1) * 0.25), y1],
    [Math.round((x0 + x1) * 0.5), y1],
    [Math.round((x0 + x1) * 0.75), y1],
    [x1, y1],
    [x0, Math.round((y0 + y1) * 0.33)],
    [x0, Math.round((y0 + y1) * 0.67)],
    [x1, Math.round((y0 + y1) * 0.33)],
    [x1, Math.round((y0 + y1) * 0.67)],
  ];

  const samples: Array<{ r: number; g: number; b: number; lum: number }> = [];

  try {
    for (const [sx, sy] of coords) {
      const px = ctx.getImageData(sx, sy, 1, 1).data;
      if (px[3] < 32) continue;
      const r = px[0];
      const g = px[1];
      const b = px[2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      samples.push({ r, g, b, lum });
    }
  } catch {
    return DEFAULT_PALETTE;
  }

  if (samples.length === 0) return DEFAULT_PALETTE;

  // Sort ascending by luminance and pick ~75th percentile so stray dark glyph edges are ignored
  samples.sort((a, b) => a.lum - b.lum);
  const pick = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.75))];
  const isDarkBg = pick.lum < 128;

  return {
    bg: `rgb(${pick.r}, ${pick.g}, ${pick.b})`,
    fg: isDarkBg ? '#f8fafc' : '#111827',
    isDarkBg,
  };
}

export interface OverflowHoverPayload {
  block: PaperOverlayBlock;
  anchorRect: DOMRect;
  palette: SampledBoxPalette;
}

interface OverlayBlockItemProps {
  block: PaperOverlayBlock;
  palette: SampledBoxPalette;
  pageDims: { w: number; h: number };
  isActive: boolean;
  onClickBlock: (block: PaperOverlayBlock, shiftKey: boolean) => void;
  onHoverOverflow: (payload: OverflowHoverPayload | null) => void;
}

const OverlayBlockItem: React.FC<OverlayBlockItemProps> = React.memo(
  ({ block, palette, pageDims, isActive, onClickBlock, onHoverOverflow }) => {
    const boxRef = useRef<HTMLDivElement>(null);
    const pointerDownRef = useRef<{ x: number; y: number } | null>(null);

    const initialFit = useMemo(
      () =>
        estimateInitialOverlayTypography({
          bbox: block.bbox,
          avgLineHeight: block.avgLineHeight,
          kind: block.kind,
          translationLength: block.translation.length,
          pageWidthPx: pageDims.w,
          pageHeightPx: pageDims.h,
        }),
      [
        block.bbox,
        block.avgLineHeight,
        block.kind,
        block.translation.length,
        pageDims.w,
        pageDims.h,
      ]
    );

    const [fontSize, setFontSize] = useState(initialFit.fontSizePx);
    const [lineHeight, setLineHeight] = useState(initialFit.lineHeight);
    const [isOverflowing, setIsOverflowing] = useState(false);

    useLayoutEffect(() => {
      setFontSize(initialFit.fontSizePx);
      setLineHeight(initialFit.lineHeight);
      setIsOverflowing(false);
    }, [
      initialFit.fontSizePx,
      initialFit.lineHeight,
      block.translation,
      pageDims.w,
      pageDims.h,
    ]);

    // Stage-2 micro-fit against real DOM scrollHeight (down to 82% readable floor)
    useLayoutEffect(() => {
      const el = boxRef.current;
      if (!el) return;
      const clientH = el.clientHeight;
      const scrollH = el.scrollHeight;
      if (clientH <= 0 || scrollH <= clientH + 2) {
        if (isOverflowing) setIsOverflowing(false);
        return;
      }

      if (lineHeight > 1.23) {
        setLineHeight(1.22);
        return;
      }

      if (fontSize > initialFit.minFontSizePx + 0.25) {
        const ratio = Math.sqrt(clientH / Math.max(1, scrollH)) * 0.97;
        const nextFont = Number(
          Math.max(initialFit.minFontSizePx, fontSize * ratio).toFixed(2)
        );
        if (nextFont < fontSize - 0.15) {
          setFontSize(nextFont);
          return;
        }
      }

      // Still slightly taller at 82% floor -> clamp cleanly and enable hover card expansion
      if (!isOverflowing) {
        setIsOverflowing(true);
      }
    }, [
      fontSize,
      lineHeight,
      initialFit.minFontSizePx,
      isOverflowing,
      block.translation,
      pageDims.w,
      pageDims.h,
    ]);

    const handleMouseEnter = () => {
      if (!isOverflowing || !boxRef.current) return;
      onHoverOverflow({
        block,
        anchorRect: boxRef.current.getBoundingClientRect(),
        palette,
      });
    };

    const handleMouseLeave = () => {
      if (!isOverflowing) return;
      onHoverOverflow(null);
    };

    const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
      pointerDownRef.current = { x: e.clientX, y: e.clientY };
    };

    const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      e.stopPropagation();
      const down = pointerDownRef.current;
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) {
        return;
      }
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
        // Allow user to freely drag-select & Cmd+C copy Chinese text without triggering dock jump
        return;
      }
      onClickBlock(block, e.shiftKey);
    };

    return (
      <div
        ref={boxRef}
        className={`overlay-block kind-${block.kind}${isActive ? ' active' : ''}${
          isOverflowing ? ' has-overflow' : ''
        }`}
        style={{
          left: `calc(${block.bbox.x * 100}% - 1.5px)`,
          top: `calc(${block.bbox.y * 100}% - 1px)`,
          width: `calc(${block.bbox.w * 100}% + 3px)`,
          height: `calc(${block.bbox.h * 100}% + 2px)`,
          backgroundColor: palette.bg,
          color: palette.fg,
          fontSize: `${fontSize}px`,
          lineHeight,
        }}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        title={
          isOverflowing
            ? undefined
            : '单击在底部精读栏对照英文原文 / 加高亮 / 记笔记（按住 Option 键透视底下原英文）'
        }
      >
        <span className="overlay-block-text">{block.translation}</span>
        {isOverflowing && (
          <span
            className="overlay-overflow-indicator"
            style={{
              background: `linear-gradient(90deg, transparent, ${palette.bg} 42%)`,
              color: palette.isDarkBg ? '#cbd5e1' : '#475569',
            }}
          >
            ⋯
          </span>
        )}
      </div>
    );
  }
);

export interface PdfTranslationOverlayProps {
  blocks: PaperOverlayBlock[];
  isTranslatingPage: boolean;
  peekingOriginal: boolean;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  canvasReadyVersion: number;
  pageDims: { w: number; h: number };
  activeBlockId?: string;
  onClickBlock: (block: PaperOverlayBlock, shiftKey: boolean) => void;
  onHoverOverflow: (payload: OverflowHoverPayload | null) => void;
}

export const PdfTranslationOverlay: React.FC<PdfTranslationOverlayProps> = React.memo(
  ({
    blocks,
    isTranslatingPage,
    peekingOriginal,
    canvasRef,
    canvasReadyVersion,
    pageDims,
    activeBlockId,
    onClickBlock,
    onHoverOverflow,
  }) => {
    const [palettesById, setPalettesById] = useState<Map<string, SampledBoxPalette>>(
      () => new Map()
    );

    useEffect(() => {
      if (blocks.length === 0 || canvasReadyVersion <= 0) return;
      const canvas = canvasRef.current;
      if (!canvas || canvas.width < 8) return;

      const next = new Map<string, SampledBoxPalette>();
      for (const b of blocks) {
        next.set(b.id, sampleCanvasPaperPalette(canvas, b.bbox));
      }
      setPalettesById(next);
    }, [blocks, canvasRef, canvasReadyVersion]);

    if (blocks.length === 0 && !isTranslatingPage) {
      return null;
    }

    return (
      <div
        className={`fulltext-overlay-layer${peekingOriginal ? ' is-peeking' : ''}`}
      >
        {isTranslatingPage && blocks.length === 0 && (
          <div className="overlay-page-loading-pill">
            <Loader2 size={11} className="spin" />
            <span>正在翻译本页…</span>
          </div>
        )}

        {blocks.map((blk) => (
          <OverlayBlockItem
            key={blk.id}
            block={blk}
            palette={palettesById.get(blk.id) || DEFAULT_PALETTE}
            pageDims={pageDims}
            isActive={activeBlockId === blk.id}
            onClickBlock={onClickBlock}
            onHoverOverflow={onHoverOverflow}
          />
        ))}
      </div>
    );
  }
);
