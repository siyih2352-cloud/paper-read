import type {
  MarkRect,
  PaperLayout,
  PaperOverlayBlock,
  PaperRegion,
} from '../../shared/types';
import { isCaptionText } from '../../shared/overlay-layout';

export interface VisualRefTarget {
  refKey: string;
  label: string;
  shortLabel: string;
  targetPage: number;
  targetRegionId?: string;
  targetBbox: MarkRect;
}

export interface PageMarginRefAnchor {
  id: string;
  page: number;
  y: number;
  side: 'left' | 'right';
  sourceBbox: MarkRect;
  refs: VisualRefTarget[];
}

export function formatShortVisualRefLabel(refKey: string, fallbackLabel?: string): string {
  const m = /^(ext-fig|supp-fig|supp-table|fig|table):(\d+)$/i.exec(refKey);
  if (!m) return fallbackLabel || refKey;
  const kind = m[1].toLowerCase();
  const num = m[2];
  if (kind === 'fig') return `图${num}`;
  if (kind === 'table') return `表${num}`;
  if (kind === 'supp-fig') return `附图S${num}`;
  if (kind === 'supp-table') return `附表S${num}`;
  if (kind === 'ext-fig') return `扩展图${num}`;
  return fallbackLabel || refKey;
}

function formatFullVisualRefLabel(refKey: string): string {
  const m = /^(ext-fig|supp-fig|supp-table|fig|table):(\d+)$/i.exec(refKey);
  if (!m) return refKey;
  const kind = m[1].toLowerCase();
  const num = m[2];
  if (kind === 'fig') return `Figure ${num}`;
  if (kind === 'table') return `Table ${num}`;
  if (kind === 'supp-fig') return `Supplementary Fig. S${num}`;
  if (kind === 'supp-table') return `Supplementary Table S${num}`;
  if (kind === 'ext-fig') return `Extended Data Fig. ${num}`;
  return refKey;
}

/**
 * Extract normalized Figure / Table reference keys (e.g. 'fig:1', 'table:2')
 * from English source text or translated Chinese text.
 */
export function extractVisualRefKeysFromText(text: string): string[] {
  if (!text) return [];
  const keys: string[] = [];
  const seen = new Set<string>();
  const pushKey = (k: string) => {
    if (!seen.has(k)) {
      seen.add(k);
      keys.push(k);
    }
  };

  let masked = text;
  const specificPatterns: Array<[RegExp, string]> = [
    [/\bExtended\s+Data\s+Fig(?:ures?|s)?\.?\s*(\d+)/gi, 'ext-fig'],
    [/扩展数据图\s*(\d+)/g, 'ext-fig'],
    [/\bSupplement(?:al|ary)\s+Fig(?:ures?|s)?\.?\s*[S]?(\d+)/gi, 'supp-fig'],
    [/(?:补充图|附图)\s*[S]?(\d+)/gi, 'supp-fig'],
    [/\bSupplement(?:al|ary)\s+Tab(?:les?|s)?\.?\s*[S]?(\d+)/gi, 'supp-table'],
    [/(?:补充表|附表)\s*[S]?(\d+)/gi, 'supp-table'],
  ];

  for (const [re, prefix] of specificPatterns) {
    masked = masked.replace(re, (full, num) => {
      pushKey(`${prefix}:${num}`);
      return ' '.repeat(full.length);
    });
  }

  const figRe =
    /\b(?:Figures?|Figs?\.?)\s*(\d+)(?:[A-Za-z])?(?:\s*(?:[-–—]|to|and|&|,)\s*(\d+)(?:[A-Za-z])?)?/gi;
  let m: RegExpExecArray | null;
  while ((m = figRe.exec(masked)) !== null) {
    const n1 = Number(m[1]);
    if (Number.isFinite(n1) && n1 >= 1 && n1 <= 40) pushKey(`fig:${n1}`);
    if (m[2]) {
      const n2 = Number(m[2]);
      if (Number.isFinite(n2) && n2 >= 1 && n2 <= 40) pushKey(`fig:${n2}`);
    }
  }

  const zhFigRe = /(?<![附充据])图\s*(\d+)/g;
  while ((m = zhFigRe.exec(masked)) !== null) {
    const n1 = Number(m[1]);
    if (Number.isFinite(n1) && n1 >= 1 && n1 <= 40) pushKey(`fig:${n1}`);
  }

  const tableRe =
    /\b(?:Tables?|Tabs?\.?)\s*(\d+)(?:\s*(?:[-–—]|to|and|&|,)\s*(\d+))?/gi;
  while ((m = tableRe.exec(masked)) !== null) {
    const n1 = Number(m[1]);
    if (Number.isFinite(n1) && n1 >= 1 && n1 <= 40) pushKey(`table:${n1}`);
    if (m[2]) {
      const n2 = Number(m[2]);
      if (Number.isFinite(n2) && n2 >= 1 && n2 <= 40) pushKey(`table:${n2}`);
    }
  }

  const zhTableRe = /(?<![附充])表\s*(\d+)/g;
  while ((m = zhTableRe.exec(masked)) !== null) {
    const n1 = Number(m[1]);
    if (Number.isFinite(n1) && n1 >= 1 && n1 <= 40) pushKey(`table:${n1}`);
  }

  return keys;
}

/**
 * Build Figure / Table jump targets strictly from PaddleOCR `layout.json` regions.
 */
export function buildVisualRefTargetsFromLayout(
  layout: PaperLayout | null
): Map<string, VisualRefTarget> {
  const map = new Map<string, VisualRefTarget>();
  if (!layout?.regions?.length) return map;

  for (const r of layout.regions) {
    if (!r.refKey) continue;
    const existing = map.get(r.refKey);
    const isVisual = r.kind === 'figure' || r.kind === 'table';
    if (!existing || isVisual) {
      map.set(r.refKey, {
        refKey: r.refKey,
        label: r.label || formatFullVisualRefLabel(r.refKey),
        shortLabel: formatShortVisualRefLabel(r.refKey, r.label),
        targetPage: r.page,
        targetRegionId: r.id,
        targetBbox: r.bbox,
      });
    }
  }
  return map;
}

/**
 * Synchronously compute outer-margin Figure/Table jump chip anchors for a parsed page
 * in both Full-Text Chinese Overlay mode and Original English PDF mode.
 */
export function computePageMarginRefAnchors(params: {
  pageNum: number;
  pageRegions: PaperRegion[];
  overlayEnabled: boolean;
  overlayBlocks: PaperOverlayBlock[];
  targetsByKey: Map<string, VisualRefTarget>;
}): PageMarginRefAnchor[] {
  const { pageNum, pageRegions, overlayEnabled, overlayBlocks, targetsByKey } = params;
  if (targetsByKey.size === 0) return [];

  interface MentionBlock {
    id: string;
    text: string;
    bbox: MarkRect;
  }

  const mentionBlocks: MentionBlock[] = [];
  if (overlayEnabled && overlayBlocks.length > 0) {
    for (const b of overlayBlocks) {
      if (b.kind === 'caption') continue;
      mentionBlocks.push({
        id: b.id,
        text: `${b.sourceText || ''}\n${b.translation || ''}`,
        bbox: b.bbox,
      });
    }
  } else {
    for (const r of pageRegions) {
      if (r.kind !== 'paragraph') continue;
      mentionBlocks.push({
        id: r.id,
        text: r.content || '',
        bbox: r.bbox,
      });
    }
  }

  const rawAnchors: PageMarginRefAnchor[] = [];
  for (const blk of mentionBlocks) {
    if (isCaptionText(blk.text)) continue;
    const keys = extractVisualRefKeysFromText(blk.text);
    if (keys.length === 0) continue;

    const matchedTargets: VisualRefTarget[] = [];
    for (const k of keys) {
      const t = targetsByKey.get(k);
      if (!t) continue;
      if (
        t.targetPage === pageNum &&
        Math.abs(blk.bbox.y - t.targetBbox.y) < 0.03 &&
        Math.abs(blk.bbox.x - t.targetBbox.x) < 0.08
      ) {
        continue;
      }
      matchedTargets.push(t);
    }
    if (matchedTargets.length === 0) continue;

    const isLeftColumn = blk.bbox.w <= 0.48 && blk.bbox.x + blk.bbox.w <= 0.54;
    rawAnchors.push({
      id: `mref-${pageNum}-${blk.id}`,
      page: pageNum,
      y: Math.max(0.03, Math.min(0.93, blk.bbox.y)),
      side: isLeftColumn ? 'left' : 'right',
      sourceBbox: blk.bbox,
      refs: matchedTargets.slice(0, 3),
    });
  }

  const bySide: Record<'left' | 'right', PageMarginRefAnchor[]> = {
    left: [],
    right: [],
  };
  for (const a of rawAnchors) bySide[a.side].push(a);

  const spaced: PageMarginRefAnchor[] = [];
  for (const side of ['left', 'right'] as const) {
    const list = bySide[side].sort((a, b) => a.y - b.y);
    let prevBottom = -1;
    for (const item of list) {
      const estHeight = item.refs.length * 0.024 + 0.012;
      const placedY = Math.max(item.y, prevBottom + 0.008);
      if (placedY > 0.94) continue;
      prevBottom = placedY + estHeight;
      spaced.push({ ...item, y: placedY });
    }
  }

  return spaced;
}
