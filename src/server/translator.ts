import {
  DEFAULT_MEDICAL_TRANSLATION_PROMPT,
  type BilibiliTranslateModel,
  type TranslateResult,
  type TranslationConfig,
} from '../shared/types.js';

export const BILIBILI_TRANSLATE_ENDPOINT =
  'https://index-translate.bilibili.com/v1/chat/completions';

const FETCH_TIMEOUT_MS = 28_000;
const BILIBILI_TIMEOUT_MS = 32_000;
const OVERLAY_LONG_CHUNK_LIMIT = 1400;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableTranslateError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (/abort|timeout|timed out|ETIMEDOUT|ECONNRESET|EAI_AGAIN|fetch failed|network/i.test(msg)) {
    return true;
  }
  const statusMatch = msg.match(/\((\d{3})\)|HTTP\s+(\d{3})/i);
  if (statusMatch) {
    const code = Number(statusMatch[1] || statusMatch[2]);
    return code === 408 || code === 429 || (code >= 500 && code <= 599);
  }
  return false;
}

async function withBackoffRetry<T>(
  fn: () => Promise<T>,
  maxRetries = 2
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt >= maxRetries || !isRetryableTranslateError(err)) {
        throw err;
      }
      const delayMs = (attempt === 0 ? 650 : 1650) + Math.floor(Math.random() * 250);
      await sleep(delayMs);
    }
  }
  throw lastErr;
}

/**
 * Split overly long academic paragraphs at sentence boundaries so single LLM requests
 * never time out on large multi-column/cross-page blocks.
 */
function splitLongAcademicParagraph(text: string, maxChars = OVERLAY_LONG_CHUNK_LIMIT): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxChars) return [cleaned];

  const sentences = cleaned
    .split(/(?<=[.!?。！？])\s+(?=[A-Z0-9"“(\[\u4e00-\u9fff])/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (sentences.length <= 1) {
    // Fallback hard split near word boundaries
    const out: string[] = [];
    let rest = cleaned;
    while (rest.length > maxChars) {
      let cut = rest.lastIndexOf(' ', maxChars);
      if (cut < Math.floor(maxChars * 0.5)) cut = maxChars;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
    return out;
  }

  const chunks: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && cur.length + 1 + s.length > maxChars) {
      chunks.push(cur);
      cur = s;
    } else {
      cur = cur ? `${cur} ${s}` : s;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function targetLangDisplayName(targetLang: string): string {
  const lower = (targetLang || 'zh-CN').toLowerCase();
  if (lower.startsWith('zh-tw') || lower.startsWith('zh-hk')) return 'Traditional Chinese';
  if (lower.startsWith('zh')) return 'Simplified Chinese';
  if (lower.startsWith('en')) return 'English';
  return targetLang;
}

function cleanModelOutput(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function isShortTerm(text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length <= 2 && text.length <= 42;
}

export function isPredominantlyChinese(text: string): boolean {
  const stripped = (text || '').replace(/[\s\d\p{P}\p{S}]+/gu, '');
  if (!stripped) return false;
  const cjk = stripped.match(/[\u4e00-\u9fff]/g)?.length || 0;
  return cjk / stripped.length >= 0.4;
}

function cleanTranslatedTitle(raw: string): string {
  return raw
    .replace(/^[\s"'“”「」《》【】]+|[\s"'“”「」《》【】]+$/g, '')
    .replace(/[。．.]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const TITLE_CONTEXT_MARKER = '__PAPER_TITLE__';
export const OVERLAY_CONTEXT_MARKER = '__PDF_OVERLAY_BLOCK__';
export const OVERLAY_PRESERVE_CITES_MARKER = '__PDF_OVERLAY_BLOCK_PRESERVE_CITES__';

interface MaskedInlineToken {
  placeholder: string;
  original: string;
}

/**
 * Agentero-inspired inline token masking: protects bracketed citations (`[1]`, `[2, 5-8]`)
 * and inline LaTeX math (`$...$`) during translation so models never drop or mangle them.
 */
export function maskOverlayProtectedTokens(text: string): {
  masked: string;
  tokens: MaskedInlineToken[];
} {
  const tokens: MaskedInlineToken[] = [];
  let idx = 0;

  // 1. Protect inline LaTeX formulas ($...$)
  let out = text.replace(/\$([^$\n]{1,120})\$/g, (match) => {
    const placeholder = `⟪M${idx++}⟫`;
    tokens.push({ placeholder, original: match });
    return placeholder;
  });

  // 2. Protect numeric bracketed citations ([1], [1, 2], [3-5]) while ignoring statistical intervals
  out = out.replace(
    /(?<![=<>≤≥±\d])\[\s*\d{1,3}(?:\s*[-–—,;\s]\s*\d{1,3})*\s*\]/g,
    (match, offset: number, full: string) => {
      const before = full.slice(Math.max(0, offset - 18), offset);
      if (/\b(?:CI|IQR|range|SD|SE|95%|90%|99%)\s*$/i.test(before)) {
        return match;
      }
      const placeholder = `⟪C${idx++}⟫`;
      tokens.push({ placeholder, original: match });
      return placeholder;
    }
  );

  return { masked: out, tokens };
}

export function normalizeOpenAiChatEndpoint(baseUrl?: string): string {
  const clean = (baseUrl || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(clean)) {
    return clean;
  }
  return `${clean}/chat/completions`;
}

export function restoreOverlayProtectedTokens(
  text: string,
  tokens: MaskedInlineToken[]
): string {
  if (!text || tokens.length === 0) return text;
  let out = text;
  for (const tok of tokens) {
    // Allow tolerant whitespace and LLM-substituted bracket styles: ⟪C0⟫, ⟨C0⟩, 《C0》, <C0>, [C0], 【C0】
    const inner = tok.placeholder.slice(1, -1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(
      `(?:⟪|⟨|《|«|<|\\[|【)\\s*${inner}\\s*(?:⟫|⟩|》|»|>|\\]|】)`,
      'gi'
    );
    out = out.replace(re, tok.original);
  }
  return out;
}

export function resolveActiveAcademicPrompt(config: TranslationConfig): string {
  const custom = (config.customPrompt || '').trim();
  return custom || DEFAULT_MEDICAL_TRANSLATION_PROMPT;
}

function buildAcademicPrompt(
  text: string,
  config: TranslationConfig,
  context?: string
): string {
  const langName = targetLangDisplayName(config.targetLang);
  const activePrompt = resolveActiveAcademicPrompt(config);
  if (context === TITLE_CONTEXT_MARKER) {
    return `Translate this academic paper title into a crisp, accurate, publication-grade ${langName} title. Preserve well-known model names, acronyms, and gene/protein symbols. Output ONLY the translated title with no quotes, markdown, or trailing period.\n\nTitle:\n${text}`;
  }
  if (context === OVERLAY_CONTEXT_MARKER) {
    return `Target language: ${langName} (for in-place PDF layout overlay; omit bibliographic reference numbers such as superscript digits or [1,2]/[3-5] citations while strictly preserving all experimental numbers, P-values, CIs, units, and gene/protein symbols).\nTranslation instructions:\n${activePrompt}\n\nBlock:\n${text}`;
  }
  if (context === OVERLAY_PRESERVE_CITES_MARKER) {
    return `Target language: ${langName} (for in-place PDF layout overlay; preserve EVERY placeholder token like ⟪C0⟫ or ⟪M0⟫ verbatim in its natural position without altering or removing it, and strictly preserve all experimental numbers, P-values, CIs, units, and gene/protein symbols).\nTranslation instructions:\n${activePrompt}\n\nBlock:\n${text}`;
  }
  if (isShortTerm(text) && context?.trim()) {
    return `You are reading an academic paper. Translate ONLY the target word/term into concise, accurate ${langName} as used in the given context (give the most fitting contextual meaning, optionally 1-2 short synonyms separated by " / ", do NOT translate the whole context sentence).\n\nTarget term: ${text}\nContext sentence: ${context.trim().slice(0, 500)}`;
  }
  const ctxBlock = context?.trim()
    ? `\n\n[Surrounding Context — FOR DISAMBIGUATION ONLY; DO NOT TRANSLATE OR INCLUDE THIS IN YOUR OUTPUT]:\n"""${context.trim().slice(0, 750)}"""\n\nTranslate ONLY the target excerpt below:`
    : '\n\nExcerpt:';
  return `Target language: ${langName}.\nTranslation instructions:\n${activePrompt}${ctxBlock}\n${text}`;
}

async function translateBilibiliIndex(
  text: string,
  config: TranslationConfig,
  context?: string,
  overrideModel?: BilibiliTranslateModel
): Promise<TranslateResult> {
  const model = overrideModel || config.bilibiliModel || 'Index-Translate-35B-A3B';
  const langName = targetLangDisplayName(config.targetLang);
  const activePrompt = resolveActiveAcademicPrompt(config);
  const titleMode = context === TITLE_CONTEXT_MARKER;
  const overlayMode = context === OVERLAY_CONTEXT_MARKER;
  const overlayPreserveMode = context === OVERLAY_PRESERVE_CITES_MARKER;
  const shortTermMode =
    !titleMode &&
    !overlayMode &&
    !overlayPreserveMode &&
    isShortTerm(text) &&
    Boolean(context?.trim());
  const systemMsg = titleMode
    ? `You are a professional academic translator. Translate the user's academic paper title into a crisp, natural, publication-grade ${langName} title. Preserve standard acronyms, model names, and gene/protein symbols. Output ONLY the translated title with no quotes or trailing period.`
    : overlayMode
      ? `${activePrompt}\n\n[排版约束] 目标语言：${langName}。用于 PDF 原地覆盖排版：请自然流畅地翻译，自动省去原文句末或词后的文献引用编号（如上标数字、方括号 [1,2] 或 [3-5]），但必须完整保留实验数据、统计值（如 P<0.001、95% CI）、单位与基因/蛋白符号；严禁附加解释或括号英文注释，仅输出译文。`
      : overlayPreserveMode
        ? `${activePrompt}\n\n[排版约束] 目标语言：${langName}。用于 PDF 原地覆盖排版：请完整保留所有形如 ⟪C0⟫、⟪M0⟫ 的占位符原样置于译文对应位置（严禁删改或翻译占位符），并完整保留实验数据、统计值（如 P<0.001、95% CI）、单位与基因/蛋白符号；严禁附加解释或括号英文注释，仅输出译文。`
        : shortTermMode
        ? `You are a professional academic dictionary/translator. Translate ONLY the user's target word or short term into concise, accurate ${langName} based on its meaning in the provided sentence context. Output ONLY the concise translation of that word/term (e.g. "黏附；锚定"), NEVER translate the whole context sentence. Context: ${context!
            .trim()
            .slice(0, 420)}`
        : context?.trim()
          ? `${activePrompt}\n\n目标语言：${langName}。\n【前后句语境参考（仅供术语与指代消歧，严禁翻译或输出以下参考句）】\n${context
              .trim()
              .slice(0, 700)}\n\n请仅翻译用户提供的目标句本身，严禁将上述参考句内容写入译文。`
          : `${activePrompt}\n\n目标语言：${langName}。仅输出译文。`;

  return withBackoffRetry(async () => {
    const res = await fetchWithTimeout(
      BILIBILI_TRANSLATE_ENDPOINT,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer none',
          'User-Agent': 'PaperRead-MCP/1.4',
        },
        body: JSON.stringify({
          model,
          temperature: 0.15,
          messages: [
            { role: 'system', content: systemMsg },
            { role: 'user', content: text },
          ],
        }),
      },
      BILIBILI_TIMEOUT_MS
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`B站 Index-Translate error (${res.status}): ${errText.slice(0, 180)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const raw = data.choices?.[0]?.message?.content;
    const translation = raw ? cleanModelOutput(raw) : '';
    if (!translation) {
      throw new Error('B站 Index-Translate returned empty translation.');
    }

    const shortTag = model.includes('2B')
      ? 'Index-2B'
      : model.includes('9B')
        ? 'Index-9B'
        : 'Index-35B';

    return {
      translation,
      providerUsed: shortTag,
      sourceText: text,
      targetLang: config.targetLang,
    };
  }, 2);
}

async function translateBilibiliWithGracefulFallback(
  text: string,
  config: TranslationConfig,
  context?: string,
  overrideModel?: BilibiliTranslateModel
): Promise<TranslateResult> {
  const primaryModel = overrideModel || config.bilibiliModel || 'Index-Translate-35B-A3B';
  try {
    return await translateBilibiliIndex(text, config, context, primaryModel);
  } catch (primaryErr) {
    // If 35B times out or hits upstream rate limits, gracefully step down to fast 9B
    if (primaryModel === 'Index-Translate-35B-A3B') {
      try {
        return await translateBilibiliIndex(
          text,
          config,
          context,
          'Index-Translate-9B'
        );
      } catch {
        throw primaryErr;
      }
    }
    throw primaryErr;
  }
}

async function translateOpenAI(
  text: string,
  config: TranslationConfig,
  context?: string
): Promise<TranslateResult> {
  const { baseUrl, apiKey, model } = config.openai;
  if (!apiKey) {
    throw new Error('OpenAI-compatible API key is not configured.');
  }
  const endpoint = normalizeOpenAiChatEndpoint(baseUrl);

  return withBackoffRetry(async () => {
    const res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: model || 'gpt-4o-mini',
        temperature: 0.2,
        messages: [
          {
            role: 'system',
            content:
              'You are a precise biomedical and scientific academic translator. Follow the user instructions strictly and output only the translation.',
          },
          {
            role: 'user',
            content: buildAcademicPrompt(text, config, context),
          },
        ],
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`LLM API error (${res.status}): ${errText.slice(0, 200)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const raw = data.choices?.[0]?.message?.content;
    const translation = raw ? cleanModelOutput(raw) : '';
    if (!translation) {
      throw new Error('LLM API returned empty translation.');
    }

    return {
      translation,
      providerUsed: `llm:${model || 'openai'}`,
      sourceText: text,
      targetLang: config.targetLang,
    };
  }, 1);
}

async function translateOllama(
  text: string,
  config: TranslationConfig,
  context?: string
): Promise<TranslateResult> {
  const baseUrl = (config.ollama.baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const model = config.ollama.model;
  if (!model) {
    throw new Error('Ollama model is not configured.');
  }

  const res = await fetchWithTimeout(
    `${baseUrl}/api/chat`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        options: { temperature: 0.2 },
        messages: [
          {
            role: 'system',
            content:
              'You are a precise biomedical and scientific academic translator. Follow the user instructions strictly and output only the translation.',
          },
          {
            role: 'user',
            content: buildAcademicPrompt(text, config, context),
          },
        ],
      }),
    },
    30_000
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Ollama error (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as { message?: { content?: string } };
  const raw = data.message?.content;
  const translation = raw ? cleanModelOutput(raw) : '';
  if (!translation) {
    throw new Error('Ollama returned empty translation.');
  }

  return {
    translation,
    providerUsed: `ollama:${model}`,
    sourceText: text,
    targetLang: config.targetLang,
  };
}

async function translateGoogleFree(
  text: string,
  targetLang: string
): Promise<TranslateResult> {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
    targetLang
  )}&dt=t&q=${encodeURIComponent(text)}`;
  const res = await fetchWithTimeout(
    url,
    {
      headers: {
        'User-Agent': 'Mozilla/5.0',
      },
    },
    8_000
  );
  if (!res.ok) {
    throw new Error(`Google Translate HTTP ${res.status}`);
  }
  const data = (await res.json()) as unknown[];
  const segments = Array.isArray(data?.[0]) ? (data[0] as unknown[][]) : [];
  const translation = segments
    .map((seg) => (typeof seg?.[0] === 'string' ? seg[0] : ''))
    .join('')
    .trim();
  if (!translation) {
    throw new Error('Google Translate returned empty text.');
  }
  return {
    translation,
    providerUsed: 'free:google',
    sourceText: text,
    targetLang,
  };
}

async function translateMyMemoryFree(
  text: string,
  targetLang: string
): Promise<TranslateResult> {
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > 0) {
    if (remaining.length <= 450) {
      chunks.push(remaining);
      break;
    }
    let splitAt = remaining.lastIndexOf('. ', 450);
    if (splitAt < 100) splitAt = remaining.lastIndexOf(' ', 450);
    if (splitAt < 100) splitAt = 450;
    chunks.push(remaining.slice(0, splitAt + 1));
    remaining = remaining.slice(splitAt + 1).trim();
  }

  const pair = targetLang.toLowerCase().startsWith('zh') ? 'en|zh-CN' : `en|${targetLang}`;
  const results: string[] = [];
  for (const chunk of chunks) {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
      chunk
    )}&langpair=${encodeURIComponent(pair)}`;
    const res = await fetchWithTimeout(url, {}, 10_000);
    if (!res.ok) throw new Error(`MyMemory HTTP ${res.status}`);
    const data = (await res.json()) as {
      responseData?: { translatedText?: string };
    };
    const t = data.responseData?.translatedText?.trim();
    if (!t) throw new Error('MyMemory returned empty text.');
    results.push(t);
  }

  return {
    translation: results.join(' '),
    providerUsed: 'free:mymemory',
    sourceText: text,
    targetLang,
  };
}

async function translateFree(text: string, targetLang: string): Promise<TranslateResult> {
  const errors: string[] = [];
  try {
    return await translateGoogleFree(text, targetLang);
  } catch (err) {
    errors.push(`Google: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    return await translateMyMemoryFree(text, targetLang);
  } catch (err) {
    errors.push(`MyMemory: ${err instanceof Error ? err.message : String(err)}`);
  }
  throw new Error(
    `免费翻译接口暂不可用（${errors.join('; ')}）。可在设置中配置自定义 LLM API / 本地 Ollama，或点击「问反重力」。`
  );
}

export async function translateText(
  text: string,
  config: TranslationConfig,
  context?: string,
  overrideBilibiliModel?: BilibiliTranslateModel
): Promise<TranslateResult> {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    throw new Error('No text selected for translation.');
  }

  const targetLang = config.targetLang || 'zh-CN';

  // Respect explicit provider setting first; only force Bilibili-direct when caller
  // explicitly passed overrideBilibiliModel AND provider is not openai/ollama/free.
  if (config.provider === 'bilibili') {
    return translateBilibiliWithGracefulFallback(
      cleaned,
      config,
      context,
      overrideBilibiliModel
    );
  }
  if (config.provider === 'openai') {
    return translateOpenAI(cleaned, config, context);
  }
  if (config.provider === 'ollama') {
    return translateOllama(cleaned, config, context);
  }
  if (config.provider === 'free') {
    return translateFree(cleaned, targetLang);
  }

  // provider === 'auto':
  // 1. User's explicit OpenAI API Key -> 2. Local Ollama -> 3. Bilibili Index-Translate (35B -> 9B) -> 4. Google/MyMemory fallback
  if (config.openai.apiKey) {
    try {
      return await translateOpenAI(cleaned, config, context);
    } catch {
      try {
        return await translateBilibiliWithGracefulFallback(
          cleaned,
          config,
          context,
          overrideBilibiliModel
        );
      } catch {
        return translateFree(cleaned, targetLang);
      }
    }
  }

  if (config.ollama.model) {
    try {
      return await translateOllama(cleaned, config, context);
    } catch {
      try {
        return await translateBilibiliWithGracefulFallback(
          cleaned,
          config,
          context,
          overrideBilibiliModel
        );
      } catch {
        return translateFree(cleaned, targetLang);
      }
    }
  }

  try {
    return await translateBilibiliWithGracefulFallback(
      cleaned,
      config,
      context,
      overrideBilibiliModel
    );
  } catch {
    return translateFree(cleaned, targetLang);
  }
}

export async function translatePaperTitle(
  title: string,
  config: TranslationConfig
): Promise<TranslateResult> {
  const cleaned = title.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    throw new Error('Paper title is empty.');
  }
  const targetLang = config.targetLang || 'zh-CN';
  if (targetLang.toLowerCase().startsWith('zh') && isPredominantlyChinese(cleaned)) {
    return {
      translation: cleaned,
      providerUsed: 'native',
      sourceText: cleaned,
      targetLang,
    };
  }
  const titleConfig: TranslationConfig = {
    ...config,
    targetLang: targetLang.toLowerCase().startsWith('zh') ? targetLang : 'zh-CN',
  };
  const res = await translateText(cleaned, titleConfig, TITLE_CONTEXT_MARKER);
  return {
    ...res,
    translation: cleanTranslatedTitle(res.translation) || res.translation,
  };
}

export async function translateOverlayText(
  text: string,
  config: TranslationConfig,
  overrideBilibiliModel?: BilibiliTranslateModel,
  options?: { preserveCitations?: boolean }
): Promise<TranslateResult> {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    throw new Error('Overlay block text is empty.');
  }
  const targetLang = config.targetLang || 'zh-CN';
  if (targetLang.toLowerCase().startsWith('zh') && isPredominantlyChinese(cleaned)) {
    return {
      translation: cleaned,
      providerUsed: 'native',
      sourceText: cleaned,
      targetLang,
    };
  }

  const preserveCitations = Boolean(options?.preserveCitations);
  const ctxMarker = preserveCitations
    ? OVERLAY_PRESERVE_CITES_MARKER
    : OVERLAY_CONTEXT_MARKER;

  const translateChunk = async (chunkText: string): Promise<TranslateResult> => {
    if (!preserveCitations) {
      return translateText(chunkText, config, ctxMarker, overrideBilibiliModel);
    }
    const { masked, tokens } = maskOverlayProtectedTokens(chunkText);
    const res = await translateText(masked, config, ctxMarker, overrideBilibiliModel);
    return {
      ...res,
      sourceText: chunkText,
      translation: restoreOverlayProtectedTokens(res.translation, tokens),
    };
  };

  const chunks = splitLongAcademicParagraph(cleaned, OVERLAY_LONG_CHUNK_LIMIT);
  if (chunks.length === 1) {
    return translateChunk(cleaned);
  }

  const translatedParts: string[] = [];
  let providerUsed = '';
  for (const chunk of chunks) {
    const partRes = await translateChunk(chunk);
    translatedParts.push(partRes.translation.trim());
    if (!providerUsed) providerUsed = partRes.providerUsed;
  }

  const joinSep = /^(?:zh|ja|ko)\b/i.test(targetLang.trim()) ? '' : ' ';
  return {
    translation: translatedParts.filter(Boolean).join(joinSep),
    providerUsed: providerUsed || 'auto',
    sourceText: cleaned,
    targetLang,
  };
}
