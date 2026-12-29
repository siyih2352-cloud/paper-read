import React, { useEffect, useState } from 'react';
import {
  Blocks,
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  Download,
  ExternalLink,
  Languages,
  Loader2,
  LogIn,
  Palette,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  DEFAULT_MEDICAL_TRANSLATION_PROMPT,
  type AiEngineProvider,
  type AiEngineSummary,
  type BilibiliTranslateModel,
  type CliEngineKind,
  type CliInstallJobStatus,
  type InstallableFontId,
  type InstallableFontInfo,
  type JournalMetrics,
  type OverlayFontFamily,
  type PdfPaperTheme,
  type PublicPluginSettings,
  type ThemePreset,
  type TitleDisplayMode,
  type TranslateResult,
  type TranslationCacheStats,
  type UnifiedCacheOverview,
  type UpdateStatus,
} from '../../shared/types';
import { clearPdfMemoryCache, getPdfMemoryCacheStats } from '../lib/pdfCache';
import { clearMemoryThumbCache } from '../lib/pdfThumb';
import type { PaperReadHostBridge } from '../lib/mcp';
import { THEME_PRESETS } from '../lib/themes';

export type SettingsTab = 'general' | 'appearance' | 'ai_engine' | 'translation' | 'services';

interface SettingsModalProps {
  settings: PublicPluginSettings;
  initialTab?: SettingsTab;
  bridge: PaperReadHostBridge;
  onClose: () => void;
  onSaved: (next: PublicPluginSettings, engineSummary?: AiEngineSummary) => void;
  onThemePresetChange?: (preset: ThemePreset) => void;
  onPdfPaperThemeChange?: (paperTheme: PdfPaperTheme) => void;
  onOverlayFontFamilyChange?: (family: OverlayFontFamily) => void;
  onOverlayFontScaleChange?: (scale: number) => void;
  onOverlayPreserveCitationsChange?: (preserve: boolean) => void;
  onTitleDisplayModeChange?: (mode: TitleDisplayMode) => void;
  onUiFontSizeChange?: (size: number) => void;
  onTranslationFontSizeChange?: (size: number) => void;
  onUpdateStatusChange?: (status: UpdateStatus) => void;
}

const PRESET_PADDLE_MODELS = [
  'PaddleOCR-VL-1.5',
  'PaddleOCR-VL',
  'PP-StructureV3',
  'PaddleOCR-VL-1.8',
];

const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel?: string;
}> = ({ checked, onChange, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    className={`toggle-switch${checked ? ' on' : ''}`}
    onClick={() => onChange(!checked)}
  >
    <span className="toggle-knob" />
  </button>
);

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  initialTab = 'general',
  bridge,
  onClose,
  onSaved,
  onThemePresetChange,
  onPdfPaperThemeChange,
  onOverlayFontFamilyChange,
  onOverlayFontScaleChange,
  onOverlayPreserveCitationsChange,
  onTitleDisplayModeChange,
  onUiFontSizeChange,
  onTranslationFontSizeChange,
  onUpdateStatusChange,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [vaultPath, setVaultPath] = useState(settings.vaultPath);
  const [defaultTopic, setDefaultTopic] = useState(settings.defaultTopic);
  const [autoTagOnImport, setAutoTagOnImport] = useState(
    settings.autoTagOnImport !== false
  );

  // Appearance (live preview + immediate persist)
  const [themePreset, setThemePreset] = useState<ThemePreset>(
    settings.themePreset || 'default'
  );
  const [pdfPaperTheme, setPdfPaperTheme] = useState<PdfPaperTheme>(
    settings.pdfPaperTheme || 'auto'
  );
  const [overlayFontFamily, setOverlayFontFamily] = useState<OverlayFontFamily>(
    settings.overlayFontFamily || 'serif'
  );
  const [overlayFontScale, setOverlayFontScale] = useState<number>(
    settings.overlayFontScale ?? 1.0
  );
  const [overlayPreserveCitations, setOverlayPreserveCitations] = useState<boolean>(
    Boolean(settings.overlayPreserveCitations)
  );
  const [installableFonts, setInstallableFonts] = useState<InstallableFontInfo[]>([]);
  const [installingFontId, setInstallingFontId] = useState<InstallableFontId | null>(null);
  const [fontInstallFeedback, setFontInstallFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (activeTab !== 'appearance') return;
    bridge
      .callTool<{ fonts: InstallableFontInfo[] }>('app_list_fonts', {})
      .then((res) => {
        if (Array.isArray(res?.fonts)) setInstallableFonts(res.fonts);
      })
      .catch(() => {});
  }, [activeTab, bridge]);

  const handleInstallFontInSettings = async (fontId: InstallableFontId) => {
    if (installingFontId) return;
    setInstallingFontId(fontId);
    setFontInstallFeedback(null);
    try {
      const res = await bridge.callTool<{
        installedPath: string;
        font: InstallableFontInfo;
        fonts: InstallableFontInfo[];
      }>('app_install_font', { font_id: fontId });
      if (Array.isArray(res?.fonts)) setInstallableFonts(res.fonts);
      setOverlayFontFamily(fontId);
      onOverlayFontFamilyChange?.(fontId);
      setFontInstallFeedback(
        `已安装「${res?.font?.labelZh || fontId}」至 ${res?.installedPath || '系统字体目录'}`
      );
    } catch (err) {
      setFontInstallFeedback(
        `安装失败：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setInstallingFontId(null);
    }
  };
  const [titleDisplayMode, setTitleDisplayMode] = useState<TitleDisplayMode>(
    settings.titleDisplayMode || 'original'
  );
  const [uiFontSize, setUiFontSize] = useState<number>(
    settings.uiFontSize ?? 14
  );
  const [translationFontSize, setTranslationFontSize] = useState<number>(
    settings.translationFontSize ?? 14
  );
  const [isDarkMode, setIsDarkMode] = useState<boolean>(
    () => document.documentElement.getAttribute('data-theme') === 'dark'
  );

  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setIsDarkMode(root.getAttribute('data-theme') === 'dark');
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  // AI Engine (Subscription CLIs + OpenAI/Ollama)
  const [aiProvider, setAiProvider] = useState<AiEngineProvider>(
    settings.aiEngine?.provider || 'auto'
  );
  const [cliPaths, setCliPaths] = useState<Partial<Record<CliEngineKind, string>>>(
    () => ({ ...(settings.aiEngine?.cliPaths || {}) })
  );
  const [cliModels, setCliModels] = useState<Partial<Record<CliEngineKind, string>>>(
    () => ({ ...(settings.aiEngine?.cliModels || {}) })
  );
  const [aiTimeoutSec, setAiTimeoutSec] = useState<number>(
    settings.aiEngine?.timeoutSec ?? 240
  );
  const [autoOpenGeneratedNote, setAutoOpenGeneratedNote] = useState<boolean>(
    settings.aiEngine?.autoOpenGeneratedNote !== false
  );
  const [useTranslationApiFallback, setUseTranslationApiFallback] = useState<boolean>(
    settings.aiEngine?.useTranslationApiFallback !== false
  );
  const [aiOpenaiBaseUrl, setAiOpenaiBaseUrl] = useState(
    settings.aiEngine?.openai?.baseUrl || 'https://api.openai.com/v1'
  );
  const [aiOpenaiApiKey, setAiOpenaiApiKey] = useState('');
  const [clearAiOpenaiKey, setClearAiOpenaiKey] = useState(false);
  const [aiOpenaiModel, setAiOpenaiModel] = useState(
    settings.aiEngine?.openai?.model || 'gpt-4o'
  );
  const [aiOllamaBaseUrl, setAiOllamaBaseUrl] = useState(
    settings.aiEngine?.ollama?.baseUrl || 'http://127.0.0.1:11434'
  );
  const [aiOllamaModel, setAiOllamaModel] = useState(
    settings.aiEngine?.ollama?.model || ''
  );
  const [engineSummary, setEngineSummary] = useState<AiEngineSummary | null>(null);
  const [detectingClis, setDetectingClis] = useState(false);
  const [testingEngine, setTestingEngine] = useState(false);
  const [engineTestResult, setEngineTestResult] = useState<string | null>(null);
  const [showAdvancedEngine, setShowAdvancedEngine] = useState(false);
  const [cliInstallJobs, setCliInstallJobs] = useState<
    Partial<Record<CliEngineKind, CliInstallJobStatus>>
  >({});
  const [loginFeedback, setLoginFeedback] = useState<string | null>(null);

  // Translation
  const [provider, setProvider] = useState(settings.translation.provider);
  const [targetLang, setTargetLang] = useState(settings.translation.targetLang);
  const [bilibiliModel, setBilibiliModel] = useState<BilibiliTranslateModel>(
    settings.translation.bilibiliModel || 'Index-Translate-35B-A3B'
  );
  const [customPrompt, setCustomPrompt] = useState(
    settings.translation.customPrompt?.trim() || DEFAULT_MEDICAL_TRANSLATION_PROMPT
  );
  const [openaiBaseUrl, setOpenaiBaseUrl] = useState(settings.translation.openai.baseUrl);
  const [openaiApiKey, setOpenaiApiKey] = useState('');
  const [clearApiKey, setClearApiKey] = useState(false);
  const [openaiModel, setOpenaiModel] = useState(settings.translation.openai.model);
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(settings.translation.ollama.baseUrl);
  const [ollamaModel, setOllamaModel] = useState(settings.translation.ollama.model);

  // External services: PaddleOCR + EasyScholar
  const [paddleToken, setPaddleToken] = useState('');
  const [clearPaddleToken, setClearPaddleToken] = useState(false);
  const [paddleModel, setPaddleModel] = useState(
    settings.parser?.model || 'PaddleOCR-VL-1.5'
  );
  const [useChartRecognition, setUseChartRecognition] = useState(
    Boolean(settings.parser?.useChartRecognition)
  );
  const [easyScholarKey, setEasyScholarKey] = useState('');
  const [clearEasyScholarKey, setClearEasyScholarKey] = useState(false);
  const [esTestVenue, setEsTestVenue] = useState('Nature');
  const [esTesting, setEsTesting] = useState(false);
  const [esTestResult, setEsTestResult] = useState<string | null>(null);

  // Auto-update
  const [autoUpdate, setAutoUpdate] = useState(settings.update?.autoUpdate !== false);
  const [githubProxy, setGithubProxy] = useState(settings.update?.githubProxy || '');
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [cacheStats, setCacheStats] = useState<TranslationCacheStats | null>(null);
  const [cacheOverview, setCacheOverview] = useState<UnifiedCacheOverview | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const [cacheActionMsg, setCacheActionMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadUnifiedCacheOverview = async () => {
    try {
      const res = await bridge.callTool<{ overview: UnifiedCacheOverview }>(
        'app_get_cache_overview',
        {}
      );
      if (res?.overview) {
        setCacheOverview(res.overview);
        setCacheStats(res.overview.translation);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (activeTab !== 'general') return;
    let cancelled = false;
    void loadUnifiedCacheOverview();
    bridge
      .callTool<{ status: UpdateStatus }>('app_get_update_status', {})
      .then((res) => {
        if (!cancelled && res?.status) {
          setUpdateStatus(res.status);
          onUpdateStatusChange?.(res.status);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeTab, bridge, onUpdateStatusChange]);

  useEffect(() => {
    if (activeTab !== 'translation') return;
    void loadUnifiedCacheOverview();
  }, [activeTab, bridge]);

  const refreshCliDetection = async () => {
    setDetectingClis(true);
    try {
      const res = await bridge.callTool<{ summary: AiEngineSummary }>(
        'app_detect_ai_engines',
        { probe_versions: true }
      );
      if (res?.summary) setEngineSummary(res.summary);
    } catch {
      // ignore
    } finally {
      setDetectingClis(false);
    }
  };

  useEffect(() => {
    if (activeTab !== 'ai_engine') return;
    void refreshCliDetection();
    bridge
      .callTool<{ statuses: Record<CliEngineKind, CliInstallJobStatus> }>(
        'app_poll_cli_install',
        {}
      )
      .then((res) => {
        if (res?.statuses) setCliInstallJobs(res.statuses);
      })
      .catch(() => {});
  }, [activeTab]);

  // Poll active CLI install jobs for real-time progress bar
  const hasRunningCliInstall = Object.values(cliInstallJobs).some(
    (j) => j?.status === 'running'
  );

  useEffect(() => {
    if (activeTab !== 'ai_engine' || !hasRunningCliInstall) return;
    const timer = window.setInterval(async () => {
      try {
        const res = await bridge.callTool<{
          statuses: Record<CliEngineKind, CliInstallJobStatus>;
        }>('app_poll_cli_install', {});
        if (res?.statuses) {
          setCliInstallJobs(res.statuses);
          const anyDone = Object.values(res.statuses).some(
            (j) => j?.status === 'done'
          );
          if (anyDone) {
            void refreshCliDetection();
          }
        }
      } catch {
        // retry next tick
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [activeTab, hasRunningCliInstall, bridge]);

  const handleStartCliInstall = async (kind: CliEngineKind) => {
    setError(null);
    setLoginFeedback(null);
    try {
      const res = await bridge.callTool<{ job: CliInstallJobStatus }>(
        'app_start_cli_install',
        { kind }
      );
      if (res?.job) {
        setCliInstallJobs((prev) => ({ ...prev, [kind]: res.job }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCancelCliInstall = async (kind: CliEngineKind) => {
    try {
      const res = await bridge.callTool<{ job: CliInstallJobStatus }>(
        'app_cancel_cli_install',
        { kind }
      );
      if (res?.job) {
        setCliInstallJobs((prev) => ({ ...prev, [kind]: res.job }));
      }
    } catch {
      // ignore
    }
  };

  const handleOpenCliLogin = async (kind: CliEngineKind) => {
    setLoginFeedback(null);
    try {
      const res = await bridge.callTool<{
        launched: boolean;
        command: string;
        message: string;
      }>('app_open_cli_login', { kind });
      if (res?.message) setLoginFeedback(res.message);
    } catch (err) {
      setLoginFeedback(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTestAiEngine = async () => {
    setTestingEngine(true);
    setEngineTestResult(null);
    setError(null);
    try {
      const aiOpenaiPatch: Record<string, string> = {
        baseUrl: aiOpenaiBaseUrl,
        model: aiOpenaiModel,
      };
      if (clearAiOpenaiKey) aiOpenaiPatch.apiKey = '';
      else if (aiOpenaiApiKey.trim()) aiOpenaiPatch.apiKey = aiOpenaiApiKey.trim();

      await bridge.callTool('app_update_settings', {
        aiEngine: {
          provider: aiProvider,
          cliPaths,
          cliModels,
          timeoutSec: aiTimeoutSec,
          autoOpenGeneratedNote,
          useTranslationApiFallback,
          openai: aiOpenaiPatch,
          ollama: { baseUrl: aiOllamaBaseUrl, model: aiOllamaModel },
        },
      });
      const res = await bridge.callTool<{
        ok: boolean;
        providerLabel: string;
        reply: string;
        elapsedMs: number;
      }>('app_test_ai_engine', { provider: aiProvider });
      setEngineTestResult(
        `✓ ${res.providerLabel}（${(res.elapsedMs / 1000).toFixed(1)}s）`
      );
      await refreshCliDetection();
    } catch (err) {
      setEngineTestResult(
        `✗ ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setTestingEngine(false);
    }
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setError(null);
    try {
      await bridge.callTool('app_update_settings', {
        update: { autoUpdate, githubProxy: githubProxy.trim() },
      });
      const res = await bridge.callTool<{ status: UpdateStatus }>('app_check_update', {
        auto_install: false,
      });
      if (res?.status) {
        setUpdateStatus(res.status);
        onUpdateStatusChange?.(res.status);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallUpdate = async () => {
    setInstallingUpdate(true);
    setError(null);
    try {
      await bridge.callTool('app_update_settings', {
        update: { autoUpdate, githubProxy: githubProxy.trim() },
      });
      const res = await bridge.callTool<{ status: UpdateStatus }>('app_install_update', {});
      if (res?.status) {
        setUpdateStatus(res.status);
        onUpdateStatusChange?.(res.status);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingUpdate(false);
    }
  };

  const handleClearUnifiedCache = async (
    scope: 'all' | 'translation' | 'thumbnails' | 'easyscholar'
  ) => {
    setClearingCache(true);
    setCacheActionMsg(null);
    try {
      const res = await bridge.callTool<{
        clearedCount: number;
        overview: UnifiedCacheOverview;
      }>('app_clear_cache', { scope });
      if (scope === 'all' || scope === 'thumbnails') {
        clearMemoryThumbCache();
      }
      if (scope === 'all') {
        clearPdfMemoryCache();
      }
      if (res?.overview) {
        setCacheOverview(res.overview);
        setCacheStats(res.overview.translation);
      }
      const label =
        scope === 'all'
          ? '全部缓存'
          : scope === 'translation'
            ? '译文缓存'
            : scope === 'thumbnails'
              ? '封面缩略图'
              : '期刊指标缓存';
      const msg = `已清理${label}（${res?.clearedCount ?? 0} 项）`;
      setCacheActionMsg(msg);
      if (scope === 'translation') setTestResult(msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setClearingCache(false);
    }
  };

  const handleClearTranslationCache = async () => {
    await handleClearUnifiedCache('translation');
  };

  const handleTestTranslate = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const normalizedPrompt =
        customPrompt.trim() === DEFAULT_MEDICAL_TRANSLATION_PROMPT.trim()
          ? ''
          : customPrompt.trim();
      await bridge.callTool('app_update_settings', {
        translation: {
          provider,
          targetLang,
          bilibiliModel,
          customPrompt: normalizedPrompt,
        },
      });
      const res = await bridge.callTool<TranslateResult>('app_translate', {
        text: 'Elevated plasma chemerin levels were independently associated with coronary artery aneurysm formation (OR = 2.84, 95% CI 1.45–5.58, P < 0.001) [12].',
        force_refresh: true,
      });
      setTestResult(`[${res.providerUsed}] ${res.translation}`);
    } catch (err) {
      setTestResult(`测试失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setTesting(false);
    }
  };

  const handleTestEasyScholar = async () => {
    setEsTesting(true);
    setEsTestResult(null);
    try {
      const res = await bridge.callTool<{ metrics: JournalMetrics | null }>(
        'app_test_easyscholar',
        {
          venue: esTestVenue.trim() || 'Nature',
          ...(easyScholarKey.trim() ? { secret_key: easyScholarKey.trim() } : {}),
          force_refresh: true,
        }
      );
      if (!res?.metrics) {
        setEsTestResult(`未收录「${esTestVenue.trim() || 'Nature'}」`);
      } else {
        const m = res.metrics;
        const parts = [
          typeof m.impactFactor === 'number' ? `IF ${m.impactFactor}` : '',
          m.casZone || '',
          m.casTop ? 'Top' : '',
          m.jcrZone || '',
          m.ccf || '',
          ...(m.coreBadges || []),
        ].filter(Boolean);
        setEsTestResult(parts.join(' · '));
      }
    } catch (err) {
      setEsTestResult(`失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setEsTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const openaiPatch: Record<string, string> = {
        baseUrl: openaiBaseUrl,
        model: openaiModel,
      };
      if (clearApiKey) openaiPatch.apiKey = '';
      else if (openaiApiKey.trim()) openaiPatch.apiKey = openaiApiKey.trim();

      const parserPatch: Record<string, unknown> = {
        model: paddleModel.trim() || 'PaddleOCR-VL-1.5',
        useChartRecognition,
      };
      if (clearPaddleToken) parserPatch.accessToken = '';
      else if (paddleToken.trim()) parserPatch.accessToken = paddleToken.trim();

      const easyscholarPatch: Record<string, string> = {};
      if (clearEasyScholarKey) easyscholarPatch.secretKey = '';
      else if (easyScholarKey.trim()) easyscholarPatch.secretKey = easyScholarKey.trim();

      const aiOpenaiPatch: Record<string, string> = {
        baseUrl: aiOpenaiBaseUrl,
        model: aiOpenaiModel,
      };
      if (clearAiOpenaiKey) aiOpenaiPatch.apiKey = '';
      else if (aiOpenaiApiKey.trim()) aiOpenaiPatch.apiKey = aiOpenaiApiKey.trim();

      const res = await bridge.callTool<{
        settings: PublicPluginSettings;
        aiEngineSummary?: AiEngineSummary;
      }>('app_update_settings', {
        vaultPath,
        defaultTopic,
        autoTagOnImport,
        themePreset,
        pdfPaperTheme,
        overlayFontFamily,
        overlayFontScale,
        overlayPreserveCitations,
        titleDisplayMode,
        uiFontSize,
        translationFontSize,
        translation: {
          provider,
          targetLang,
          bilibiliModel,
          customPrompt:
            customPrompt.trim() === DEFAULT_MEDICAL_TRANSLATION_PROMPT.trim()
              ? ''
              : customPrompt.trim(),
          openai: openaiPatch,
          ollama: { baseUrl: ollamaBaseUrl, model: ollamaModel },
        },
        aiEngine: {
          provider: aiProvider,
          cliPaths,
          cliModels,
          timeoutSec: aiTimeoutSec,
          autoOpenGeneratedNote,
          useTranslationApiFallback,
          openai: aiOpenaiPatch,
          ollama: { baseUrl: aiOllamaBaseUrl, model: aiOllamaModel },
        },
        parser: parserPatch,
        ...(Object.keys(easyscholarPatch).length > 0
          ? { easyscholar: easyscholarPatch }
          : {}),
        update: { autoUpdate, githubProxy: githubProxy.trim() },
      });
      onSaved(res.settings, res.aiEngineSummary);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const hasPaddle = Boolean(settings.parser?.hasAccessToken && !clearPaddleToken);
  const hasEasyScholar = Boolean(settings.easyscholar?.hasSecretKey && !clearEasyScholarKey);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: 'min(520px, calc(100vw - 24px))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span>设置</span>
          <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-tabs">
          <div className="segmented">
            <button
              type="button"
              className={activeTab === 'general' ? 'active' : ''}
              onClick={() => setActiveTab('general')}
            >
              <SlidersHorizontal size={12} /> 常规
            </button>
            <button
              type="button"
              className={activeTab === 'appearance' ? 'active' : ''}
              onClick={() => setActiveTab('appearance')}
            >
              <Palette size={12} /> 外观
            </button>
            <button
              type="button"
              className={activeTab === 'ai_engine' ? 'active' : ''}
              onClick={() => setActiveTab('ai_engine')}
            >
              <Cpu size={12} /> AI 引擎
            </button>
            <button
              type="button"
              className={activeTab === 'translation' ? 'active' : ''}
              onClick={() => setActiveTab('translation')}
            >
              <Languages size={12} /> 翻译
            </button>
            <button
              type="button"
              className={activeTab === 'services' ? 'active' : ''}
              onClick={() => setActiveTab('services')}
            >
              <Blocks size={12} /> 扩展服务
            </button>
          </div>
        </div>

        <form className="modal-form" onSubmit={handleSave}>
          <div className="modal-body">
            {activeTab === 'general' && (
              <>
                <div className="settings-card">
                  <div className="settings-card-head">
                    <span>文献库</span>
                  </div>
                  <div className="form-grid-2">
                    <div>
                      <label className="field-label">Vault 目录</label>
                      <input
                        className="input"
                        value={vaultPath}
                        onChange={(e) => setVaultPath(e.target.value)}
                        placeholder="~/PaperRead"
                      />
                    </div>
                    <div>
                      <label className="field-label">默认导入文件夹</label>
                      <input
                        className="input"
                        value={defaultTopic}
                        onChange={(e) => setDefaultTopic(e.target.value)}
                        placeholder="留空为根目录"
                      />
                    </div>
                  </div>
                  <div className="settings-switch-row">
                    <span>导入论文时自动生成标签（优先复用已有标签）</span>
                    <ToggleSwitch
                      checked={autoTagOnImport}
                      onChange={setAutoTagOnImport}
                      ariaLabel="导入论文时自动生成标签"
                    />
                  </div>
                </div>

                <div className="settings-card">
                  <div className="settings-card-head">
                    <span>自动更新</span>
                    <span className="badge">v{updateStatus?.currentVersion || '1.19.0'}</span>
                  </div>

                  <div className="settings-switch-row">
                    <span>后台自动更新至 GitHub 最新版</span>
                    <ToggleSwitch
                      checked={autoUpdate}
                      onChange={setAutoUpdate}
                      ariaLabel="开启自动更新"
                    />
                  </div>

                  <div>
                    <label className="field-label">GitHub 代理前缀（可选）</label>
                    <input
                      className="input"
                      value={githubProxy}
                      onChange={(e) => setGithubProxy(e.target.value)}
                      placeholder="留空直连，如 https://ghfast.top"
                    />
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={checkingUpdate || installingUpdate}
                      onClick={handleCheckUpdate}
                    >
                      {checkingUpdate ? (
                        <Loader2 size={12} className="spin" />
                      ) : (
                        <RefreshCw size={12} />
                      )}
                      检查更新
                    </button>
                    {updateStatus?.state === 'available' && updateStatus.bundleUrl && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={installingUpdate || !updateStatus.canSelfUpdate}
                        onClick={handleInstallUpdate}
                      >
                        {installingUpdate ? (
                          <Loader2 size={12} className="spin" />
                        ) : (
                          <Download size={12} />
                        )}
                        更新至 v{updateStatus.latestVersion}
                      </button>
                    )}
                    {updateStatus?.releaseUrl && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => bridge.openExternalLink(updateStatus.releaseUrl!)}
                      >
                        <ExternalLink size={12} /> 更新说明
                      </button>
                    )}
                  </div>

                  {updateStatus?.message && (
                    <div
                      style={{
                        fontSize: 11.5,
                        color:
                          updateStatus.state === 'error'
                            ? 'var(--danger)'
                            : updateStatus.state === 'updated_pending_reload'
                              ? 'var(--success)'
                              : 'var(--text-2)',
                      }}
                    >
                      {updateStatus.message}
                    </div>
                  )}
                </div>

                <div className="settings-card">
                  <div className="settings-card-head">
                    <span>统一缓存管理</span>
                    <span className="badge">
                      {cacheOverview
                        ? `${(
                            (cacheOverview.totalBytes + getPdfMemoryCacheStats().bytes) /
                            (1024 * 1024)
                          ).toFixed(2)} MB`
                        : '读取中…'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11.5 }}>
                    <div className="settings-switch-row">
                      <span style={{ color: 'var(--text-2)' }}>
                        译文缓存：{cacheOverview ? `${cacheOverview.translation.count} 条 · ${(cacheOverview.translation.approxBytes / 1024).toFixed(1)} KB` : '…'}
                      </span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={clearingCache || !cacheOverview || cacheOverview.translation.count === 0}
                        onClick={() => handleClearUnifiedCache('translation')}
                      >
                        清理
                      </button>
                    </div>
                    <div className="settings-switch-row">
                      <span style={{ color: 'var(--text-2)' }}>
                        封面缩略图（上限 40 MB）：{cacheOverview ? `${cacheOverview.thumbnails.count} 张 · ${(cacheOverview.thumbnails.bytes / 1024).toFixed(1)} KB` : '…'}
                      </span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={clearingCache || !cacheOverview || cacheOverview.thumbnails.count === 0}
                        onClick={() => handleClearUnifiedCache('thumbnails')}
                      >
                        清理
                      </button>
                    </div>
                    <div className="settings-switch-row">
                      <span style={{ color: 'var(--text-2)' }}>
                        期刊指标缓存：{cacheOverview ? `${cacheOverview.easyscholar.count} 条 · ${(cacheOverview.easyscholar.bytes / 1024).toFixed(1)} KB` : '…'}
                      </span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={clearingCache || !cacheOverview || cacheOverview.easyscholar.count === 0}
                        onClick={() => handleClearUnifiedCache('easyscholar')}
                      >
                        清理
                      </button>
                    </div>
                    <div className="settings-switch-row">
                      <span style={{ color: 'var(--text-2)' }}>
                        近期内存 PDF（秒开缓存）：{getPdfMemoryCacheStats().count} 篇 · {(getPdfMemoryCacheStats().bytes / (1024 * 1024)).toFixed(1)} MB
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={clearingCache}
                        onClick={() => handleClearUnifiedCache('all')}
                      >
                        {clearingCache ? <Loader2 size={12} className="spin" /> : <Trash2 size={12} />}
                        一键清空全部
                      </button>
                    </div>
                    {cacheActionMsg && (
                      <div style={{ color: 'var(--success)', fontSize: 11 }}>{cacheActionMsg}</div>
                    )}
                  </div>
                </div>
              </>
            )}

            {activeTab === 'appearance' && (
              <>
                <div className="settings-card">
                  <div className="settings-card-head">
                    <span>主题预设</span>
                    <span className="badge">
                      自动跟随宿主{isDarkMode ? '深色' : '浅色'}
                    </span>
                  </div>

                  <div className="theme-preset-grid">
                    {THEME_PRESETS.map((preset) => {
                      const sw = isDarkMode ? preset.dark : preset.light;
                      const active = themePreset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className={`theme-preset-card${active ? ' active' : ''}`}
                          onClick={() => {
                            setThemePreset(preset.id);
                            onThemePresetChange?.(preset.id);
                          }}
                        >
                          <div
                            className="theme-mini-ui"
                            style={{
                              background: sw.bg1,
                              borderColor: sw.border,
                            }}
                          >
                            <div
                              className="theme-mini-sidebar"
                              style={{
                                background: sw.bg2,
                                borderRightColor: sw.border,
                              }}
                            >
                              <div
                                className="theme-mini-line"
                                style={{
                                  width: '78%',
                                  background: sw.accent,
                                  opacity: 0.9,
                                }}
                              />
                              <div
                                className="theme-mini-line"
                                style={{
                                  width: '62%',
                                  background: sw.text,
                                  opacity: 0.22,
                                }}
                              />
                              <div
                                className="theme-mini-line"
                                style={{
                                  width: '70%',
                                  background: sw.text,
                                  opacity: 0.16,
                                }}
                              />
                            </div>
                            <div className="theme-mini-main">
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                <div
                                  style={{
                                    fontSize: 10,
                                    fontWeight: 600,
                                    lineHeight: 1.1,
                                    color: sw.text,
                                    fontFamily: preset.serifHeading
                                      ? 'Georgia, "Songti SC", serif'
                                      : 'inherit',
                                  }}
                                >
                                  Aa 论文标题
                                </div>
                                <div
                                  className="theme-mini-line"
                                  style={{
                                    width: '86%',
                                    background: sw.text,
                                    opacity: 0.2,
                                  }}
                                />
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <div
                                  className="theme-mini-pill"
                                  style={{ background: sw.accent }}
                                />
                                <div
                                  className="theme-mini-pill"
                                  style={{
                                    width: 16,
                                    background: sw.bg2,
                                    border: `1px solid ${sw.border}`,
                                  }}
                                />
                              </div>
                            </div>
                          </div>

                          <div className="theme-preset-meta">
                            <div className="theme-preset-name">
                              <span>{preset.name}</span>
                              {active && (
                                <Check size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                              )}
                            </div>
                            <div className="theme-preset-sub">{preset.subtitle}</div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="settings-card">
                  <div className="settings-card-head">
                    <span>界面字号</span>
                    <span className="badge">{uiFontSize}px</span>
                  </div>

                  <div className="settings-switch-row">
                    <span>快捷档位</span>
                    <div className="segmented">
                      {(
                        [
                          [12, '小'],
                          [14, '标准'],
                          [16, '大'],
                          [18, '特大'],
                        ] as const
                      ).map(([sz, label]) => (
                        <button
                          key={sz}
                          type="button"
                          className={uiFontSize === sz ? 'active' : ''}
                          onClick={() => {
                            setUiFontSize(sz);
                            onUiFontSizeChange?.(sz);
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="ui-font-slider-row">
                    <span style={{ fontSize: 12, color: 'var(--text-3)' }}>A</span>
                    <input
                      type="range"
                      min={12}
                      max={18}
                      step={1}
                      value={uiFontSize}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setUiFontSize(next);
                        onUiFontSizeChange?.(next);
                      }}
                      className="ui-font-slider"
                      aria-label="界面字体大小"
                    />
                    <span style={{ fontSize: 17, fontWeight: 600, color: 'var(--text-2)' }}>A</span>
                  </div>
                </div>

                <div className="settings-card">
                  <div className="settings-card-head">
                    <span>阅读显示</span>
                  </div>

                  <div className="settings-switch-row">
                    <span>论文标题默认显示</span>
                    <div className="segmented">
                      {(
                        [
                          ['original', '原文'],
                          ['translated', '译文'],
                          ['bilingual', '双语'],
                        ] as const
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          className={titleDisplayMode === mode ? 'active' : ''}
                          onClick={() => {
                            setTitleDisplayMode(mode);
                            onTitleDisplayModeChange?.(mode);
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-switch-row">
                    <span>论文阅读纸面背景</span>
                    <div className="segmented">
                      {(
                        [
                          ['auto', '跟随主题'],
                          ['white', '纯净白'],
                          ['beige', '羊皮米'],
                          ['green', '护眼绿'],
                          ['dark', '暗夜'],
                        ] as const
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          className={pdfPaperTheme === mode ? 'active' : ''}
                          onClick={() => {
                            setPdfPaperTheme(mode);
                            onPdfPaperThemeChange?.(mode);
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-switch-row">
                    <span>全文译正文统一字号倍率</span>
                    <div className="font-size-stepper">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={overlayFontScale <= 0.75}
                        onClick={() => {
                          const next = Number(
                            Math.max(0.75, overlayFontScale - 0.05).toFixed(2)
                          );
                          setOverlayFontScale(next);
                          onOverlayFontScaleChange?.(next);
                        }}
                      >
                        A-
                      </button>
                      <span className="font-size-stepper-val">
                        {Math.round(overlayFontScale * 100)}%
                      </span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={overlayFontScale >= 1.3}
                        onClick={() => {
                          const next = Number(
                            Math.min(1.3, overlayFontScale + 0.05).toFixed(2)
                          );
                          setOverlayFontScale(next);
                          onOverlayFontScaleChange?.(next);
                        }}
                      >
                        A+
                      </button>
                    </div>
                  </div>

                  <div className="settings-switch-row">
                    <span>全文译保留数字引用编号（如 [1]）</span>
                    <ToggleSwitch
                      checked={overlayPreserveCitations}
                      ariaLabel="全文译保留数字引用编号"
                      onChange={(next) => {
                        setOverlayPreserveCitations(next);
                        onOverlayPreserveCitationsChange?.(next);
                      }}
                    />
                  </div>

                  <div className="settings-switch-row">
                    <span>全文译阅读字体</span>
                    <select
                      className="select"
                      style={{ width: 'auto', minWidth: 165 }}
                      value={overlayFontFamily}
                      onChange={(e) => {
                        const next = e.target.value as OverlayFontFamily;
                        setOverlayFontFamily(next);
                        onOverlayFontFamilyChange?.(next);
                      }}
                    >
                      <option value="serif">学术衬线（Agentero 默认）</option>
                      <option value="sans">系统黑体（苹方 / 微软雅黑）</option>
                      <option value="kaiti">书卷楷体（Kaiti / KaiTi）</option>
                      <option value="fangsong">公文仿宋（STFangsong）</option>
                      <option value="lxgw">霞鹜文楷 Lite（开源推荐）</option>
                      <option value="source-serif">思源宋体 SC（开源期刊）</option>
                      <option value="source-sans">思源黑体 SC（开源无衬线）</option>
                    </select>
                  </div>

                  {installableFonts.length > 0 && (
                    <div className="settings-font-installer-box">
                      <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                        一键安装精选开源学术字体（下载至本机系统字体目录，自动复用 GitHub 代理）
                      </div>
                      <div className="cache-overview-list" style={{ marginTop: 4 }}>
                        {installableFonts.map((f) => (
                          <div key={f.id} className="cache-bucket-row">
                            <div className="cache-bucket-info">
                              <span
                                className="cache-bucket-title"
                                style={{ fontFamily: f.familyCss }}
                              >
                                {f.labelZh}
                              </span>
                              <span className="cache-bucket-meta">
                                {f.subtitleZh} · {f.installed ? '已安装本机' : f.sizeHint}
                              </span>
                            </div>
                            {f.installed ? (
                              <button
                                type="button"
                                className={`btn btn-sm ${
                                  overlayFontFamily === f.id ? 'btn-primary' : 'btn-ghost'
                                }`}
                                onClick={() => {
                                  setOverlayFontFamily(f.id);
                                  onOverlayFontFamilyChange?.(f.id);
                                }}
                              >
                                {overlayFontFamily === f.id ? '使用中' : '选用'}
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-sm btn-primary"
                                disabled={Boolean(installingFontId)}
                                onClick={() => void handleInstallFontInSettings(f.id)}
                              >
                                {installingFontId === f.id ? (
                                  <>
                                    <Loader2 size={12} className="spin" /> 安装中…
                                  </>
                                ) : (
                                  <>
                                    <Download size={12} /> 安装
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                      {fontInstallFeedback && (
                        <div
                          style={{
                            marginTop: 6,
                            fontSize: 11.5,
                            color: fontInstallFeedback.startsWith('安装失败')
                              ? 'var(--danger)'
                              : 'var(--success)',
                          }}
                        >
                          {fontInstallFeedback}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="settings-switch-row">
                    <span>底部精读译文字号</span>
                    <div className="font-size-stepper">
                      <button
                        type="button"
                        disabled={translationFontSize <= 12}
                        onClick={() => {
                          const next = Math.max(12, translationFontSize - 1);
                          setTranslationFontSize(next);
                          onTranslationFontSizeChange?.(next);
                        }}
                      >
                        A-
                      </button>
                      <span>{translationFontSize}px</span>
                      <button
                        type="button"
                        disabled={translationFontSize >= 22}
                        onClick={() => {
                          const next = Math.min(22, translationFontSize + 1);
                          setTranslationFontSize(next);
                          onTranslationFontSizeChange?.(next);
                        }}
                      >
                        A+
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}

            {activeTab === 'ai_engine' && (
              <>
                {/* Compact Engine Selector Row */}
                <div className="settings-card">
                  <div className="ai-engine-top-row">
                    <select
                      className="select"
                      style={{ flex: 1, minWidth: 160 }}
                      value={aiProvider}
                      onChange={(e) => setAiProvider(e.target.value as AiEngineProvider)}
                    >
                      <option value="auto">自动选择（优先订阅 CLI）</option>
                      <option value="agy">Antigravity CLI</option>
                      <option value="claude">Claude Code</option>
                      <option value="codex">Codex CLI</option>
                      <option value="gemini">Gemini CLI</option>
                      <option value="openai">OpenAI API</option>
                      <option value="ollama">Ollama</option>
                    </select>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={testingEngine}
                      onClick={handleTestAiEngine}
                    >
                      {testingEngine ? <Loader2 size={12} className="spin" /> : '测试'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon btn-sm"
                      disabled={detectingClis}
                      onClick={refreshCliDetection}
                      title="重新检测"
                    >
                      <RefreshCw size={12} className={detectingClis ? 'spin' : ''} />
                    </button>
                  </div>

                  {(engineTestResult || loginFeedback) && (
                    <div
                      style={{
                        fontSize: 11.5,
                        color: engineTestResult?.startsWith('✗')
                          ? 'var(--danger)'
                          : 'var(--success)',
                      }}
                    >
                      {engineTestResult || loginFeedback}
                    </div>
                  )}
                </div>

                {/* Clean 4-row Subscription CLI List */}
                <div className="settings-card" style={{ gap: 6 }}>
                  <div className="settings-card-head">
                    <span>订阅 CLI</span>
                    <span
                      className={`badge ${engineSummary?.ready ? 'badge-done' : ''}`}
                    >
                      {engineSummary?.ready ? engineSummary.activeLabel : '未就绪'}
                    </span>
                  </div>

                  <div className="cli-compact-list">
                    {(engineSummary?.detectedClis || []).map((cli) => {
                      const installJob = cliInstallJobs[cli.kind];
                      const isInstalling = installJob?.status === 'running';
                      return (
                        <div key={cli.kind} className="cli-compact-row">
                          <div className="cli-compact-main">
                            <span
                              className={`status-dot ${
                                cli.installed ? 'ready' : isInstalling ? 'busy' : ''
                              }`}
                            />
                            <span className="cli-compact-name">{cli.label}</span>
                            <span className="cli-compact-sub">{cli.subscriptionHint}</span>
                            <div style={{ marginLeft: 'auto', display: 'inline-flex', gap: 5 }}>
                              {isInstalling ? (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  style={{ color: 'var(--danger)' }}
                                  onClick={() => handleCancelCliInstall(cli.kind)}
                                >
                                  取消
                                </button>
                              ) : cli.installed ? (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => handleOpenCliLogin(cli.kind)}
                                  title="打开终端完成订阅授权登录"
                                >
                                  <LogIn size={11} /> 去登录
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  onClick={() => handleStartCliInstall(cli.kind)}
                                >
                                  <Download size={11} /> 安装
                                </button>
                              )}
                            </div>
                          </div>

                          {isInstalling && installJob && (
                            <div className="cli-progress-wrap">
                              <div className="cli-progress-track">
                                <div
                                  className="cli-progress-fill"
                                  style={{ width: `${Math.max(8, installJob.progress)}%` }}
                                />
                              </div>
                              <div className="cli-progress-meta">
                                <span>{installJob.stageMessage}</span>
                                <span>{installJob.progress}%</span>
                              </div>
                            </div>
                          )}

                          {installJob?.status === 'failed' && installJob.error && (
                            <div style={{ fontSize: 11, color: 'var(--danger)' }}>
                              {installJob.error}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Collapsible Advanced Configuration */}
                <div className="settings-card">
                  <button
                    type="button"
                    className="settings-advanced-toggle"
                    onClick={() => setShowAdvancedEngine((v) => !v)}
                  >
                    <span>高级配置（模型 / 路径 / API / Ollama）</span>
                    {showAdvancedEngine ? (
                      <ChevronDown size={13} />
                    ) : (
                      <ChevronRight size={13} />
                    )}
                  </button>

                  {showAdvancedEngine && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 4 }}>
                      <div className="settings-switch-row">
                        <span>生成完成后自动打开笔记</span>
                        <ToggleSwitch
                          checked={autoOpenGeneratedNote}
                          onChange={setAutoOpenGeneratedNote}
                        />
                      </div>

                      <div className="settings-switch-row">
                        <span>复用「翻译」页 API 配置</span>
                        <ToggleSwitch
                          checked={useTranslationApiFallback}
                          onChange={setUseTranslationApiFallback}
                        />
                      </div>

                      <div className="form-grid-2">
                        <div>
                          <label className="field-label">超时（秒）</label>
                          <input
                            className="input"
                            type="number"
                            min={30}
                            max={900}
                            value={aiTimeoutSec}
                            onChange={(e) =>
                              setAiTimeoutSec(
                                Math.max(30, Math.min(900, Number(e.target.value) || 240))
                              )
                            }
                          />
                        </div>
                        <div>
                          <label className="field-label">OpenAI 推理模型</label>
                          <input
                            className="input"
                            value={aiOpenaiModel}
                            onChange={(e) => setAiOpenaiModel(e.target.value)}
                            placeholder="gpt-4o"
                          />
                        </div>
                      </div>

                      <div className="form-grid-2">
                        <div>
                          <label className="field-label">OpenAI Base URL</label>
                          <input
                            className="input"
                            value={aiOpenaiBaseUrl}
                            onChange={(e) => setAiOpenaiBaseUrl(e.target.value)}
                            placeholder="https://api.openai.com/v1"
                          />
                        </div>
                        <div>
                          <label className="field-label">OpenAI API Key</label>
                          <input
                            className="input"
                            type="password"
                            value={aiOpenaiApiKey}
                            onChange={(e) => {
                              setAiOpenaiApiKey(e.target.value);
                              setClearAiOpenaiKey(false);
                            }}
                            placeholder={
                              settings.aiEngine?.openai?.hasApiKey
                                ? settings.aiEngine.openai.apiKeyMasked
                                : 'sk-...'
                            }
                          />
                        </div>
                      </div>

                      {settings.aiEngine?.openai?.hasApiKey && (
                        <div className="settings-switch-row">
                          <span style={{ color: 'var(--text-2)' }}>清除引擎 API Key</span>
                          <ToggleSwitch
                            checked={clearAiOpenaiKey}
                            onChange={setClearAiOpenaiKey}
                          />
                        </div>
                      )}

                      <div className="form-grid-2">
                        <div>
                          <label className="field-label">Ollama URL</label>
                          <input
                            className="input"
                            value={aiOllamaBaseUrl}
                            onChange={(e) => setAiOllamaBaseUrl(e.target.value)}
                            placeholder="http://127.0.0.1:11434"
                          />
                        </div>
                        <div>
                          <label className="field-label">Ollama 模型</label>
                          <input
                            className="input"
                            value={aiOllamaModel}
                            onChange={(e) => setAiOllamaModel(e.target.value)}
                            placeholder="qwen2.5:14b"
                          />
                        </div>
                      </div>

                      {(engineSummary?.detectedClis || []).map((cli) => (
                        <div key={cli.kind} className="form-grid-2">
                          <input
                            className="input"
                            style={{ height: 26, fontSize: 11.5 }}
                            value={cliPaths[cli.kind] || ''}
                            onChange={(e) =>
                              setCliPaths((prev) => ({
                                ...prev,
                                [cli.kind]: e.target.value,
                              }))
                            }
                            placeholder={`${cli.kind} 自定义路径`}
                          />
                          <input
                            className="input"
                            style={{ height: 26, fontSize: 11.5 }}
                            value={cliModels[cli.kind] || ''}
                            onChange={(e) =>
                              setCliModels((prev) => ({
                                ...prev,
                                [cli.kind]: e.target.value,
                              }))
                            }
                            placeholder={`${cli.kind} 指定模型`}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}

            {activeTab === 'translation' && (
              <>
                <div className="settings-card">
                  <div className="form-grid-2">
                    <div>
                      <label className="field-label">翻译引擎</label>
                      <select
                        className="select"
                        value={provider}
                        onChange={(e) =>
                          setProvider(
                            e.target.value as PublicPluginSettings['translation']['provider']
                          )
                        }
                      >
                        <option value="auto">自动（默认 Index-Translate）</option>
                        <option value="bilibili">B站 Index-Translate（免费）</option>
                        <option value="openai">OpenAI 兼容 API</option>
                        <option value="ollama">本地 Ollama</option>
                        <option value="free">Google / MyMemory</option>
                      </select>
                    </div>
                    <div>
                      <label className="field-label">目标语言</label>
                      <select
                        className="select"
                        value={targetLang}
                        onChange={(e) => setTargetLang(e.target.value)}
                      >
                        <option value="zh-CN">简体中文</option>
                        <option value="zh-TW">繁體中文</option>
                        <option value="en">English</option>
                      </select>
                    </div>
                  </div>

                  {(provider === 'auto' || provider === 'bilibili') && (
                    <div>
                      <label className="field-label">Index-Translate 模型</label>
                      <select
                        className="select"
                        value={bilibiliModel}
                        onChange={(e) =>
                          setBilibiliModel(e.target.value as BilibiliTranslateModel)
                        }
                      >
                        <option value="Index-Translate-35B-A3B">35B（质量优先，推荐）</option>
                        <option value="Index-Translate-9B">9B（均衡）</option>
                        <option value="Index-Translate-2B">2B（极速）</option>
                      </select>
                    </div>
                  )}

                  {provider === 'openai' && (
                    <>
                      <input
                        className="input"
                        value={openaiBaseUrl}
                        onChange={(e) => setOpenaiBaseUrl(e.target.value)}
                        placeholder="Base URL，如 https://api.deepseek.com/v1"
                      />
                      <div className="form-grid-2">
                        <input
                          className="input"
                          type="password"
                          value={openaiApiKey}
                          onChange={(e) => {
                            setOpenaiApiKey(e.target.value);
                            setClearApiKey(false);
                          }}
                          placeholder={
                            settings.translation.openai.hasApiKey
                              ? `已保存 (${settings.translation.openai.apiKeyMasked})`
                              : 'API Key (sk-...)'
                          }
                        />
                        <input
                          className="input"
                          value={openaiModel}
                          onChange={(e) => setOpenaiModel(e.target.value)}
                          placeholder="模型名，如 deepseek-chat"
                        />
                      </div>
                      {settings.translation.openai.hasApiKey && (
                        <div className="settings-switch-row">
                          <span style={{ color: 'var(--text-2)' }}>清除已保存 API Key</span>
                          <ToggleSwitch checked={clearApiKey} onChange={setClearApiKey} />
                        </div>
                      )}
                    </>
                  )}

                  {provider === 'ollama' && (
                    <div className="form-grid-2">
                      <input
                        className="input"
                        value={ollamaBaseUrl}
                        onChange={(e) => setOllamaBaseUrl(e.target.value)}
                        placeholder="http://127.0.0.1:11434"
                      />
                      <input
                        className="input"
                        value={ollamaModel}
                        onChange={(e) => setOllamaModel(e.target.value)}
                        placeholder="模型名，如 qwen2.5:7b"
                      />
                    </div>
                  )}

                  {provider !== 'free' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <label className="field-label" style={{ margin: 0 }}>
                          医学 / 学术翻译提示词（Prompt）
                        </label>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ height: 22, fontSize: 11, padding: '0 7px' }}
                          onClick={() => setCustomPrompt(DEFAULT_MEDICAL_TRANSLATION_PROMPT)}
                          title="恢复内置临床医学与生物医学学术默认提示词"
                        >
                          <RefreshCw size={11} /> 恢复医学学术默认
                        </button>
                      </div>
                      <textarea
                        className="input"
                        rows={5}
                        style={{
                          height: 'auto',
                          minHeight: 96,
                          padding: '7px 9px',
                          fontSize: 11.5,
                          lineHeight: 1.5,
                          resize: 'vertical',
                          fontFamily: 'inherit',
                        }}
                        value={customPrompt}
                        onChange={(e) => setCustomPrompt(e.target.value)}
                        placeholder={DEFAULT_MEDICAL_TRANSLATION_PROMPT}
                      />
                      <div style={{ fontSize: 11, color: 'var(--text-3)', lineHeight: 1.45 }}>
                        作用于默认模型（B站 Index-Translate）、OpenAI 与 Ollama，同时覆盖「全文译」与底部精读栏；修改后将自动跳过旧缓存生效。
                      </div>
                    </div>
                  )}

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={handleTestTranslate}
                      disabled={testing}
                    >
                      {testing ? <Loader2 size={12} className="spin" /> : '测试翻译'}
                    </button>
                    {testResult && (
                      <span style={{ fontSize: 11.5, color: 'var(--text-2)' }}>{testResult}</span>
                    )}
                  </div>
                </div>

                <div className="settings-card">
                  <div className="settings-switch-row">
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 12 }}>本地译文缓存</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                        {cacheStats
                          ? `${cacheStats.count} / ${cacheStats.maxEntries} 条 · ${(
                              cacheStats.approxBytes / 1024
                            ).toFixed(1)} KB · 命中 ${cacheStats.totalHits} 次`
                          : '读取中...'}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={clearingCache || !cacheStats || cacheStats.count === 0}
                      onClick={handleClearTranslationCache}
                    >
                      {clearingCache ? <Loader2 size={12} className="spin" /> : <Trash2 size={12} />}
                      清空
                    </button>
                  </div>
                </div>
              </>
            )}

            {activeTab === 'services' && (
              <>
                {/* Baidu PaddleOCR Service Card */}
                <div className="settings-card">
                  <div className="settings-card-head">
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span>百度 PaddleOCR 版面解析</span>
                      <span className={`badge ${hasPaddle ? 'badge-done' : ''}`}>
                        {hasPaddle ? '已配置' : '未配置'}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => bridge.openExternalLink('https://aistudio.baidu.com/overview')}
                    >
                      获取 Key <ExternalLink size={11} />
                    </button>
                  </div>

                  <div className="form-grid-2">
                    <div>
                      <label className="field-label">Access Token</label>
                      <input
                        className="input"
                        type="password"
                        value={paddleToken}
                        onChange={(e) => {
                          setPaddleToken(e.target.value);
                          setClearPaddleToken(false);
                        }}
                        placeholder={
                          settings.parser?.hasAccessToken
                            ? `已保存 (${settings.parser.accessTokenMasked})`
                            : '粘贴 AI Studio Token'
                        }
                      />
                    </div>
                    <div>
                      <label className="field-label">解析模型</label>
                      <input
                        className="input"
                        list="paperread-paddle-models"
                        value={paddleModel}
                        onChange={(e) => setPaddleModel(e.target.value)}
                      />
                      <datalist id="paperread-paddle-models">
                        {PRESET_PADDLE_MODELS.map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>
                    </div>
                  </div>

                  <div className="settings-switch-row">
                    <span>图表数值还原（Chart Recognition）</span>
                    <ToggleSwitch
                      checked={useChartRecognition}
                      onChange={setUseChartRecognition}
                    />
                  </div>

                  {settings.parser?.hasAccessToken && (
                    <div className="settings-switch-row">
                      <span style={{ color: 'var(--text-2)' }}>清除已保存 Token</span>
                      <ToggleSwitch checked={clearPaddleToken} onChange={setClearPaddleToken} />
                    </div>
                  )}
                </div>

                {/* EasyScholar Service Card */}
                <div className="settings-card">
                  <div className="settings-card-head">
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span>EasyScholar 期刊指标</span>
                      <span className={`badge ${hasEasyScholar ? 'badge-done' : ''}`}>
                        {hasEasyScholar ? '已配置' : '未配置'}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() =>
                        bridge.openExternalLink('https://www.easyscholar.cc/console/user/open')
                      }
                    >
                      获取 Key <ExternalLink size={11} />
                    </button>
                  </div>

                  <div>
                    <label className="field-label">SecretKey</label>
                    <input
                      className="input"
                      type="password"
                      value={easyScholarKey}
                      onChange={(e) => {
                        setEasyScholarKey(e.target.value);
                        setClearEasyScholarKey(false);
                      }}
                      placeholder={
                        settings.easyscholar?.hasSecretKey
                          ? `已保存 (${settings.easyscholar.secretKeyMasked})`
                          : '粘贴 EasyScholar SecretKey'
                      }
                    />
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <input
                      className="input"
                      style={{ flex: 1, minWidth: 160 }}
                      value={esTestVenue}
                      onChange={(e) => setEsTestVenue(e.target.value)}
                      placeholder="期刊名，如 Nature"
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={esTesting}
                      onClick={handleTestEasyScholar}
                    >
                      {esTesting ? <Loader2 size={12} className="spin" /> : '测试'}
                    </button>
                  </div>

                  {esTestResult && (
                    <div style={{ fontSize: 11.5, color: 'var(--text-1)' }}>{esTestResult}</div>
                  )}

                  {settings.easyscholar?.hasSecretKey && (
                    <div className="settings-switch-row">
                      <span style={{ color: 'var(--text-2)' }}>清除已保存 SecretKey</span>
                      <ToggleSwitch
                        checked={clearEasyScholarKey}
                        onChange={setClearEasyScholarKey}
                      />
                    </div>
                  )}
                </div>
              </>
            )}

            {error && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{error}</div>}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? '保存中...' : '保存'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
