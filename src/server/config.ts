import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AiEngineProvider,
  BilibiliTranslateModel,
  CliEngineKind,
  LibraryViewMode,
  OverlayFontFamily,
  PdfPaperTheme,
  PluginSettings,
  PublicPluginSettings,
  ThemePreset,
  TitleDisplayMode,
} from '../shared/types.js';
import { writeFileAtomicSync } from './fs-atomic.js';

const VALID_AI_ENGINE_PROVIDERS: ReadonlySet<AiEngineProvider> = new Set([
  'auto',
  'agy',
  'claude',
  'codex',
  'gemini',
  'openai',
  'ollama',
]);

function normalizeAiEngineProvider(val: unknown): AiEngineProvider {
  return typeof val === 'string' && VALID_AI_ENGINE_PROVIDERS.has(val as AiEngineProvider)
    ? (val as AiEngineProvider)
    : 'auto';
}

const VALID_THEME_PRESETS: ReadonlySet<ThemePreset> = new Set([
  'default',
  'claude',
  'codex',
  'linear',
]);

function normalizeThemePreset(val: unknown): ThemePreset {
  return typeof val === 'string' && VALID_THEME_PRESETS.has(val as ThemePreset)
    ? (val as ThemePreset)
    : 'default';
}

const VALID_PDF_PAPER_THEMES: ReadonlySet<PdfPaperTheme> = new Set([
  'auto',
  'white',
  'beige',
  'green',
  'dark',
]);

function normalizePdfPaperTheme(val: unknown): PdfPaperTheme {
  return typeof val === 'string' && VALID_PDF_PAPER_THEMES.has(val as PdfPaperTheme)
    ? (val as PdfPaperTheme)
    : 'auto';
}

const VALID_OVERLAY_FONT_FAMILIES: ReadonlySet<OverlayFontFamily> = new Set([
  'sans',
  'serif',
  'kaiti',
  'fangsong',
  'lxgw',
  'source-serif',
  'source-sans',
]);

function normalizeOverlayFontFamily(val: unknown): OverlayFontFamily {
  return typeof val === 'string' &&
    VALID_OVERLAY_FONT_FAMILIES.has(val as OverlayFontFamily)
    ? (val as OverlayFontFamily)
    : 'serif';
}

function normalizeOverlayFontScale(val: unknown): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 1.0;
  return Number(Math.max(0.75, Math.min(1.3, val)).toFixed(2));
}

export const DEFAULT_VAULT_DIR = path.join(os.homedir(), 'PaperRead');

export function resolveDataDir(cliDataDir?: string): string {
  const dir =
    cliDataDir ||
    process.env.PAPERREAD_DATA_DIR ||
    path.join(os.homedir(), '.gemini', 'config', 'plugin-data', 'paper-read');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getDefaultSettings(): PluginSettings {
  return {
    vaultPath: process.env.PAPERREAD_VAULT || DEFAULT_VAULT_DIR,
    defaultTopic: '',
    translation: {
      provider: 'auto',
      targetLang: 'zh-CN',
      bilibiliModel: 'Index-Translate-35B-A3B',
      customPrompt: '',
      openai: {
        baseUrl: 'https://api.openai.com/v1',
        apiKey: '',
        model: 'gpt-4o-mini',
      },
      ollama: {
        baseUrl: 'http://127.0.0.1:11434',
        model: '',
      },
    },
    aiEngine: {
      provider: 'auto',
      cliPaths: {},
      cliModels: {},
      timeoutSec: 240,
      autoOpenGeneratedNote: true,
      useTranslationApiFallback: true,
      openai: {
        baseUrl: 'https://api.openai.com/v1',
        apiKey: '',
        model: 'gpt-4o',
      },
      ollama: {
        baseUrl: 'http://127.0.0.1:11434',
        model: '',
      },
    },
    parser: {
      accessToken: process.env.PADDLEOCR_ACCESS_TOKEN || '',
      model: 'PaddleOCR-VL-1.5',
      useChartRecognition: false,
    },
    easyscholar: {
      secretKey: process.env.EASYSCHOLAR_SECRET_KEY || '',
    },
    update: {
      autoUpdate: true,
      githubProxy: '',
    },
    translationFontSize: 14,
    uiFontSize: 14,
    libraryViewMode: 'cards',
    titleDisplayMode: 'original',
    themePreset: 'default',
    pdfPaperTheme: 'auto',
    overlayFontFamily: 'serif',
    overlayFontScale: 1.0,
    overlayPreserveCitations: false,
    autoTagOnImport: true,
  };
}

function maskSecret(secret: string): string {
  if (!secret) return '';
  if (secret.length > 8) return `${secret.slice(0, 4)}••••${secret.slice(-4)}`;
  return '••••••••';
}

interface ReadingProgressState {
  lastOpenedPaperId?: string;
  lastOpenedPage?: number;
}

export class ConfigStore {
  private readonly configPath: string;
  private readonly backupPath: string;
  private readonly readingStatePath: string;
  private settings: PluginSettings;

  constructor(dataDir: string) {
    this.configPath = path.join(dataDir, 'config.json');
    this.backupPath = path.join(dataDir, 'config.json.bak');
    this.readingStatePath = path.join(dataDir, 'reading-state.json');
    this.settings = this.load();
  }

  private normalizeRawConfig(
    raw: Record<string, any>,
    defaults: PluginSettings
  ): PluginSettings {
    return {
      ...defaults,
      ...raw,
      vaultPath:
        process.env.PAPERREAD_VAULT ||
        (typeof raw.vaultPath === 'string' && raw.vaultPath.trim()
          ? expandHome(raw.vaultPath.trim())
          : defaults.vaultPath),
      themePreset: normalizeThemePreset(raw.themePreset ?? defaults.themePreset),
      pdfPaperTheme: normalizePdfPaperTheme(raw.pdfPaperTheme ?? defaults.pdfPaperTheme),
      overlayFontFamily: normalizeOverlayFontFamily(
        raw.overlayFontFamily ?? defaults.overlayFontFamily
      ),
      overlayFontScale: normalizeOverlayFontScale(
        raw.overlayFontScale ?? defaults.overlayFontScale
      ),
      translation: {
        ...defaults.translation,
        ...(raw.translation || {}),
        openai: {
          ...defaults.translation.openai,
          ...(raw.translation?.openai || {}),
        },
        ollama: {
          ...defaults.translation.ollama,
          ...(raw.translation?.ollama || {}),
        },
      },
      aiEngine: {
        ...defaults.aiEngine,
        ...(raw.aiEngine || {}),
        provider: normalizeAiEngineProvider(raw.aiEngine?.provider),
        cliPaths: {
          ...(raw.aiEngine?.cliPaths || {}),
        },
        cliModels: {
          ...(raw.aiEngine?.cliModels || {}),
        },
        timeoutSec:
          typeof raw.aiEngine?.timeoutSec === 'number' &&
          Number.isFinite(raw.aiEngine.timeoutSec)
            ? Math.max(30, Math.min(900, Math.round(raw.aiEngine.timeoutSec)))
            : defaults.aiEngine.timeoutSec,
        autoOpenGeneratedNote:
          typeof raw.aiEngine?.autoOpenGeneratedNote === 'boolean'
            ? raw.aiEngine.autoOpenGeneratedNote
            : defaults.aiEngine.autoOpenGeneratedNote,
        useTranslationApiFallback:
          typeof raw.aiEngine?.useTranslationApiFallback === 'boolean'
            ? raw.aiEngine.useTranslationApiFallback
            : defaults.aiEngine.useTranslationApiFallback,
        openai: {
          ...defaults.aiEngine.openai,
          ...(raw.aiEngine?.openai || {}),
        },
        ollama: {
          ...defaults.aiEngine.ollama,
          ...(raw.aiEngine?.ollama || {}),
        },
      },
      parser: {
        ...defaults.parser,
        ...(raw.parser || {}),
        accessToken:
          typeof raw.parser?.accessToken === 'string'
            ? raw.parser.accessToken
            : defaults.parser.accessToken,
      },
      easyscholar: {
        secretKey:
          typeof raw.easyscholar?.secretKey === 'string'
            ? raw.easyscholar.secretKey
            : defaults.easyscholar.secretKey,
      },
      update: {
        autoUpdate:
          typeof raw.update?.autoUpdate === 'boolean'
            ? raw.update.autoUpdate
            : defaults.update.autoUpdate,
        githubProxy:
          typeof raw.update?.githubProxy === 'string'
            ? raw.update.githubProxy.trim()
            : defaults.update.githubProxy,
        lastCheckedAt:
          typeof raw.update?.lastCheckedAt === 'string'
            ? raw.update.lastCheckedAt
            : undefined,
      },
    };
  }

  private loadReadingState(fallback?: ReadingProgressState): ReadingProgressState {
    try {
      if (fs.existsSync(this.readingStatePath)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.readingStatePath, 'utf8')
        ) as ReadingProgressState;
        if (parsed && typeof parsed === 'object') {
          return {
            lastOpenedPaperId:
              typeof parsed.lastOpenedPaperId === 'string'
                ? parsed.lastOpenedPaperId
                : fallback?.lastOpenedPaperId,
            lastOpenedPage:
              typeof parsed.lastOpenedPage === 'number' &&
              Number.isFinite(parsed.lastOpenedPage) &&
              parsed.lastOpenedPage >= 1
                ? Math.floor(parsed.lastOpenedPage)
                : fallback?.lastOpenedPage,
          };
        }
      }
    } catch {
      // Ignore corrupt reading-state.json; non-critical volatile UI state
    }
    return {
      lastOpenedPaperId: fallback?.lastOpenedPaperId,
      lastOpenedPage: fallback?.lastOpenedPage,
    };
  }

  private load(): PluginSettings {
    const defaults = getDefaultSettings();
    let loadedConfig: PluginSettings | null = null;
    let recoveredFromBackup = false;

    if (fs.existsSync(this.configPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new Error('config.json root must be a JSON object');
        }
        loadedConfig = this.normalizeRawConfig(raw as Record<string, any>, defaults);
      } catch (err) {
        // Preserve corrupted config.json before attempting backup recovery so secrets are never silently lost
        const corruptPath = `${this.configPath}.corrupt.${Date.now()}`;
        try {
          fs.copyFileSync(this.configPath, corruptPath);
          fs.chmodSync(corruptPath, 0o600);
        } catch {
          // Best-effort backup of broken file
        }
        console.error(
          `[paper-read] Detected corrupted config.json (saved to ${corruptPath}):`,
          err instanceof Error ? err.message : String(err)
        );

        if (fs.existsSync(this.backupPath)) {
          try {
            const bakRaw = JSON.parse(fs.readFileSync(this.backupPath, 'utf8'));
            if (bakRaw && typeof bakRaw === 'object' && !Array.isArray(bakRaw)) {
              loadedConfig = this.normalizeRawConfig(
                bakRaw as Record<string, any>,
                defaults
              );
              recoveredFromBackup = true;
              console.error('[paper-read] Successfully recovered settings from config.json.bak');
            }
          } catch {
            // Both primary and .bak corrupted
          }
        }
      }
    }

    const base = loadedConfig ?? defaults;
    const reading = this.loadReadingState({
      lastOpenedPaperId: base.lastOpenedPaperId,
      lastOpenedPage: base.lastOpenedPage,
    });
    const merged: PluginSettings = {
      ...base,
      lastOpenedPaperId: reading.lastOpenedPaperId,
      lastOpenedPage: reading.lastOpenedPage,
    };

    if (!loadedConfig || recoveredFromBackup) {
      this.saveConfigToDisk(merged);
    } else if (!fs.existsSync(this.backupPath)) {
      // Seed initial .bak from healthy config.json
      const serialized = this.serializeConfigWithoutVolatileState(merged);
      writeFileAtomicSync(this.backupPath, serialized, { mode: 0o600 });
    }

    if (
      !fs.existsSync(this.readingStatePath) &&
      (merged.lastOpenedPaperId !== undefined || merged.lastOpenedPage !== undefined)
    ) {
      this.saveReadingStateToDisk(merged);
    }

    return merged;
  }

  private serializeConfigWithoutVolatileState(next: PluginSettings): string {
    const { lastOpenedPaperId: _p, lastOpenedPage: _pg, ...persistentConfig } = next;
    return JSON.stringify(persistentConfig, null, 2);
  }

  private saveConfigToDisk(next: PluginSettings): void {
    const serialized = this.serializeConfigWithoutVolatileState(next);
    writeFileAtomicSync(this.configPath, serialized, { mode: 0o600 });
    writeFileAtomicSync(this.backupPath, serialized, { mode: 0o600 });
  }

  private saveReadingStateToDisk(next: ReadingProgressState): void {
    const payload: ReadingProgressState = {
      ...(next.lastOpenedPaperId !== undefined
        ? { lastOpenedPaperId: next.lastOpenedPaperId }
        : {}),
      ...(next.lastOpenedPage !== undefined
        ? { lastOpenedPage: next.lastOpenedPage }
        : {}),
    };
    writeFileAtomicSync(
      this.readingStatePath,
      JSON.stringify(payload, null, 2),
      { mode: 0o600 }
    );
  }

  get(): PluginSettings {
    return this.settings;
  }

  getPublic(): PublicPluginSettings {
    const s = this.settings;
    const key = s.translation.openai.apiKey || '';
    const engineKey = s.aiEngine?.openai?.apiKey || '';
    const token = s.parser.accessToken || '';
    const esKey = s.easyscholar?.secretKey || '';
    return {
      vaultPath: s.vaultPath,
      defaultTopic: s.defaultTopic,
      translationFontSize:
        typeof s.translationFontSize === 'number'
          ? Math.max(12, Math.min(22, Math.round(s.translationFontSize)))
          : 14,
      uiFontSize:
        typeof s.uiFontSize === 'number'
          ? Math.max(12, Math.min(18, Math.round(s.uiFontSize)))
          : 14,
      libraryViewMode: s.libraryViewMode === 'table' ? 'table' : 'cards',
      titleDisplayMode:
        s.titleDisplayMode === 'translated' || s.titleDisplayMode === 'bilingual'
          ? s.titleDisplayMode
          : 'original',
      themePreset: normalizeThemePreset(s.themePreset),
      pdfPaperTheme: normalizePdfPaperTheme(s.pdfPaperTheme),
      overlayFontFamily: normalizeOverlayFontFamily(s.overlayFontFamily),
      overlayFontScale: normalizeOverlayFontScale(s.overlayFontScale),
      overlayPreserveCitations: Boolean(s.overlayPreserveCitations),
      autoTagOnImport: s.autoTagOnImport !== false,
      lastOpenedPaperId: s.lastOpenedPaperId,
      lastOpenedPage: s.lastOpenedPage,
      translation: {
        provider: s.translation.provider,
        targetLang: s.translation.targetLang,
        bilibiliModel: s.translation.bilibiliModel || 'Index-Translate-35B-A3B',
        customPrompt: s.translation.customPrompt || '',
        openai: {
          baseUrl: s.translation.openai.baseUrl,
          apiKeyMasked: maskSecret(key),
          hasApiKey: key.length > 0,
          model: s.translation.openai.model,
        },
        ollama: {
          baseUrl: s.translation.ollama.baseUrl,
          model: s.translation.ollama.model,
        },
      },
      aiEngine: {
        provider: normalizeAiEngineProvider(s.aiEngine?.provider),
        cliPaths: { ...(s.aiEngine?.cliPaths || {}) },
        cliModels: { ...(s.aiEngine?.cliModels || {}) },
        timeoutSec: s.aiEngine?.timeoutSec ?? 240,
        autoOpenGeneratedNote: s.aiEngine?.autoOpenGeneratedNote !== false,
        useTranslationApiFallback: s.aiEngine?.useTranslationApiFallback !== false,
        openai: {
          baseUrl: s.aiEngine?.openai?.baseUrl || 'https://api.openai.com/v1',
          apiKeyMasked: maskSecret(engineKey),
          hasApiKey: engineKey.length > 0,
          model: s.aiEngine?.openai?.model || 'gpt-4o',
        },
        ollama: {
          baseUrl: s.aiEngine?.ollama?.baseUrl || 'http://127.0.0.1:11434',
          model: s.aiEngine?.ollama?.model || '',
        },
      },
      parser: {
        accessTokenMasked: maskSecret(token),
        hasAccessToken: token.length > 0,
        model: s.parser.model,
        useChartRecognition: Boolean(s.parser.useChartRecognition),
      },
      easyscholar: {
        secretKeyMasked: maskSecret(esKey),
        hasSecretKey: esKey.length > 0,
      },
      update: {
        autoUpdate: s.update?.autoUpdate !== false,
        githubProxy: s.update?.githubProxy || '',
        lastCheckedAt: s.update?.lastCheckedAt,
      },
    };
  }

  update(patch: {
    vaultPath?: string;
    defaultTopic?: string;
    translationFontSize?: number;
    uiFontSize?: number;
    libraryViewMode?: LibraryViewMode;
    titleDisplayMode?: TitleDisplayMode;
    themePreset?: ThemePreset;
    pdfPaperTheme?: PdfPaperTheme;
    overlayFontFamily?: OverlayFontFamily;
    overlayFontScale?: number;
    overlayPreserveCitations?: boolean;
    autoTagOnImport?: boolean;
    lastOpenedPaperId?: string;
    lastOpenedPage?: number;
    translation?: {
      provider?: 'auto' | 'bilibili' | 'free' | 'openai' | 'ollama';
      targetLang?: string;
      bilibiliModel?: BilibiliTranslateModel;
      customPrompt?: string;
      openai?: {
        baseUrl?: string;
        apiKey?: string;
        model?: string;
      };
      ollama?: {
        baseUrl?: string;
        model?: string;
      };
    };
    aiEngine?: {
      provider?: AiEngineProvider;
      cliPaths?: Partial<Record<CliEngineKind, string>>;
      cliModels?: Partial<Record<CliEngineKind, string>>;
      timeoutSec?: number;
      autoOpenGeneratedNote?: boolean;
      useTranslationApiFallback?: boolean;
      openai?: {
        baseUrl?: string;
        apiKey?: string;
        model?: string;
      };
      ollama?: {
        baseUrl?: string;
        model?: string;
      };
    };
    parser?: {
      accessToken?: string; // undefined preserves existing; "" clears
      model?: string;
      useChartRecognition?: boolean;
    };
    easyscholar?: {
      secretKey?: string; // undefined preserves existing; "" clears
    };
    update?: {
      autoUpdate?: boolean;
      githubProxy?: string;
      lastCheckedAt?: string;
    };
  }): PluginSettings {
    const cur = this.settings;
    const next: PluginSettings = {
      ...cur,
      vaultPath:
        patch.vaultPath !== undefined && patch.vaultPath.trim()
          ? expandHome(patch.vaultPath.trim())
          : cur.vaultPath,
      defaultTopic:
        patch.defaultTopic !== undefined ? patch.defaultTopic.trim() : cur.defaultTopic,
      translationFontSize:
        typeof patch.translationFontSize === 'number' &&
        Number.isFinite(patch.translationFontSize)
          ? Math.max(12, Math.min(22, Math.round(patch.translationFontSize)))
          : cur.translationFontSize ?? 14,
      uiFontSize:
        typeof patch.uiFontSize === 'number' && Number.isFinite(patch.uiFontSize)
          ? Math.max(12, Math.min(18, Math.round(patch.uiFontSize)))
          : cur.uiFontSize ?? 14,
      libraryViewMode:
        patch.libraryViewMode === 'table' || patch.libraryViewMode === 'cards'
          ? patch.libraryViewMode
          : cur.libraryViewMode === 'table'
            ? 'table'
            : 'cards',
      titleDisplayMode:
        patch.titleDisplayMode === 'original' ||
        patch.titleDisplayMode === 'translated' ||
        patch.titleDisplayMode === 'bilingual'
          ? patch.titleDisplayMode
          : cur.titleDisplayMode ?? 'original',
      themePreset:
        patch.themePreset !== undefined
          ? normalizeThemePreset(patch.themePreset)
          : normalizeThemePreset(cur.themePreset),
      pdfPaperTheme:
        patch.pdfPaperTheme !== undefined
          ? normalizePdfPaperTheme(patch.pdfPaperTheme)
          : normalizePdfPaperTheme(cur.pdfPaperTheme),
      overlayFontFamily:
        patch.overlayFontFamily !== undefined
          ? normalizeOverlayFontFamily(patch.overlayFontFamily)
          : normalizeOverlayFontFamily(cur.overlayFontFamily),
      overlayFontScale:
        patch.overlayFontScale !== undefined
          ? normalizeOverlayFontScale(patch.overlayFontScale)
          : normalizeOverlayFontScale(cur.overlayFontScale),
      overlayPreserveCitations:
        patch.overlayPreserveCitations !== undefined
          ? Boolean(patch.overlayPreserveCitations)
          : Boolean(cur.overlayPreserveCitations),
      autoTagOnImport:
        patch.autoTagOnImport !== undefined
          ? Boolean(patch.autoTagOnImport)
          : cur.autoTagOnImport !== false,
      lastOpenedPaperId:
        patch.lastOpenedPaperId !== undefined
          ? patch.lastOpenedPaperId
          : cur.lastOpenedPaperId,
      lastOpenedPage:
        patch.lastOpenedPage !== undefined ? patch.lastOpenedPage : cur.lastOpenedPage,
      translation: {
        provider: patch.translation?.provider ?? cur.translation.provider,
        targetLang: patch.translation?.targetLang ?? cur.translation.targetLang,
        bilibiliModel:
          patch.translation?.bilibiliModel ??
          cur.translation.bilibiliModel ??
          'Index-Translate-35B-A3B',
        customPrompt:
          patch.translation?.customPrompt !== undefined
            ? patch.translation.customPrompt.trim()
            : cur.translation.customPrompt ?? '',
        openai: {
          baseUrl:
            patch.translation?.openai?.baseUrl !== undefined
              ? patch.translation.openai.baseUrl.trim()
              : cur.translation.openai.baseUrl,
          apiKey:
            patch.translation?.openai?.apiKey !== undefined
              ? patch.translation.openai.apiKey.trim()
              : cur.translation.openai.apiKey,
          model:
            patch.translation?.openai?.model !== undefined
              ? patch.translation.openai.model.trim()
              : cur.translation.openai.model,
        },
        ollama: {
          baseUrl:
            patch.translation?.ollama?.baseUrl !== undefined
              ? patch.translation.ollama.baseUrl.trim()
              : cur.translation.ollama.baseUrl,
          model:
            patch.translation?.ollama?.model !== undefined
              ? patch.translation.ollama.model.trim()
              : cur.translation.ollama.model,
        },
      },
      aiEngine: {
        provider:
          patch.aiEngine?.provider !== undefined
            ? normalizeAiEngineProvider(patch.aiEngine.provider)
            : normalizeAiEngineProvider(cur.aiEngine?.provider),
        cliPaths: {
          ...(cur.aiEngine?.cliPaths || {}),
          ...(patch.aiEngine?.cliPaths
            ? Object.fromEntries(
                Object.entries(patch.aiEngine.cliPaths).map(([k, v]) => [
                  k,
                  typeof v === 'string' ? v.trim() : '',
                ])
              )
            : {}),
        },
        cliModels: {
          ...(cur.aiEngine?.cliModels || {}),
          ...(patch.aiEngine?.cliModels
            ? Object.fromEntries(
                Object.entries(patch.aiEngine.cliModels).map(([k, v]) => [
                  k,
                  typeof v === 'string' ? v.trim() : '',
                ])
              )
            : {}),
        },
        timeoutSec:
          typeof patch.aiEngine?.timeoutSec === 'number' &&
          Number.isFinite(patch.aiEngine.timeoutSec)
            ? Math.max(30, Math.min(900, Math.round(patch.aiEngine.timeoutSec)))
            : cur.aiEngine?.timeoutSec ?? 240,
        autoOpenGeneratedNote:
          patch.aiEngine?.autoOpenGeneratedNote !== undefined
            ? Boolean(patch.aiEngine.autoOpenGeneratedNote)
            : cur.aiEngine?.autoOpenGeneratedNote !== false,
        useTranslationApiFallback:
          patch.aiEngine?.useTranslationApiFallback !== undefined
            ? Boolean(patch.aiEngine.useTranslationApiFallback)
            : cur.aiEngine?.useTranslationApiFallback !== false,
        openai: {
          baseUrl:
            patch.aiEngine?.openai?.baseUrl !== undefined
              ? patch.aiEngine.openai.baseUrl.trim()
              : cur.aiEngine?.openai?.baseUrl || 'https://api.openai.com/v1',
          apiKey:
            patch.aiEngine?.openai?.apiKey !== undefined
              ? patch.aiEngine.openai.apiKey.trim()
              : cur.aiEngine?.openai?.apiKey || '',
          model:
            patch.aiEngine?.openai?.model !== undefined
              ? patch.aiEngine.openai.model.trim()
              : cur.aiEngine?.openai?.model || 'gpt-4o',
        },
        ollama: {
          baseUrl:
            patch.aiEngine?.ollama?.baseUrl !== undefined
              ? patch.aiEngine.ollama.baseUrl.trim()
              : cur.aiEngine?.ollama?.baseUrl || 'http://127.0.0.1:11434',
          model:
            patch.aiEngine?.ollama?.model !== undefined
              ? patch.aiEngine.ollama.model.trim()
              : cur.aiEngine?.ollama?.model || '',
        },
      },
      parser: {
        accessToken:
          patch.parser?.accessToken !== undefined
            ? patch.parser.accessToken.trim()
            : cur.parser.accessToken,
        model:
          patch.parser?.model !== undefined && patch.parser.model.trim()
            ? patch.parser.model.trim()
            : cur.parser.model,
        useChartRecognition:
          patch.parser?.useChartRecognition !== undefined
            ? Boolean(patch.parser.useChartRecognition)
            : cur.parser.useChartRecognition,
      },
      easyscholar: {
        secretKey:
          patch.easyscholar?.secretKey !== undefined
            ? patch.easyscholar.secretKey.trim()
            : cur.easyscholar?.secretKey || '',
      },
      update: {
        autoUpdate:
          patch.update?.autoUpdate !== undefined
            ? Boolean(patch.update.autoUpdate)
            : cur.update?.autoUpdate !== false,
        githubProxy:
          patch.update?.githubProxy !== undefined
            ? patch.update.githubProxy.trim()
            : cur.update?.githubProxy || '',
        lastCheckedAt:
          patch.update?.lastCheckedAt !== undefined
            ? patch.update.lastCheckedAt
            : cur.update?.lastCheckedAt,
      },
    };
    const definedKeys = Object.entries(patch).filter(([, v]) => v !== undefined);
    const isReadingProgressOnly =
      definedKeys.length > 0 &&
      definedKeys.every(([k]) => k === 'lastOpenedPaperId' || k === 'lastOpenedPage');

    this.settings = next;
    if (isReadingProgressOnly) {
      this.saveReadingStateToDisk(next);
    } else {
      this.saveConfigToDisk(next);
      if (patch.lastOpenedPaperId !== undefined || patch.lastOpenedPage !== undefined) {
        this.saveReadingStateToDisk(next);
      }
    }
    return next;
  }
}

export function expandHome(inputPath: string): string {
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return path.resolve(inputPath);
}
