import type {
  BilibiliTranslateModel,
  TranslateResult,
  TranslationConfig,
} from '../shared/types.js';

export const BILIBILI_TRANSLATE_ENDPOINT =
  'https://index-translate.bilibili.com/v1/chat/completions';

const FETCH_TIMEOUT_MS = 20_000;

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

function buildAcademicPrompt(text: string, targetLang: string, context?: string): string {
  const langName = targetLangDisplayName(targetLang);
  if (context === TITLE_CONTEXT_MARKER) {
    return `Translate this academic paper title into a crisp, accurate, publication-grade ${langName} title. Preserve well-known model names, acronyms, and gene/protein symbols. Output ONLY the translated title with no quotes, markdown, or trailing period.\n\nTitle:\n${text}`;
  }
  if (context === OVERLAY_CONTEXT_MARKER) {
    return `Translate the following scientific/biomedical paper block into concise, accurate, publication-grade ${langName} for in-place PDF layout overlay.\nRules:\n1. Preserve gene/protein symbols (e.g., chemerin, CMKLR1, IL-6, TNF-α), standard clinical/scientific acronyms (e.g., CAA, KD, IVIG, ROC, AUC), mathematical variables, and statistical notation (e.g., OR, HR, 95% CI, P < 0.001, n = 42) in their original form.\n2. Keep inline citation numbers (e.g., [12], [3-5]) intact.\n3. Do NOT add parenthetical English explanations that inflate text length. Output ONLY the translated text without commentary.\n\nBlock:\n${text}`;
  }
  if (isShortTerm(text) && context?.trim()) {
    return `You are reading an academic paper. Translate ONLY the target word/term into concise, accurate ${langName} as used in the given context (give the most fitting contextual meaning, optionally 1-2 short synonyms separated by " / ", do NOT translate the whole context sentence).\n\nTarget term: ${text}\nContext sentence: ${context.trim().slice(0, 500)}`;
  }
  const ctxBlock = context?.trim()
    ? `\n\nContext around the excerpt (for terminology disambiguation only, do not translate context):\n"""${context.trim().slice(0, 600)}"""`
    : '';
  return `Translate the following academic paper excerpt into accurate, natural ${langName}. Preserve mathematical notation, variable names, citations, and standard technical terminology. Output ONLY the translation without commentary.${ctxBlock}\n\nExcerpt:\n${text}`;
}

async function translateBilibiliIndex(
  text: string,
  config: TranslationConfig,
  context?: string,
  overrideModel?: BilibiliTranslateModel
): Promise<TranslateResult> {
  const model = overrideModel || config.bilibiliModel || 'Index-Translate-35B-A3B';
  const langName = targetLangDisplayName(config.targetLang);
  const titleMode = context === TITLE_CONTEXT_MARKER;
  const overlayMode = context === OVERLAY_CONTEXT_MARKER;
  const shortTermMode =
    !titleMode && !overlayMode && isShortTerm(text) && Boolean(context?.trim());
  const systemMsg = titleMode
    ? `You are a professional academic translator. Translate the user's academic paper title into a crisp, natural, publication-grade ${langName} title. Preserve standard acronyms, model names, and gene/protein symbols. Output ONLY the translated title with no quotes or trailing period.`
    : overlayMode
      ? `You are a senior biomedical and scientific academic translator. Translate the user input into concise, accurate, publication-grade ${langName} for in-place PDF bounding-box overlay. Keep gene/protein symbols (e.g. CMKLR1, IL-6), standard clinical/technical acronyms (e.g. CAA, KD, AUC), statistical expressions (95% CI, P < 0.001), mathematical variables, and citation brackets ([12]) in their original form. Never add extra parenthetical English glosses. Output ONLY the translation.`
      : shortTermMode
      ? `You are a professional academic dictionary/translator. Translate ONLY the user's target word or short term into concise, accurate ${langName} based on its meaning in the provided sentence context. Output ONLY the concise translation of that word/term (e.g. "黏附；锚定"), NEVER translate the whole context sentence. Context: ${context!
          .trim()
          .slice(0, 420)}`
      : context?.trim()
        ? `You are a professional academic translator. Translate the user input into accurate, concise ${langName}. Preserve technical acronyms, gene/protein names, and mathematical notation. Output ONLY the translation. Context for disambiguation: ${context
            .trim()
            .slice(0, 400)}`
        : `You are a professional academic translator. Translate the user input into accurate, concise ${langName}. Preserve technical acronyms, gene/protein names, and mathematical notation. Output ONLY the translation.`;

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
    22_000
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
  const cleanBase = (baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const endpoint = cleanBase.endsWith('/chat/completions')
    ? cleanBase
    : `${cleanBase}/chat/completions`;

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
            'You are a precise academic translator for computer science and scientific papers. Output only the translation.',
        },
        {
          role: 'user',
          content: buildAcademicPrompt(text, config.targetLang, context),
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
              'You are a precise academic translator for scientific papers. Output only the translation.',
          },
          {
            role: 'user',
            content: buildAcademicPrompt(text, config.targetLang, context),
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

  // If caller explicitly clicked 2B/35B toggle in the reading bar, route directly to Bilibili Index-Translate
  if (overrideBilibiliModel) {
    return translateBilibiliIndex(cleaned, config, context, overrideBilibiliModel);
  }

  if (config.provider === 'bilibili') {
    return translateBilibiliIndex(cleaned, config, context);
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
  // 1. User's explicit OpenAI API Key -> 2. Local Ollama -> 3. Bilibili Index-Translate (free default!) -> 4. Google/MyMemory fallback
  if (config.openai.apiKey) {
    try {
      return await translateOpenAI(cleaned, config, context);
    } catch {
      try {
        return await translateBilibiliIndex(cleaned, config, context);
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
        return await translateBilibiliIndex(cleaned, config, context);
      } catch {
        return translateFree(cleaned, targetLang);
      }
    }
  }

  try {
    return await translateBilibiliIndex(cleaned, config, context);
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
  overrideBilibiliModel?: BilibiliTranslateModel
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
  return translateText(cleaned, config, OVERLAY_CONTEXT_MARKER, overrideBilibiliModel);
}
