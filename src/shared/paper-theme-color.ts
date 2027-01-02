/**
 * Shared sRGB color adaptation for PDF paper reading themes (`white`, `beige`, `green`, `dark`).
 *
 * Crucially, dark mode reproduces the exact W3C Filter Effects Level 1 sRGB pipeline used by
 * `.pdf-page-wrapper.paper-theme-dark > .pdf-page-canvas`:
 *   filter: invert(0.89) hue-rotate(180deg) contrast(1.06) brightness(0.95)
 * so every overlay paper backing patch matches the underlying dark-mode PDF canvas pixel-for-pixel
 * across pure white pages, light gray boxes, pastel callout cards, and dark banners.
 */

export type ResolvedPaperTheme = 'white' | 'beige' | 'green' | 'dark';

export interface SampledBoxPalette {
  /** Final theme-adapted CSS background color (for gradients & contrast logic) */
  bg: string;
  /** Raw unfiltered PDF canvas background RGB (used by `.overlay-paper-layer` in dark mode so CSS filter matches canvas 1:1) */
  rawBg: string;
  fg: string;
  isDarkBg: boolean;
}

export interface RgbSample {
  r: number;
  g: number;
  b: number;
  lum: number;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

/**
 * Exact W3C Filter Effects Level 1 sRGB transform matching:
 * `filter: invert(0.89) hue-rotate(180deg) contrast(1.06) brightness(0.95)`
 */
export function applyDarkPaperFilterRgb(
  r: number,
  g: number,
  b: number
): { r: number; g: number; b: number } {
  const rn = clamp01(r / 255);
  const gn = clamp01(g / 255);
  const bn = clamp01(b / 255);

  // 1. invert(0.89): c' = c * (1 - 0.89) + (1 - c) * 0.89
  const ir = clamp01(rn * 0.11 + (1 - rn) * 0.89);
  const ig = clamp01(gn * 0.11 + (1 - gn) * 0.89);
  const ib = clamp01(bn * 0.11 + (1 - bn) * 0.89);

  // 2. hue-rotate(180deg) (exact W3C/Blink FEColorMatrix for cos=-1, sin=0)
  const hr = clamp01(-0.574 * ir + 1.43 * ig + 0.144 * ib);
  const hg = clamp01(0.426 * ir + 0.43 * ig + 0.144 * ib);
  const hb = clamp01(0.426 * ir + 1.43 * ig - 0.856 * ib);

  // 3. contrast(1.06): c' = (c - 0.5) * 1.06 + 0.5
  const cr = clamp01((hr - 0.5) * 1.06 + 0.5);
  const cg = clamp01((hg - 0.5) * 1.06 + 0.5);
  const cb = clamp01((hb - 0.5) * 1.06 + 0.5);

  // 4. brightness(0.95): c' = c * 0.95
  return {
    r: Math.round(clamp01(cr * 0.95) * 255),
    g: Math.round(clamp01(cg * 0.95) * 255),
    b: Math.round(clamp01(cb * 0.95) * 255),
  };
}

const WHITE_DARK_FILTERED = applyDarkPaperFilterRgb(255, 255, 255);

export const DARK_PAPER_DEFAULT_BG = `rgb(${WHITE_DARK_FILTERED.r}, ${WHITE_DARK_FILTERED.g}, ${WHITE_DARK_FILTERED.b})`;

export const DEFAULT_PALETTE_BY_THEME: Record<ResolvedPaperTheme, SampledBoxPalette> = {
  white: { bg: '#ffffff', rawBg: '#ffffff', fg: '#1a1a1a', isDarkBg: false },
  beige: { bg: '#f5efe0', rawBg: '#ffffff', fg: '#2b251c', isDarkBg: false },
  green: { bg: '#e6f2e8', rawBg: '#ffffff', fg: '#1d2d22', isDarkBg: false },
  dark: { bg: DARK_PAPER_DEFAULT_BG, rawBg: '#ffffff', fg: '#e5e7eb', isDarkBg: true },
};

export function adaptRgbForPaperTheme(
  r: number,
  g: number,
  b: number,
  paperTheme: ResolvedPaperTheme
): SampledBoxPalette {
  const rr = Math.round(r);
  const rg = Math.round(g);
  const rb = Math.round(b);
  const rawBg = `rgb(${rr}, ${rg}, ${rb})`;
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;

  if (paperTheme === 'beige') {
    const nr = Math.round((r * 245) / 255);
    const ng = Math.round((g * 239) / 255);
    const nb = Math.round((b * 224) / 255);
    const isDarkBg = lum < 128;
    return {
      bg: `rgb(${nr}, ${ng}, ${nb})`,
      rawBg,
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
      rawBg,
      fg: isDarkBg ? '#f8fafc' : '#1d2d22',
      isDarkBg,
    };
  }

  if (paperTheme === 'dark') {
    const filtered = applyDarkPaperFilterRgb(r, g, b);
    const filteredLum =
      0.299 * filtered.r + 0.587 * filtered.g + 0.114 * filtered.b;
    const isDarkBg = filteredLum < 140;
    return {
      bg: `rgb(${filtered.r}, ${filtered.g}, ${filtered.b})`,
      rawBg,
      fg: isDarkBg ? '#e5e7eb' : '#111827',
      isDarkBg,
    };
  }

  const isDarkBg = lum < 128;
  return {
    bg: rawBg,
    rawBg,
    fg: isDarkBg ? '#f8fafc' : '#1a1a1a',
    isDarkBg,
  };
}

/**
 * Pick the true paper/box background RGB from perimeter samples while rejecting
 * anti-aliased glyph pixels, thin border lines, and stray descenders.
 */
export function pickDominantPaperSample(
  samples: RgbSample[]
): { r: number; g: number; b: number } | null {
  if (samples.length === 0) return null;

  // Fast path: if at least 35% of perimeter samples are pure/near-white paper, snap to pure white
  // so stray gray anti-aliased glyph pixels can never cause visible patch seams (especially in dark mode).
  const nearWhiteCount = samples.filter(
    (s) =>
      s.lum >= 246 &&
      Math.max(s.r, s.g, s.b) - Math.min(s.r, s.g, s.b) <= 14
  ).length;
  if (nearWhiteCount >= Math.max(2, Math.ceil(samples.length * 0.35))) {
    return { r: 255, g: 255, b: 255 };
  }

  // Cluster samples into 8-step RGB buckets and select the dominant background bucket
  interface Bucket {
    count: number;
    sumR: number;
    sumG: number;
    sumB: number;
    sumLum: number;
  }
  const buckets = new Map<string, Bucket>();
  for (const s of samples) {
    const key = `${Math.round(s.r / 8)}-${Math.round(s.g / 8)}-${Math.round(s.b / 8)}`;
    const b = buckets.get(key);
    if (b) {
      b.count++;
      b.sumR += s.r;
      b.sumG += s.g;
      b.sumB += s.b;
      b.sumLum += s.lum;
    } else {
      buckets.set(key, {
        count: 1,
        sumR: s.r,
        sumG: s.g,
        sumB: s.b,
        sumLum: s.lum,
      });
    }
  }

  const allBuckets = Array.from(buckets.values());
  const maxCount = Math.max(...allBuckets.map((b) => b.count));

  // Prefer frequent clusters (at least 60% of the top frequency) with highest luminance
  // so dark text strokes / divider rules never outrank the true paper/box background.
  const strong = allBuckets
    .filter((b) => b.count >= Math.max(2, Math.ceil(maxCount * 0.6)))
    .sort((a, b) => b.sumLum / b.count - a.sumLum / a.count);

  if (strong.length > 0) {
    const win = strong[0];
    return {
      r: Math.round(win.sumR / win.count),
      g: Math.round(win.sumG / win.count),
      b: Math.round(win.sumB / win.count),
    };
  }

  // Fallback: 80th percentile luminance sample
  const sorted = [...samples].sort((a, b) => a.lum - b.lum);
  const pick = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.8))];
  return { r: pick.r, g: pick.g, b: pick.b };
}
