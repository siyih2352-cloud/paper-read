import type * as pdfjsLib from 'pdfjs-dist';
import type { PaperLayout } from '../../shared/types';

export interface TocItem {
  id: string;
  title: string;
  level: 1 | 2 | 3;
  page: number; // 1-indexed
  /** Normalized vertical coordinate [0..1] from top of page */
  yNorm: number;
  regionId?: string;
}

const CANONICAL_H1_RE =
  /^(?:abstract|introduction|background|related\s+work|preliminaries|overview|methods?|materials?\s+and\s+methods?|experimental(?:\s+procedures?)?|methodology|results?(?:\s+and\s+discussion)?|experiments?|evaluation|discussion|conclusions?|summary|limitations?|acknowledg?ments?|author\s+contributions?|funding|conflicts?\s+of\s+interest|data\s+availability|references?|bibliography|appendix|supplementary(?:\s+material)?|引言|摘要|背景|相关工作|方法|实验|结果|讨论|结论|致谢|参考文献)$/i;

const NOISE_LINE_RE =
  /^(?:fig(?:ure)?\.?\s*\d|table\s*\d|extended\s+data|supplemental\s+(?:fig|table)|note:|https?:\/\/|doi:|©|\d+$|page\s+\d|volume\s+\d|research\s+article|clinical\s+research|original\s+article|review\s+article)/i;

function normalizeKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
}

function inferNumberedLevel(title: string): 1 | 2 | 3 | null {
  const t = title.trim();
  if (/^[1-9]\d?\.\d{1,2}\.\d{1,2}\.?\s+[A-Za-z\u4e00-\u9fff]/.test(t)) return 3;
  if (/^[1-9]\d?\.\d{1,2}\.?\s+[A-Za-z\u4e00-\u9fff]/.test(t)) return 2;
  if (/^(?:[1-9]\d?\.?\s+[A-Z\u4e00-\u9fff]|[IVX]{1,4}\.\s+[A-Z])/.test(t)) return 1;
  if (/^[A-Z]\.\s+[A-Z]/.test(t)) return 2;
  return null;
}

function cleanHeadingTitle(raw: string): string {
  return raw
    .replace(/^#+\s*/, '')
    .replace(/([a-zA-Z])-\s+([a-z])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

async function resolveOutlineDest(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  dest: unknown
): Promise<{ page: number; yNorm: number } | null> {
  try {
    let resolved = dest;
    if (typeof dest === 'string') {
      resolved = await pdfDoc.getDestination(dest);
    }
    if (!Array.isArray(resolved) || resolved.length === 0) return null;
    const ref = resolved[0];
    let pageIdx = -1;
    if (typeof ref === 'number') {
      pageIdx = ref;
    } else if (ref && typeof ref === 'object') {
      pageIdx = await pdfDoc.getPageIndex(ref as never);
    }
    if (pageIdx < 0 || pageIdx >= pdfDoc.numPages) return null;

    let yNorm = 0;
    const fitType = (resolved[1] as { name?: string } | undefined)?.name;
    const page = await pdfDoc.getPage(pageIdx + 1);
    const vp = page.getViewport({ scale: 1 });
    if (fitType === 'XYZ' && typeof resolved[3] === 'number' && vp.height > 0) {
      yNorm = Math.max(0, Math.min(0.95, 1 - resolved[3] / vp.height));
    } else if (fitType === 'FitH' && typeof resolved[2] === 'number' && vp.height > 0) {
      yNorm = Math.max(0, Math.min(0.95, 1 - resolved[2] / vp.height));
    }
    return { page: pageIdx + 1, yNorm };
  } catch {
    return null;
  }
}

interface OutlineNodeLike {
  title: string;
  dest: unknown;
  items?: unknown[];
}

async function extractBuiltInOutline(
  pdfDoc: pdfjsLib.PDFDocumentProxy
): Promise<TocItem[]> {
  let outline: OutlineNodeLike[] | null = null;
  try {
    outline = (await pdfDoc.getOutline()) as OutlineNodeLike[] | null;
  } catch {
    return [];
  }
  if (!outline || outline.length === 0) return [];

  const result: TocItem[] = [];
  let seq = 0;

  async function walk(
    nodes: Array<{ title: string; dest: unknown; items?: unknown[] }>,
    depth: number
  ) {
    for (const node of nodes) {
      const title = cleanHeadingTitle(node.title || '');
      if (title) {
        const target = await resolveOutlineDest(pdfDoc, node.dest);
        if (target) {
          const level = (Math.min(3, Math.max(1, depth)) as 1 | 2 | 3);
          result.push({
            id: `pdf-toc-${++seq}`,
            title,
            level,
            page: target.page,
            yNorm: target.yNorm,
          });
        }
      }
      if (Array.isArray(node.items) && node.items.length > 0) {
        await walk(node.items as typeof nodes, depth + 1);
      }
    }
  }

  await walk(outline, 1);

  // If the outline wraps the entire document in a single root title node, unwrap one level
  if (
    result.length >= 3 &&
    result[0].level === 1 &&
    result.slice(1).every((item) => item.level >= 2)
  ) {
    return result.slice(1).map((item) => ({
      ...item,
      level: Math.max(1, item.level - 1) as 1 | 2 | 3,
    }));
  }

  return result;
}

interface VisualLine {
  page: number;
  col: number;
  yPdf: number;
  yNorm: number;
  xNorm: number;
  text: string;
  maxH: number;
  dominantFont: string;
  bodyCharCount: number;
  nonBodyCharCount: number;
  startsWithNonBody: boolean;
  leadNonBodyText: string;
  leadFont: string;
}

async function extractTypographyToc(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  layout: PaperLayout | null
): Promise<TocItem[]> {
  // Build fast lookup of figure/table/caption bounding boxes to skip chart/table internals
  const skipBoxesByPage = new Map<number, Array<{ x: number; y: number; w: number; h: number }>>();
  if (layout) {
    for (const r of layout.regions) {
      if (r.kind === 'figure' || r.kind === 'table' || r.kind === 'caption') {
        const list = skipBoxesByPage.get(r.page) || [];
        list.push(r.bbox);
        skipBoxesByPage.set(r.page, list);
      }
    }
  }
  const isInsideVisualBox = (page: number, xNorm: number, yNorm: number): boolean => {
    const boxes = skipBoxesByPage.get(page);
    if (!boxes) return false;
    for (const b of boxes) {
      if (
        xNorm >= b.x - 0.015 &&
        xNorm <= b.x + b.w + 0.015 &&
        yNorm >= b.y - 0.01 &&
        yNorm <= b.y + b.h + 0.01
      ) {
        return true;
      }
    }
    return false;
  };
  const maxPages = Math.min(pdfDoc.numPages, 60);
  const pageRawItems: Array<{
    page: number;
    width: number;
    height: number;
    items: Array<{
      str: string;
      x: number;
      y: number;
      h: number;
      w: number;
      fontName: string;
    }>;
  }> = [];

  const fontSizeCounts = new Map<string, number>();

  for (let p = 1; p <= maxPages; p++) {
    const page = await pdfDoc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const items: Array<{
      str: string;
      x: number;
      y: number;
      h: number;
      w: number;
      fontName: string;
    }> = [];

    for (const raw of tc.items) {
      if (!('str' in raw)) continue;
      const str = raw.str;
      if (!str || !str.trim()) continue;
      const tr = raw.transform;
      const h = Math.max(Math.abs(tr[3]), Math.abs(tr[0]));
      if (h < 5 || h > 48) continue;
      const x = tr[4];
      const y = tr[5];
      const yNorm = 1 - y / vp.height;
      items.push({
        str,
        x,
        y,
        h,
        w: raw.width || 0,
        fontName: raw.fontName || '',
      });
      // Count body text font histogram (ignore margins & page 1 top title area)
      if (yNorm >= 0.08 && yNorm <= 0.92 && (p > 1 || yNorm > 0.32)) {
        const key = `${raw.fontName || ''}@@${(Math.round(h * 2) / 2).toFixed(1)}`;
        fontSizeCounts.set(key, (fontSizeCounts.get(key) || 0) + str.trim().length);
      }
    }
    pageRawItems.push({ page: p, width: vp.width, height: vp.height, items });
  }

  if (fontSizeCounts.size === 0) return [];

  // Identify dominant body font & font size
  let bodyKey = '';
  let maxCount = 0;
  for (const [k, c] of fontSizeCounts.entries()) {
    if (c > maxCount) {
      maxCount = c;
      bodyKey = k;
    }
  }
  const [bodyFont, bodySizeStr] = bodyKey.split('@@');
  const bodySize = Number.parseFloat(bodySizeStr) || 9.5;

  // Build column-aware visual lines across all pages
  const allLines: VisualLine[] = [];
  for (const pg of pageRawItems) {
    const midX = pg.width * 0.48;
    // Detect whether page is two-column
    const leftCount = pg.items.filter((it) => it.x < midX && it.w < pg.width * 0.46).length;
    const rightCount = pg.items.filter((it) => it.x >= midX && it.w < pg.width * 0.46).length;
    const isTwoCol = leftCount > 12 && rightCount > 12;

    const lineBuckets: Array<{
      col: number;
      yPdf: number;
      items: typeof pg.items;
    }> = [];

    for (const it of pg.items) {
      const yNorm = 1 - it.y / pg.height;
      const xNorm = it.x / pg.width;
      if (yNorm < 0.055 || yNorm > 0.945) continue; // skip running header/footer
      if (isInsideVisualBox(pg.page, xNorm, yNorm)) continue;
      const col = isTwoCol && it.x >= midX ? 1 : 0;
      let matched = false;
      for (let i = lineBuckets.length - 1; i >= Math.max(0, lineBuckets.length - 6); i--) {
        const b = lineBuckets[i];
        if (b.col === col && Math.abs(b.yPdf - it.y) <= Math.max(2.6, it.h * 0.42)) {
          b.items.push(it);
          matched = true;
          break;
        }
      }
      if (!matched) {
        lineBuckets.push({ col, yPdf: it.y, items: [it] });
      }
    }

    lineBuckets.sort((a, b) => a.col - b.col || b.yPdf - a.yPdf);

    for (const bucket of lineBuckets) {
      bucket.items.sort((a, b) => a.x - b.x);
      let text = '';
      let maxH = 0;
      let bodyChars = 0;
      let nonBodyChars = 0;
      const fontChars = new Map<string, number>();

      // Track contiguous leading non-body span (for run-in subheadings)
      let leadNonBodyText = '';
      let leadFont = '';
      let stillLeading = true;

      for (let idx = 0; idx < bucket.items.length; idx++) {
        const it = bucket.items[idx];
        const piece = it.str;
        const trimmed = piece.trim();
        if (!trimmed) continue;

        if (idx > 0) {
          const prev = bucket.items[idx - 1];
          const gap = it.x - (prev.x + prev.w);
          if (gap > Math.max(1.2, it.h * 0.14) && !text.endsWith(' ') && !piece.startsWith(' ')) {
            text += ' ';
          }
        }
        text += piece;
        if (it.h > maxH) maxH = it.h;
        fontChars.set(it.fontName, (fontChars.get(it.fontName) || 0) + trimmed.length);

        const isBody = it.fontName === bodyFont && Math.abs(it.h - bodySize) <= 0.7;
        if (isBody) {
          bodyChars += trimmed.length;
          stillLeading = false;
        } else {
          nonBodyChars += trimmed.length;
          if (stillLeading) {
            if (!leadFont) leadFont = it.fontName;
            if (it.fontName === leadFont) {
              leadNonBodyText += (leadNonBodyText && !leadNonBodyText.endsWith(' ') ? ' ' : '') + trimmed;
            } else {
              stillLeading = false;
            }
          }
        }
      }

      const cleaned = cleanHeadingTitle(text);
      if (!cleaned) continue;

      let dominantFont = bodyFont;
      let bestFc = 0;
      for (const [f, c] of fontChars.entries()) {
        if (c > bestFc) {
          bestFc = c;
          dominantFont = f;
        }
      }

      allLines.push({
        page: pg.page,
        col: bucket.col,
        yPdf: bucket.yPdf,
        yNorm: Math.max(0, Math.min(0.98, 1 - bucket.yPdf / pg.height)),
        xNorm: bucket.items[0].x / pg.width,
        text: cleaned,
        maxH,
        dominantFont,
        bodyCharCount: bodyChars,
        nonBodyCharCount: nonBodyChars,
        startsWithNonBody: leadNonBodyText.length > 0 && leadFont !== bodyFont,
        leadNonBodyText: cleanHeadingTitle(leadNonBodyText),
        leadFont,
      });
    }
  }

  // Classify H1 / H2 / H3 with multi-line subheading merging
  const toc: TocItem[] = [];
  let inReferences = false;
  let seenFirstMajorSection = false;
  let seq = 0;

  for (let i = 0; i < allLines.length; i++) {
    const ln = allLines[i];
    const t = ln.text;
    if (t.length < 3 || t.length > 140) continue;
    if (NOISE_LINE_RE.test(t)) continue;
    // Skip page 1 top title/author/affiliation block before Introduction/Abstract
    if (ln.page === 1 && ln.yNorm < 0.28 && !CANONICAL_H1_RE.test(t)) continue;

    // Once References starts, only accept Appendix/Supplementary/Acknowledgments
    if (inReferences) {
      if (/^(?:appendix|supplementary|acknowledg)/i.test(t) && ln.maxH >= bodySize * 1.1) {
        inReferences = false;
      } else {
        continue;
      }
    }

    const numLevel = inferNumberedLevel(t);
    const isCanonical = CANONICAL_H1_RE.test(t);
    const isPureNonBody =
      ln.nonBodyCharCount > 0 &&
      ln.bodyCharCount === 0 &&
      ln.dominantFont !== bodyFont;
    const isLarger = ln.maxH >= bodySize * 1.16;
    const isSlightlyLarger = ln.maxH >= bodySize * 1.05;

    // 1. Canonical major section heading (Introduction, Results, Discussion, Methods, etc.)
    if (isCanonical && (isLarger || isPureNonBody || numLevel === 1)) {
      if (/^(?:references?|bibliography|参考文献)$/i.test(t)) {
        inReferences = true;
      }
      seenFirstMajorSection = true;
      toc.push({
        id: `typo-toc-${++seq}`,
        title: t,
        level: 1,
        page: ln.page,
        yNorm: ln.yNorm,
      });
      continue;
    }

    // 2. Numbered headings (1. / 2.1 / 2.1.1 / I. / A.)
    if (
      numLevel !== null &&
      (isLarger || isPureNonBody || isSlightlyLarger) &&
      t.length <= 105 &&
      !/[;]$/.test(t)
    ) {
      // Avoid numbered references like "1. Smith J, et al."
      if (/^\d+\.\s+[A-Z][a-z]+\s+[A-Z]{1,2}[,.]/.test(t)) continue;
      if (numLevel === 1) seenFirstMajorSection = true;
      // Merge 2nd wrapped line of the same heading style
      let fullTitle = t;
      const next = allLines[i + 1];
      if (
        next &&
        next.page === ln.page &&
        next.col === ln.col &&
        Math.abs(ln.yPdf - next.yPdf) <= ln.maxH * 1.85 &&
        next.dominantFont === ln.dominantFont &&
        Math.abs(next.maxH - ln.maxH) <= 0.6 &&
        next.bodyCharCount === 0 &&
        !inferNumberedLevel(next.text) &&
        !CANONICAL_H1_RE.test(next.text) &&
        fullTitle.length + next.text.length < 130
      ) {
        fullTitle = cleanHeadingTitle(`${fullTitle} ${next.text}`);
        i++;
      }
      toc.push({
        id: `typo-toc-${++seq}`,
        title: fullTitle,
        level: numLevel,
        page: ln.page,
        yNorm: ln.yNorm,
      });
      continue;
    }

    // 3. Large standalone heading (unnumbered H1, e.g. Nature/JCI/Science major headers)
    if (
      isLarger &&
      t.length <= 85 &&
      !/[.!?]$/.test(t) &&
      !/^\d/.test(t) &&
      !/^(?:the\s+journal|vol\.|issue)/i.test(t)
    ) {
      let fullTitle = t;
      const next = allLines[i + 1];
      if (
        next &&
        next.page === ln.page &&
        next.col === ln.col &&
        Math.abs(ln.yPdf - next.yPdf) <= ln.maxH * 1.75 &&
        next.dominantFont === ln.dominantFont &&
        Math.abs(next.maxH - ln.maxH) <= 0.6 &&
        fullTitle.length + next.text.length < 110
      ) {
        fullTitle = cleanHeadingTitle(`${fullTitle} ${next.text}`);
        i++;
      }
      seenFirstMajorSection = true;
      toc.push({
        id: `typo-toc-${++seq}`,
        title: fullTitle,
        level: 1,
        page: ln.page,
        yNorm: ln.yNorm,
      });
      continue;
    }

    // 4. Unnumbered H2 subheading (distinct bold/italic font at body size, standalone or 2-line wrapped, after first H1)
    if (
      seenFirstMajorSection &&
      isPureNonBody &&
      ln.maxH >= bodySize * 0.94 &&
      ln.maxH < bodySize * 1.16 &&
      t.length >= 8 &&
      t.length <= 105 &&
      /^[A-Z\u4e00-\u9fff]/.test(t) &&
      !/[±]|(?:\bNA\b.*\bNA\b)|(?:\d+\.\d+\s+){2,}|(?:Mann-Whitney|ANOVA|P\s*[<=>])/i.test(t)
    ) {
      // Check that the previous line is NOT the same font (so we only trigger at the START of a subheading)
      // and check if the next line continues the subheading in the same font
      let fullTitle = t;
      let linesMerged = 1;
      while (linesMerged < 3 && i + 1 < allLines.length) {
        const next = allLines[i + 1];
        const nextPureNonBody =
          next.nonBodyCharCount > 0 &&
          next.bodyCharCount === 0 &&
          next.dominantFont === ln.dominantFont;
        if (
          next.page === ln.page &&
          next.col === ln.col &&
          Math.abs(allLines[i].yPdf - next.yPdf) <= ln.maxH * 1.7 &&
          nextPureNonBody &&
          Math.abs(next.maxH - ln.maxH) <= 0.6 &&
          !CANONICAL_H1_RE.test(next.text) &&
          !NOISE_LINE_RE.test(next.text)
        ) {
          fullTitle = cleanHeadingTitle(`${fullTitle} ${next.text}`);
          i++;
          linesMerged++;
        } else if (
          // Run-in tail on the 2nd line: e.g. bold/italic tail followed by normal body text
          next.page === ln.page &&
          next.col === ln.col &&
          Math.abs(allLines[i].yPdf - next.yPdf) <= ln.maxH * 1.7 &&
          next.startsWithNonBody &&
          next.leadFont === ln.dominantFont &&
          next.bodyCharCount > 0 &&
          next.leadNonBodyText.length >= 3
        ) {
          fullTitle = cleanHeadingTitle(`${fullTitle} ${next.leadNonBodyText}`);
          i++;
          linesMerged++;
          break;
        } else {
          break;
        }
      }

      // Reject whole italic paragraphs (> 150 chars or >= 3 lines with multiple sentences)
      const periodCount = (fullTitle.match(/\.\s+[A-Z]/g) || []).length;
      const followedByBody =
        i + 1 < allLines.length &&
        allLines[i + 1].page === ln.page &&
        allLines[i + 1].col === ln.col &&
        allLines[i + 1].bodyCharCount > 10;

      const digitRatio =
        (fullTitle.match(/[0-9±/%]/g) || []).length / Math.max(1, fullTitle.length);
      if (
        fullTitle.length >= 8 &&
        fullTitle.length <= 145 &&
        periodCount === 0 &&
        digitRatio < 0.22 &&
        !fullTitle.endsWith('-') &&
        !NOISE_LINE_RE.test(fullTitle) &&
        !/^(?:and|or|with|from|for|in|of|to|by|the\s+same)\b/i.test(fullTitle) &&
        (followedByBody || linesMerged <= 2)
      ) {
        toc.push({
          id: `typo-toc-${++seq}`,
          title: fullTitle.replace(/\.$/, ''),
          level: 2,
          page: ln.page,
          yNorm: ln.yNorm,
        });
      }
      continue;
    }

    // 5. Single-line run-in H2 subheading (e.g., "Sample preparation. Tissue sections were..." in Methods)
    if (
      seenFirstMajorSection &&
      ln.startsWithNonBody &&
      ln.bodyCharCount > 15 &&
      ln.leadNonBodyText.length >= 6 &&
      ln.leadNonBodyText.length <= 68 &&
      /[.:]$/.test(ln.leadNonBodyText) &&
      /^[A-Z\u4e00-\u9fff]/.test(ln.leadNonBodyText) &&
      !NOISE_LINE_RE.test(ln.leadNonBodyText) &&
      !/^(?:note|key|panel|left|right|top|bottom|inset)\b/i.test(ln.leadNonBodyText)
    ) {
      toc.push({
        id: `typo-toc-${++seq}`,
        title: ln.leadNonBodyText.replace(/[.:]$/, ''),
        level: 2,
        page: ln.page,
        yNorm: ln.yNorm,
      });
    }
  }

  return toc;
}

/**
 * Extract a clean multi-level Table of Contents (H1 / H2 / H3) for a paper by
 * combining: (1) built-in PDF bookmarks, (2) PDF.js font-size & style hierarchy
 * detection, and (3) PaddleOCR layout.json headings.
 */
export async function extractPaperToc(
  pdfDoc: pdfjsLib.PDFDocumentProxy | null,
  layout: PaperLayout | null
): Promise<TocItem[]> {
  let items: TocItem[] = [];

  if (pdfDoc) {
    const builtIn = await extractBuiltInOutline(pdfDoc);
    if (builtIn.length >= 3) {
      items = builtIn;
    } else {
      items = await extractTypographyToc(pdfDoc, layout);
      if (items.length === 0 && builtIn.length > 0) {
        items = builtIn;
      }
    }
  }

  // Merge PaddleOCR layout headings (link regionId for existing matches, add missing headings)
  if (layout && layout.regions.length > 0) {
    const layoutHeadings = layout.regions.filter(
      (r) =>
        r.kind === 'heading' &&
        r.rawLabel !== 'doc_title' &&
        r.content.trim().length >= 2
    );
    let seq = 0;
    for (const h of layoutHeadings) {
      const title = cleanHeadingTitle(h.label || h.content);
      if (!title || NOISE_LINE_RE.test(title)) continue;
      const key = normalizeKey(title);
      if (!key) continue;

      const existing = items.find(
        (it) =>
          Math.abs(it.page - h.page) <= 1 &&
          (normalizeKey(it.title) === key ||
            normalizeKey(it.title).includes(key) ||
            key.includes(normalizeKey(it.title)))
      );
      if (existing) {
        if (!existing.regionId) existing.regionId = h.id;
      } else {
        const level = inferNumberedLevel(title) ?? (CANONICAL_H1_RE.test(title) ? 1 : 1);
        items.push({
          id: `layout-toc-${++seq}`,
          title,
          level,
          page: h.page,
          yNorm: h.bbox.y,
          regionId: h.id,
        });
      }
    }
  }

  // Final sort by page & vertical position, deduplicating identical adjacent entries
  items.sort((a, b) => a.page - b.page || a.yNorm - b.yNorm);
  const deduped: TocItem[] = [];
  for (const item of items) {
    const key = normalizeKey(item.title);
    if (!key) continue;
    const dup = deduped.find(
      (d) =>
        d.page === item.page &&
        Math.abs(d.yNorm - item.yNorm) < 0.04 &&
        (normalizeKey(d.title) === key ||
          normalizeKey(d.title).includes(key) ||
          key.includes(normalizeKey(d.title)))
    );
    if (!dup) deduped.push(item);
  }

  return deduped;
}
