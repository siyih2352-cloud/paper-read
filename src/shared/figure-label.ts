import type { PaperRegion } from './types.js';

/**
 * Shared canonical figure/table label parsing and sub-panel formatting
 * (e.g. `Figure 1`, `Figure 2`, `Figure 1B`, `Figure 2B`, `Figure 1A–C`,
 * `Extended Data Fig. 3B`, `Supplementary Fig. S1B`).
 */

const VALID_PANEL_LETTER_RE = /^[A-L]$/;

export function formatPanelLetters(rawLetters: string[]): string {
  const unique = Array.from(
    new Set(
      rawLetters
        .map((l) => l.trim().toUpperCase())
        .filter((l) => VALID_PANEL_LETTER_RE.test(l))
    )
  ).sort((a, b) => a.charCodeAt(0) - b.charCodeAt(0));

  if (unique.length === 0) return '';
  if (unique.length === 1) return unique[0];

  let contiguous = true;
  for (let i = 1; i < unique.length; i++) {
    if (unique[i].charCodeAt(0) !== unique[i - 1].charCodeAt(0) + 1) {
      contiguous = false;
      break;
    }
  }
  if (contiguous) {
    return `${unique[0]}–${unique[unique.length - 1]}`;
  }
  return unique.join(',');
}

/**
 * Normalize a raw matched panel expression such as `b`, `a-c`, `A, B`, `B–D`
 * into a crisp uppercase suffix (`B`, `A–C`, `A–B`, `B–D`).
 */
function normalizeMatchedPanelSpec(spec: string | undefined): string {
  if (!spec) return '';
  const cleaned = spec.trim();
  if (!cleaned) return '';

  // Explicit range like "A-C" or "b–d"
  const rangeMatch = /^([A-La-l])\s*[-–—]\s*([A-La-l])$/.exec(cleaned);
  if (rangeMatch) {
    const a = rangeMatch[1].toUpperCase();
    const b = rangeMatch[2].toUpperCase();
    if (a === b) return a;
    return a.charCodeAt(0) < b.charCodeAt(0) ? `${a}–${b}` : `${b}–${a}`;
  }

  // Comma / & / single letter list like "B" or "A, B" or "A, C"
  const parts = cleaned
    .split(/[\s,&]+/)
    .map((p) => p.trim().toUpperCase())
    .filter((p) => VALID_PANEL_LETTER_RE.test(p));
  return formatPanelLetters(parts);
}

/**
 * Detect standalone sub-panel marker blocks near a figure fragment (e.g. "A", "B", "(B)", "b.", "Panel B").
 * Rejects numbers, common words, and letters beyond L.
 */
export function extractStandalonePanelLetter(text: string): string | null {
  const clean = (text || '').replace(/[*_`#]+/g, '').trim();
  if (!clean || clean.length > 10) return null;
  const m =
    /^(?:Panel\s+)?\(?([A-La-l])\)?[.:]?$/.exec(clean);
  if (!m) return null;
  return m[1].toUpperCase();
}

const PANEL_SUFFIX_CAPTURE =
  '(?:([A-La-l](?![A-Za-z])(?:\\s*(?:[-–—]|,|&)\\s*[A-La-l](?![A-Za-z]))*)|\\s*\\(\\s*([A-La-l](?:\\s*(?:[-–—]|,|&)\\s*[A-La-l])*)\\s*\\))?';

/**
 * Extract canonical ref key & display label from a caption or title string,
 * preserving sub-panel identifiers when present.
 *
 * Examples:
 *  - "Figure 2. Overview of ..." -> { refKey: "fig:2", label: "Figure 2" }
 *  - "Figure 1B. Kaplan-Meier ..." -> { refKey: "fig:1", label: "Figure 1B" }
 *  - "Fig. 2 (B): Sensitivity ..." -> { refKey: "fig:2", label: "Figure 2B" }
 *  - "Extended Data Fig. 3 | ..." -> { refKey: "ext-fig:3", label: "Extended Data Fig. 3" }
 *  - "Supplementary Fig. S1B ..." -> { refKey: "supp-fig:s1", label: "Supplementary Fig. S1B" }
 *  - "Table 1: Comparison" -> { refKey: "table:1", label: "Table 1" }
 *  - "图 3B 系统架构" -> { refKey: "fig:3", label: "图 3B" }
 */
export function parseCanonicalRefLabel(
  text: string
): { refKey: string; label: string } | null {
  const clean = (text || '').replace(/[*_`#]+/g, '').trim();
  if (!clean) return null;

  const patterns: Array<{
    re: RegExp;
    prefix: string;
    fmt: (num: string, panel: string) => string;
  }> = [
    {
      re: new RegExp(
        `^(?:Extended\\s+Data\\s+(?:Figure|Fig\\.?))\\s*([S]?\\d+)${PANEL_SUFFIX_CAPTURE}`,
        'i'
      ),
      prefix: 'ext-fig',
      fmt: (num, panel) => `Extended Data Fig. ${num}${panel}`,
    },
    {
      re: new RegExp(
        `^(?:Extended\\s+Data\\s+Table)\\s*([S]?\\d+)${PANEL_SUFFIX_CAPTURE}`,
        'i'
      ),
      prefix: 'ext-table',
      fmt: (num, panel) => `Extended Data Table ${num}${panel}`,
    },
    {
      re: new RegExp(
        `^(?:Supplement(?:ary|al)\\s+(?:Figure|Fig\\.?))\\s*([S]?\\d+)${PANEL_SUFFIX_CAPTURE}`,
        'i'
      ),
      prefix: 'supp-fig',
      fmt: (num, panel) => `Supplementary Fig. ${num}${panel}`,
    },
    {
      re: new RegExp(
        `^(?:Supplement(?:ary|al)\\s+Table)\\s*([S]?\\d+)${PANEL_SUFFIX_CAPTURE}`,
        'i'
      ),
      prefix: 'supp-table',
      fmt: (num, panel) => `Supplementary Table ${num}${panel}`,
    },
    {
      re: new RegExp(
        `^(?:Figure|Fig\\.?)\\s*([S]?\\d+)${PANEL_SUFFIX_CAPTURE}`,
        'i'
      ),
      prefix: 'fig',
      fmt: (num, panel) => `Figure ${num}${panel}`,
    },
    {
      re: new RegExp(
        `^(?:Table|Tab\\.?)\\s*([S]?\\d+)${PANEL_SUFFIX_CAPTURE}`,
        'i'
      ),
      prefix: 'table',
      fmt: (num, panel) => `Table ${num}${panel}`,
    },
    {
      re: new RegExp(`^图\\s*([S]?\\d+)${PANEL_SUFFIX_CAPTURE}`, 'i'),
      prefix: 'fig',
      fmt: (num, panel) => `图 ${num}${panel}`,
    },
    {
      re: new RegExp(`^表\\s*([S]?\\d+)${PANEL_SUFFIX_CAPTURE}`, 'i'),
      prefix: 'table',
      fmt: (num, panel) => `表 ${num}${panel}`,
    },
  ];

  for (const p of patterns) {
    const m = clean.match(p.re);
    if (m) {
      const numRaw = m[1];
      const numDisplay = /^s/i.test(numRaw) ? `S${numRaw.slice(1)}` : numRaw;
      const panel = normalizeMatchedPanelSpec(m[2] || m[3]);
      return {
        refKey: `${p.prefix}:${numRaw.toLowerCase()}`,
        label: p.fmt(numDisplay, panel),
      };
    }
  }
  return null;
}

export function hasExplicitPanelSuffix(label: string): boolean {
  const clean = (label || '').trim();
  return /\d[A-L](?:(?:[-–—]|,)[A-L])*$/.test(clean);
}

export function appendPanelSuffixToLabel(baseLabel: string, panelSuffix: string): string {
  const cleanBase = (baseLabel || '').trim();
  const cleanPanel = normalizeMatchedPanelSpec(panelSuffix);
  if (!cleanBase || !cleanPanel) return cleanBase;
  if (hasExplicitPanelSuffix(cleanBase)) return cleanBase;
  if (/\d$/.test(cleanBase)) {
    return `${cleanBase}${cleanPanel}`;
  }
  return `${cleanBase} ${cleanPanel}`;
}

/**
 * Check if a caption mentions a single explicit panel after a continuation or header
 * (e.g. "Figure 1 (continued). (B) Kaplan-Meier..." -> "B").
 * Returns null if multiple distinct panels (e.g. (A) and (B)) are mentioned.
 */
export function extractSingleCaptionPanelSuffix(caption: string): string | null {
  const clean = (caption || '').replace(/[*_`#]+/g, '').trim();
  if (!clean) return null;

  // Strip leading canonical header first
  const withoutHeader = clean.replace(
    /^(?:(?:Extended\s+Data|Supplement(?:ary|al))\s+)?(?:Figure|Fig\.?|图)\s*[S]?\d+(?:\s*\(\s*cont(?:inued|\.?)\s*\))?\s*[.:|—–-]?\s*/i,
    ''
  );
  if (!withoutHeader || withoutHeader === clean) return null;

  // Only inspect explicit parenthesized panel tags like "(B)" or leading "Panel B"
  const found = new Set<string>();
  const leadPanel = /^(?:\(\s*([A-La-l])\s*\)|Panel\s+([A-La-l])\b)/i.exec(withoutHeader);
  if (leadPanel) {
    found.add((leadPanel[1] || leadPanel[2]).toUpperCase());
  }
  const allParenPanels = withoutHeader.matchAll(/\(\s*([A-L])\s*\)/g);
  for (const m of allParenPanels) {
    found.add(m[1].toUpperCase());
  }

  if (found.size === 1) {
    const only = Array.from(found)[0];
    // Require that this single panel marker appears near the start of the caption body
    // so an incidental "(A)" deep inside a statistical note is never misread.
    if (leadPanel) return only;
  }
  return null;
}

/**
 * Produce the single clean display tag for an extracted figure region
 * (e.g. `Figure 1`, `Figure 2`, `Figure 1B`, `Figure 2B`, `Extended Data Fig. 3B`),
 * working seamlessly on both newly parsed and already-persisted `layout.json` files.
 */
export function formatFigureDisplayLabel(
  region: Pick<PaperRegion, 'kind' | 'label' | 'caption' | 'refKey'>
): string {
  const rawLabel = (region.label || '').trim();
  if (region.kind !== 'figure') {
    return rawLabel || region.kind;
  }

  if (rawLabel && hasExplicitPanelSuffix(rawLabel)) {
    return rawLabel;
  }

  const fromCaption = region.caption ? parseCanonicalRefLabel(region.caption) : null;
  if (fromCaption && hasExplicitPanelSuffix(fromCaption.label)) {
    return fromCaption.label;
  }

  const baseLabel = rawLabel || fromCaption?.label || 'Figure';

  if (region.caption) {
    const singlePanel = extractSingleCaptionPanelSuffix(region.caption);
    if (singlePanel) {
      return appendPanelSuffixToLabel(baseLabel, singlePanel);
    }
  }

  return baseLabel;
}
