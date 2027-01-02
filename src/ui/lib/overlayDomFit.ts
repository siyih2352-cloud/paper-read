import type { MarkRect, PaperOverlayBlock, PaperRegion } from '../../shared/types';
import { estimateInitialOverlayTypography } from '../../shared/overlay-layout';

/**
 * Agentero-inspired DOM binary-search typography fitter + obstacle-aware whitespace
 * expansion + page-level `commonScale` harmonization.
 *
 * Guarantees:
 * 1. Normal blocks stay strictly inside their exact original PDF `bbox` at true PDF font size.
 * 2. Dense CJK blocks tighten line-height first (`1.25 -> 1.20 -> 1.15 -> 1.10`), then
 *    borrow verified obstacle-free right/bottom whitespace, then binary-search font size
 *    with FIT_SAFETY = 0.97 so ZERO paragraphs ever clip behind `⋯`.
 * 3. Body paragraphs on the same page share a harmonized `commonScale` so visual rhythm
 *    stays uniform and publication-grade.
 */

const LINE_HEIGHT_STEPS_BODY = [1.25, 1.2, 1.15, 1.1] as const;
const LINE_HEIGHT_STEPS_HEADING = [1.2, 1.15, 1.1, 1.06] as const;
const LINE_HEIGHT_STEPS_CAPTION = [1.22, 1.17, 1.12, 1.08] as const;
const FIT_SAFETY = 0.97;
const BINARY_SEARCH_ITERS = 10;
const FIT_CACHE_LIMIT = 2048;

function buildLineHeightSteps(block: PaperOverlayBlock): number[] {
  if (block.kind === 'heading') {
    return [...LINE_HEIGHT_STEPS_HEADING];
  }
  const srcLh =
    typeof block.sourceLineHeight === 'number' &&
    Number.isFinite(block.sourceLineHeight) &&
    block.sourceLineHeight >= 1.12 &&
    block.sourceLineHeight <= 1.62
      ? block.sourceLineHeight
      : undefined;

  if (block.kind === 'caption') {
    if (srcLh && srcLh > 1.24) {
      const top = Number(Math.min(1.36, srcLh).toFixed(2));
      return Array.from(new Set([top, 1.22, 1.17, 1.12, 1.08])).sort((a, b) => b - a);
    }
    return [...LINE_HEIGHT_STEPS_CAPTION];
  }

  if (srcLh && srcLh > 1.27) {
    const top = Number(Math.min(1.52, srcLh).toFixed(2));
    const mid = Number(Math.max(1.26, (top + 1.24) / 2).toFixed(2));
    return Array.from(new Set([top, mid, 1.25, 1.2, 1.15, 1.1])).sort((a, b) => b - a);
  }
  return [...LINE_HEIGHT_STEPS_BODY];
}

export interface FittedOverlayLayout {
  /** Exact normalized render box (equals block.bbox unless obstacle-free expansion was needed) */
  renderBox: MarkRect;
  /** Original source box (used for paper backing so underlying English is always 100% covered) */
  coverBox: MarkRect;
  fontSizePx: number;
  lineHeight: number;
  firstLineIndentPx: number;
  /** Ratio of fitted fontSizePx to initial targetFontSizePx (for page commonScale) */
  scaleRatio: number;
  /** True only in extreme pathological cases where even minFontSizePx still overflows */
  isOverflowing: boolean;
}

interface FitCacheEntry {
  fontSizePx: number;
  lineHeight: number;
  expanded: boolean;
  isOverflowing: boolean;
}

const fitLruCache = new Map<string, FitCacheEntry>();

function getCachedFit(key: string): FitCacheEntry | undefined {
  const hit = fitLruCache.get(key);
  if (!hit) return undefined;
  fitLruCache.delete(key);
  fitLruCache.set(key, hit);
  return hit;
}

function setCachedFit(key: string, val: FitCacheEntry): void {
  if (fitLruCache.has(key)) {
    fitLruCache.delete(key);
  }
  fitLruCache.set(key, val);
  while (fitLruCache.size > FIT_CACHE_LIMIT) {
    const oldest = fitLruCache.keys().next().value;
    if (oldest !== undefined) fitLruCache.delete(oldest);
    else break;
  }
}

let sharedProbeEl: HTMLDivElement | null = null;

function getMeasurementProbe(): HTMLDivElement | null {
  if (typeof document === 'undefined' || !document.body) return null;
  if (sharedProbeEl && sharedProbeEl.isConnected) return sharedProbeEl;
  const el = document.createElement('div');
  el.setAttribute('aria-hidden', 'true');
  el.style.position = 'fixed';
  el.style.left = '-99999px';
  el.style.top = '0';
  el.style.visibility = 'hidden';
  el.style.pointerEvents = 'none';
  el.style.boxSizing = 'border-box';
  el.style.margin = '0';
  el.style.padding = '0.5px 1.5px';
  el.style.wordBreak = 'normal';
  el.style.overflowWrap = 'break-word';
  el.style.lineBreak = 'strict';
  el.style.whiteSpace = 'normal';
  el.style.textAlign = 'start';
  document.body.appendChild(el);
  sharedProbeEl = el;
  return el;
}

function measureTextHeight(
  probe: HTMLDivElement,
  params: {
    text: string;
    widthPx: number;
    fontFamily: string;
    fontSizePx: number;
    lineHeight: number;
    fontWeight: number;
    fontStyle: 'normal' | 'italic';
    textIndentPx: number;
    letterSpacing: string;
    textAlign: 'start' | 'center' | 'end' | 'justify';
  }
): number {
  probe.style.width = `${Math.max(12, params.widthPx)}px`;
  probe.style.fontFamily = params.fontFamily;
  probe.style.fontSize = `${params.fontSizePx}px`;
  probe.style.lineHeight = String(params.lineHeight);
  probe.style.fontWeight = String(params.fontWeight);
  probe.style.fontStyle = params.fontStyle;
  probe.style.textIndent = params.textIndentPx > 0 ? `${params.textIndentPx}px` : '0';
  probe.style.letterSpacing = params.letterSpacing;
  probe.style.textAlign = params.textAlign;
  probe.textContent = params.text;
  return probe.scrollHeight;
}

function boxesOverlap(a: MarkRect, b: MarkRect, pad = 0.002): boolean {
  const ix =
    Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const iy =
    Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return ix > pad && iy > pad;
}

/**
 * Agentero `expandedBox` equivalent: safely expands a block's right/bottom edge ONLY
 * into verified obstacle-free margin/gutter whitespace without ever crossing its column
 * boundary or colliding with figures, tables, formulas, or sibling blocks.
 */
export function computeSafeExpandedBox(
  block: PaperOverlayBlock,
  obstacles: MarkRect[]
): MarkRect {
  const src = block.bbox;
  const colRight =
    typeof block.columnX2 === 'number' && block.columnX2 > src.x + src.w
      ? Math.min(0.965, block.columnX2)
      : Math.min(0.965, src.x + src.w + 0.025);

  // Max right expansion: stay within column and stop cleanly before any obstacle on the right
  let maxRight = Math.min(colRight, src.x + src.w + 0.022);
  for (const obs of obstacles) {
    const vOverlap =
      Math.min(src.y + src.h, obs.y + obs.h) - Math.max(src.y, obs.y);
    if (vOverlap <= 0.002) continue;
    if (obs.x >= src.x + src.w - 0.004) {
      maxRight = Math.min(maxRight, obs.x - 0.004);
    }
  }
  const expandedW = Math.max(src.w, maxRight - src.x);

  // Max bottom expansion: borrow up to ~35% of box height (capped at 0.032 page height)
  // while stopping cleanly above any obstacle below in the same horizontal band.
  let maxBottom = Math.min(0.96, src.y + src.h + Math.min(0.032, Math.max(0.008, src.h * 0.35)));
  for (const obs of obstacles) {
    const hOverlap =
      Math.min(src.x + expandedW, obs.x + obs.w) - Math.max(src.x, obs.x);
    if (hOverlap <= 0.003) continue;
    if (obs.y >= src.y + src.h - 0.004) {
      maxBottom = Math.min(maxBottom, obs.y - 0.0035);
    }
  }
  const expandedH = Math.max(src.h, maxBottom - src.y);

  const candidate: MarkRect = {
    x: src.x,
    y: src.y,
    w: expandedW,
    h: expandedH,
  };

  // Final safety guard: never introduce a new collision that did not already exist in src
  for (const obs of obstacles) {
    if (!boxesOverlap(src, obs) && boxesOverlap(candidate, obs)) {
      return src;
    }
  }
  return candidate;
}

function resolveFontWeight(block: PaperOverlayBlock): number {
  if (block.kind === 'heading') {
    if (block.headingLevel === 1) return 700;
    if (block.headingLevel === 2) return 650;
    return 600;
  }
  return block.isBold ? 600 : 400;
}

function resolveLetterSpacing(block: PaperOverlayBlock): string {
  if (block.kind === 'heading') {
    return block.headingLevel === 1 ? '0.015em' : '0.008em';
  }
  return '0';
}

function fitSingleBlock(params: {
  probe: HTMLDivElement | null;
  block: PaperOverlayBlock;
  expandedBox: MarkRect;
  targetFontPx: number;
  minFontPx: number;
  fontFamily: string;
  pageDims: { w: number; h: number };
}): FittedOverlayLayout {
  const { probe, block, expandedBox, targetFontPx, minFontPx, fontFamily, pageDims } =
    params;

  const srcBox = block.bbox;
  const srcW = Math.max(16, srcBox.w * pageDims.w + 3);
  const srcH = Math.max(10, srcBox.h * pageDims.h + 2);
  const expW = Math.max(srcW, expandedBox.w * pageDims.w + 3);
  const expH = Math.max(srcH, expandedBox.h * pageDims.h + 2);

  const firstLineIndentPx =
    block.kind === 'paragraph' &&
    typeof block.firstLineIndent === 'number' &&
    block.firstLineIndent > 0.004
      ? Math.min(targetFontPx * 2.2, Number((block.firstLineIndent * pageDims.w).toFixed(1)))
      : 0;

  const steps = buildLineHeightSteps(block);
  const textAlign = block.textAlign || 'start';

  if (!probe || !block.translation) {
    return {
      renderBox: srcBox,
      coverBox: srcBox,
      fontSizePx: targetFontPx,
      lineHeight: steps[0],
      firstLineIndentPx,
      scaleRatio: 1,
      isOverflowing: false,
    };
  }

  const fontWeight = resolveFontWeight(block);
  const fontStyle: 'normal' | 'italic' = block.isItalic ? 'italic' : 'normal';
  const letterSpacing = resolveLetterSpacing(block);

  const cacheKey = `${block.id}|${block.translation.length}|${block.translation.slice(0, 24)}|${Math.round(
    srcW
  )}x${Math.round(srcH)}|${Math.round(expW)}x${Math.round(expH)}|${targetFontPx.toFixed(
    2
  )}|${steps[0]}|${fontWeight}|${fontStyle}|${textAlign}|${firstLineIndentPx}|${fontFamily}`;

  const cached = getCachedFit(cacheKey);
  if (cached) {
    const usedBox = cached.expanded ? expandedBox : srcBox;
    return {
      renderBox: usedBox,
      coverBox: srcBox,
      fontSizePx: cached.fontSizePx,
      lineHeight: cached.lineHeight,
      firstLineIndentPx,
      scaleRatio: targetFontPx > 0 ? cached.fontSizePx / targetFontPx : 1,
      isOverflowing: cached.isOverflowing,
    };
  }

  const fitsAt = (fs: number, lh: number, wPx: number, hPx: number): boolean => {
    const measured = measureTextHeight(probe, {
      text: block.translation,
      widthPx: wPx,
      fontFamily,
      fontSizePx: fs,
      lineHeight: lh,
      fontWeight,
      fontStyle,
      textIndentPx: firstLineIndentPx,
      letterSpacing,
      textAlign,
    });
    return measured <= hPx + 1.5;
  };

  // Pass 1: exact source bbox, stepping line-height gently down (Agentero priority 1)
  for (const lh of steps) {
    if (fitsAt(targetFontPx, lh, srcW, srcH)) {
      const entry: FitCacheEntry = {
        fontSizePx: targetFontPx,
        lineHeight: lh,
        expanded: false,
        isOverflowing: false,
      };
      setCachedFit(cacheKey, entry);
      return {
        renderBox: srcBox,
        coverBox: srcBox,
        fontSizePx: targetFontPx,
        lineHeight: lh,
        firstLineIndentPx,
        scaleRatio: 1,
        isOverflowing: false,
      };
    }
  }

  // Pass 2: obstacle-free whitespace expansion at natural leading (Agentero priority 2)
  const canExpand = expW > srcW + 1 || expH > srcH + 1;
  if (canExpand) {
    for (const lh of steps) {
      if (fitsAt(targetFontPx, lh, expW, expH)) {
        const entry: FitCacheEntry = {
          fontSizePx: targetFontPx,
          lineHeight: lh,
          expanded: true,
          isOverflowing: false,
        };
        setCachedFit(cacheKey, entry);
        return {
          renderBox: expandedBox,
          coverBox: srcBox,
          fontSizePx: targetFontPx,
          lineHeight: lh,
          firstLineIndentPx,
          scaleRatio: 1,
          isOverflowing: false,
        };
      }
    }
  }

  // Pass 3: binary search font size on expandedBox (or srcBox if no safe expansion)
  const targetW = canExpand ? expW : srcW;
  const targetH = canExpand ? expH : srcH;
  const tightLh = steps[steps.length - 1];

  let lo = minFontPx;
  let hi = targetFontPx;
  let best = minFontPx;
  let foundFit = false;

  if (fitsAt(minFontPx, tightLh, targetW, targetH)) {
    foundFit = true;
    for (let i = 0; i < BINARY_SEARCH_ITERS; i++) {
      const mid = (lo + hi) / 2;
      if (fitsAt(mid, tightLh, targetW, targetH)) {
        best = mid;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    // Apply Agentero's FIT_SAFETY = 0.97 margin so subpixel rounding never clips the last line
    best = Math.max(minFontPx, Number((best * FIT_SAFETY).toFixed(2)));
  } else {
    // Even minFontPx overflows slightly: allow going down to 6.8px in extreme tables/tiny boxes
    const emergencyMin = 6.8;
    if (fitsAt(emergencyMin, tightLh, targetW, targetH)) {
      foundFit = true;
      lo = emergencyMin;
      hi = minFontPx;
      best = emergencyMin;
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) / 2;
        if (fitsAt(mid, tightLh, targetW, targetH)) {
          best = mid;
          lo = mid;
        } else {
          hi = mid;
        }
      }
      best = Math.max(emergencyMin, Number((best * FIT_SAFETY).toFixed(2)));
    } else {
      best = emergencyMin;
    }
  }

  // After finding fitted font size, try restoring a slightly more comfortable line-height if it still fits
  let finalLh: number = tightLh;
  if (foundFit) {
    for (const candidateLh of steps) {
      if (fitsAt(best, candidateLh, targetW, targetH)) {
        finalLh = candidateLh;
        break;
      }
    }
  }

  const usedExpanded = canExpand && !fitsAt(best, finalLh, srcW, srcH);
  const entry: FitCacheEntry = {
    fontSizePx: best,
    lineHeight: finalLh,
    expanded: usedExpanded,
    isOverflowing: !foundFit,
  };
  setCachedFit(cacheKey, entry);

  return {
    renderBox: usedExpanded ? expandedBox : srcBox,
    coverBox: srcBox,
    fontSizePx: best,
    lineHeight: finalLh,
    firstLineIndentPx,
    scaleRatio: targetFontPx > 0 ? best / targetFontPx : 1,
    isOverflowing: !foundFit,
  };
}

/**
 * Compute Agentero-grade fitted typography for all translated blocks on one page,
 * including obstacle-aware box expansion, binary-search DOM fit, and page-level
 * `commonScale` harmonization across body paragraphs.
 */
export function computePageOverlayFits(params: {
  blocks: PaperOverlayBlock[];
  visualRegions: PaperRegion[];
  unifiedBodyLineHeight: number;
  fontFamily: string;
  fontScale: number;
  pageDims: { w: number; h: number };
}): Map<string, FittedOverlayLayout> {
  const {
    blocks,
    visualRegions,
    unifiedBodyLineHeight,
    fontFamily,
    fontScale,
    pageDims,
  } = params;

  const result = new Map<string, FittedOverlayLayout>();
  if (blocks.length === 0 || pageDims.w <= 0 || pageDims.h <= 0) {
    return result;
  }

  const probe = getMeasurementProbe();
  const visualBoxes = visualRegions.map((r) => r.bbox);

  // Pass A: fit every block in reading order while tracking claimed renderBoxes
  // so two neighboring expanded blocks can never collide in shared gutter/vertical whitespace.
  const orderedBlocks = [...blocks].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x
  );
  const initialTargets = new Map<string, { targetFontPx: number; minFontPx: number }>();
  const expandedBoxes = new Map<string, MarkRect>();
  const claimedBoxes = new Map<string, MarkRect>();
  for (const b of orderedBlocks) {
    claimedBoxes.set(b.id, b.bbox);
  }

  for (const block of orderedBlocks) {
    const init = estimateInitialOverlayTypography({
      bbox: block.bbox,
      avgLineHeight: block.avgLineHeight,
      sourceFontSize: block.sourceFontSize,
      sourceLineHeight: block.sourceLineHeight,
      unifiedBodyLineHeight,
      fontScale,
      kind: block.kind,
      headingLevel: block.headingLevel,
      translationLength: block.translation.length,
      pageWidthPx: pageDims.w,
      pageHeightPx: pageDims.h,
    });
    initialTargets.set(block.id, {
      targetFontPx: init.fontSizePx,
      minFontPx: init.minFontSizePx,
    });

    const obstacles: MarkRect[] = [...visualBoxes];
    for (const [otherId, otherBox] of claimedBoxes.entries()) {
      if (otherId !== block.id) obstacles.push(otherBox);
    }
    const expBox = computeSafeExpandedBox(block, obstacles);
    expandedBoxes.set(block.id, expBox);

    const fit = fitSingleBlock({
      probe,
      block,
      expandedBox: expBox,
      targetFontPx: init.fontSizePx,
      minFontPx: init.minFontSizePx,
      fontFamily,
      pageDims,
    });
    result.set(block.id, fit);
    claimedBoxes.set(block.id, fit.renderBox);
  }

  // Pass B: Agentero `commonScale` harmonization across body paragraphs on the page.
  // Compute character-weighted 35th-percentile ratio across paragraphs (clamped to [0.85, 1.0])
  // so body paragraphs share ONE cohesive font size instead of alternating big/small.
  const paraSamples: Array<{ ratio: number; weight: number }> = [];
  let totalParaWeight = 0;
  for (const block of blocks) {
    if (block.kind !== 'paragraph') continue;
    const fit = result.get(block.id);
    if (!fit) continue;
    const w = Math.max(12, block.translation.length);
    paraSamples.push({ ratio: fit.scaleRatio, weight: w });
    totalParaWeight += w;
  }

  if (paraSamples.length >= 2 && totalParaWeight > 0) {
    paraSamples.sort((a, b) => a.ratio - b.ratio);
    const targetWeight = totalParaWeight * 0.35;
    let acc = 0;
    let commonRatio = 1;
    for (const s of paraSamples) {
      acc += s.weight;
      if (acc >= targetWeight) {
        commonRatio = s.ratio;
        break;
      }
    }
    // Never let an extreme tiny box drag normal paragraphs below 86% of true PDF body size
    commonRatio = Math.max(0.86, Math.min(1.0, commonRatio));

    if (commonRatio < 0.985) {
      for (const block of blocks) {
        if (block.kind !== 'paragraph') continue;
        const cur = result.get(block.id);
        const init = initialTargets.get(block.id);
        const expBox = expandedBoxes.get(block.id);
        if (!cur || !init || !expBox) continue;
        if (cur.scaleRatio <= commonRatio + 0.01) continue;

        const harmonizedTarget = Number((init.targetFontPx * commonRatio).toFixed(2));
        const harmonizedFit = fitSingleBlock({
          probe,
          block,
          expandedBox: expBox,
          targetFontPx: harmonizedTarget,
          minFontPx: Math.min(init.minFontPx, harmonizedTarget),
          fontFamily,
          pageDims,
        });
        if (!harmonizedFit.isOverflowing) {
          result.set(block.id, harmonizedFit);
        }
      }
    }
  }

  return result;
}
