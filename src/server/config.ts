import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  BilibiliTranslateModel,
  PluginSettings,
  PublicPluginSettings,
  ThemePreset,
  TitleDisplayMode,
} from '../shared/types.js';

const VALID_THEME_PRESETS: ReadonlySet<ThemePreset> = new Set([
  'default',
  'claude',
  'codex',
  'linear',
  'paper',
]);

function normalizeThemePreset(val: unknown): ThemePreset {
  return typeof val === 'string' && VALID_THEME_PRESETS.has(val as ThemePreset)
    ? (val as ThemePreset)
    : 'default';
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
    titleDisplayMode: 'original',
    themePreset: 'default',
  };
}

function maskSecret(secret: string): string {
  if (!secret) return '';
  if (secret.length > 8) return `${secret.slice(0, 4)}••••${secret.slice(-4)}`;
  return '••••••••';
}

export class ConfigStore {
  private readonly configPath: string;
  private settings: PluginSettings;

  constructor(dataDir: string) {
    this.configPath = path.join(dataDir, 'config.json');
    this.settings = this.load();
  }

  private load(): PluginSettings {
    const defaults = getDefaultSettings();
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
        return {
          ...defaults,
          ...raw,
          vaultPath:
            process.env.PAPERREAD_VAULT ||
            (typeof raw.vaultPath === 'string' && raw.vaultPath.trim()
              ? expandHome(raw.vaultPath.trim())
              : defaults.vaultPath),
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
    } catch {
      // Fall back to defaults on corrupted config
    }
    this.saveToDisk(defaults);
    return defaults;
  }

  private saveToDisk(next: PluginSettings): void {
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(this.configPath, JSON.stringify(next, null, 2), { mode: 0o600 });
  }

  get(): PluginSettings {
    return this.settings;
  }

  getPublic(): PublicPluginSettings {
    const s = this.settings;
    const key = s.translation.openai.apiKey || '';
    const token = s.parser.accessToken || '';
    const esKey = s.easyscholar?.secretKey || '';
    return {
      vaultPath: s.vaultPath,
      defaultTopic: s.defaultTopic,
      translationFontSize:
        typeof s.translationFontSize === 'number'
          ? Math.max(12, Math.min(22, Math.round(s.translationFontSize)))
          : 14,
      titleDisplayMode:
        s.titleDisplayMode === 'translated' || s.titleDisplayMode === 'bilingual'
          ? s.titleDisplayMode
          : 'original',
      themePreset: normalizeThemePreset(s.themePreset),
      lastOpenedPaperId: s.lastOpenedPaperId,
      lastOpenedPage: s.lastOpenedPage,
      translation: {
        provider: s.translation.provider,
        targetLang: s.translation.targetLang,
        bilibiliModel: s.translation.bilibiliModel || 'Index-Translate-35B-A3B',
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
    titleDisplayMode?: TitleDisplayMode;
    themePreset?: ThemePreset;
    lastOpenedPaperId?: string;
    lastOpenedPage?: number;
    translation?: {
      provider?: 'auto' | 'bilibili' | 'free' | 'openai' | 'ollama';
      targetLang?: string;
      bilibiliModel?: BilibiliTranslateModel;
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
    this.settings = next;
    this.saveToDisk(next);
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
