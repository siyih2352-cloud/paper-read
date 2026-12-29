import React, { useEffect, useMemo, useRef } from 'react';
import { Loader2, RotateCw } from 'lucide-react';
import type {
  MarkRect,
  OverlayFontFamily,
  PaperOverlayBlock,
  PaperRegion,
} from '../../shared/types';
import {
  computeUniformBodyLineHeight,
  resolveOverlayFontStack,
} from '../../shared/overlay-layout';
import {
  computePageOverlayFits,
  type FittedOverlayLayout,
} from '../lib/overlayDomFit';
import { findWordSpanAtOffset, normalizeLineRects } from '../lib/sentence';

export type ResolvedPaperTheme = 'white' | 'beige' | 'green' | 'dark';
export type OverlayClickMode = 'word' | 'sentence' | 'paragraph' | 'off';

interface SampledBoxPalette {
  bg: string;
  fg: string;
  isDarkBg: boolean;
}

const DEFAULT_PALETTE_BY_THEME: Record<ResolvedPaperTheme, SampledBoxPalette> = {
  white: { bg: '#ffffff', fg: '#1a1a1a', isDarkBg: false },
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
  return palette.fg || '#1a1a1a';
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
    if (lum >= 232) {
      return DEFAULT_PALETTE_BY_THEME.dark;
    }
    if (lum >= 128) {
      const dr = Math.max(
        22,
        Math.min(58, Math.round(28 + (r - lum) * 0.25 + (255 - lum) * 0.14))
      );
      const dg = Math.max(
        25,
        Math.min(62, Math.round(31 + (g - lum) * 0.25 + (255 - lum) * 0.14))
      );
      const db = Math.max(
        30,
        Math.min(72, Math.round(38 + (b - lum) * 0.28 + (255 - lum) * 0.16))
      );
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
    fg: isDarkBg ? '#f8fafc' : '#1a1a1a',
    isDarkBg,
  };
}

/**
 * Sample perimeter pixels around `bbox` on the rendered PDF `<canvas>` so
 * shaded medical journal callout boxes receive their exact background tint
 * and harmonize with the active PDF paper reading background theme.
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
  const ctx =
    canvas.getContext('2d', { willReadFrequently: true }) || canvas.getContext('2d');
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

  samples.sort((a, b) => a.lum - b.lum);
  const pick = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.75))];
  return adaptRgbForPaperTheme(pick.r, pick.g, pick.b, pick.lum, paperTheme);
}

export interface OverflowHoverPayload {
  block: PaperOverlayBlock;
  anchorRect: DOMRect;
  palette: SampledBoxPalette;
}

export interface SourcePeekPayload {
  block: PaperOverlayBlock;
  anchorRect: DOMRect;
  clientX: number;
  clientY: number;
}

export interface OverlaySentenceSelection {
  block: PaperOverlayBlock;
  sentenceText: string;
  rects: MarkRect[];
  anchorRect: DOMRect;
}

export interface OverlayPendingMarker {
  id: string;
  bbox: MarkRect;
}

export interface OverlayFailedMarker {
  id: string;
  logicalId: string;
  bbox: MarkRect;
  error?: string;
}

interface IndexedOverlayTextNode {
  node: Text;
  start: number;
  end: number;
}

function collectOverlayTextNodes(container: HTMLElement): {
  text: string;
  textNodes: IndexedOverlayTextNode[];
} | null {
  const textNodes: IndexedOverlayTextNode[] = [];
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
  return { text: fullText, textNodes };
}

function getCharRectAtOffset(
  textNodes: IndexedOverlayTextNode[],
  globalIdx: number
): DOMRect | null {
  if (textNodes.length === 0) return null;
  const maxLen = textNodes[textNodes.length - 1].end;
  const idx = Math.max(0, Math.min(maxLen - 1, globalIdx));
  for (const tn of textNodes) {
    if (idx >= tn.start && idx < tn.end) {
      try {
        const range = document.createRange();
        const local = idx - tn.start;
        range.setStart(tn.node, local);
        range.setEnd(tn.node, Math.min(tn.node.length, local + 1));
        const r = range.getBoundingClientRect();
        if (r.width > 0 || r.height > 0) return r;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function getCaretOffsetInContainer(
  container: HTMLElement,
  clientX: number,
  clientY: number
): { text: string; offset: number; textNodes: IndexedOverlayTextNode[] } | null {
  const collected = collectOverlayTextNodes(container);
  if (!collected) return null;
  const { text, textNodes } = collected;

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

  if (
    caretNode &&
    caretNode.nodeType === Node.ELEMENT_NODE &&
    container.contains(caretNode)
  ) {
    const el = caretNode as HTMLElement;
    const child =
      el.childNodes[Math.min(caretOffset, Math.max(0, el.childNodes.length - 1))];
    if (child && child.nodeType === Node.TEXT_NODE) {
      caretNode = child;
      caretOffset = 0;
    } else if (child) {
      const subWalker = document.createTreeWalker(child, NodeFilter.SHOW_TEXT);
      const firstTxt = subWalker.nextNode();
      if (firstTxt) {
        caretNode = firstTxt;
        caretOffset = 0;
      }
    }
  }

  if (caretNode && caretNode.nodeType === Node.TEXT_NODE) {
    const hit = textNodes.find((tn) => tn.node === caretNode);
    if (hit) {
      const candidate = Math.max(
        hit.start,
        Math.min(
          hit.end - 1,
          hit.start + Math.min(caretOffset, Math.max(0, hit.node.length - 1))
        )
      );
      const cr = getCharRectAtOffset(textNodes, candidate);
      if (
        cr &&
        clientX >= cr.left - 24 &&
        clientX <= cr.right + 24 &&
        clientY >= cr.top - 16 &&
        clientY <= cr.bottom + 16
      ) {
        return { text, offset: candidate, textNodes };
      }
    }
  }

  let bestIdx = -1;
  let bestDist = Infinity;
  const totalLen = text.length;
  const step = totalLen > 240 ? 4 : 1;
  for (let i = 0; i < totalLen; i += step) {
    const cr = getCharRectAtOffset(textNodes, i);
    if (!cr) continue;
    const dx = Math.max(0, cr.left - clientX, clientX - cr.right);
    const dy = Math.max(0, cr.top - clientY, clientY - cr.bottom);
    const d = Math.hypot(dx, dy * 3.0);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  if (bestIdx >= 0 && step > 1) {
    const lo = Math.max(0, bestIdx - step);
    const hi = Math.min(totalLen - 1, bestIdx + step);
    for (let i = lo; i <= hi; i++) {
      const cr = getCharRectAtOffset(textNodes, i);
      if (!cr) continue;
      const dx = Math.max(0, cr.left - clientX, clientX - cr.right);
      const dy = Math.max(0, cr.top - clientY, clientY - cr.bottom);
      const d = Math.hypot(dx, dy * 3.0);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
  }

  if (bestIdx < 0 || bestDist > 26) return null;
  return { text, offset: bestIdx, textNodes };
}

function buildOverlayRangeRects(
  textNodes: IndexedOverlayTextNode[],
  sStart: number,
  sEnd: number,
  pageRect: DOMRect,
  clampBbox: MarkRect
): { rects: MarkRect[]; anchorRect: DOMRect } | null {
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
      (r) => r.width > 1.5 && r.height > 1.5
    );
    if (clientRects.length === 0) return null;
    const rawRects: MarkRect[] = clientRects.map((r) => ({
      x: Math.max(0, (r.left - pageRect.left) / pageRect.width),
      y: Math.max(0, (r.top - pageRect.top) / pageRect.height),
      w: Math.min(1, r.width / pageRect.width),
      h: Math.min(1, r.height / pageRect.height),
    }));
    const rects = normalizeLineRects(rawRects, clampBbox);
    if (rects.length === 0) return null;
    const anchorRect = range.getBoundingClientRect();
    return { rects, anchorRect };
  } catch {
    return null;
  }
}

function extractOverlayTargetAtPoint(
  boxEl: HTMLElement,
  block: PaperOverlayBlock,
  renderBox: MarkRect,
  mode: OverlayClickMode,
  clientX: number,
  clientY: number
): OverlaySentenceSelection | null {
  if (mode === 'off') return null;
  const fallbackAnchor = boxEl.getBoundingClientRect();

  if (mode === 'paragraph') {
    return {
      block,
      sentenceText: block.translation,
      rects: [renderBox],
      anchorRect: fallbackAnchor,
    };
  }

  const pageEl = boxEl.closest<HTMLElement>('.pdf-page-wrapper');
  const pageRect = pageEl?.getBoundingClientRect();
  const caretInfo = getCaretOffsetInContainer(boxEl, clientX, clientY);
  if (!caretInfo || !pageRect || pageRect.width <= 0 || pageRect.height <= 0) {
    return null;
  }

  const { text, offset, textNodes } = caretInfo;

  if (mode === 'word') {
    const wordSpan = findWordSpanAtOffset(text, offset);
    if (!wordSpan) return null;
    const rangeRes = buildOverlayRangeRects(
      textNodes,
      wordSpan.start,
      wordSpan.end,
      pageRect,
      renderBox
    );
    if (!rangeRes) return null;
    return {
      block,
      sentenceText: wordSpan.word,
      rects: rangeRes.rects,
      anchorRect:
        rangeRes.anchorRect.width > 0 ? rangeRes.anchorRect : fallbackAnchor,
    };
  }

  const isEndPunct = (ch: string) => /[。！？；!?;\n]/.test(ch);
  const isClosingTrail = (ch: string) => /[”’"'）\)】\]\d\s\[\-–—,]/.test(ch);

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

  const sentenceText = text.slice(sStart, sEnd).trim();
  if (!sentenceText) return null;

  const rangeRes = buildOverlayRangeRects(
    textNodes,
    sStart,
    sEnd,
    pageRect,
    renderBox
  );
  if (!rangeRes) {
    return {
      block,
      sentenceText,
      rects: [renderBox],
      anchorRect: fallbackAnchor,
    };
  }
  return {
    block,
    sentenceText,
    rects: rangeRes.rects,
    anchorRect:
      rangeRes.anchorRect.width > 0 ? rangeRes.anchorRect : fallbackAnchor,
  };
}

interface OverlayTextBlockItemProps {
  block: PaperOverlayBlock;
  fit: FittedOverlayLayout;
  palette: SampledBoxPalette;
  clickMode: OverlayClickMode;
  isActive: boolean;
  isPairedHover: boolean;
  onSelectSentence: (selection: OverlaySentenceSelection) => void;
  onHoverRects?: (rects: MarkRect[]) => void;
  onHoverBlockId?: (blockId: string | null) => void;
  onHoverOverflow: (payload: OverflowHoverPayload | null) => void;
  onPeekSource?: (payload: SourcePeekPayload) => void;
}

const OverlayTextBlockItem: React.FC<OverlayTextBlockItemProps> = React.memo(
  ({
    block,
    fit,
    palette,
    clickMode,
    isActive,
    isPairedHover,
    onSelectSentence,
    onHoverRects,
    onHoverBlockId,
    onHoverOverflow,
    onPeekSource,
  }) => {
    const boxRef = useRef<HTMLDivElement>(null);
    const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
    const hoverRafRef = useRef<number | null>(null);
    const hoverCoordsRef = useRef<{ x: number; y: number } | null>(null);

    useEffect(() => {
      return () => {
        if (hoverRafRef.current !== null) {
          cancelAnimationFrame(hoverRafRef.current);
        }
      };
    }, []);

    const handleMouseEnter = () => {
      onHoverBlockId?.(block.id);
      if (!fit.isOverflowing || !boxRef.current) return;
      onHoverOverflow({
        block,
        anchorRect: boxRef.current.getBoundingClientRect(),
        palette,
      });
    };

    const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.buttons !== 0) return;
      if (clickMode === 'off' || clickMode === 'paragraph') {
        return;
      }
      hoverCoordsRef.current = { x: e.clientX, y: e.clientY };
      if (hoverRafRef.current !== null) return;
      hoverRafRef.current = requestAnimationFrame(() => {
        hoverRafRef.current = null;
        const coords = hoverCoordsRef.current;
        const el = boxRef.current;
        if (!coords || !el) return;
        const hit = extractOverlayTargetAtPoint(
          el,
          block,
          fit.renderBox,
          clickMode,
          coords.x,
          coords.y
        );
        onHoverRects?.(hit ? hit.rects : []);
      });
    };

    const handleMouseLeave = () => {
      onHoverBlockId?.(null);
      hoverCoordsRef.current = null;
      if (hoverRafRef.current !== null) {
        cancelAnimationFrame(hoverRafRef.current);
        hoverRafRef.current = null;
      }
      onHoverRects?.([]);
      if (!fit.isOverflowing) return;
      onHoverOverflow(null);
    };

    const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
      pointerDownRef.current = { x: e.clientX, y: e.clientY };
    };

    const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      if (clickMode === 'off') return;
      e.stopPropagation();
      const down = pointerDownRef.current;
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) {
        return;
      }
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
        return;
      }
      if (!boxRef.current) return;
      const picked = extractOverlayTargetAtPoint(
        boxRef.current,
        block,
        fit.renderBox,
        clickMode,
        e.clientX,
        e.clientY
      );
      if (picked) {
        onHoverRects?.([]);
        onSelectSentence(picked);
      }
    };

    const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
      if (!onPeekSource || !boxRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      onPeekSource({
        block,
        anchorRect: boxRef.current.getBoundingClientRect(),
        clientX: e.clientX,
        clientY: e.clientY,
      });
    };

    const headingLevelClass =
      block.kind === 'heading' ? ` heading-h${block.headingLevel || 2}` : '';
    const boldBlockClass =
      block.kind === 'paragraph' && block.isBold ? ' is-bold-block' : '';
    const italicBlockClass = block.isItalic ? ' is-italic-block' : '';
    const resolvedFg = resolveBlockInkColor(palette, block);

    return (
      <div
        ref={boxRef}
        data-overlay-block-id={block.id}
        className={`overlay-block kind-${block.kind}${headingLevelClass}${boldBlockClass}${italicBlockClass} mode-${clickMode}${
          isActive && clickMode === 'paragraph' ? ' active' : ''
        }${isPairedHover ? ' paired-hover' : ''}${
          fit.isOverflowing ? ' has-overflow' : ''
        }`}
        style={{
          left: `calc(${fit.renderBox.x * 100}% - 1.5px)`,
          top: `calc(${fit.renderBox.y * 100}% - 1px)`,
          width: `calc(${fit.renderBox.w * 100}% + 3px)`,
          height: `calc(${fit.renderBox.h * 100}% + 2px)`,
          color: resolvedFg,
          fontSize: `${fit.fontSizePx}px`,
          lineHeight: fit.lineHeight,
          textIndent: fit.firstLineIndentPx > 0 ? `${fit.firstLineIndentPx}px` : undefined,
          textAlign: block.textAlign || 'start',
        }}
        onMouseEnter={handleMouseEnter}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        title={
          fit.isOverflowing || clickMode === 'off'
            ? '右键查看原英文 / 单段重译；按住 Option 透视整页英文'
            : clickMode === 'paragraph'
              ? '单击选中整段；右键查看原英文 / 重译（按住 Option 透视整页）'
              : clickMode === 'word'
                ? '单击选词；右键查看原英文 / 重译（按住 Option 透视整页）'
                : '单击选句；右键查看原英文 / 重译（按住 Option 透视整页）'
        }
      >
        <span className="overlay-block-text">{renderOverlayFormattedText(block)}</span>
        {fit.isOverflowing && (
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
  visualRegions?: PaperRegion[];
  pendingMarkers?: OverlayPendingMarker[];
  failedMarkers?: OverlayFailedMarker[];
  isTranslatingPage: boolean;
  peekingOriginal: boolean;
  paperTheme?: ResolvedPaperTheme;
  clickMode?: OverlayClickMode;
  documentBodyLineHeight?: number;
  overlayFontFamily?: OverlayFontFamily;
  overlayFontScale?: number;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  canvasReadyVersion: number;
  pageDims: { w: number; h: number };
  activeBlockId?: string;
  pairedHoverBlockId?: string | null;
  onSelectSentence: (selection: OverlaySentenceSelection) => void;
  onHoverRects?: (rects: MarkRect[]) => void;
  onHoverBlockId?: (blockId: string | null) => void;
  onHoverOverflow: (payload: OverflowHoverPayload | null) => void;
  onPeekSource?: (payload: SourcePeekPayload) => void;
  onRetryFailedUnit?: (logicalId: string) => void;
}

export const PdfTranslationOverlay: React.FC<PdfTranslationOverlayProps> = React.memo(
  ({
    blocks,
    visualRegions = [],
    pendingMarkers = [],
    failedMarkers = [],
    isTranslatingPage,
    peekingOriginal,
    paperTheme = 'white',
    clickMode = 'sentence',
    documentBodyLineHeight,
    overlayFontFamily = 'serif',
    overlayFontScale = 1.0,
    canvasRef,
    canvasReadyVersion,
    pageDims,
    activeBlockId,
    pairedHoverBlockId,
    onSelectSentence,
    onHoverRects,
    onHoverBlockId,
    onHoverOverflow,
    onPeekSource,
    onRetryFailedUnit,
  }) => {
    const fontStack = useMemo(
      () => resolveOverlayFontStack(overlayFontFamily),
      [overlayFontFamily]
    );

    const unifiedBodyLineHeight = useMemo(() => {
      if (
        typeof documentBodyLineHeight === 'number' &&
        Number.isFinite(documentBodyLineHeight) &&
        documentBodyLineHeight > 0
      ) {
        return documentBodyLineHeight;
      }
      return computeUniformBodyLineHeight(blocks);
    }, [documentBodyLineHeight, blocks]);

    const palettes = useMemo(() => {
      const map = new Map<string, SampledBoxPalette>();
      const canvas = canvasRef.current;
      for (const blk of blocks) {
        map.set(blk.id, sampleCanvasPaperPalette(canvas, blk.bbox, paperTheme));
      }
      return map;
    }, [blocks, canvasRef, canvasReadyVersion, paperTheme]);

    const fitsByBlockId = useMemo(
      () =>
        computePageOverlayFits({
          blocks,
          visualRegions,
          unifiedBodyLineHeight,
          fontFamily: fontStack,
          fontScale: overlayFontScale,
          pageDims,
        }),
      [
        blocks,
        visualRegions,
        unifiedBodyLineHeight,
        fontStack,
        overlayFontScale,
        pageDims.w,
        pageDims.h,
      ]
    );

    const showPageLoadingChip =
      isTranslatingPage && pendingMarkers.length === 0 && blocks.length === 0;

    return (
      <>
        {/* Layer 1 (z-index: 3): Opaque Paper Backing UNDER highlights so multiply tints never wash out text */}
        <div
          className={`overlay-paper-layer${peekingOriginal ? ' is-peeking' : ''}`}
          aria-hidden="true"
        >
          {blocks.map((blk) => {
            const palette =
              palettes.get(blk.id) || DEFAULT_PALETTE_BY_THEME[paperTheme];
            const fit = fitsByBlockId.get(blk.id);
            const cover = fit ? fit.coverBox : blk.bbox;
            const render = fit ? fit.renderBox : blk.bbox;
            // Union source coverBox + renderBox so both original English and any expanded lines sit on clean paper
            const x1 = Math.min(cover.x, render.x);
            const y1 = Math.min(cover.y, render.y);
            const x2 = Math.max(cover.x + cover.w, render.x + render.w);
            const y2 = Math.max(cover.y + cover.h, render.y + render.h);
            return (
              <div
                key={`bg-${blk.id}`}
                className="overlay-paper-patch"
                style={{
                  left: `calc(${x1 * 100}% - 2px)`,
                  top: `calc(${y1 * 100}% - 1.5px)`,
                  width: `calc(${(x2 - x1) * 100}% + 4px)`,
                  height: `calc(${(y2 - y1) * 100}% + 3px)`,
                  backgroundColor: palette.bg,
                }}
              />
            );
          })}
        </div>

        {/* Layer 3 (z-index: 6): Crisp Translated Text Glyphs ABOVE highlights (z-index: 5) */}
        <div
          className={`fulltext-overlay-layer${peekingOriginal ? ' is-peeking' : ''}`}
          style={{ '--overlay-font-family': fontStack } as React.CSSProperties}
          data-overlay-count={blocks.length}
        >
          {blocks.map((blk) => {
            const fit = fitsByBlockId.get(blk.id) || {
              renderBox: blk.bbox,
              coverBox: blk.bbox,
              fontSizePx: 12,
              lineHeight: 1.25,
              firstLineIndentPx: 0,
              scaleRatio: 1,
              isOverflowing: false,
            };
            return (
              <OverlayTextBlockItem
                key={blk.id}
                block={blk}
                fit={fit}
                palette={
                  palettes.get(blk.id) || DEFAULT_PALETTE_BY_THEME[paperTheme]
                }
                clickMode={clickMode}
                isActive={activeBlockId === blk.id}
                isPairedHover={pairedHoverBlockId === blk.id}
                onSelectSentence={onSelectSentence}
                onHoverRects={onHoverRects}
                onHoverBlockId={onHoverBlockId}
                onHoverOverflow={onHoverOverflow}
                onPeekSource={onPeekSource}
              />
            );
          })}

          {/* Agentero non-intrusive per-paragraph tail spinner (original English stays visible while translating) */}
          {!peekingOriginal &&
            pendingMarkers.map((pm) => (
              <span
                key={`spin-${pm.id}`}
                className="overlay-tail-spinner"
                style={{
                  left: `calc(${(pm.bbox.x + pm.bbox.w) * 100}% - 20px)`,
                  top: `calc(${(pm.bbox.y + pm.bbox.h) * 100}% - 16px)`,
                }}
                title="正在翻译此段…"
              >
                <Loader2 size={11} className="spin" />
              </span>
            ))}

          {/* Agentero inline failed-paragraph tail retry marker (original English stays readable) */}
          {!peekingOriginal &&
            failedMarkers.map((fm) => (
              <button
                key={`fail-${fm.id}`}
                type="button"
                className="overlay-tail-retry"
                style={{
                  left: `min(calc(100% - 56px), calc(${(fm.bbox.x + fm.bbox.w) * 100}% - 44px))`,
                  top: `calc(${(fm.bbox.y + fm.bbox.h) * 100}% - 17px)`,
                }}
                title={
                  fm.error
                    ? `此段翻译失败（${fm.error}），点击单段重译`
                    : '此段翻译失败，点击单段重译'
                }
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onRetryFailedUnit?.(fm.logicalId);
                }}
              >
                <RotateCw size={10} />
                <span>重译</span>
              </button>
            ))}

          {showPageLoadingChip && !peekingOriginal && (
            <div className="overlay-page-loading-pill">
              <Loader2 size={11} className="spin" />
              <span>正在翻译本页…</span>
            </div>
          )}
        </div>
      </>
    );
  }
);
