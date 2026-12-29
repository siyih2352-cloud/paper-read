/**
 * Environment-agnostic (Browser + Node) text normalization, deterministic
 * 64-bit hex hashing, and proportional multi-box translation splitting for
 * PDF overlay blocks.
 */

export function normalizeOverlaySourceText(text: string): string {
  return (text || '')
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/\u00AD/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Dual-lane 64-bit FNV-1a / mix hash returning a stable 16-char lowercase hex digest.
 */
export function hashOverlaySourceText(rawText: string): string {
  const str = normalizeOverlaySourceText(rawText);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + ((i & 0xff) << 8);
    h2 = Math.imul(h2, 0x85ebca6b);
    h2 ^= h2 >>> 13;
  }
  h1 ^= str.length;
  h1 = Math.imul(h1 ^ (h1 >>> 16), 0x85ebca6b);
  h1 = Math.imul(h1 ^ (h1 >>> 13), 0xc2b2ae35);
  h1 = (h1 ^ (h1 >>> 16)) >>> 0;

  h2 ^= str.length * 31;
  h2 = Math.imul(h2 ^ (h2 >>> 16), 0xc2b2ae35);
  h2 = Math.imul(h2 ^ (h2 >>> 13), 0x85ebca6b);
  h2 = (h2 ^ (h2 >>> 16)) >>> 0;

  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

function isProtectedAsciiTokenChar(ch: string): boolean {
  return /[A-Za-z0-9.<>=±%+\-_/\u0370-\u03ff]/.test(ch);
}

/**
 * Split a coherent full paragraph translation across k >= 2 cross-column / cross-page
 * bounding boxes proportionally to each box's area capacity, preferring natural
 * Chinese/English punctuation boundaries and never slicing inside an ASCII token
 * (such as "CMKLR1", "95% CI", or "P < 0.001").
 */
export function splitTranslationAcrossBoxes(
  fullTranslation: string,
  weights: number[]
): string[] {
  const clean = (fullTranslation || '').replace(/\s+/g, ' ').trim();
  const k = weights.length;
  if (k <= 0) return [];
  if (k === 1) return [clean];
  if (!clean) return weights.map(() => '');

  const safeWeights = weights.map((w) =>
    Number.isFinite(w) && w > 0 ? w : 1
  );
  const totalWeight = safeWeights.reduce((acc, w) => acc + w, 0);

  const result: string[] = [];
  let cursor = 0;
  let consumedWeight = 0;

  for (let boxIdx = 0; boxIdx < k - 1; boxIdx++) {
    consumedWeight += safeWeights[boxIdx];
    const remainingBoxes = k - 1 - boxIdx;
    const minCut = Math.min(clean.length, cursor + 1);
    const maxCut = Math.max(minCut, clean.length - remainingBoxes);

    if (minCut >= maxCut) {
      result.push(clean.slice(cursor, minCut).trim());
      cursor = minCut;
      continue;
    }

    const idealIdx = Math.max(
      minCut,
      Math.min(maxCut, Math.round((consumedWeight / totalWeight) * clean.length))
    );
    const radius = Math.max(6, Math.round(clean.length * 0.24));
    const winStart = Math.max(minCut, idealIdx - radius);
    const winEnd = Math.min(maxCut, idealIdx + radius);

    let bestIdx = -1;
    let bestScore = -Infinity;

    for (let idx = winStart; idx <= winEnd; idx++) {
      const leftCh = clean[idx - 1] || '';
      const rightCh = clean[idx] || '';

      // Never split inside a contiguous ASCII / Greek / numeric token (e.g. CMKLR1, 0.001, [12])
      if (isProtectedAsciiTokenChar(leftCh) && isProtectedAsciiTokenChar(rightCh)) {
        continue;
      }
      // Do not split before a closing quote/bracket/punctuation
      if (/^[”’"'）\)】\]。！？；，、：.!?;,:]/.test(rightCh)) {
        continue;
      }
      // Do not split right after an opening quote/bracket
      if (/[“‘"'（\(【\[]$/.test(leftCh)) {
        continue;
      }

      const distPenalty = Math.abs(idx - idealIdx) / Math.max(1, radius);
      let bonus = 0;

      if (/[。！？；.!?;]/.test(leftCh)) {
        bonus = 3.2;
      } else if (/[”’）\)】\]]/.test(leftCh) && idx >= 2 && /[。！？；，.!?;,]/.test(clean[idx - 2])) {
        bonus = 3.0;
      } else if (/[，、：,:]/.test(leftCh)) {
        bonus = 2.1;
      } else if (leftCh === ' ') {
        bonus = 1.1;
      } else {
        // Clean CJK character boundary
        bonus = 0.4;
      }

      const score = bonus - distPenalty * 1.35;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    }

    if (bestIdx === -1) {
      // Fallback: walk outward from idealIdx to find first non-ASCII-mid-token position
      bestIdx = idealIdx;
      for (let delta = 0; delta <= clean.length; delta++) {
        const candRight = idealIdx + delta;
        if (
          candRight >= minCut &&
          candRight <= maxCut &&
          !(
            isProtectedAsciiTokenChar(clean[candRight - 1] || '') &&
            isProtectedAsciiTokenChar(clean[candRight] || '')
          )
        ) {
          bestIdx = candRight;
          break;
        }
        const candLeft = idealIdx - delta;
        if (
          candLeft >= minCut &&
          candLeft <= maxCut &&
          !(
            isProtectedAsciiTokenChar(clean[candLeft - 1] || '') &&
            isProtectedAsciiTokenChar(clean[candLeft] || '')
          )
        ) {
          bestIdx = candLeft;
          break;
        }
      }
    }

    result.push(clean.slice(cursor, bestIdx).trim());
    cursor = bestIdx;
  }

  result.push(clean.slice(cursor).trim());
  return result;
}
