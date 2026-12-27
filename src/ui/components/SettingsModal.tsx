import React, { useEffect, useState } from 'react';
import {
  Blocks,
  Download,
  ExternalLink,
  Languages,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BilibiliTranslateModel,
  JournalMetrics,
  PublicPluginSettings,
  TranslateResult,
  TranslationCacheStats,
  UpdateStatus,
} from '../../shared/types';
import type { PaperReadHostBridge } from '../lib/mcp';

export type SettingsTab = 'general' | 'translation' | 'services';

interface SettingsModalProps {
  settings: PublicPluginSettings;
  initialTab?: SettingsTab;
  bridge: PaperReadHostBridge;
  onClose: () => void;
  onSaved: (next: PublicPluginSettings) => void;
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
  onUpdateStatusChange,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [vaultPath, setVaultPath] = useState(settings.vaultPath);
  const [defaultTopic, setDefaultTopic] = useState(settings.defaultTopic);

  // Translation
  const [provider, setProvider] = useState(settings.translation.provider);
  const [targetLang, setTargetLang] = useState(settings.translation.targetLang);
  const [bilibiliModel, setBilibiliModel] = useState<BilibiliTranslateModel>(
    settings.translation.bilibiliModel || 'Index-Translate-35B-A3B'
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
  const [clearingCache, setClearingCache] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (activeTab !== 'general') return;
    let cancelled = false;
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
    let cancelled = false;
    bridge
      .callTool<{ stats: TranslationCacheStats }>('app_get_translation_cache_stats', {})
      .then((res) => {
        if (!cancelled && res?.stats) setCacheStats(res.stats);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeTab, bridge]);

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

  const handleClearTranslationCache = async () => {
    setClearingCache(true);
    try {
      const res = await bridge.callTool<{
        clearedCount: number;
        stats: TranslationCacheStats;
      }>('app_clear_translation_cache', {});
      if (res?.stats) setCacheStats(res.stats);
      setTestResult(`已清空 ${res?.clearedCount ?? 0} 条缓存`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setClearingCache(false);
    }
  };

  const handleTestTranslate = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await bridge.callTool<TranslateResult>('app_translate', {
        text: 'We propose a simple network architecture, the Transformer, based solely on attention mechanisms.',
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

      const res = await bridge.callTool<{ settings: PublicPluginSettings }>(
        'app_update_settings',
        {
          vaultPath,
          defaultTopic,
          translation: {
            provider,
            targetLang,
            bilibiliModel,
            openai: openaiPatch,
            ollama: { baseUrl: ollamaBaseUrl, model: ollamaModel },
          },
          parser: parserPatch,
          ...(Object.keys(easyscholarPatch).length > 0
            ? { easyscholar: easyscholarPatch }
            : {}),
          update: { autoUpdate, githubProxy: githubProxy.trim() },
        }
      );
      onSaved(res.settings);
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
                </div>

                <div className="settings-card">
                  <div className="settings-card-head">
                    <span>自动更新</span>
                    <span className="badge">v{updateStatus?.currentVersion || '1.10.0'}</span>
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
