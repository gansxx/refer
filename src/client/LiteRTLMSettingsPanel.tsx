import React, { useEffect, useState } from 'react';
import {
  fetchCfAuthSettings,
  getCfAuthUrl,
  resetCfAuthUrl,
  setCfAuthUrl,
  signInWithCfGoogle,
  signInWithCfPassword,
  signUpWithCfAuth,
  type CfAuthSettings,
  type CfAuthUser,
} from '../lib/cfAuthClient';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  Cpu,
  Download,
  ExternalLink,
  LogIn,
  LogOut,
  MessageSquarePlus,
  Moon,
  RefreshCw,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
} from 'lucide-react';
import type {
  ClientThemeMode,
  LiteRTBackend,
  LiteRTLMConfig,
  OfflineCachedArticle,
} from '../types';
import {
  ANDROID_LITERT_KOTLIN_SNIPPET,
  LITERT_MODEL_BUNDLES,
  probeLiteRTLMRuntime,
  type LiteRTProbeStatus,
} from './litertLmClient';
import { OfflineCachePanel } from './OfflineCachePanel';
import {
  clearLocalTestKey,
  getApiBaseUrl,
  getLocalTestKey,
  resetApiBaseUrl,
  setApiBaseUrl,
  setLocalTestKey,
} from '../lib/apiConfig';
import { checkBackendHealth } from '../lib/serverApi';

interface Props {
  theme: ClientThemeMode;
  onThemeChange: (next: ClientThemeMode) => void;
  config: LiteRTLMConfig;
  onChange: (next: LiteRTLMConfig) => void;
  offlineCache: Record<string, OfflineCachedArticle>;
  onClearAllCache: () => void;
  user: CfAuthUser | null;
  activeUserId: string;
  authLoading: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  onOpenAdminConsole: () => void;
  onOpenSurvey?: () => void;
  cloudApiConfigured: boolean;
}

export const LiteRTLMSettingsPanel: React.FC<Props> = ({
  theme,
  onThemeChange,
  config,
  onChange,
  offlineCache,
  onClearAllCache,
  user,
  activeUserId,
  authLoading,
  onSignIn,
  onSignOut,
  onOpenAdminConsole,
  onOpenSurvey,
  cloudApiConfigured,
}) => {
  const isDark = theme === 'dark';
  const [probing, setProbing] = useState(false);
  const [probeStatus, setProbeStatus] = useState<LiteRTProbeStatus | null>(null);
  const [showAdvancedLiteRT, setShowAdvancedLiteRT] = useState(false);
  const [showKotlinGuide, setShowKotlinGuide] = useState(false);
  const [serverUrlInput, setServerUrlInput] = useState(() => getApiBaseUrl());
  const [localTestKeyInput, setLocalTestKeyInput] = useState(() => getLocalTestKey());
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showEmailLogin, setShowEmailLogin] = useState(false);
  const [showLocalKeyInput, setShowLocalKeyInput] = useState(() => Boolean(getLocalTestKey()));
  const [backendStatusMsg, setBackendStatusMsg] = useState<string | null>(null);
  const [checkingBackend, setCheckingBackend] = useState(false);
  const [emailLoginLoading, setEmailLoginLoading] = useState(false);
  const [cfAuthUrlInput, setCfAuthUrlInput] = useState(() => getCfAuthUrl());
  const [cfAuthMode, setCfAuthMode] = useState<'login' | 'signup'>('login');
  const [cfAuthSettings, setCfAuthSettings] = useState<CfAuthSettings | null>(null);
  const [googleLoginLoading, setGoogleLoginLoading] = useState(false);

  useEffect(() => {
    void fetchCfAuthSettings().then(setCfAuthSettings).catch(() => undefined);
  }, []);

  const handleGoogleSignIn = async () => {
    setGoogleLoginLoading(true);
    setBackendStatusMsg(null);
    try {
      await signInWithCfGoogle();
    } catch (err) {
      setBackendStatusMsg(err instanceof Error ? err.message : '发起 Google 登录失败');
      setGoogleLoginLoading(false);
    }
  };
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateStatusMsg, setUpdateStatusMsg] = useState<string | null>(null);
  const [latestReleaseUrl, setLatestReleaseUrl] = useState<string | null>(null);

  const androidUpdater = (
    typeof window !== 'undefined'
      ? (window as Window & {
          AndroidUpdater?: {
            getAppVersion?: () => string;
            getGithubRepo?: () => string;
            checkForUpdates?: () => void;
            openReleasesPage?: () => void;
          };
        }).AndroidUpdater
      : undefined
  );
  const nativeAppVersion = androidUpdater?.getAppVersion?.() || '';
  const githubRepo = androidUpdater?.getGithubRepo?.() || 'gansxx/refer';
  const releasesPageUrl = `https://github.com/${githubRepo}/releases/latest`;

  const handleCheckForUpdates = async () => {
    setUpdateStatusMsg(null);
    setLatestReleaseUrl(null);
    if (androidUpdater?.checkForUpdates) {
      setUpdateStatusMsg('已发起原生 GitHub Releases 检查更新...');
      androidUpdater.checkForUpdates();
      return;
    }
    setCheckingUpdate(true);
    try {
      const res = await fetch(`https://api.github.com/repos/${githubRepo}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!res.ok) {
        throw new Error(`GitHub Releases API 返回 HTTP ${res.status}`);
      }
      const data = (await res.json()) as { tag_name?: string; html_url?: string };
      setLatestReleaseUrl(data.html_url || releasesPageUrl);
      setUpdateStatusMsg(`当前为 Web 客户端，GitHub 最新版本：${data.tag_name || '未知'}`);
    } catch (err) {
      setUpdateStatusMsg(
        err instanceof Error ? `${err.message}（可点击 Releases 手动查看）` : '检查更新失败',
      );
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleSaveBackendUrl = async () => {
    setCheckingBackend(true);
    setBackendStatusMsg(null);
    try {
      const saved = setApiBaseUrl(serverUrlInput);
      setServerUrlInput(saved);
      const savedAuth = setCfAuthUrl(cfAuthUrlInput);
      setCfAuthUrlInput(savedAuth);
      const health = await checkBackendHealth();
      setBackendStatusMsg(
        health.ok
          ? `已连接：${saved}（鉴权模式：${health.authMode || 'cf-d1-auth-allowlist'}）`
          : '服务返回异常状态',
      );
    } catch (err) {
      setBackendStatusMsg(err instanceof Error ? err.message : '无法连接后端服务');
    } finally {
      setCheckingBackend(false);
    }
  };

  const handleResetBackendUrl = async () => {
    const def = resetApiBaseUrl();
    setServerUrlInput(def);
    const defAuth = resetCfAuthUrl();
    setCfAuthUrlInput(defAuth);
    setBackendStatusMsg(`已恢复默认云端地址：${def}`);
  };

  const handleEmailPasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmailLoginLoading(true);
    setBackendStatusMsg(null);
    try {
      if (cfAuthMode === 'signup') {
        await signUpWithCfAuth(emailInput, passwordInput);
        setBackendStatusMsg('CF Auth 注册并登录成功，正在同步推荐流...');
      } else {
        await signInWithCfPassword(emailInput, passwordInput);
        setBackendStatusMsg('CF Auth 登录成功，正在同步推荐流...');
      }
      setPasswordInput('');
      setShowEmailLogin(false);
    } catch (err) {
      setBackendStatusMsg(err instanceof Error ? err.message : '邮箱登录失败');
    } finally {
      setEmailLoginLoading(false);
    }
  };

  const handleProbe = async () => {
    setProbing(true);
    try {
      const res = await probeLiteRTLMRuntime(config);
      setProbeStatus(res);
    } finally {
      setProbing(false);
    }
  };

  const cardClass = isDark
    ? 'bg-[#141416] border-white/[0.08]'
    : 'bg-white border-slate-200';
  const subCardClass = isDark
    ? 'bg-[#1C1C1E] border-white/[0.08]'
    : 'bg-slate-50 border-slate-200';
  const primaryText = isDark ? 'text-white' : 'text-slate-900';
  const mutedText = isDark ? 'text-[#8E8E93]' : 'text-slate-500';
  const divideClass = isDark ? 'divide-white/[0.06]' : 'divide-slate-100';
  const autoCheckEnabled = config.autoCheckOnLaunch !== false;

  return (
    <div className="max-w-2xl mx-auto px-4 py-5 space-y-6">
      {/* Group 1: Appearance & Reading Automation */}
      <div className="space-y-2">
        <h3 className={`px-1 text-xs font-semibold ${mutedText}`}>阅读与外观</h3>
        <section className={`rounded-2xl border divide-y overflow-hidden ${cardClass} ${divideClass}`}>
          {/* Theme */}
          <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <h4 className={`text-sm font-semibold ${primaryText}`}>外观主题</h4>
              <p className={`text-xs mt-0.5 ${mutedText}`}>
                切换纯黑 OLED 夜间护眼或日间浅色界面
              </p>
            </div>
            <div className={`grid grid-cols-2 sm:inline-flex p-1 rounded-xl border shrink-0 ${subCardClass}`}>
              <button
                type="button"
                onClick={() => onThemeChange('dark')}
                className={`inline-flex items-center justify-center gap-1.5 px-3.5 h-9 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                  isDark ? 'bg-[#FF5C00] text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Moon className="w-3.5 h-3.5 shrink-0" />
                <span>深色 OLED</span>
              </button>
              <button
                type="button"
                onClick={() => onThemeChange('light')}
                className={`inline-flex items-center justify-center gap-1.5 px-3.5 h-9 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                  !isDark ? 'bg-[#FF5C00] text-white' : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                <Sun className="w-3.5 h-3.5 shrink-0" />
                <span>浅色模式</span>
              </button>
            </div>
          </div>

          {/* Launch Auto-Refresh */}
          <div className="p-4 sm:p-5 flex items-center justify-between gap-4">
            <div className="space-y-1">
              <h4 className={`text-sm font-semibold ${primaryText}`}>进入客户端自动检查更新</h4>
              <p className={`text-xs leading-relaxed ${mutedText}`}>
                启动或回到客户端时自动静默检测订阅源新文章，也可在信息流顶部下拉主动刷新。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="进入客户端自动检查更新"
              aria-checked={autoCheckEnabled}
              onClick={() => onChange({ ...config, autoCheckOnLaunch: !autoCheckEnabled })}
              className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
                autoCheckEnabled ? 'bg-[#FF5C00]' : isDark ? 'bg-[#2C2C2E]' : 'bg-slate-300'
              }`}
            >
              <span
                className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                  autoCheckEnabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* Auto Summarize */}
          <div className="p-4 sm:p-5 flex items-center justify-between gap-4">
            <div className="space-y-1">
              <h4 className={`text-sm font-semibold ${primaryText}`}>打开文章自动总结</h4>
              <p className={`text-xs leading-relaxed ${mutedText}`}>
                阅读未总结的文章时自动生成核心摘要与分类标签。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="开关自动总结"
              aria-checked={config.autoSummarize}
              onClick={() => onChange({ ...config, autoSummarize: !config.autoSummarize })}
              className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
                config.autoSummarize ? 'bg-[#FF5C00]' : isDark ? 'bg-[#2C2C2E]' : 'bg-slate-300'
              }`}
            >
              <span
                className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                  config.autoSummarize ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* Auto Fetch Original Full Text */}
          <div className="p-4 sm:p-5 flex items-center justify-between gap-4">
            <div className="space-y-1">
              <h4 className={`text-sm font-semibold ${primaryText}`}>打开文章自动拉取原文</h4>
              <p className={`text-xs leading-relaxed ${mutedText}`}>
                打开仅含 RSS 简短摘要的文章时自动抓取完整原文正文并标记「已抓取原文」；视频订阅仍仅保留元信息以节省存储。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              data-testid="toggle-auto-fetch-fulltext"
              aria-label="打开文章自动拉取原文"
              aria-checked={Boolean(config.autoFetchFullText)}
              onClick={() =>
                onChange({ ...config, autoFetchFullText: !config.autoFetchFullText })
              }
              className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
                config.autoFetchFullText ? 'bg-[#FF5C00]' : isDark ? 'bg-[#2C2C2E]' : 'bg-slate-300'
              }`}
            >
              <span
                className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                  config.autoFetchFullText ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        </section>
      </div>

      {/* Group 2: AI Inference & On-Device LiteRT-LM (Cloud models managed server-side only) */}
      <div className="space-y-2">
        <h3 className={`px-1 text-xs font-semibold ${mutedText}`}>AI 推理与端侧引擎</h3>
        <section className={`rounded-2xl border divide-y overflow-hidden ${cardClass} ${divideClass}`}>
          <div className="p-4 sm:p-5 space-y-3">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#FF5C00]" />
              <h4 className={`text-sm font-semibold ${primaryText}`}>默认摘要与翻译推理方式</h4>
            </div>
            <p className={`text-xs leading-relaxed ${mutedText}`}>
              选择优先在设备端离线运行 LiteRT-LM Gemma，或交由服务端托管的云端智能通道处理（具体云端模型由服务端统一配置）。
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => onChange({ ...config, preferredEngine: 'gemma' })}
                className={`p-3.5 rounded-xl border text-left transition-colors ${
                  config.preferredEngine === 'gemma'
                    ? 'bg-[#FF5C00]/10 border-[#FF5C00]'
                    : `${subCardClass} hover:border-[#FF5C00]/40`
                }`}
              >
                <div className={`flex items-center gap-2 text-xs font-semibold ${primaryText}`}>
                  <Cpu className="w-4 h-4 text-[#FF5C00]" />
                  <span>端侧本地推理（LiteRT-LM）</span>
                </div>
                <p className={`text-[11px] mt-1 leading-relaxed ${mutedText}`}>
                  本地运行 Gemma 量化模型，正文不出设备
                </p>
              </button>

              <button
                type="button"
                onClick={() => onChange({ ...config, preferredEngine: 'gemini' })}
                className={`p-3.5 rounded-xl border text-left transition-colors ${
                  config.preferredEngine === 'gemini'
                    ? 'bg-[#FF5C00]/10 border-[#FF5C00]'
                    : `${subCardClass} hover:border-[#FF5C00]/40`
                }`}
              >
                <div className={`flex items-center gap-2 text-xs font-semibold ${primaryText}`}>
                  <Cloud className="w-4 h-4 text-[#FF5C00]" />
                  <span>服务端云端推理</span>
                </div>
                <p className={`text-[11px] mt-1 leading-relaxed ${mutedText}`}>
                  由服务端统一路由云端模型，无需客户端配置
                </p>
              </button>
            </div>
          </div>

          <div className="p-4 sm:p-5 flex items-center justify-between gap-4">
            <div className="space-y-1">
              <h4 className={`text-sm font-medium ${primaryText}`}>端侧未就绪时自动回退至云端</h4>
              <p className={`text-xs leading-relaxed ${mutedText}`}>
                当本地 LiteRT-LM 运行时不可用时，由服务端云端通道无缝兜底完成摘要与翻译。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="允许云端回退"
              aria-checked={config.allowCloudFallback}
              onClick={() =>
                onChange({ ...config, allowCloudFallback: !config.allowCloudFallback })
              }
              className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
                config.allowCloudFallback ? 'bg-[#FF5C00]' : isDark ? 'bg-[#2C2C2E]' : 'bg-slate-300'
              }`}
            >
              <span
                className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                  config.allowCloudFallback ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* Collapsible On-Device LiteRT-LM Technical Configuration */}
          <div>
            <button
              type="button"
              aria-expanded={showAdvancedLiteRT}
              onClick={() => setShowAdvancedLiteRT((v) => !v)}
              className={`w-full p-4 sm:px-5 flex items-center justify-between gap-3 text-left transition-colors ${
                isDark ? 'hover:bg-white/[0.03]' : 'hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <SlidersHorizontal className="w-4 h-4 text-[#FF5C00] shrink-0" />
                <div className="min-w-0">
                  <div className={`text-sm font-medium ${primaryText}`}>端侧 LiteRT-LM 高级参数</div>
                  <div className={`text-[11px] font-mono truncate ${mutedText}`}>
                    {config.modelBundle} · {config.backend}
                  </div>
                </div>
              </div>
              {showAdvancedLiteRT ? (
                <ChevronUp className={`w-4 h-4 shrink-0 ${mutedText}`} />
              ) : (
                <ChevronDown className={`w-4 h-4 shrink-0 ${mutedText}`} />
              )}
            </button>

            {showAdvancedLiteRT && (
              <div className={`px-4 sm:px-5 pb-5 pt-2 space-y-4 border-t ${isDark ? 'border-white/[0.06]' : 'border-slate-100'}`}>
                <div className="space-y-2">
                  <span className={`text-xs font-medium block ${mutedText}`}>本地 .litertlm 模型权重包</span>
                  <div className="space-y-2">
                    {LITERT_MODEL_BUNDLES.map((bundle) => {
                      const active = config.modelBundle === bundle.id;
                      return (
                        <button
                          key={bundle.id}
                          type="button"
                          onClick={() =>
                            onChange({
                              ...config,
                              modelBundle: bundle.id,
                              backend: bundle.recommendedBackend,
                            })
                          }
                          className={`w-full text-left p-3 rounded-xl border transition-colors ${
                            active ? 'bg-[#FF5C00]/10 border-[#FF5C00]' : subCardClass
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className={`text-xs font-medium ${primaryText}`}>{bundle.label}</span>
                            <span className={`text-[11px] font-mono ${mutedText}`}>{bundle.sizeLabel}</span>
                          </div>
                          <p className={`text-[11px] mt-1 ${mutedText}`}>{bundle.note}</p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-2">
                  <span className={`text-xs font-medium block ${mutedText}`}>硬件加速后端</span>
                  <div className="grid grid-cols-3 gap-2">
                    {(['GPU', 'CPU', 'NPU'] as LiteRTBackend[]).map((backend) => (
                      <button
                        key={backend}
                        type="button"
                        onClick={() => onChange({ ...config, backend })}
                        className={`h-10 rounded-xl text-xs font-semibold transition-colors border ${
                          config.backend === backend
                            ? 'bg-[#FF5C00] text-white border-[#FF5C00]'
                            : `${subCardClass} ${primaryText}`
                        }`}
                      >
                        {backend === 'GPU'
                          ? 'GPU (Vulkan)'
                          : backend === 'CPU'
                            ? 'CPU (XNNPack)'
                            : 'NPU'}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <span className={`text-xs font-medium block ${mutedText}`}>端侧调用模式</span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => onChange({ ...config, runtimeMode: 'android-bridge' })}
                      className={`p-3 rounded-xl text-left border transition-colors ${
                        config.runtimeMode === 'android-bridge'
                          ? 'bg-[#FF5C00]/10 border-[#FF5C00]'
                          : subCardClass
                      }`}
                    >
                      <div className={`text-xs font-semibold ${primaryText}`}>Android WebView Bridge</div>
                      <div className={`text-[11px] mt-0.5 font-mono ${mutedText}`}>window.LiteRTLMBridge</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onChange({ ...config, runtimeMode: 'local-daemon' })}
                      className={`p-3 rounded-xl text-left border transition-colors ${
                        config.runtimeMode === 'local-daemon'
                          ? 'bg-[#FF5C00]/10 border-[#FF5C00]'
                          : subCardClass
                      }`}
                    >
                      <div className={`text-xs font-semibold ${primaryText}`}>本地 HTTP 守护进程</div>
                      <div className={`text-[11px] mt-0.5 font-mono ${mutedText}`}>127.0.0.1 OpenAI 兼容</div>
                    </button>
                  </div>
                </div>

                {config.runtimeMode === 'local-daemon' && (
                  <div className="space-y-1.5">
                    <label htmlFor="litert-daemon-url" className={`text-xs block ${mutedText}`}>
                      本地守护进程地址
                    </label>
                    <input
                      id="litert-daemon-url"
                      type="url"
                      value={config.daemonEndpoint}
                      onChange={(e) => onChange({ ...config, daemonEndpoint: e.target.value })}
                      placeholder="http://127.0.0.1:8088"
                      className={`w-full h-10 px-3 rounded-xl border text-xs font-mono focus:outline-none focus:border-[#FF5C00] ${
                        isDark
                          ? 'bg-[#1C1C1E] border-white/10 text-white'
                          : 'bg-white border-slate-300 text-slate-900'
                      }`}
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={handleProbe}
                    disabled={probing}
                    className={`inline-flex items-center gap-2 px-3.5 h-10 rounded-xl border text-xs font-medium disabled:opacity-50 ${subCardClass} ${primaryText}`}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${probing ? 'animate-spin' : ''}`} />
                    <span>检测端侧运行时</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowKotlinGuide((v) => !v)}
                    className={`inline-flex items-center gap-1 text-xs ${mutedText}`}
                  >
                    <span>Android Kotlin 桥接代码</span>
                    {showKotlinGuide ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>

                {probeStatus && (
                  <div
                    className={`rounded-xl p-3 text-xs leading-relaxed border ${
                      probeStatus.available
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-500'
                        : `${subCardClass} ${mutedText}`
                    }`}
                  >
                    {probeStatus.message}
                  </div>
                )}

                {showKotlinGuide && (
                  <pre className="p-3 rounded-xl bg-black border border-white/10 text-[11px] font-mono text-[#D1D1D6] overflow-x-auto leading-relaxed">
                    {ANDROID_LITERT_KOTLIN_SNIPPET}
                  </pre>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Group 3: Storage & Transparent Cache */}
      <div className="space-y-2">
        <h3 className={`px-1 text-xs font-semibold ${mutedText}`}>存储与缓存</h3>
        <section className={`rounded-2xl border overflow-hidden ${cardClass}`}>
          <OfflineCachePanel
            theme={theme}
            cache={offlineCache}
            onClearAllCache={onClearAllCache}
          />
        </section>
      </div>

      {/* Group 4: Account & Server Admin Console */}
      <div className="space-y-2">
        <h3 className={`px-1 text-xs font-semibold ${mutedText}`}>账号与服务端管理</h3>
        <section className={`rounded-2xl border divide-y overflow-hidden ${cardClass} ${divideClass}`}>
          {/* Account Sync */}
          <div className="p-4 sm:p-5 flex items-center justify-between gap-4">
            <div className="space-y-1 min-w-0">
              <h4 className={`text-sm font-semibold ${primaryText}`}>个人推荐身份</h4>
              {user ? (
                <p className={`text-xs truncate flex items-center gap-1.5 ${mutedText}`}>
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  <span>{(typeof user.user_metadata?.full_name === 'string' && user.user_metadata.full_name) || user.email}（CF Auth 已登录）</span>
                </p>
              ) : (
                <p className={`text-xs ${mutedText}`}>
                  当前画像：<span className="font-mono">{activeUserId}</span> · 登录账号跨设备同步偏好
                </p>
              )}
            </div>

            {user ? (
              <button
                type="button"
                onClick={onSignOut}
                className={`inline-flex items-center gap-1.5 px-3.5 h-10 rounded-xl border text-xs shrink-0 ${subCardClass} ${primaryText}`}
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>退出</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowEmailLogin(true)}
                disabled={authLoading}
                className={`inline-flex items-center gap-1.5 px-4 h-10 rounded-xl text-xs font-semibold shrink-0 disabled:opacity-50 ${
                  isDark
                    ? 'bg-white text-black hover:bg-neutral-200'
                    : 'bg-slate-900 text-white hover:bg-slate-800'
                }`}
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>{authLoading ? '处理中...' : '账号登录'}</span>
              </button>
            )}
          </div>

          {/* Decoupled Backend API Connection & Local Test Key */}
          <div className="p-4 sm:p-5 space-y-3">
            <div className="space-y-1">
              <h4 className={`text-sm font-semibold ${primaryText}`}>后端服务地址（已端云解耦）</h4>
              <p className={`text-xs ${mutedText}`}>
                默认连接 Cloudflare Workers 线上后端，也可切换至本地开发地址进行测试。
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="url"
                value={serverUrlInput}
                onChange={(e) => setServerUrlInput(e.target.value)}
                placeholder="https://foliostream-api.tesssuunmao.workers.dev"
                className={`flex-1 h-9 px-3 rounded-lg border text-xs font-mono ${subCardClass} ${primaryText}`}
              />
              <button
                type="button"
                disabled={checkingBackend}
                onClick={() => void handleSaveBackendUrl()}
                className="px-3.5 h-9 rounded-lg bg-[#FF5C00] hover:bg-[#E05100] text-xs font-semibold text-white whitespace-nowrap disabled:opacity-50"
              >
                {checkingBackend ? '检测中...' : '保存并检测'}
              </button>
              <button
                type="button"
                onClick={() => void handleResetBackendUrl()}
                className={`px-3 h-9 rounded-lg border text-xs whitespace-nowrap ${subCardClass} ${primaryText}`}
              >
                恢复默认
              </button>
            </div>

            {!user && (
              <div className="space-y-2.5 pt-1">
                <button
                  type="button"
                  disabled={googleLoginLoading}
                  onClick={() => void handleGoogleSignIn()}
                  className="w-full h-10 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-900 text-xs font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                    <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z" />
                    <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z" />
                    <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z" />
                    <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z" />
                  </svg>
                  <span>{googleLoginLoading ? '正在跳转 Google...' : '使用 Google 账号直接登录'}</span>
                </button>
                {cfAuthSettings && !cfAuthSettings.googleEnabled && (
                  <p className="text-[11px] text-amber-500">
                    提示：当前 CF Auth 尚未配置 Google OAuth 凭证（回调：{cfAuthSettings.googleRedirectUri}），可先展开下方使用邮箱密码登录。
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => setShowEmailLogin((v) => !v)}
                  className={`text-xs underline underline-offset-2 ${mutedText}`}
                >
                  {showEmailLogin ? '收起 CF Auth 邮箱登录 / 注册' : '或使用 Cloudflare Auth 邮箱登录 / 注册'}
                </button>
                {showEmailLogin && (
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setCfAuthMode('login')} className={`px-3 h-7 rounded-md text-xs border ${cfAuthMode === 'login' ? 'bg-[#FF5C00] border-[#FF5C00] text-white' : subCardClass}`}>登录</button>
                      <button type="button" onClick={() => setCfAuthMode('signup')} className={`px-3 h-7 rounded-md text-xs border ${cfAuthMode === 'signup' ? 'bg-[#FF5C00] border-[#FF5C00] text-white' : subCardClass}`}>首次注册</button>
                    </div>
                    <input
                      type="url"
                      value={cfAuthUrlInput}
                      onChange={(e) => setCfAuthUrlInput(e.target.value)}
                      placeholder="CF Auth 地址：https://cf-d1-auth.tesssuunmao.workers.dev"
                      className={`w-full h-9 px-3 rounded-lg border text-xs font-mono ${subCardClass} ${primaryText}`}
                    />
                    <form onSubmit={handleEmailPasswordLogin} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="email"
                        required
                        value={emailInput}
                        onChange={(e) => setEmailInput(e.target.value)}
                        placeholder="已授权邮箱地址"
                        className={`h-9 px-3 rounded-lg border text-xs ${subCardClass} ${primaryText}`}
                      />
                      <input
                        type="password"
                        required
                        value={passwordInput}
                        onChange={(e) => setPasswordInput(e.target.value)}
                        placeholder="密码"
                        className={`h-9 px-3 rounded-lg border text-xs ${subCardClass} ${primaryText}`}
                      />
                      <button
                        type="submit"
                        disabled={emailLoginLoading}
                        className="h-9 rounded-lg bg-slate-900 text-white text-xs font-medium disabled:opacity-50"
                      >
                        {emailLoginLoading ? '处理中...' : cfAuthMode === 'signup' ? '注册' : '登录'}
                      </button>
                    </form>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={() => setShowLocalKeyInput((v) => !v)}
                className={`text-xs underline underline-offset-2 ${mutedText}`}
              >
                {showLocalKeyInput ? '隐藏本地测试通信密钥' : '本地测试：配置临时通信密钥绕过登录'}
              </button>
              {showLocalKeyInput && (
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={localTestKeyInput}
                    onChange={(e) => setLocalTestKeyInput(e.target.value)}
                    placeholder="仅用于本地测试后端的 LOCAL_DEV_TEST_KEY"
                    className={`flex-1 h-9 px-3 rounded-lg border text-xs font-mono ${subCardClass} ${primaryText}`}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setLocalTestKey(localTestKeyInput);
                      setBackendStatusMsg(
                        localTestKeyInput.trim()
                          ? '已写入当前会话本地测试密钥（刷新页面重新连接生效）。'
                          : '已清空本地测试密钥。',
                      );
                    }}
                    className={`px-3 h-9 rounded-lg border text-xs whitespace-nowrap ${subCardClass} ${primaryText}`}
                  >
                    应用
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      clearLocalTestKey();
                      setLocalTestKeyInput('');
                      setBackendStatusMsg('已清除本地测试密钥。');
                    }}
                    className={`px-3 h-9 rounded-lg border text-xs whitespace-nowrap ${subCardClass} ${primaryText}`}
                  >
                    清除
                  </button>
                </div>
              )}
            </div>

            {backendStatusMsg && (
              <p className={`text-xs rounded-lg px-3 py-2 border ${subCardClass} ${primaryText}`}>
                {backendStatusMsg}
              </p>
            )}
          </div>

          {/* Decoupled Server Console */}
          <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2">
                <Server className="w-4 h-4 text-[#FF5C00] shrink-0" />
                <h4 className={`text-sm font-semibold ${primaryText}`}>服务端 Web 管理面板</h4>
              </div>
              <p className={`text-xs leading-relaxed flex items-center gap-1.5 ${mutedText}`}>
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                <span>
                  云端模型路由、文章生命周期压缩与流量监控均由服务端统一托管
                  {cloudApiConfigured ? '（通道已就绪）' : '（待配置密钥）'}
                </span>
              </p>
            </div>

            <button
              type="button"
              onClick={onOpenAdminConsole}
              className="inline-flex items-center justify-center gap-1.5 px-4 h-10 rounded-xl bg-[#FF5C00] hover:bg-[#E05100] text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors"
            >
              <span>打开管理面板</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* PostHog Survey Feedback & Feature Demand Entry */}
          {onOpenSurvey && (
            <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2">
                  <MessageSquarePlus className="w-4 h-4 text-[#FF5C00] shrink-0" />
                  <h4 className={`text-sm font-semibold ${primaryText}`}>需求建议与反馈（PostHog Survey）</h4>
                </div>
                <p className={`text-xs leading-relaxed ${mutedText}`}>
                  使用过程中随时提交新功能需求或问题反馈，自动入库关联至 <span className="font-mono">{githubRepo}</span>。
                </p>
              </div>
              <button
                type="button"
                data-testid="settings-open-survey-btn"
                onClick={onOpenSurvey}
                className="inline-flex items-center justify-center gap-1.5 px-4 h-10 rounded-xl bg-[#FF5C00] hover:bg-[#E05100] text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors"
              >
                <MessageSquarePlus className="w-3.5 h-3.5" />
                <span>提出新需求</span>
              </button>
            </div>
          )}

          {/* App Version & GitHub Releases In-App Self-Updater */}
          <div className="p-4 sm:p-5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2">
                  <Download className="w-4 h-4 text-[#FF5C00] shrink-0" />
                  <h4 className={`text-sm font-semibold ${primaryText}`}>应用版本与内部更新</h4>
                </div>
                <p className={`text-xs ${mutedText}`}>
                  当前版本：
                  <span className={`font-mono ml-1 ${primaryText}`}>
                    {nativeAppVersion ? `v${nativeAppVersion}` : 'Web 客户端'}
                  </span>
                  <span className="mx-1.5">·</span>
                  <span>更新源：{githubRepo}</span>
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={checkingUpdate}
                  onClick={() => void handleCheckForUpdates()}
                  className="inline-flex items-center gap-1.5 px-3.5 h-9 rounded-lg bg-[#FF5C00] hover:bg-[#E05100] text-xs font-semibold text-white whitespace-nowrap disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
                  <span>{checkingUpdate ? '检查中...' : '检查更新'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (androidUpdater?.openReleasesPage) {
                      androidUpdater.openReleasesPage();
                    } else {
                      window.open(latestReleaseUrl || releasesPageUrl, '_blank', 'noopener,noreferrer');
                    }
                  }}
                  className={`inline-flex items-center gap-1 px-3 h-9 rounded-lg border text-xs whitespace-nowrap ${subCardClass} ${primaryText}`}
                >
                  <span>Releases</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              </div>
            </div>
            {updateStatusMsg && (
              <p className={`text-xs rounded-lg px-3 py-2 border ${subCardClass} ${primaryText}`}>
                {updateStatusMsg}
              </p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
