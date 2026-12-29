import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { MarkRect, PaperOverlayBlock } from '../../shared/types';
import { estimateInitialOverlayTypography } from '../../shared/overlay-layout';

export type ResolvedPaperTheme = 'white' | 'beige' | 'green' | 'dark';

interface SampledBoxPalette {
  bg: string;
  fg: string;
  isDarkBg: boolean;
}

const DEFAULT_PALETTE_BY_THEME: Record<ResolvedPaperTheme, SampledBoxPalette> = {
  white: { bg: '#ffffff', fg: '#1f2937', isDarkBg: false },
  beige: { bg: '#f5efe0', fg: '#2b251c', isDarkBg: false },
  green: { bg: '#e6f2e8', fg: '#1d2d22', isDarkBg: false },
  dark: { bg: '#1c1f26', fg: '#e5e7eb', isDarkBg: true },
};

const CAPTION_PREFIX_RE =
  /^((?:扩展数据|补充|附)?[图表]\s*[S]?\d+[A-Za-z]?(?:\s*[-–—]\s*\d+)?\s*[.:：|—–-]?|(?:Extended\s+Data\s+|Supplementary\s+|Supplemental\s+)?(?:Fig(?:ure)?\.?|Table|Tab\.?|Scheme|Box)\s*[S]?\d+[A-Za-z]?(?:\s*[-–—]\s*\d+)?\s*[.:：|—–-]?)\s*/i;

const STRUCTURED_LEAD_IN_RE =
  /^((?:研究)?(?:背景|目的|方法|结果|结论|意义|亮点|设计|对象|局限性|发现|展望)|(?:对象|材料|患者)与方法|背景与目的|主要(?:结果|发现|结局)|次要结局|临床(?:意义|启示|背景|视角)|创新点|摘要|引言|讨论|统计(?:学)?分析|已知内容|新增发现|临床价值)\s*[：:]\s*/;

function renderOverlayFormattedText(block: PaperOverlayBlock): React.ReactNode {
  const text = block.translation || '';
  if (!text) return null;

  if (block.kind === 'caption') {
    const m = CAPTION_PREFIX_RE.exec(text);
    if (m && m[0].length < text.length) {
      return (
        <>
          <strong className="overlay-caption-prefix">{m[0]}</strong>
          {text.slice(m[0].length)}
        </>
      );
    }
    return text;
  }

  if (block.kind === 'paragraph') {
    const m = STRUCTURED_LEAD_IN_RE.exec(text);
    if (m && m[0].length < text.length) {
      return (
        <>
          <strong className="overlay-lead-in">{m[0]}</strong>
          {text.slice(m[0].length)}
        </>
      );
    }
  }

  return text;
}

function resolveBlockInkColor(
  palette: SampledBoxPalette,
  block: PaperOverlayBlock
): string {
  if (palette.isDarkBg) {
    if (block.kind === 'heading') return '#f8fafc';
    if (block.kind === 'caption') return '#cbd5e1';
    return '#e5e7eb';
  }
  if (block.kind === 'heading') return '#0f172a';
  if (block.kind === 'caption') return '#334155';
  return palette.fg || '#1f2937';
}

function adaptRgbForPaperTheme(
  r: number,
  g: number,
  b: number,
  lum: number,
  paperTheme: ResolvedPaperTheme
): SampledBoxPalette {
  if (paperTheme === 'beige') {
    const nr = Math.round((r * 245) / 255);
    const ng = Math.round((g * 239) / 255);
    const nb = Math.round((b * 224) / 255);
    const isDarkBg = lum < 128;
    return {
      bg: `rgb(${nr}, ${ng}, ${nb})`,
      fg: isDarkBg ? '#f8fafc' : '#2b251c',
      isDarkBg,
    };
  }
  if (paperTheme === 'green') {
    const nr = Math.round((r * 230) / 255);
    const ng = Math.round((g * 242) / 255);
    const nb = Math.round((b * 232) / 255);
    const isDarkBg = lum < 128;
    return {
      bg: `rgb(${nr}, ${ng}, ${nb})`,
      fg: isDarkBg ? '#f8fafc' : '#1d2d22',
      isDarkBg,
    };
  }
  if (paperTheme === 'dark') {
    // Near-white paper maps cleanly to calibrated warm charcoal #1c1f26
    if (lum >= 232) {
      return DEFAULT_PALETTE_BY_THEME.dark;
    }
    if (lum >= 128) {
      // Shaded callout box on light paper -> subtle elevated dark card with preserved hue tint
      const dr = Math.max(22, Math.min(58, Math.round(28 + (r - lum) * 0.25 + (255 - lum) * 0.14)));
      const dg = Math.max(25, Math.min(62, Math.round(31 + (g - lum) * 0.25 + (255 - lum) * 0.14)));
      const db = Math.max(30, Math.min(72, Math.round(38 + (b - lum) * 0.28 + (255 - lum) * 0.16)));
      return {
        bg: `rgb(${dr}, ${dg}, ${db})`,
        fg: '#e5e7eb',
        isDarkBg: true,
      };
    }
    return {
      bg: '#1e2430',
      fg: '#f8fafc',
      isDarkBg: true,
    };
  }
  const isDarkBg = lum < 128;
  return {
    bg: `rgb(${r}, ${g}, ${b})`,
    fg: isDarkBg ? '#f8fafc' : '#1f2937',
    isDarkBg,
  };
}

/**
 * Sample 16 perimeter pixels around `bbox` on the rendered PDF `<canvas>` so
 * shaded medical journal callout boxes (e.g. Lancet / Circulation blue Summary boxes)
 * receive their exact background tint instead of a jarring white patch, and harmonize
 * seamlessly with the active PDF paper reading background theme.
 */
function sampleCanvasPaperPalette(
  canvas: HTMLCanvasElement | null,
  bbox: MarkRect,
  paperTheme: ResolvedPaperTheme
): SampledBoxPalette {
  const fallback = DEFAULT_PALETTE_BY_THEME[paperTheme];
  if (!canvas || canvas.width < 8 || canvas.height < 8) {
    return fallback;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) || canvas.getContext('2d');
  if (!ctx) return fallback;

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
    return fallback;
  }

  if (samples.length === 0) return fallback;

  // Sort ascending by luminance and pick ~75th percentile so stray dark glyph edges are ignored
  samples.sort((a, b) => a.lum - b.lum);
  const pick = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.75))];
  return adaptRgbForPaperTheme(pick.r, pick.g, pick.b, pick.lum, paperTheme);
}

export interface OverflowHoverPayload {
  block: PaperOverlayBlock;
  anchorRect: DOMRect;
  palette: SampledBoxPalette;
}

export interface OverlaySentenceSelection {
  block: PaperOverlayBlock;
  sentenceText: string;
  rects: MarkRect[];
  anchorRect: DOMRect;
}

function getCaretOffsetInContainer(
  container: HTMLElement,
  clientX: number,
  clientY: number
): { text: string; offset: number; textNodes: Array<{ node: Text; start: number; end: number }> } | null {
  const textNodes: Array<{ node: Text; start: number; end: number }> = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let fullText = '';
  let cur: Node | null;
  while ((cur = walker.nextNode())) {
    const t = cur as Text;
    const parentEl = t.parentElement;
    if (parentEl?.classList.contains('overlay-overflow-indicator')) continue;
    const val = t.nodeValue || '';
    if (!val) continue;
    const start = fullText.length;
    fullText += val;
    textNodes.push({ node: t, start, end: fullText.length });
  }
  if (!fullText.trim() || textNodes.length === 0) return null;

  let caretNode: Node | null = null;
  let caretOffset = 0;

  const docAny = document as unknown as {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (
      x: number,
      y: number
    ) => { offsetNode: Node; offset: number } | null;
  };
  if (typeof docAny.caretRangeFromPoint === 'function') {
    const r = docAny.caretRangeFromPoint(clientX, clientY);
    if (r) {
      caretNode = r.startContainer;
      caretOffset = r.startOffset;
    }
  } else if (typeof docAny.caretPositionFromPoint === 'function') {
    const pos = docAny.caretPositionFromPoint(clientX, clientY);
    if (pos) {
      caretNode = pos.offsetNode;
      caretOffset = pos.offset;
    }
  }

  let globalOffset = 0;
  if (caretNode) {
    const hit = textNodes.find((tn) => tn.node === caretNode);
    if (hit) {
      globalOffset = Math.min(hit.end, hit.start + caretOffset);
    }
  }
  return { text: fullText, offset: globalOffset, textNodes };
}

function extractClickedOverlaySentence(
  boxEl: HTMLElement,
  block: PaperOverlayBlock,
  clientX: number,
  clientY: number
): OverlaySentenceSelection {
  const fallbackAnchor = boxEl.getBoundingClientRect();
  const pageEl = boxEl.closest<HTMLElement>('.pdf-page-wrapper');
  const pageRect = pageEl?.getBoundingClientRect();

  const caretInfo = getCaretOffsetInContainer(boxEl, clientX, clientY);
  if (!caretInfo || !pageRect || pageRect.width <= 0 || pageRect.height <= 0) {
    return {
      block,
      sentenceText: block.translation,
      rects: [block.bbox],
      anchorRect: fallbackAnchor,
    };
  }

  const { text, offset, textNodes } = caretInfo;
  const isEndPunct = (ch: string) => /[。！？；!?;\n]/.test(ch);
  const isClosingTrail = (ch: string) => /[”’"'）\)】\]\d\s\[\-–—,]/.test(ch);

  // Walk backward to sentence start
  let sStart = Math.max(0, Math.min(text.length - 1, offset));
  if (sStart > 0 && isEndPunct(text[sStart])) {
    sStart--;
  }
  while (sStart > 0 && !isEndPunct(text[sStart - 1])) {
    sStart--;
  }
  while (sStart < text.length && /\s/.test(text[sStart])) {
    sStart++;
  }

  // Walk forward to sentence end (including trailing punctuation & closing quotes/citations)
  let sEnd = Math.max(sStart, offset);
  while (sEnd < text.length && !isEndPunct(text[sEnd])) {
    sEnd++;
  }
  if (sEnd < text.length && isEndPunct(text[sEnd])) {
    sEnd++;
    while (sEnd < text.length && isClosingTrail(text[sEnd])) {
      if (text[sEnd] === '[') {
        const closeIdx = text.indexOf(']', sEnd);
        if (closeIdx !== -1 && closeIdx - sEnd <= 10) {
          sEnd = closeIdx + 1;
          continue;
        }
        break;
      }
      if (/\d/.test(text[sEnd])) break;
      sEnd++;
    }
  }

  const sentenceText = text.slice(sStart, sEnd).trim() || block.translation;

  const findPoint = (idx: number): { node: Text; offset: number } => {
    for (const tn of textNodes) {
      if (idx >= tn.start && idx <= tn.end) {
        return { node: tn.node, offset: idx - tn.start };
      }
    }
    const last = textNodes[textNodes.length - 1];
    return { node: last.node, offset: last.node.length };
  };

  try {
    const startPt = findPoint(sStart);
    const endPt = findPoint(sEnd);
    const range = document.createRange();
    range.setStart(startPt.node, startPt.offset);
    range.setEnd(endPt.node, endPt.offset);

    const clientRects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 2 && r.height > 2
    );
    if (clientRects.length > 0) {
      const rects: MarkRect[] = clientRects.map((r) => ({
        x: Math.max(0, (r.left - pageRect.left) / pageRect.width),
        y: Math.max(0, (r.top - pageRect.top) / pageRect.height),
        w: Math.min(1, r.width / pageRect.width),
        h: Math.min(1, r.height / pageRect.height),
      }));
      const anchorRect = range.getBoundingClientRect();
      return {
        block,
        sentenceText,
        rects,
        anchorRect: anchorRect.width > 0 ? anchorRect : fallbackAnchor,
      };
    }
  } catch {
    // Fallback to whole block bbox
  }

  return {
    block,
    sentenceText,
    rects: [block.bbox],
    anchorRect: fallbackAnchor,
  };
}

interface OverlayBlockItemProps {
  block: PaperOverlayBlock;
  palette: SampledBoxPalette;
  pageDims: { w: number; h: number };
  isActive: boolean;
  onSelectSentence: (selection: OverlaySentenceSelection) => void;
  onHoverOverflow: (payload: OverflowHoverPayload | null) => void;
}

const OverlayBlockItem: React.FC<OverlayBlockItemProps> = React.memo(
  ({ block, palette, pageDims, isActive, onSelectSentence, onHoverOverflow }) => {
    const boxRef = useRef<HTMLDivElement>(null);
    const pointerDownRef = useRef<{ x: number; y: number } | null>(null);

    const initialFit = useMemo(
      () =>
        estimateInitialOverlayTypography({
          bbox: block.bbox,
          avgLineHeight: block.avgLineHeight,
          kind: block.kind,
          headingLevel: block.headingLevel,
          translationLength: block.translation.length,
          pageWidthPx: pageDims.w,
          pageHeightPx: pageDims.h,
        }),
      [
        block.bbox,
        block.avgLineHeight,
        block.kind,
        block.headingLevel,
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
        // Drag selection is handled by mouseup popover while preserving native Cmd+C copy
        return;
      }
      if (!boxRef.current) return;
      const picked = extractClickedOverlaySentence(
        boxRef.current,
        block,
        e.clientX,
        e.clientY
      );
      onSelectSentence(picked);
    };

    const headingLevelClass =
      block.kind === 'heading' ? ` heading-h${block.headingLevel || 2}` : '';
    const boldBlockClass =
      block.kind === 'paragraph' && block.isBold ? ' is-bold-block' : '';
    const resolvedFg = resolveBlockInkColor(palette, block);

    return (
      <div
        ref={boxRef}
        data-overlay-block-id={block.id}
        className={`overlay-block kind-${block.kind}${headingLevelClass}${boldBlockClass}${
          isActive ? ' active' : ''
        }${isOverflowing ? ' has-overflow' : ''}`}
        style={{
          left: `calc(${block.bbox.x * 100}% - 1.5px)`,
          top: `calc(${block.bbox.y * 100}% - 1px)`,
          width: `calc(${block.bbox.w * 100}% + 3px)`,
          height: `calc(${block.bbox.h * 100}% + 2px)`,
          backgroundColor: palette.bg,
          color: resolvedFg,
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
            : '单击选中单句进行荧光笔高亮 / 问 AI / 记笔记（按住 Option 透视原英文）'
        }
      >
        <span className="overlay-block-text">{renderOverlayFormattedText(block)}</span>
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
  paperTheme?: ResolvedPaperTheme;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  canvasReadyVersion: number;
  pageDims: { w: number; h: number };
  activeBlockId?: string;
  onSelectSentence: (selection: OverlaySentenceSelection) => void;
  onHoverOverflow: (payload: OverflowHoverPayload | null) => void;
}

export const PdfTranslationOverlay: React.FC<PdfTranslationOverlayProps> = React.memo(
  ({
    blocks,
    isTranslatingPage,
    peekingOriginal,
    paperTheme = 'white',
    canvasRef,
    canvasReadyVersion,
    pageDims,
    activeBlockId,
    onSelectSentence,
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
        next.set(b.id, sampleCanvasPaperPalette(canvas, b.bbox, paperTheme));
      }
      setPalettesById(next);
    }, [blocks, canvasRef, canvasReadyVersion, paperTheme]);

    if (blocks.length === 0 && !isTranslatingPage) {
      return null;
    }

    const fallbackPalette = DEFAULT_PALETTE_BY_THEME[paperTheme];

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
            palette={palettesById.get(blk.id) || fallbackPalette}
            pageDims={pageDims}
            isActive={activeBlockId === blk.id}
            onSelectSentence={onSelectSentence}
            onHoverOverflow={onHoverOverflow}
          />
        ))}
      </div>
    );
  }
);
