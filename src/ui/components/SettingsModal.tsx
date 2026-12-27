import React, { useEffect, useState } from 'react';
import {
  Award,
  Download,
  ExternalLink,
  Folder,
  Languages,
  Loader2,
  RefreshCw,
  ScanText,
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

export type SettingsTab = 'vault' | 'parser' | 'translation' | 'easyscholar';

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

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  initialTab = 'vault',
  bridge,
  onClose,
  onSaved,
  onUpdateStatusChange,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [vaultPath, setVaultPath] = useState(settings.vaultPath);
  const [defaultTopic, setDefaultTopic] = useState(settings.defaultTopic);

  // Translation config
  const [provider, setProvider] = useState(settings.translation.provider);
  const [targetLang, setTargetLang] = useState(settings.translation.targetLang);
  const [bilibiliModel, setBilibiliModel] = useState<BilibiliTranslateModel>(
    settings.translation.bilibiliModel || 'Index-Translate-35B-A3B'
  );
  const [openaiBaseUrl, setOpenaiBaseUrl] = useState(
    settings.translation.openai.baseUrl
  );
  const [openaiApiKey, setOpenaiApiKey] = useState('');
  const [clearApiKey, setClearApiKey] = useState(false);
  const [openaiModel, setOpenaiModel] = useState(settings.translation.openai.model);
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(
    settings.translation.ollama.baseUrl
  );
  const [ollamaModel, setOllamaModel] = useState(settings.translation.ollama.model);

  // Baidu AI Studio PaddleOCR parser config
  const [paddleToken, setPaddleToken] = useState('');
  const [clearPaddleToken, setClearPaddleToken] = useState(false);
  const [paddleModel, setPaddleModel] = useState(
    settings.parser?.model || 'PaddleOCR-VL-1.5'
  );
  const [useChartRecognition, setUseChartRecognition] = useState(
    Boolean(settings.parser?.useChartRecognition)
  );

  // EasyScholar journal metrics config
  const [easyScholarKey, setEasyScholarKey] = useState('');
  const [clearEasyScholarKey, setClearEasyScholarKey] = useState(false);
  const [esTestVenue, setEsTestVenue] = useState('Nature');
  const [esTesting, setEsTesting] = useState(false);
  const [esTestResult, setEsTestResult] = useState<string | null>(null);

  // Auto-update config & live status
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
    if (activeTab !== 'vault') return;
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

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setError(null);
    try {
      // Persist current proxy/toggle before checking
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

  useEffect(() => {
    if (activeTab !== 'translation') return;
    let cancelled = false;
    bridge
      .callTool<{ stats: TranslationCacheStats }>('app_get_translation_cache_stats', {})
      .then((res) => {
        if (!cancelled && res?.stats) setCacheStats(res.stats);
      })
      .catch(() => {});
    const handleTestEasyScholar = async () => {
    setEsTesting(true);
    setEsTestResult(null);
    try {
      const res = await bridge.callTool<{ metrics: JournalMetrics | null; cached: boolean }>(
        'app_test_easyscholar',
        {
          venue: esTestVenue.trim() || 'Nature',
          ...(easyScholarKey.trim() ? { secret_key: easyScholarKey.trim() } : {}),
          force_refresh: true,
        }
      );
      if (!res?.metrics) {
        setEsTestResult(`未在 EasyScholar 收录中找到「${esTestVenue.trim() || 'Nature'}」`);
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
        setEsTestResult(`查询成功：${parts.join(' · ')}`);
      }
    } catch (err) {
      setEsTestResult(`测试失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setEsTesting(false);
    }
  };

  return () => {
      cancelled = true;
    };
  }, [activeTab, bridge]);

  const handleClearTranslationCache = async () => {
    setClearingCache(true);
    try {
      const res = await bridge.callTool<{
        clearedCount: number;
        stats: TranslationCacheStats;
      }>('app_clear_translation_cache', {});
      if (res?.stats) setCacheStats(res.stats);
      setTestResult(`已清空 ${res?.clearedCount ?? 0} 条本地翻译缓存`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setClearingCache(false);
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
      if (clearApiKey) {
        openaiPatch.apiKey = '';
      } else if (openaiApiKey.trim()) {
        openaiPatch.apiKey = openaiApiKey.trim();
      }

      const parserPatch: Record<string, unknown> = {
        model: paddleModel.trim() || 'PaddleOCR-VL-1.5',
        useChartRecognition,
      };
      if (clearPaddleToken) {
        parserPatch.accessToken = '';
      } else if (paddleToken.trim()) {
        parserPatch.accessToken = paddleToken.trim();
      }

      const easyscholarPatch: Record<string, string> = {};
      if (clearEasyScholarKey) {
        easyscholarPatch.secretKey = '';
      } else if (easyScholarKey.trim()) {
        easyscholarPatch.secretKey = easyScholarKey.trim();
      }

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
            ollama: {
              baseUrl: ollamaBaseUrl,
              model: ollamaModel,
            },
          },
          parser: parserPatch,
          ...(Object.keys(easyscholarPatch).length > 0
            ? { easyscholar: easyscholarPatch }
            : {}),
          update: {
            autoUpdate,
            githubProxy: githubProxy.trim(),
          },
        }
      );
      onSaved(res.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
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
      const res = await bridge.callTool<{ metrics: JournalMetrics | null; cached: boolean }>(
        'app_test_easyscholar',
        {
          venue: esTestVenue.trim() || 'Nature',
          ...(easyScholarKey.trim() ? { secret_key: easyScholarKey.trim() } : {}),
          force_refresh: true,
        }
      );
      if (!res?.metrics) {
        setEsTestResult(`未在 EasyScholar 收录中找到「${esTestVenue.trim() || 'Nature'}」`);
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
        setEsTestResult(`查询成功：${parts.join(' · ')}`);
      }
    } catch (err) {
      setEsTestResult(`测试失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setEsTesting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: 'min(540px, calc(100vw - 24px))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span>PaperRead 设置</span>
          <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-tabs">
          <div className="segmented">
            <button
              type="button"
              className={activeTab === 'vault' ? 'active' : ''}
              onClick={() => setActiveTab('vault')}
            >
              <Folder size={12} /> Vault 通用
            </button>
            <button
              type="button"
              className={activeTab === 'parser' ? 'active' : ''}
              onClick={() => setActiveTab('parser')}
            >
              <ScanText size={12} /> 百度版面解析
              {settings.parser?.hasAccessToken ? ' ✓' : ''}
            </button>
            <button
              type="button"
              className={activeTab === 'translation' ? 'active' : ''}
              onClick={() => setActiveTab('translation')}
            >
              <Languages size={12} /> 划词翻译
            </button>
            <button
              type="button"
              className={activeTab === 'easyscholar' ? 'active' : ''}
              onClick={() => setActiveTab('easyscholar')}
            >
              <Award size={12} /> 期刊指标
              {settings.easyscholar?.hasSecretKey ? ' ✓' : ''}
            </button>
          </div>
        </div>

        <form className="modal-form" onSubmit={handleSave}>
          <div className="modal-body">
            {activeTab === 'vault' && (
              <>
                <div>
                  <label className="field-label">Vault 知识库目录（Agentero 兼容）</label>
                  <input
                    className="input"
                    value={vaultPath}
                    onChange={(e) => setVaultPath(e.target.value)}
                    placeholder="~/PaperRead"
                  />
                  <div className="field-hint">
                    可填新建目录（默认 ~/PaperRead）或直接指向你现有的 Agentero Vault 文件夹，切换后会立即增量扫描索引。
                  </div>
                </div>

                <div>
                  <label className="field-label">默认导入主题子目录（可选）</label>
                  <input
                    className="input"
                    value={defaultTopic}
                    onChange={(e) => setDefaultTopic(e.target.value)}
                    placeholder="留空则直接放入 papers/<paper-id>/"
                  />
                  <div className="field-hint">
                    例如填写 llm 或 bio/asthma，新导入的论文将默认归档到该子目录下。
                  </div>
                </div>

                {/* Auto-Update Settings Block */}
                <div
                  style={{
                    background: 'var(--bg-2)',
                    padding: 12,
                    borderRadius: 8,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 9,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <span style={{ fontWeight: 600, fontSize: 12.5 }}>
                      插件自动更新（GitHub Releases）
                    </span>
                    <span className="badge">
                      当前 v{updateStatus?.currentVersion || '1.9.0'}
                    </span>
                  </div>

                  <label
                    style={{
                      fontSize: 12,
                      color: 'var(--text-1)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 7,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={autoUpdate}
                      onChange={(e) => setAutoUpdate(e.target.checked)}
                    />
                    自动检查并后台更新至 GitHub 最新正式版本（关闭后彻底停止自动联网检查）
                  </label>

                  <div>
                    <label className="field-label" style={{ fontSize: 11.5 }}>
                      GitHub 下载代理前缀（可选，留空直连）
                    </label>
                    <input
                      className="input"
                      value={githubProxy}
                      onChange={(e) => setGithubProxy(e.target.value)}
                      placeholder="留空直连，国内可填如 https://ghfast.top"
                    />
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 6,
                    }}
                  >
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
                      立即检查更新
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
                        立即更新至 v{updateStatus.latestVersion}
                      </button>
                    )}

                    {updateStatus?.releaseUrl && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => bridge.openExternalLink(updateStatus.releaseUrl!)}
                      >
                        <ExternalLink size={12} /> 查看更新说明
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

                  {updateStatus?.lastCheckedAt && (
                    <div className="field-hint" style={{ marginTop: 0 }}>
                      上次检查：{new Date(updateStatus.lastCheckedAt).toLocaleString()}
                      {!updateStatus.canSelfUpdate
                        ? ' · 当前运行在源码目录，请通过 npm run deploy 更新'
                        : ''}
                    </div>
                  )}
                </div>
              </>
            )}

            {activeTab === 'easyscholar' && (
              <div
                style={{
                  background: 'var(--bg-2)',
                  padding: 12,
                  borderRadius: 8,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                  EasyScholar 开放接口（影响因子 / 中科院分区 / JCR / CCF）
                </div>

                <div>
                  <label className="field-label" style={{ fontSize: 11.5 }}>
                    EasyScholar SecretKey
                  </label>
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
                        ? `已保存 (${settings.easyscholar.secretKeyMasked})，留空不变`
                        : '在 easyscholar.cc/console/user/open 获取 SecretKey'
                    }
                  />
                  {settings.easyscholar?.hasSecretKey && (
                    <label
                      style={{
                        fontSize: 11.5,
                        color: 'var(--text-2)',
                        display: 'flex',
                        gap: 6,
                        marginTop: 6,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={clearEasyScholarKey}
                        onChange={(e) => setClearEasyScholarKey(e.target.checked)}
                      />
                      清除已保存的 EasyScholar 密钥
                    </label>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <input
                    className="input"
                    style={{ width: 220 }}
                    value={esTestVenue}
                    onChange={(e) => setEsTestVenue(e.target.value)}
                    placeholder="输入测试期刊名，如 Nature"
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={esTesting}
                    onClick={handleTestEasyScholar}
                  >
                    {esTesting ? <Loader2 size={12} className="spin" /> : '测试查询'}
                  </button>
                </div>

                {esTestResult && (
                  <div style={{ fontSize: 11.5, color: 'var(--text-1)' }}>{esTestResult}</div>
                )}

                <div className="field-hint">
                  配置后，导入论文或点击「联网重拉元数据」时会自动查询 EasyScholar 并将影响因子、中科院分区、Top、JCR、CCF 等写入 NOTES.md，同时按期刊名本地缓存 30 天节省额度。
                </div>
              </div>
            )}

            {activeTab === 'parser' && (
              <div
                style={{
                  background: 'var(--bg-2)',
                  padding: 12,
                  borderRadius: 8,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                  百度 AI Studio PaddleOCR 异步解析 API
                </div>

                <div>
                  <label className="field-label" style={{ fontSize: 11.5 }}>
                    AI Studio Access Token
                  </label>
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
                        ? `已保存 (${settings.parser.accessTokenMasked})，留空保持不变`
                        : '粘贴你在 aistudio.baidu.com 获取的 Access Token'
                    }
                  />
                  {settings.parser?.hasAccessToken && (
                    <label
                      style={{
                        fontSize: 11.5,
                        color: 'var(--text-2)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        marginTop: 5,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={clearPaddleToken}
                        onChange={(e) => setClearPaddleToken(e.target.checked)}
                      />
                      清除已保存的 Access Token
                    </label>
                  )}
                </div>

                <div>
                  <label className="field-label" style={{ fontSize: 11.5 }}>
                    解析模型（可下拉选择或直接输入新版本模型名）
                  </label>
                  <input
                    className="input"
                    list="paddle-models-list"
                    value={paddleModel}
                    onChange={(e) => setPaddleModel(e.target.value)}
                    placeholder="PaddleOCR-VL-1.5"
                  />
                  <datalist id="paddle-models-list">
                    {PRESET_PADDLE_MODELS.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </div>

                <label
                  style={{
                    fontSize: 11.5,
                    color: 'var(--text-2)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={useChartRecognition}
                    onChange={(e) => setUseChartRecognition(e.target.checked)}
                  />
                  启用图表数据还原（useChartRecognition，解析略慢但可提取柱状/折线图数值）
                </label>

                <div className="field-hint">
                  接口地址固定为官方异步任务 API（paddleocr.aistudio-app.com/api/v2/ocr/jobs），Token 仅以 0600 权限保存在本地。解析结果会写入 source/layout.json、PAPER.md 与 assets/regions/ 并永久缓存。
                </div>
              </div>
            )}

            {activeTab === 'translation' && (
              <>
                <div className="form-grid-2">
                  <div>
                    <label className="field-label">翻译引擎策略</label>
                    <select
                      className="select"
                      value={provider}
                      onChange={(e) =>
                        setProvider(
                          e.target.value as PublicPluginSettings['translation']['provider']
                        )
                      }
                    >
                      <option value="auto">自动（优先已配 LLM/Ollama，默认用 B站 Index-Translate 免费模型）</option>
                      <option value="bilibili">B站 Index-Translate（免费免 Key，推荐）</option>
                      <option value="free">仅 Google / MyMemory 免费兜底</option>
                      <option value="openai">OpenAI 兼容 API（DeepSeek / Gemini / OpenAI）</option>
                      <option value="ollama">本地 Ollama</option>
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
                  <div
                    style={{
                      background: 'var(--bg-2)',
                      padding: 10,
                      borderRadius: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ fontWeight: 600, fontSize: 12 }}>
                      B站 Index-Translate 模型尺寸（免费免 Key，阅读底部栏也可一键切换）
                    </div>
                    <select
                      className="select"
                      value={bilibiliModel}
                      onChange={(e) =>
                        setBilibiliModel(e.target.value as BilibiliTranslateModel)
                      }
                    >
                      <option value="Index-Translate-35B-A3B">
                        Index-Translate-35B-A3B（旗舰 MoE，学术术语最准，推荐）
                      </option>
                      <option value="Index-Translate-2B">
                        Index-Translate-2B（轻量极速，延迟最低）
                      </option>
                      <option value="Index-Translate-9B">
                        Index-Translate-9B（均衡档位）
                      </option>
                    </select>
                  </div>
                )}

                {(provider === 'auto' || provider === 'openai') && (
                  <div
                    style={{
                      background: 'var(--bg-2)',
                      padding: 10,
                      borderRadius: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ fontWeight: 600, fontSize: 12 }}>
                      OpenAI 兼容 API（可选，升级科研术语翻译）
                    </div>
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
                            ? `已保存 (${settings.translation.openai.apiKeyMasked})，留空不变`
                            : 'sk-...'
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
                      <label
                        style={{
                          fontSize: 11.5,
                          color: 'var(--text-2)',
                          display: 'flex',
                          gap: 6,
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={clearApiKey}
                          onChange={(e) => setClearApiKey(e.target.checked)}
                        />
                        清除已保存的 API Key
                      </label>
                    )}
                  </div>
                )}

                {(provider === 'auto' || provider === 'ollama') && (
                  <div
                    style={{
                      background: 'var(--bg-2)',
                      padding: 10,
                      borderRadius: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ fontWeight: 600, fontSize: 12 }}>本地 Ollama（可选）</div>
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
                  </div>
                )}

                {/* L2 SQLite Bounded LRU Translation Cache Status & Clear */}
                <div
                  style={{
                    background: 'var(--bg-2)',
                    padding: 10,
                    borderRadius: 8,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <div style={{ fontWeight: 600, fontSize: 12 }}>
                      本地翻译缓存（两级有界 LRU）
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-2)' }}>
                      {cacheStats
                        ? `已缓存 ${cacheStats.count} / ${cacheStats.maxEntries} 条 · 约 ${(
                            cacheStats.approxBytes / 1024
                          ).toFixed(1)} KB · 复用命中 ${cacheStats.totalHits} 次（${
                            cacheStats.ttlDays
                          } 天自动淘汰）`
                        : '正在读取缓存统计...'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={clearingCache || !cacheStats || cacheStats.count === 0}
                    onClick={handleClearTranslationCache}
                  >
                    {clearingCache ? (
                      <Loader2 size={12} className="spin" />
                    ) : (
                      <Trash2 size={12} />
                    )}
                    清空缓存
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={handleTestTranslate}
                    disabled={testing}
                  >
                    {testing ? <Loader2 size={12} className="spin" /> : '测试当前翻译引擎'}
                  </button>
                  <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    （修改后请先点右下角「保存设置」再测试）
                  </span>
                </div>
                {testResult && (
                  <div
                    style={{
                      fontSize: 12,
                      padding: '7px 10px',
                      borderRadius: 6,
                      background: 'var(--bg-2)',
                      color: 'var(--text-1)',
                    }}
                  >
                    {testResult}
                  </div>
                )}
              </>
            )}

            {error && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{error}</div>}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose} disabled={saving}>
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? '保存并应用...' : '保存设置'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
