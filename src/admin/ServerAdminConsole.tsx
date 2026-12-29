import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Archive,
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Clock,
  Cloud,
  Code2,
  Download,
  FileText,
  KeyRound,
  Lock,
  LogOut,
  Menu,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Rss,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  UserCheck,
  Users,
  Video,
  X,
} from 'lucide-react';
import type {
  Article,
  ArticleLifecycleConfig,
  CloudAIConfig,
  FetchMode,
  FetchRunLog,
  GeminiChatModel,
  GeminiSummaryModel,
  ManagedUser,
  RankedArticle,
  ReadingEvent,
  RecommendedSource,
  RecommenderParams,
  SchedulerConfig,
  StorageCompressionStats,
  SubscriptionSource,
  TrafficCategory,
  TrafficLogItem,
  TrafficOverview,
} from '../types';
import {
  addFeedSubscriptionOnServer,
  adminCreateUser,
  adminDeleteArticle,
  adminDeleteSubscription,
  adminDeleteUser,
  adminFetchTraffic,
  adminPatchArticle,
  adminPatchSubscription,
  adminPatchUser,
  adminRefreshSubscription,
  adminResetTraffic,
  adminRunLifecycleNow,
  adminRunSchedulerNow,
  adminUpdateCloudConfig,
  adminUpdateLifecycleConfig,
  adminUpdateSchedulerConfig,
  clearServerReadingEvents,
  fetchAdminArticlesPage,
  fetchAdminAuthStatus,
  fetchAdminOverview,
  fetchAdminRankedPage,
  fetchAdminSchedulerLogsPage,
  fetchAdminSubscriptionsPage,
  fetchAdminTrafficLogsPage,
  fetchAdminUsersPage,
  fetchArticleFullText,
  logoutAdminSession,
  verifyAdminAuth,
  summarizeViaCloudGemini,
  updateServerRecommenderConfig,
  type AdminAuthStatus,
} from '../lib/serverApi';
import { formatBytes } from '../client/offlineCacheStore';
import {
  clearLocalTestKey,
  getApiBaseUrl,
  getLocalTestKey,
  isLocalBackendUrl,
  resetApiBaseUrl,
  setApiBaseUrl,
  setLocalTestKey,
} from '../lib/apiConfig';
import {
  fetchCfAuthSettings,
  getCfAuthUrl,
  handleCfOAuthCallback,
  onCfAuthStateChange,
  resetCfAuthUrl,
  setCfAuthUrl,
  signInWithCfGoogle,
  signInWithCfPassword,
  signOutFromCfAuth,
  signUpWithCfAuth,
  type CfAuthSettings,
} from '../lib/cfAuthClient';
import {
  identifyUser,
  initAnalytics,
  resetAnalyticsIdentity,
  trackEvent,
} from '../lib/analytics';
import { RecommendationLab } from '../components/RecommendationLab';
import { PaginationBar } from '../components/PaginationBar';

type AdminTab =
  | 'recommender'
  | 'content'
  | 'scheduler'
  | 'storage'
  | 'traffic'
  | 'cloud'
  | 'users';

type ArticleListFilter = 'all' | 'fulltext' | 'excerpt' | 'video' | 'social';

const ADMIN_TAB_TITLES: Record<AdminTab, { title: string; subtitle: string }> = {
  recommender: { title: '按用户推荐引擎', subtitle: '时效加权 · 个性化画像 · 排序归因' },
  content: { title: '内容与订阅管理', subtitle: '原文状态标记 · 社交/视频订阅 · 分页检索' },
  scheduler: { title: '定时拉取与 AI 抓取', subtitle: '增量巡检 · AI 动态规则 · 执行日志' },
  storage: { title: '生命周期与压缩存储', subtitle: 'Gzip 无损正文压缩 · TTL 自动治理' },
  traffic: { title: '流量管理面板', subtitle: '出入站流量 · 按用户出站归因' },
  cloud: { title: '云端模型与 API Key', subtitle: '服务端统一模型路由与安全隔离' },
  users: { title: '用户权限管理', subtitle: '真实账户 · 角色控制 · 独立画像' },
};

const FETCH_MODE_LABELS: Record<FetchMode, string> = {
  rss: '标准 RSS / Atom',
  'html-auto': '智能自动发现（RSS / AI 回退）',
  'ai-dynamic': 'AI 动态生成增量抓取脚本',
};

const TRAFFIC_CATEGORY_LABELS: Record<TrafficCategory, string> = {
  'feed-crawl': '上游信源抓取',
  'fulltext-crawl': '上游正文补抓',
  'client-upload': '客户端上报',
  'feed-sync': '信息流下发',
  'fulltext-delivery': '全文分发',
  'ai-cloud': '云端 AI 响应',
  'admin-api': '管理台接口',
  other: '其他接口',
};

interface Props {
  adminToken?: string | null;
  onAdminTokenChange?: (token: string | null) => void;
  onReturnToClient?: () => void;
}

export const ServerAdminConsole: React.FC<Props> = ({
  onAdminTokenChange,
  onReturnToClient,
}) => {
  const [serverUrlInput, setServerUrlInput] = useState<string>(() => getApiBaseUrl());
  const [cfAuthUrlInput, setCfAuthUrlInput] = useState<string>(() => getCfAuthUrl());
  const [authFormMode, setAuthFormMode] = useState<'login' | 'signup'>('login');
  const [displayNameInput, setDisplayNameInput] = useState('');
  const [localKeyInput, setLocalKeyInput] = useState<string>(() => getLocalTestKey());
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
    const [showLocalKeyPanel, setShowLocalKeyPanel] = useState(() => Boolean(getLocalTestKey()) || isLocalBackendUrl());
  const [sessionActive, setSessionActive] = useState(false);
  const adminToken = sessionActive ? 'cf-auth-session' : null;
  const [authStatus, setAuthStatus] = useState<AdminAuthStatus | null>(null);
  const [cfAuthSettings, setCfAuthSettings] = useState<CfAuthSettings | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [submittingAuth, setSubmittingAuth] = useState(false);

  const [activeTab, setActiveTab] = useState<AdminTab>('recommender');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [loadingData, setLoadingData] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Per-user recommendation target
  const [targetUserId, setTargetUserId] = useState<string>('usr-admin-1');

  // Overview lightweight metadata state
  const [recommenderParams, setRecommenderParams] = useState<RecommenderParams | null>(null);
  const [rankedArticles, setRankedArticles] = useState<RankedArticle[]>([]);
  const [articles, setArticles] = useState<Article[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionSource[]>([]);
  const [recommendedSources, setRecommendedSources] = useState<RecommendedSource[]>([]);
  const [readingEvents, setReadingEvents] = useState<ReadingEvent[]>([]);
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [cloudConfig, setCloudConfig] = useState<CloudAIConfig | null>(null);
  const [schedulerConfig, setSchedulerConfig] = useState<SchedulerConfig | null>(null);
  const [lifecycleConfig, setLifecycleConfig] = useState<ArticleLifecycleConfig | null>(null);
  const [storageStats, setStorageStats] = useState<StorageCompressionStats | null>(null);
  const [trafficOverview, setTrafficOverview] = useState<TrafficOverview | null>(null);
  const [articleCounts, setArticleCounts] = useState({
    total: 0,
    published: 0,
    fullTextFetched: 0,
    videoMetadataOnly: 0,
    protectedCount: 0,
  });

  // Server-side lazy pagination states for ALL 6 long lists
  const [rankedPage, setRankedPage] = useState(1);
  const [rankedPageSize, setRankedPageSize] = useState(6);
  const [rankedTotal, setRankedTotal] = useState(0);
  const [rankedTotalPages, setRankedTotalPages] = useState(1);
  const [rankedLoading, setRankedLoading] = useState(false);

  const [articlesPage, setArticlesPage] = useState(1);
  const [articlesPageSize, setArticlesPageSize] = useState(8);
  const [articlesTotal, setArticlesTotal] = useState(0);
  const [articlesTotalPages, setArticlesTotalPages] = useState(1);
  const [articlesLoading, setArticlesLoading] = useState(false);
  const [articleFilter, setArticleFilter] = useState<ArticleListFilter>('all');

  const [subsPage, setSubsPage] = useState(1);
  const [subsPageSize, setSubsPageSize] = useState(8);
  const [subsTotal, setSubsTotal] = useState(0);
  const [subsTotalPages, setSubsTotalPages] = useState(1);
  const [subsLoading, setSubsLoading] = useState(false);

  const [usersPage, setUsersPage] = useState(1);
  const [usersPageSize, setUsersPageSize] = useState(8);
  const [usersTotal, setUsersTotal] = useState(0);
  const [usersTotalPages, setUsersTotalPages] = useState(1);
  const [usersLoading, setUsersLoading] = useState(false);
  const [paginatedUsers, setPaginatedUsers] = useState<ManagedUser[]>([]);

  const [schedulerLogs, setSchedulerLogs] = useState<FetchRunLog[]>([]);
  const [schedulerLogsPage, setSchedulerLogsPage] = useState(1);
  const [schedulerLogsPageSize, setSchedulerLogsPageSize] = useState(6);
  const [schedulerLogsTotal, setSchedulerLogsTotal] = useState(0);
  const [schedulerLogsTotalPages, setSchedulerLogsTotalPages] = useState(1);
  const [schedulerLogsLoading, setSchedulerLogsLoading] = useState(false);

  const [trafficLogs, setTrafficLogs] = useState<TrafficLogItem[]>([]);
  const [trafficLogsPage, setTrafficLogsPage] = useState(1);
  const [trafficLogsPageSize, setTrafficLogsPageSize] = useState(8);
  const [trafficLogsTotal, setTrafficLogsTotal] = useState(0);
  const [trafficLogsTotalPages, setTrafficLogsTotalPages] = useState(1);
  const [trafficLogsLoading, setTrafficLogsLoading] = useState(false);

  // Scheduler, Storage & Traffic action states
  const [savingScheduler, setSavingScheduler] = useState(false);
  const [runningScheduler, setRunningScheduler] = useState(false);
  const [savingLifecycle, setSavingLifecycle] = useState(false);
  const [runningLifecycle, setRunningLifecycle] = useState(false);
  const [refreshingTraffic, setRefreshingTraffic] = useState(false);

  // Content Management state
  const [contentSubTab, setContentSubTab] = useState<'articles' | 'subscriptions'>('articles');
  const [articleSearch, setArticleSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [summarizingId, setSummarizingId] = useState<string | null>(null);
  const [fetchingFullTextId, setFetchingFullTextId] = useState<string | null>(null);
  const [refreshingSubId, setRefreshingSubId] = useState<string | null>(null);
  const [expandedRecipeSubId, setExpandedRecipeSubId] = useState<string | null>(null);
  const [subscribingRecId, setSubscribingRecId] = useState<string | null>(null);

  const [newSubUrl, setNewSubUrl] = useState('');
  const [newSubName, setNewSubName] = useState('');
  const [newSubFetchMode, setNewSubFetchMode] = useState<FetchMode>('html-auto');
  const [newSubFetchFull, setNewSubFetchFull] = useState(true);
  const [addingSub, setAddingSub] = useState(false);

  // User Management state
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserRole, setNewUserRole] = useState<'admin' | 'editor' | 'reader'>('reader');
  const [creatingUser, setCreatingUser] = useState(false);

  // Cloud Config form state
  const [savingCloud, setSavingCloud] = useState(false);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg((curr) => (curr === msg ? null : curr)), 4000);
  };

  // Debounce article search before querying server-side paginated endpoint
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(articleSearch.trim());
      setArticlesPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [articleSearch]);

  const loadRankedPage = useCallback(
    async (token: string, uid: string, page: number, pageSize: number) => {
      setRankedLoading(true);
      try {
        const res = await fetchAdminRankedPage({ userId: uid, page, pageSize });
        setRankedArticles(res.items);
        setRankedPage(res.page);
        setRankedTotal(res.total);
        setRankedTotalPages(res.totalPages);
      } catch {
        // Handled softly
      } finally {
        setRankedLoading(false);
      }
    },
    [],
  );

  const loadArticlesPage = useCallback(
    async (
      token: string,
      page: number,
      pageSize: number,
      search: string,
      filter: ArticleListFilter,
    ) => {
      setArticlesLoading(true);
      try {
        const res = await fetchAdminArticlesPage({
          page,
          pageSize,
          search: search || undefined,
          filter: filter !== 'all' ? filter : undefined,
        });
        setArticles(res.items);
        setArticlesPage(res.page);
        setArticlesTotal(res.total);
        setArticlesTotalPages(res.totalPages);
      } catch {
        // Keep current page intact on transient failure
      } finally {
        setArticlesLoading(false);
      }
    },
    [],
  );

  const loadSubsPage = useCallback(async (token: string, page: number, pageSize: number) => {
    setSubsLoading(true);
    try {
      const res = await fetchAdminSubscriptionsPage({ page, pageSize });
      setSubscriptions(res.items);
      setSubsPage(res.page);
      setSubsTotal(res.total);
      setSubsTotalPages(res.totalPages);
    } catch {
      // Ignore transient
    } finally {
      setSubsLoading(false);
    }
  }, []);

  const loadUsersPage = useCallback(async (token: string, page: number, pageSize: number) => {
    setUsersLoading(true);
    try {
      const res = await fetchAdminUsersPage({ page, pageSize });
      setPaginatedUsers(res.items);
      setUsersPage(res.page);
      setUsersTotal(res.total);
      setUsersTotalPages(res.totalPages);
    } catch {
      // Ignore transient
    } finally {
      setUsersLoading(false);
    }
  }, []);

  const loadSchedulerLogsPage = useCallback(
    async (token: string, page: number, pageSize: number) => {
      setSchedulerLogsLoading(true);
      try {
        const res = await fetchAdminSchedulerLogsPage({ page, pageSize });
        setSchedulerLogs(res.items);
        setSchedulerLogsPage(res.page);
        setSchedulerLogsTotal(res.total);
        setSchedulerLogsTotalPages(res.totalPages);
      } catch {
        // Ignore transient
      } finally {
        setSchedulerLogsLoading(false);
      }
    },
    [],
  );

  const loadTrafficLogsPage = useCallback(
    async (token: string, page: number, pageSize: number) => {
      setTrafficLogsLoading(true);
      try {
        const res = await fetchAdminTrafficLogsPage({ page, pageSize });
        setTrafficLogs(res.items);
        setTrafficLogsPage(res.page);
        setTrafficLogsTotal(res.total);
        setTrafficLogsTotalPages(res.totalPages);
      } catch {
        // Ignore transient
      } finally {
        setTrafficLogsLoading(false);
      }
    },
    [],
  );

  const loadOverview = useCallback(
    async (token: string, userIdOverride?: string) => {
      setLoadingData(true);
      try {
        const uid = userIdOverride ?? targetUserId;
        const data = await fetchAdminOverview(uid);
        setTargetUserId(data.targetUserId);
        setRecommenderParams(data.recommenderParams);
        setRankedArticles(data.rankedArticles);
        setRankedTotal(data.rankedTotal ?? data.rankedArticles.length);
        setRankedTotalPages(Math.max(1, Math.ceil((data.rankedTotal ?? data.rankedArticles.length) / rankedPageSize)));
        setArticles(data.articles);
        setArticlesTotal(data.articleCounts?.total ?? data.articles.length);
        setArticlesTotalPages(
          Math.max(1, Math.ceil((data.articleCounts?.total ?? data.articles.length) / articlesPageSize)),
        );
        if (data.articleCounts) {
          setArticleCounts({
            total: data.articleCounts.total,
            published: data.articleCounts.published,
            fullTextFetched: data.articleCounts.fullTextCount,
            videoMetadataOnly: data.articleCounts.videoCount,
            protectedCount: data.articleCounts.protectedCount,
          });
        }
        setSubscriptions(data.subscriptions);
        setSubsTotal(data.subscriptionsTotal ?? data.subscriptions.length);
        setSubsTotalPages(
          Math.max(1, Math.ceil((data.subscriptionsTotal ?? data.subscriptions.length) / subsPageSize)),
        );
        setRecommendedSources(data.recommendedSources ?? []);
        setReadingEvents(data.readingEvents);
        setUsers(data.users);
        setPaginatedUsers(data.users.slice(0, usersPageSize));
        setUsersTotal(data.usersTotal ?? data.users.length);
        setUsersTotalPages(Math.max(1, Math.ceil((data.usersTotal ?? data.users.length) / usersPageSize)));
        setCloudConfig(data.cloudConfig);
        setSchedulerConfig(data.schedulerConfig);
        setSchedulerLogs(data.schedulerConfig.logs.slice(0, schedulerLogsPageSize));
        setSchedulerLogsTotal(data.schedulerConfig.logs.length);
        setSchedulerLogsTotalPages(
          Math.max(1, Math.ceil(data.schedulerConfig.logs.length / schedulerLogsPageSize)),
        );
        setLifecycleConfig(data.lifecycleConfig);
        setStorageStats(data.storageStats);
        setTrafficOverview(data.trafficOverview);
        setTrafficLogs(data.trafficOverview.recentLogs.slice(0, trafficLogsPageSize));
        setTrafficLogsTotal(data.trafficOverview.recentLogs.length);
        setTrafficLogsTotalPages(
          Math.max(1, Math.ceil(data.trafficOverview.recentLogs.length / trafficLogsPageSize)),
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : '加载管理台失败';
        if (msg.includes('未登录') || msg.includes('过期')) {
          setSessionActive(false); onAdminTokenChange?.(null);
        }
        setAuthError(msg);
      } finally {
        setLoadingData(false);
      }
    },
    [
      onAdminTokenChange,
      targetUserId,
      rankedPageSize,
      articlesPageSize,
      subsPageSize,
      usersPageSize,
      schedulerLogsPageSize,
      trafficLogsPageSize,
    ],
  );

  // Lazy-load paginated slices only when the corresponding tab/sub-tab is active
  useEffect(() => {
    if (!adminToken || !authStatus?.authenticated) return;
    if (activeTab === 'recommender') {
      void loadRankedPage(adminToken, targetUserId, rankedPage, rankedPageSize);
    }
  }, [
    adminToken,
    authStatus?.authenticated,
    activeTab,
    targetUserId,
    rankedPage,
    rankedPageSize,
    loadRankedPage,
  ]);

  useEffect(() => {
    if (!adminToken || !authStatus?.authenticated) return;
    if (activeTab === 'content' && contentSubTab === 'articles') {
      void loadArticlesPage(
        adminToken,
        articlesPage,
        articlesPageSize,
        debouncedSearch,
        articleFilter,
      );
    }
  }, [
    adminToken,
    authStatus?.authenticated,
    activeTab,
    contentSubTab,
    articlesPage,
    articlesPageSize,
    debouncedSearch,
    articleFilter,
    loadArticlesPage,
  ]);

  useEffect(() => {
    if (!adminToken || !authStatus?.authenticated) return;
    if (activeTab === 'content' && contentSubTab === 'subscriptions') {
      void loadSubsPage(adminToken, subsPage, subsPageSize);
    }
  }, [adminToken, authStatus?.authenticated, activeTab, contentSubTab, subsPage, subsPageSize, loadSubsPage]);

  useEffect(() => {
    if (!adminToken || !authStatus?.authenticated) return;
    if (activeTab === 'users') {
      void loadUsersPage(adminToken, usersPage, usersPageSize);
    }
  }, [adminToken, authStatus?.authenticated, activeTab, usersPage, usersPageSize, loadUsersPage]);

  useEffect(() => {
    if (!adminToken || !authStatus?.authenticated) return;
    if (activeTab === 'scheduler') {
      void loadSchedulerLogsPage(adminToken, schedulerLogsPage, schedulerLogsPageSize);
    }
  }, [
    adminToken,
    authStatus?.authenticated,
    activeTab,
    schedulerLogsPage,
    schedulerLogsPageSize,
    loadSchedulerLogsPage,
  ]);

  useEffect(() => {
    if (!adminToken || !authStatus?.authenticated) return;
    if (activeTab === 'traffic') {
      void loadTrafficLogsPage(adminToken, trafficLogsPage, trafficLogsPageSize);
    }
  }, [
    adminToken,
    authStatus?.authenticated,
    activeTab,
    trafficLogsPage,
    trafficLogsPageSize,
    loadTrafficLogsPage,
  ]);

  const refreshAuthAndOverview = useCallback(async () => {
    setCheckingAuth(true);
    setAuthError(null);
    try {
      const status = await fetchAdminAuthStatus();
      setAuthStatus(status);
      if (status.localTestKeyEnabled) {
        setShowLocalKeyPanel(true);
      }
      if (status.authenticated) {
        setSessionActive(true);
        onAdminTokenChange?.('cf-auth-session');
        await loadOverview('cf-auth-session');
      } else {
        setSessionActive(false);
        onAdminTokenChange?.(null);
      }
    } catch (err) {
      setSessionActive(false);
      onAdminTokenChange?.(null);
      setAuthError(
        err instanceof Error
          ? `无法连接后端服务（${getApiBaseUrl()}）：${err.message}`
          : `无法连接后端服务（${getApiBaseUrl()}）`,
      );
    } finally {
      setCheckingAuth(false);
    }
  }, [loadOverview, onAdminTokenChange]);

  useEffect(() => {
    initAnalytics('admin-panel');
    void fetchCfAuthSettings().then(setCfAuthSettings).catch(() => undefined);

    let active = true;
    const init = async () => {
      const cb = await handleCfOAuthCallback();
      if (!active) return;
      if (cb.handled) {
        if (cb.error) {
          setAuthError(cb.error);
          setCheckingAuth(false);
          return;
        }
        if (cb.session?.access_token) {
          try {
            const verified = await verifyAdminAuth({ accessToken: cb.session.access_token });
            identifyUser(verified.user.email, { role: verified.user.role, auth_method: 'cf-auth-google' });
            trackEvent('admin_login_succeeded', { auth_method: 'cf-auth-google' });
            setAuthStatus((prev) => ({
              ...(prev ?? { configured: true, needsSetup: false, source: 'cf-d1-auth' }),
              authenticated: true,
              user: verified.user,
            }));
            setSessionActive(true);
            onAdminTokenChange?.('cf-auth-session');
            await loadOverview('cf-auth-session', targetUserId);
            setCheckingAuth(false);
            return;
          } catch (err) {
            setAuthError(err instanceof Error ? err.message : 'Google 账号管理权限验证失败。');
            setCheckingAuth(false);
            return;
          }
        }
      }
      await refreshAuthAndOverview();
    };

    void init();

    const unsub = onCfAuthStateChange((cfUser) => {
      if (cfUser?.email) {
        identifyUser(cfUser.email, { role: 'admin_candidate', surface: 'admin-panel' });
      }
      void refreshAuthAndOverview();
    });
    return () => {
      active = false;
      unsub();
    };
  }, [loadOverview, onAdminTokenChange, refreshAuthAndOverview, targetUserId]);

  const handleGoogleLogin = async () => {
    setAuthError(null);
    setSubmittingAuth(true);
    try {
      await signInWithCfGoogle();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : '发起 Google 登录失败。');
      setSubmittingAuth(false);
    }
  };

  const handleSaveServerUrl = async () => {
    setAuthError(null);
    try {
      const next = setApiBaseUrl(serverUrlInput);
      setServerUrlInput(next);
      const nextAuth = setCfAuthUrl(cfAuthUrlInput);
      setCfAuthUrlInput(nextAuth);
      setShowLocalKeyPanel(Boolean(getLocalTestKey()) || isLocalBackendUrl(next));
      await refreshAuthAndOverview();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : '服务地址格式无效。');
    }
  };

  const handleResetServerUrl = async () => {
    const next = resetApiBaseUrl();
    setServerUrlInput(next);
    const nextAuth = resetCfAuthUrl();
    setCfAuthUrlInput(nextAuth);
    setShowLocalKeyPanel(Boolean(getLocalTestKey()) || isLocalBackendUrl(next));
    await refreshAuthAndOverview();
  };

  const handleCfAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setSubmittingAuth(true);
    try {
      let accessToken = '';
      if (authFormMode === 'signup') {
        const res = await signUpWithCfAuth(emailInput, passwordInput, displayNameInput || undefined);
        if (!res.session?.access_token) {
          setAuthError('注册成功，请查收确认邮件后再登录。');
          return;
        }
        accessToken = res.session.access_token;
      } else {
        const session = await signInWithCfPassword(emailInput, passwordInput);
        accessToken = session.access_token;
      }
      const verified = await verifyAdminAuth({ accessToken });
      clearLocalTestKey();
      setLocalKeyInput('');
      setPasswordInput('');
      identifyUser(verified.user.email, { role: verified.user.role, auth_method: 'cf-auth' });
      trackEvent('admin_login_succeeded', { auth_method: 'cf-auth', mode: authFormMode });
      setAuthStatus((prev) => ({
        ...(prev ?? { configured: true, needsSetup: false, source: 'cf-d1-auth' }),
        authenticated: true,
        user: verified.user,
      }));
      setSessionActive(true);
      onAdminTokenChange?.('cf-auth-session');
      await loadOverview('cf-auth-session', targetUserId);
    } catch (err) {
      trackEvent('admin_login_failed', { mode: authFormMode });
      setAuthError(err instanceof Error ? err.message : 'Cloudflare Auth 登录验证失败。');
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleLocalKeySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setSubmittingAuth(true);
    try {
      const key = localKeyInput.trim();
      const res = await verifyAdminAuth({ localTestKey: key });
      setLocalTestKey(key);
      identifyUser(res.user.email, { role: res.user.role, auth_method: 'local-test-key' });
      trackEvent('admin_login_succeeded', { auth_method: 'local-test-key' });
      setAuthStatus((prev) => ({
        ...(prev ?? { configured: true, needsSetup: false, source: 'cf-d1-auth' }),
        authenticated: true,
        user: res.user,
      }));
      setSessionActive(true);
      onAdminTokenChange?.('cf-auth-session');
      await loadOverview('cf-auth-session', targetUserId);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : '本地测试通信密钥验证失败。');
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleLogout = async () => {
    trackEvent('admin_logout');
    await logoutAdminSession().catch(() => undefined);
    clearLocalTestKey();
    setLocalKeyInput('');
    await signOutFromCfAuth().catch(() => undefined);
    resetAnalyticsIdentity();
    setSessionActive(false);
    onAdminTokenChange?.(null);
    setAuthStatus((prev) => (prev ? { ...prev, authenticated: false, user: undefined } : prev));
  };

  const handleSwitchTargetUser = async (nextUserId: string) => {
    setTargetUserId(nextUserId);
    setRankedPage(1);
    if (adminToken) {
      await loadOverview(adminToken, nextUserId);
      const u = users.find((x) => x.id === nextUserId);
      showToast(`已切换至「${u?.displayName ?? nextUserId}」的独立推荐画像`);
    }
  };

  const handleUpdateRecommender = async (next: RecommenderParams) => {
    if (!adminToken) return;
    setRecommenderParams(next);
    try {
      const res = await updateServerRecommenderConfig(next, targetUserId);
      setRecommenderParams(res.recommenderParams);
      setRankedPage(1);
      await loadRankedPage(adminToken, targetUserId, 1, rankedPageSize);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新推荐参数失败');
    }
  };

  const handleClearEvents = async () => {
    if (!adminToken) return;
    try {
      const res = await clearServerReadingEvents(targetUserId);
      setReadingEvents(res.readingEvents);
      setRankedPage(1);
      await loadRankedPage(adminToken, targetUserId, 1, rankedPageSize);
      showToast('已清空该用户的独立阅读行为轨迹并重算排序');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '清空历史失败');
    }
  };

  const handleSaveSchedulerConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken || !schedulerConfig) return;
    setSavingScheduler(true);
    try {
      const res = await adminUpdateSchedulerConfig({
        enabled: schedulerConfig.enabled,
        intervalMinutes: schedulerConfig.intervalMinutes,
        fetchFullContent: schedulerConfig.fetchFullContent,
        autoSummarizeNew: schedulerConfig.autoSummarizeNew,
      });
      setSchedulerConfig(res.schedulerConfig);
      showToast(
        res.schedulerConfig.enabled
          ? `定时增量拉取已开启（每 ${res.schedulerConfig.intervalMinutes} 分钟）`
          : '定时拉取已暂停',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存定时拉取配置失败');
    } finally {
      setSavingScheduler(false);
    }
  };

  const handleRunSchedulerNow = async () => {
    if (!adminToken) return;
    setRunningScheduler(true);
    try {
      const res = await adminRunSchedulerNow();
      setSchedulerConfig(res.schedulerConfig);
      setSchedulerLogsPage(1);
      await loadSchedulerLogsPage(adminToken, 1, schedulerLogsPageSize);
      await loadOverview(adminToken, targetUserId);
      showToast(res.schedulerConfig.lastRunSummary || '已完成一次全源增量拉取');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '执行增量拉取失败');
    } finally {
      setRunningScheduler(false);
    }
  };

  const handleToggleArticleFlag = async (
    article: Article,
    field: 'published' | 'featured',
  ) => {
    if (!adminToken) return;
    const nextVal = field === 'published' ? article.published === false : !article.featured;
    try {
      const res = await adminPatchArticle(article.id, { [field]: nextVal });
      setArticles((prev) =>
        prev.map((a) =>
          a.id === article.id
            ? { ...res.article, contentLength: res.article.content.length, content: '' }
            : a,
        ),
      );
      showToast(
        field === 'published'
          ? nextVal
            ? '文章已上架至客户端信息流'
            : '文章已下架隐藏'
          : nextVal
            ? '已设为精选文章'
            : '已取消精选',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新文章失败');
    }
  };

  const handleFetchArticleFullText = async (article: Article) => {
    setFetchingFullTextId(article.id);
    try {
      const res = await fetchArticleFullText(article.id, targetUserId);
      setArticles((prev) =>
        prev.map((a) =>
          a.id === article.id
            ? { ...res.article, contentLength: res.article.content.length, content: '' }
            : a,
        ),
      );
      showToast(`已补抓正文（提取 ${res.paragraphsCount} 段内容），已标记「已抓取原文」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '补抓原文正文失败');
    } finally {
      setFetchingFullTextId(null);
    }
  };

  const handleAdminCloudSummarize = async (article: Article) => {
    setSummarizingId(article.id);
    try {
      const summary = await summarizeViaCloudGemini(article, {
        deepMode: false,
        model: cloudConfig?.defaultSummaryModel,
        userId: targetUserId,
      });
      setArticles((prev) =>
        prev.map((a) =>
          a.id === article.id
            ? { ...a, aiSummary: summary, category: summary.category, tags: summary.tags }
            : a,
        ),
      );
      showToast(`已通过云端 ${summary.modelName} 生成摘要`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '云端总结失败');
    } finally {
      setSummarizingId(null);
    }
  };

  const handleDeleteArticle = async (articleId: string) => {
    if (!adminToken) return;
    try {
      await adminDeleteArticle(articleId);
      await loadArticlesPage(
        adminToken,
        articlesPage,
        articlesPageSize,
        debouncedSearch,
        articleFilter,
      );
      setArticleCounts((prev) => ({ ...prev, total: Math.max(0, prev.total - 1) }));
      showToast('文章已删除');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除失败');
    }
  };

  const handleAddSubscription = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSubUrl.trim()) return;
    setAddingSub(true);
    try {
      const res = await addFeedSubscriptionOnServer({
        url: newSubUrl.trim(),
        name: newSubName.trim() || undefined,
        fetchMode: newSubFetchMode,
        fetchFullContent: newSubFetchFull,
        userId: targetUserId,
      });
      setSubscriptions(res.subscriptions);
      setRankedArticles(res.rankedArticles);
      if (adminToken) {
        await loadOverview(adminToken, targetUserId);
      }
      setNewSubUrl('');
      setNewSubName('');
      showToast(
        res.statusMessage ||
          `已抓取并添加信源「${res.subscription.name}」（新增 ${res.addedArticlesCount} 篇）`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : '抓取订阅源失败');
    } finally {
      setAddingSub(false);
    }
  };

  const handleSubscribeRecommended = async (rec: RecommendedSource) => {
    setSubscribingRecId(rec.id);
    try {
      const res = await addFeedSubscriptionOnServer({
        url: rec.url,
        name: rec.name,
        sourceType: rec.sourceType,
        category: rec.category,
        fetchMode: rec.fetchMode,
        fetchFullContent: true,
        userId: targetUserId,
      });
      setSubscriptions(res.subscriptions);
      if (adminToken) {
        await loadOverview(adminToken, targetUserId);
      }
      showToast(res.statusMessage || `已订阅「${rec.name}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : `订阅「${rec.name}」失败`);
    } finally {
      setSubscribingRecId(null);
    }
  };

  const handleRefreshSub = async (sub: SubscriptionSource, regenerateRecipe = false) => {
    if (!adminToken) return;
    setRefreshingSubId(sub.id);
    try {
      const res = await adminRefreshSubscription(sub.id, regenerateRecipe);
      setSubscriptions((prev) => prev.map((s) => (s.id === sub.id ? res.subscription : s)));
      setArticles(res.articles);
      showToast(res.statusMessage);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '增量刷新失败');
    } finally {
      setRefreshingSubId(null);
    }
  };

  const handleToggleSubEnabled = async (sub: SubscriptionSource) => {
    if (!adminToken) return;
    try {
      const res = await adminPatchSubscription(sub.id, { enabled: !sub.enabled });
      setSubscriptions((prev) => prev.map((s) => (s.id === sub.id ? res.subscription : s)));
      showToast(res.subscription.enabled ? '已恢复该订阅源' : '已暂停该订阅源');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新订阅源失败');
    }
  };

  const handleDeleteSub = async (subId: string) => {
    if (!adminToken) return;
    try {
      await adminDeleteSubscription(subId);
      await loadSubsPage(adminToken, subsPage, subsPageSize);
      showToast('已删除订阅源');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除订阅源失败');
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setCreatingUser(true);
    try {
      const res = await adminCreateUser({
        displayName: newUserName.trim(),
        email: newUserEmail.trim(),
        role: newUserRole,
      });
      setUsers(res.users);
      await loadUsersPage(adminToken, 1, usersPageSize);
      setNewUserName('');
      setNewUserEmail('');
      setNewUserRole('reader');
      showToast(`已新增用户 ${res.user.displayName}（已分配独立推荐画像）`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '创建用户失败');
    } finally {
      setCreatingUser(false);
    }
  };

  const handleUpdateUser = async (
    userId: string,
    patch: Partial<Pick<ManagedUser, 'role' | 'status'>>,
  ) => {
    if (!adminToken) return;
    try {
      const res = await adminPatchUser(userId, patch);
      setUsers(res.users);
      await loadUsersPage(adminToken, usersPage, usersPageSize);
      showToast('用户权限/状态已更新');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新用户失败');
    }
  };

  const handleDeleteUser = async (userId: string) => {
    if (!adminToken) return;
    try {
      const res = await adminDeleteUser(userId);
      setUsers(res.users);
      await loadUsersPage(adminToken, 1, usersPageSize);
      if (targetUserId === userId) {
        setTargetUserId('usr-admin-1');
      }
      showToast('用户已移除');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除用户失败');
    }
  };

  const handleSaveCloudConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken || !cloudConfig) return;
    setSavingCloud(true);
    try {
      const res = await adminUpdateCloudConfig({
        defaultSummaryModel: cloudConfig.defaultSummaryModel,
        defaultChatModel: cloudConfig.defaultChatModel,
        dailyCloudQuotaPerUser: cloudConfig.dailyCloudQuotaPerUser,
        enableCloudFallback: cloudConfig.enableCloudFallback,
      });
      setCloudConfig(res.cloudConfig);
      showToast('云端模型路由与配额策略已保存');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存云端配置失败');
    } finally {
      setSavingCloud(false);
    }
  };

  const handleSaveLifecycleConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken || !lifecycleConfig) return;
    setSavingLifecycle(true);
    try {
      const res = await adminUpdateLifecycleConfig({
        retentionDays: lifecycleConfig.retentionDays,
        compressAfterDays: lifecycleConfig.compressAfterDays,
        maxArticles: lifecycleConfig.maxArticles,
        compressionEnabled: lifecycleConfig.compressionEnabled,
        protectBookmarkedAndFeatured: lifecycleConfig.protectBookmarkedAndFeatured,
        autoCleanupEnabled: lifecycleConfig.autoCleanupEnabled,
      });
      setLifecycleConfig(res.lifecycleConfig);
      setStorageStats(res.storageStats);
      showToast('文章生命周期与压缩存储策略已保存');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存生命周期策略失败');
    } finally {
      setSavingLifecycle(false);
    }
  };

  const handleRunLifecycleNow = async () => {
    if (!adminToken) return;
    setRunningLifecycle(true);
    try {
      const res = await adminRunLifecycleNow();
      setLifecycleConfig(res.config);
      setStorageStats(res.stats);
      setArticles(res.articles);
      showToast(
        `已完成压缩与生命周期治理：压缩 ${res.compressedCount} 篇、清理 ${res.purgedCount} 篇，累计节省 ${formatBytes(res.stats.savedBytes)}`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : '执行存储治理失败');
    } finally {
      setRunningLifecycle(false);
    }
  };

  const handleRefreshTraffic = async () => {
    if (!adminToken) return;
    setRefreshingTraffic(true);
    try {
      const res = await adminFetchTraffic();
      setTrafficOverview(res.trafficOverview);
      await loadTrafficLogsPage(adminToken, 1, trafficLogsPageSize);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '刷新流量数据失败');
    } finally {
      setRefreshingTraffic(false);
    }
  };

  const handleResetTraffic = async () => {
    if (!adminToken) return;
    setRefreshingTraffic(true);
    try {
      const res = await adminResetTraffic();
      setTrafficOverview(res.trafficOverview);
      await loadTrafficLogsPage(adminToken, 1, trafficLogsPageSize);
      showToast('出入站流量计数器已重置');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '重置流量计数失败');
    } finally {
      setRefreshingTraffic(false);
    }
  };

  const activeTargetUser = useMemo(
    () => users.find((u) => u.id === targetUserId) ?? users[0],
    [users, targetUserId],
  );

  // =========================================================================
  // Auth Gate View
  // =========================================================================
  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] text-slate-900 flex items-center justify-center p-6">
        <div className="text-sm text-slate-500 flex items-center gap-2">
          <RefreshCw className="w-4 h-4 animate-spin text-[#1D4ED8]" />
          <span>正在连接服务端管理面板...</span>
        </div>
      </div>
    );
  }

  if (!adminToken || !authStatus?.authenticated) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] text-slate-900 flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-7 space-y-5 shadow-sm">
          <div className="space-y-2">
            {onReturnToClient && (
              <button
                type="button"
                onClick={onReturnToClient}
                className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-900"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>返回阅读客户端</span>
              </button>
            )}
            <div className="flex items-center gap-2.5 pt-1">
              <div className="w-9 h-9 rounded-xl bg-[#1D4ED8] text-white flex items-center justify-center">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div>
                <h1 className="text-lg font-semibold text-slate-900">
                  墨流服务端 Web 管理面板
                </h1>
                <p className="text-xs text-slate-500">
                  Cloudflare D1 Auth 鉴权 · PostHog 数据收集
                </p>
              </div>
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-2 text-xs">
            <label htmlFor="admin-server-url" className="font-medium text-slate-700 block">
              后端 API 地址
            </label>
            <input
              id="admin-server-url"
              type="url"
              value={serverUrlInput}
              onChange={(e) => setServerUrlInput(e.target.value)}
              placeholder="https://foliostream-api.tesssuunmao.workers.dev"
              className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-[11px] focus:outline-none focus:border-[#1D4ED8]"
            />
            <label htmlFor="admin-auth-url" className="font-medium text-slate-700 block pt-1">
              CF Auth 服务地址
            </label>
            <div className="flex gap-2">
              <input
                id="admin-auth-url"
                type="url"
                value={cfAuthUrlInput}
                onChange={(e) => setCfAuthUrlInput(e.target.value)}
                placeholder="https://cf-d1-auth.tesssuunmao.workers.dev"
                className="flex-1 h-9 px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-[11px] focus:outline-none focus:border-[#1D4ED8]"
              />
              <button
                type="button"
                onClick={() => void handleSaveServerUrl()}
                className="px-3 h-9 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-medium whitespace-nowrap"
              >
                连接
              </button>
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <button
                type="button"
                onClick={() => {
                  setServerUrlInput('http://127.0.0.1:3000');
                  setApiBaseUrl('http://127.0.0.1:3000');
                  setShowLocalKeyPanel(true);
                  void refreshAuthAndOverview();
                }}
                className="hover:text-[#1D4ED8]"
              >
                切换本地测试 (127.0.0.1:3000)
              </button>
              <button
                type="button"
                onClick={() => void handleResetServerUrl()}
                className="hover:text-[#1D4ED8]"
              >
                恢复云端默认
              </button>
            </div>
          </div>

          <div className="space-y-3">
            <button
              type="button"
              disabled={submittingAuth}
              onClick={() => void handleGoogleLogin()}
              className="w-full h-11 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-sm font-semibold text-slate-900 transition-colors disabled:opacity-50 flex items-center justify-center gap-2.5 shadow-xs"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z" />
                <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z" />
                <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z" />
                <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z" />
              </svg>
              <span>使用 Google 账号直接登录</span>
            </button>
            {cfAuthSettings && !cfAuthSettings.googleEnabled && (
              <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 leading-relaxed">
                当前 CF Auth 实例尚未配置 Google OAuth 凭证（回调 URI：<span className="font-mono break-all">{cfAuthSettings.googleRedirectUri}</span>），请先在下方使用邮箱密码登录。
              </p>
            )}

            <div className="flex items-center gap-2 text-[11px] text-slate-400">
              <div className="flex-1 h-px bg-slate-200" />
              <span>或使用邮箱密码登录</span>
              <div className="flex-1 h-px bg-slate-200" />
            </div>

            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100">
              <button
                type="button"
                onClick={() => setAuthFormMode('login')}
                className={`h-8 rounded-lg text-xs font-medium transition-colors ${authFormMode === 'login' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
              >
                CF Auth 登录
              </button>
              <button
                type="button"
                onClick={() => setAuthFormMode('signup')}
                className={`h-8 rounded-lg text-xs font-medium transition-colors ${authFormMode === 'signup' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
              >
                首次注册
              </button>
            </div>

            <div className="text-[11px] text-slate-600 leading-relaxed">
              仅已在服务端白名单授权的邮箱可访问管理面板（默认管理员：<span className="font-mono text-slate-900">gansxxzhgo@gmail.com</span>）。
            </div>

            <form onSubmit={handleCfAuthSubmit} className="space-y-2.5">
              {authFormMode === 'signup' && (
                <input
                  type="text"
                  value={displayNameInput}
                  onChange={(e) => setDisplayNameInput(e.target.value)}
                  placeholder="显示昵称（可选）"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs focus:outline-none focus:border-[#1D4ED8]"
                />
              )}
              <input
                type="email"
                required
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder="已授权的邮箱地址"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs focus:outline-none focus:border-[#1D4ED8]"
              />
              <input
                type="password"
                required
                minLength={authFormMode === 'signup' ? 8 : 1}
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                placeholder={authFormMode === 'signup' ? '密码（至少 8 位，含大小写与数字/符号）' : '密码'}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs focus:outline-none focus:border-[#1D4ED8]"
              />
              <button
                type="submit"
                disabled={submittingAuth}
                className="w-full h-11 rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-sm font-medium text-white transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
              >
                <Lock className="w-4 h-4" />
                <span>
                  {submittingAuth
                    ? '正在验证...'
                    : authFormMode === 'signup'
                      ? '注册并验证管理权限'
                      : '登录并进入管理台'}
                </span>
              </button>
            </form>

            <div className="pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowLocalKeyPanel((v) => !v)}
                className="text-[11px] text-slate-500 hover:text-slate-800 flex items-center gap-1"
              >
                <KeyRound className="w-3 h-3" />
                <span>
                  {showLocalKeyPanel ? '隐藏本地测试通信密钥登录' : '本地开发测试：使用临时通信密钥绕过登录'}
                </span>
              </button>
              {showLocalKeyPanel && (
                <form onSubmit={handleLocalKeySubmit} className="mt-2.5 space-y-2">
                  <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                    仅在本地后端开启 ALLOW_LOCAL_TEST_KEY=true 时可用；生产环境已强制禁用。
                  </p>
                  <div className="flex gap-2">
                    <input
                      type="password"
                      value={localKeyInput}
                      onChange={(e) => setLocalKeyInput(e.target.value)}
                      placeholder="粘贴 .env 中的 LOCAL_DEV_TEST_KEY"
                      className="flex-1 h-9 px-3 rounded-lg border border-slate-300 font-mono text-[11px] focus:outline-none focus:border-[#1D4ED8]"
                    />
                    <button
                      type="submit"
                      disabled={submittingAuth || !localKeyInput.trim()}
                      className="px-3 h-9 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      密钥验证
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>

          {authError && (
            <p role="alert" className="text-xs text-[#B91C1C] bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5 leading-relaxed">
              {authError}
            </p>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // Authenticated Server Web Admin Console (Mature SaaS Left-Sidebar Shell)
  // =========================================================================
  const navSections: Array<{
    group: string;
    items: Array<{
      id: AdminTab;
      label: string;
      icon: React.FC<{ className?: string }>;
      badge?: number;
    }>;
  }> = [
    {
      group: '内容与分发',
      items: [
        { id: 'recommender', label: '按用户推荐引擎', icon: SlidersHorizontal },
        {
          id: 'content',
          label: '内容与订阅管理',
          icon: FileText,
          badge: articleCounts.total || articlesTotal,
        },
      ],
    },
    {
      group: '系统设置与资源',
      items: [
        { id: 'scheduler', label: '定时拉取与 AI 抓取', icon: Clock },
        { id: 'storage', label: '生命周期与压缩存储', icon: Archive },
        { id: 'traffic', label: '流量管理面板', icon: Activity },
        { id: 'cloud', label: '云端模型与 API Key', icon: Cloud },
      ],
    },
    {
      group: '权限管理',
      items: [
        {
          id: 'users',
          label: '用户权限管理',
          icon: Users,
          badge: usersTotal || users.length,
        },
      ],
    },
  ];

  const renderSidebarBody = (onSelectClose?: () => void) => (
    <>
      <div className="h-14 px-4 border-b border-slate-200 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[#1D4ED8] text-white flex items-center justify-center text-xs font-bold shrink-0">
            墨
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900 truncate">墨流服务端控制台</div>
            <div className="text-[10px] font-mono text-slate-400 truncate">FolioStream Admin</div>
          </div>
        </div>
        {onSelectClose && (
          <button
            type="button"
            onClick={onSelectClose}
            aria-label="关闭侧边导航"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <nav className="p-3 flex-1 overflow-y-auto space-y-5" aria-label="服务端管理模块">
        {navSections.map((section) => (
          <div key={section.group} className="space-y-1">
            <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              {section.group}
            </div>
            {section.items.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`admin-tab-${item.id}`}
                  onClick={() => {
                    setActiveTab(item.id);
                    trackEvent('admin_tab_changed', { tab: item.id });
                    onSelectClose?.();
                    if (item.id === 'traffic') {
                      void handleRefreshTraffic();
                    }
                  }}
                  className={`relative w-full flex items-center justify-between gap-2 px-3 h-9 rounded-lg text-xs font-medium transition-colors ${
                    active
                      ? 'bg-[#1D4ED8]/[0.08] text-[#1D4ED8] font-semibold'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80'
                  }`}
                >
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r bg-[#1D4ED8]"
                    />
                  )}
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {typeof item.badge === 'number' && item.badge > 0 && (
                    <span
                      className={`text-[11px] font-mono tabular-nums shrink-0 ${
                        active ? 'text-[#1D4ED8]' : 'text-slate-400'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="p-3 border-t border-slate-200 space-y-2 shrink-0 bg-slate-50/50">
        <div className="px-2 py-1.5 rounded-lg bg-white border border-slate-200 text-[11px] space-y-0.5">
          <div className="font-medium text-slate-800 truncate">{authStatus?.user?.email || 'gansxxzhgo@gmail.com'}</div>
          <div className="text-[10px] font-mono text-slate-500 truncate">
            {authStatus?.user?.role || 'admin'} · {authStatus?.user?.authMethod === 'local-test-key' ? '本地密钥' : 'CF Auth'}
          </div>
        </div>
        {onReturnToClient && (
          <button
            type="button"
            onClick={onReturnToClient}
            className="w-full inline-flex items-center justify-center gap-2 h-9 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-xs font-medium text-white transition-colors whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回阅读客户端</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => void handleLogout()}
          className="w-full inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg border border-slate-200 bg-white text-xs text-slate-600 hover:text-[#B91C1C] hover:bg-red-50 transition-colors whitespace-nowrap"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>锁定会话</span>
        </button>
      </div>
    </>
  );

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-slate-900 flex">
      {/* Persistent Mature SaaS Left Sidebar (Desktop lg+) */}
      <aside
        data-testid="admin-left-sidebar"
        className="hidden lg:flex lg:w-64 shrink-0 bg-white border-r border-slate-200 flex-col h-screen sticky top-0"
      >
        {renderSidebarBody()}
      </aside>

      {/* Mobile / Tablet Slide-Over Left Sidebar Drawer (< lg) */}
      {mobileNavOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 w-64 max-w-[82vw] bg-white border-r border-slate-200 flex flex-col h-full shadow-2xl">
            {renderSidebarBody(() => setMobileNavOpen(false))}
          </aside>
        </div>
      )}

      {/* Right Workspace Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Sticky Top Workspace Header Bar */}
        <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 bg-white/95 backdrop-blur-md border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="打开左侧管理菜单"
              className="lg:hidden w-9 h-9 rounded-lg border border-slate-200 flex items-center justify-center text-slate-700 hover:bg-slate-50 shrink-0"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-900 truncate">
                {ADMIN_TAB_TITLES[activeTab].title}
              </div>
              <div className="text-[11px] text-slate-500 truncate hidden sm:block">
                {ADMIN_TAB_TITLES[activeTab].subtitle}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="hidden md:inline-flex items-center gap-1.5 text-xs text-slate-600 px-2.5 py-1 rounded-md bg-slate-100">
              <UserCheck className="w-3.5 h-3.5 text-[#1D4ED8]" />
              <span className="truncate max-w-[140px]">
                {activeTargetUser?.displayName ?? targetUserId}
              </span>
            </span>
            <button
              type="button"
              onClick={() => adminToken && void loadOverview(adminToken, targetUserId)}
              disabled={loadingData}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin text-[#1D4ED8]' : ''}`} />
              <span className="hidden sm:inline">同步状态</span>
            </button>
          </div>
        </header>

        {/* Main Content Workspace */}
        <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8 max-w-6xl w-full mx-auto space-y-6">
          {/* KPI Overview Strip */}
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">在线内容池 / 已抓取原文</div>
              <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
                {articleCounts.published || articlesTotal}
                <span className="text-xs font-normal text-emerald-700 ml-1.5">
                  已抓 {articleCounts.fullTextFetched} 篇
                </span>
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">定时增量拉取</div>
              <div className="text-sm font-semibold text-slate-900 mt-2 flex items-center gap-1.5">
                <Clock
                  className={`w-4 h-4 ${
                    schedulerConfig?.enabled ? 'text-emerald-600' : 'text-slate-400'
                  }`}
                />
                <span>
                  {schedulerConfig?.enabled
                    ? `运行中 · 每 ${schedulerConfig.intervalMinutes} 分钟`
                    : '未开启（可手动触发）'}
                </span>
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">出入站累计流量</div>
              <div className="text-sm font-semibold font-mono tabular-nums text-slate-900 mt-2 flex items-center gap-2">
                <span className="text-emerald-700">
                  ↓ {formatBytes(trafficOverview?.totalInboundBytes ?? 0)}
                </span>
                <span className="text-slate-300">/</span>
                <span className="text-[#1D4ED8]">
                  ↑ {formatBytes(trafficOverview?.totalOutboundBytes ?? 0)}
                </span>
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">云端统一调度模型</div>
              <div className="text-sm font-semibold text-slate-900 mt-2 flex items-center gap-1.5">
                <CheckCircle2
                  className={`w-4 h-4 ${
                    cloudConfig?.apiKeyConfigured ? 'text-emerald-600' : 'text-amber-500'
                  }`}
                />
                <span className="truncate font-mono">
                  {cloudConfig?.apiKeyConfigured ? cloudConfig.defaultSummaryModel : '未绑定 Key'}
                </span>
              </div>
            </div>
          </section>

          {toastMsg && (
            <div
              role="status"
              className="bg-slate-900 text-white text-xs px-4 py-2.5 rounded-lg flex items-center justify-between"
            >
              <span>{toastMsg}</span>
            </div>
          )}

          {loadingData && !recommenderParams ? (
            <div className="py-16 text-center text-sm text-slate-500">正在同步服务端状态...</div>
          ) : (
            <>
              {/* Tab 1: Per-User Server Recommendation Engine */}
              {activeTab === 'recommender' && recommenderParams && (
                <div className="space-y-5">
                  <section className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <div className="w-9 h-9 rounded-lg bg-[#1D4ED8]/10 text-[#1D4ED8] flex items-center justify-center shrink-0">
                        <UserCheck className="w-4 h-4" />
                      </div>
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900">
                          按用户隔离的独立推荐画像（非全局共用）
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5">
                          每位用户的阅读行为、主题加权、时效权重、MMR 多样性参数与已读状态均独立存储计算，互不干扰。
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <label htmlFor="target-user-select" className="text-xs text-slate-600 whitespace-nowrap">
                        当前调优用户：
                      </label>
                      <select
                        id="target-user-select"
                        value={targetUserId}
                        onChange={(e) => void handleSwitchTargetUser(e.target.value)}
                        className="h-9 px-3 text-xs font-medium border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#1D4ED8]"
                      >
                        {users.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.displayName} ({u.email})
                          </option>
                        ))}
                      </select>
                    </div>
                  </section>

                  <div className="text-[11px] text-slate-500 flex items-center justify-between px-1">
                    <span>
                      正在查看 <strong className="text-slate-800">{activeTargetUser?.displayName ?? targetUserId}</strong>{' '}
                      的推荐排位（累计 {readingEvents.length} 条专属阅读行为）
                    </span>
                    <span className="font-mono">Profile ID: {targetUserId}</span>
                  </div>

                  <RecommendationLab
                    params={recommenderParams}
                    onParamsChange={(next) => void handleUpdateRecommender(next)}
                    rankedArticles={rankedArticles}
                    rankedPage={rankedPage}
                    rankedPageSize={rankedPageSize}
                    rankedTotal={rankedTotal}
                    rankedTotalPages={rankedTotalPages}
                    rankedLoading={rankedLoading}
                    onRankedPageChange={(p) => setRankedPage(p)}
                    onRankedPageSizeChange={(sz) => {
                      setRankedPageSize(sz);
                      setRankedPage(1);
                    }}
                    events={readingEvents}
                    onOpenArticle={() => setActiveTab('content')}
                    onClearHistory={() => void handleClearEvents()}
                  />
                </div>
              )}

            {/* Tab 2: Scheduled Fetch & AI Dynamic Incremental Scraper */}
            {activeTab === 'scheduler' && schedulerConfig && (
              <div className="space-y-6">
                <header className="pb-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="text-xl font-semibold text-slate-900">
                      定时拉取调度与 AI 动态增量抓取
                    </h2>
                    <p className="text-xs text-slate-500 mt-1">
                      支持标准 RSS、智能自动发现与无 RSS 网页的 AI 动态抓取方案：每次拉取先比对已知链接，仅对新发现的内容抓取原文正文。
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={runningScheduler}
                    onClick={() => void handleRunSchedulerNow()}
                    className="inline-flex items-center gap-2 px-4 h-10 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-xs font-medium text-white transition-colors disabled:opacity-50"
                  >
                    {runningScheduler ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    <span>{runningScheduler ? '正在全源增量拉取...' : '立即执行全源增量拉取'}</span>
                  </button>
                </header>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  <form
                    onSubmit={handleSaveSchedulerConfig}
                    className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5"
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900">定时拉取开关</h3>
                        <p className="text-xs text-slate-500 mt-0.5">
                          开启后服务端将按固定周期自动检查所有启用中的订阅源
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={schedulerConfig.enabled}
                        onClick={() =>
                          setSchedulerConfig({
                            ...schedulerConfig,
                            enabled: !schedulerConfig.enabled,
                          })
                        }
                        className={`w-12 h-6 rounded-full transition-colors p-0.5 ${
                          schedulerConfig.enabled ? 'bg-[#1D4ED8]' : 'bg-slate-300'
                        }`}
                      >
                        <span
                          className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                            schedulerConfig.enabled ? 'translate-x-6' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="space-y-1.5">
                      <label htmlFor="scheduler-interval" className="text-xs font-medium text-slate-700 block">
                        拉取周期
                      </label>
                      <select
                        id="scheduler-interval"
                        value={schedulerConfig.intervalMinutes}
                        onChange={(e) =>
                          setSchedulerConfig({
                            ...schedulerConfig,
                            intervalMinutes: Number(e.target.value),
                          })
                        }
                        className="w-full h-10 px-3 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#1D4ED8]"
                      >
                        <option value={15}>每 15 分钟（高频热点）</option>
                        <option value={30}>每 30 分钟</option>
                        <option value={60}>每 60 分钟（推荐）</option>
                        <option value={180}>每 3 小时</option>
                        <option value={360}>每 6 小时（深度长文）</option>
                      </select>
                    </div>

                    <div className="space-y-2.5">
                      <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200/80 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={schedulerConfig.fetchFullContent}
                          onChange={(e) =>
                            setSchedulerConfig({
                              ...schedulerConfig,
                              fetchFullContent: e.target.checked,
                            })
                          }
                          className="mt-0.5 accent-[#1D4ED8]"
                        />
                        <span className="text-xs text-slate-700 leading-relaxed">
                          <strong className="text-slate-900 block">短摘要自动补抓原文正文</strong>
                          当 RSS 仅提供简短摘要（&lt;600 字）时，自动访问文章原链提取完整正文段落与封面图。
                        </span>
                      </label>

                      <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200/80 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={schedulerConfig.autoSummarizeNew}
                          onChange={(e) =>
                            setSchedulerConfig({
                              ...schedulerConfig,
                              autoSummarizeNew: e.target.checked,
                            })
                          }
                          className="mt-0.5 accent-[#1D4ED8]"
                        />
                        <span className="text-xs text-slate-700 leading-relaxed">
                          <strong className="text-slate-900 block">新文章自动触发云端 Gemini 摘要</strong>
                          每轮仅对新发现的文章生成摘要与分类标签（最多 3 篇/轮以节省配额）。
                        </span>
                      </label>
                    </div>

                    <div className="rounded-xl bg-blue-50/70 border border-blue-200/70 p-3.5 text-[11px] text-slate-700 space-y-1 leading-relaxed">
                      <div className="font-semibold text-[#1D4ED8] flex items-center gap-1.5">
                        <Bot className="w-3.5 h-3.5" />
                        <span>持久化定时调度机制（Cloudflare Cron + D1 / 本地磁盘）</span>
                      </div>
                      <p>
                        云端由 Cloudflare Cron Trigger（<code className="font-mono">*/15 * * * *</code>）驱动并配合 D1 分布式租约锁防重入；本地服务持久化调度状态与抓取游标，重启后自动补跑逾期任务。
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pt-1">
                      <div className="space-y-0.5">
                        <div>
                          上次执行：
                          {schedulerConfig.lastRunAt
                            ? new Date(schedulerConfig.lastRunAt).toLocaleString('zh-CN')
                            : '尚未运行'}
                        </div>
                        <div>
                          下次计划执行：
                          {schedulerConfig.enabled
                            ? schedulerConfig.nextRunAt
                              ? new Date(schedulerConfig.nextRunAt).toLocaleString('zh-CN')
                              : '等待调度周期'
                            : '已暂停'}
                        </div>
                      </div>
                      <button
                        type="submit"
                        disabled={savingScheduler}
                        className="px-4 h-9 rounded-lg bg-slate-900 hover:bg-slate-800 text-xs font-medium text-white disabled:opacity-50"
                      >
                        {savingScheduler ? '保存中...' : '保存调度配置'}
                      </button>
                    </div>
                  </form>

                  {/* Paginated Run Logs */}
                  <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
                    <div className="p-4 border-b border-slate-200 flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-slate-900">
                        增量拉取执行记录（分页懒加载）
                      </h3>
                      <span className="text-xs font-mono text-slate-500">
                        共 {schedulerLogsTotal} 次
                      </span>
                    </div>
                    {schedulerLogs.length === 0 ? (
                      <div className="p-10 text-center text-xs text-slate-500 flex-1">
                        暂无定时拉取记录。你可以点击右上角「立即执行全源增量拉取」测试增量更新与正文补抓。
                      </div>
                    ) : (
                      <div className="overflow-x-auto flex-1">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                              <th className="py-2.5 px-4">时间 / 触发方式</th>
                              <th className="py-2.5 px-4">检查源</th>
                              <th className="py-2.5 px-4">新增 / 跳过</th>
                              <th className="py-2.5 px-4">正文补抓</th>
                              <th className="py-2.5 px-4">摘要说明</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {schedulerLogs.map((log) => (
                              <tr key={log.id} className="hover:bg-slate-50/70">
                                <td className="py-2.5 px-4 whitespace-nowrap">
                                  <div className="font-mono text-[11px] text-slate-800">
                                    {new Date(log.timestamp).toLocaleTimeString('zh-CN')}
                                  </div>
                                  <div className="text-[10px] text-slate-400">
                                    {log.trigger === 'scheduled' ? '定时调度' : '手动触发'}
                                  </div>
                                </td>
                                <td className="py-2.5 px-4 font-mono tabular-nums text-slate-700">
                                  {log.sourcesChecked}
                                </td>
                                <td className="py-2.5 px-4 font-mono tabular-nums">
                                  <span className="text-emerald-700 font-medium">+{log.newArticlesAdded}</span>
                                  <span className="text-slate-400"> / {log.skippedDuplicates} 重复</span>
                                </td>
                                <td className="py-2.5 px-4 font-mono tabular-nums text-slate-700">
                                  {log.fullTextFetched} 篇
                                </td>
                                <td className="py-2.5 px-4 text-slate-600 max-w-xs truncate">
                                  {log.errors.length > 0
                                    ? `异常：${log.errors[0]}`
                                    : `检查 ${log.sourcesChecked} 源，新增 ${log.newArticlesAdded} 篇，跳过 ${log.skippedDuplicates} 篇`}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    <PaginationBar
                      testId="scheduler-logs-pagination"
                      page={schedulerLogsPage}
                      pageSize={schedulerLogsPageSize}
                      total={schedulerLogsTotal}
                      totalPages={schedulerLogsTotalPages}
                      loading={schedulerLogsLoading}
                      onPageChange={(p) => setSchedulerLogsPage(p)}
                      onPageSizeChange={(sz) => {
                        setSchedulerLogsPageSize(sz);
                        setSchedulerLogsPage(1);
                      }}
                      pageSizeOptions={[6, 10, 20]}
                    />
                  </section>
                </div>
              </div>
            )}

            {/* Tab 3: Content & Subscription Management */}
            {activeTab === 'content' && (
              <div className="space-y-6">
                <header className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
                  <div>
                    <h2 className="text-xl font-semibold text-slate-900">内容与订阅源管理</h2>
                    <p className="text-xs text-slate-500 mt-1">
                      管理文章上下架、按需补抓原文正文、多模式信源接入（RSS / 智能发现 / AI 动态抓取）与推荐订阅源
                    </p>
                  </div>
                  <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
                    <button
                      type="button"
                      onClick={() => setContentSubTab('articles')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                        contentSubTab === 'articles'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      文章库 ({articleCounts.total || articlesTotal})
                    </button>
                    <button
                      type="button"
                      onClick={() => setContentSubTab('subscriptions')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                        contentSubTab === 'subscriptions'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      订阅源 ({subsTotal || subscriptions.length})
                    </button>
                  </div>
                </header>

                {contentSubTab === 'articles' ? (
                  <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                    <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                      <input
                        type="search"
                        value={articleSearch}
                        onChange={(e) => setArticleSearch(e.target.value)}
                        placeholder="按标题、来源或分类服务端分页检索..."
                        className="w-full sm:max-w-xs h-9 px-3 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                      />

                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            { id: 'all' as const, label: '全部' },
                            { id: 'fulltext' as const, label: '已抓取原文' },
                            { id: 'excerpt' as const, label: '仅摘要段' },
                            { id: 'video' as const, label: '视频元信息' },
                            { id: 'social' as const, label: '社交动态' },
                          ]
                        ).map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => {
                              setArticleFilter(f.id);
                              setArticlesPage(1);
                            }}
                            className={`h-8 px-2.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                              articleFilter === f.id
                                ? 'bg-[#1D4ED8] text-white border-[#1D4ED8]'
                                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            {f.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                            <th className="py-3 px-4">文章标题与来源</th>
                            <th className="py-3 px-4 whitespace-nowrap">正文状态</th>
                            <th className="py-3 px-4 whitespace-nowrap">摘要状态</th>
                            <th className="py-3 px-4 whitespace-nowrap">发布状态</th>
                            <th className="py-3 px-4 text-right whitespace-nowrap">管理操作</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {articles.length === 0 ? (
                            <tr>
                              <td colSpan={5} className="py-10 text-center text-slate-500">
                                {articlesLoading ? '正在分页加载文章元数据...' : '当前筛选条件下暂无文章。'}
                              </td>
                            </tr>
                          ) : (
                            articles.map((art) => {
                              const isPub = art.published !== false;
                              const isVideo =
                                art.sourceType === 'video' || Boolean(art.videoMeta?.metadataOnly);
                              const charCount = art.contentLength ?? art.content.length;
                              const hasFull = !isVideo && Boolean(art.fullTextFetched);
                              return (
                                <tr key={art.id} className="hover:bg-slate-50/70">
                                  <td className="py-3 px-4 max-w-md">
                                    <div className="font-medium text-slate-900 line-clamp-1">
                                      {art.title}
                                    </div>
                                    <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
                                      {art.sourceName} · {art.category} ·{' '}
                                      {isVideo ? '仅元信息' : `${charCount} 字`}
                                    </div>
                                  </td>
                                  <td className="py-3 px-4 whitespace-nowrap">
                                    {isVideo ? (
                                      <span className="inline-flex items-center gap-1 text-indigo-700 font-medium">
                                        <Video className="w-3.5 h-3.5" />
                                        <span>视频元信息</span>
                                      </span>
                                    ) : hasFull ? (
                                      <span
                                        data-testid={`admin-fulltext-status-${art.id}`}
                                        className="inline-flex items-center gap-1 text-emerald-700 font-medium"
                                      >
                                        <CheckCircle2 className="w-3.5 h-3.5" />
                                        <span>已抓取原文</span>
                                      </span>
                                    ) : (
                                      <span className="text-amber-600 font-medium">仅摘要段</span>
                                    )}
                                  </td>
                                  <td className="py-3 px-4 whitespace-nowrap font-mono text-[11px] text-slate-500">
                                    {art.aiSummary
                                      ? art.aiSummary.runtimeLabel || art.aiSummary.engineUsed
                                      : '待总结'}
                                  </td>
                                  <td className="py-3 px-4 whitespace-nowrap">
                                    <span
                                      className={
                                        isPub
                                          ? 'text-emerald-700 font-medium'
                                          : 'text-slate-400'
                                      }
                                    >
                                      {isPub ? '已上架' : '已下架'}
                                    </span>
                                    {art.featured && (
                                      <span className="ml-2 text-amber-600 font-medium">· 精选</span>
                                    )}
                                  </td>
                                  <td className="py-3 px-4 text-right whitespace-nowrap">
                                    <div className="inline-flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        disabled={isVideo || fetchingFullTextId === art.id}
                                        onClick={() => void handleFetchArticleFullText(art)}
                                        title={
                                          isVideo
                                            ? '视频订阅仅保留元信息，不下载大文件'
                                            : '从原文链接补抓完整正文'
                                        }
                                        className="px-2 py-1 rounded-md border border-slate-200 hover:bg-slate-100 text-slate-700 inline-flex items-center gap-1 disabled:opacity-40"
                                      >
                                        <Download className="w-3 h-3" />
                                        <span>
                                          {isVideo
                                            ? '仅元信息'
                                            : fetchingFullTextId === art.id
                                              ? '抓取中'
                                              : hasFull
                                                ? '重抓全文'
                                                : '抓取全文'}
                                        </span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleToggleArticleFlag(art, 'published')}
                                        className="px-2.5 py-1 rounded-md border border-slate-200 hover:bg-slate-100 text-slate-700"
                                      >
                                        {isPub ? '下架' : '上架'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleToggleArticleFlag(art, 'featured')}
                                        title="切换精选"
                                        className={`p-1.5 rounded-md border ${
                                          art.featured
                                            ? 'border-amber-300 bg-amber-50 text-amber-600'
                                            : 'border-slate-200 text-slate-500 hover:bg-slate-100'
                                        }`}
                                      >
                                        <Star className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        disabled={summarizingId === art.id}
                                        onClick={() => void handleAdminCloudSummarize(art)}
                                        title="云端 Gemini 生成摘要"
                                        className="p-1.5 rounded-md border border-slate-200 text-[#1D4ED8] hover:bg-blue-50 disabled:opacity-40"
                                      >
                                        <Sparkles className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleDeleteArticle(art.id)}
                                        title="删除文章"
                                        className="p-1.5 rounded-md border border-slate-200 text-slate-400 hover:text-[#B91C1C] hover:bg-red-50"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>

                    <PaginationBar
                      testId="articles-pagination"
                      page={articlesPage}
                      pageSize={articlesPageSize}
                      total={articlesTotal}
                      totalPages={articlesTotalPages}
                      loading={articlesLoading}
                      onPageChange={(p) => setArticlesPage(p)}
                      onPageSizeChange={(sz) => {
                        setArticlesPageSize(sz);
                        setArticlesPage(1);
                      }}
                      pageSizeOptions={[8, 12, 20]}
                    />
                  </div>
                ) : (
                  <div className="space-y-5">
                    {/* Multi-mode Add Subscription Form (RSS / Social / Video / AI Webpage) */}
                    <form
                      onSubmit={handleAddSubscription}
                      className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
                    >
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                        <input
                          type="url"
                          required
                          value={newSubUrl}
                          onChange={(e) => setNewSubUrl(e.target.value)}
                          placeholder="输入 RSS / YouTube 视频频道 / Bluesky·Mastodon·Reddit 社交主页或文章列表 URL"
                          className="md:col-span-5 h-10 px-3.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                        />
                        <input
                          type="text"
                          value={newSubName}
                          onChange={(e) => setNewSubName(e.target.value)}
                          placeholder="来源名称（选填）"
                          className="md:col-span-2 h-10 px-3.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                        />
                        <select
                          aria-label="信源抓取模式"
                          value={newSubFetchMode}
                          onChange={(e) => setNewSubFetchMode(e.target.value as FetchMode)}
                          className="md:col-span-3 h-10 px-3 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#1D4ED8]"
                        >
                          <option value="html-auto">智能自动（优先 RSS/社交/视频，否则 AI 抓取）</option>
                          <option value="rss">标准 RSS / Atom 模式</option>
                          <option value="ai-dynamic">AI 动态生成增量抓取脚本</option>
                        </select>
                        <button
                          type="submit"
                          disabled={addingSub}
                          className="md:col-span-2 inline-flex items-center justify-center gap-1.5 px-4 h-10 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-xs font-medium text-white whitespace-nowrap disabled:opacity-50"
                        >
                          <Rss className="w-3.5 h-3.5" />
                          <span>{addingSub ? '抓取中...' : '新增并抓取'}</span>
                        </button>
                      </div>
                      <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={newSubFetchFull}
                          onChange={(e) => setNewSubFetchFull(e.target.checked)}
                          className="accent-[#1D4ED8]"
                        />
                        <span>自动补抓图文类新文章的完整正文（视频订阅自动仅保留标题/封面/简介元信息）</span>
                      </label>
                    </form>

                    {/* Subscriptions Table */}
                    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                            <th className="py-3 px-4">订阅源</th>
                            <th className="py-3 px-4">抓取模式</th>
                            <th className="py-3 px-4">增量状态</th>
                            <th className="py-3 px-4 text-right">操作</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {subscriptions.map((sub) => {
                            const mode: FetchMode = sub.fetchMode ?? 'rss';
                            const isExpanded = expandedRecipeSubId === sub.id;
                            return (
                              <React.Fragment key={sub.id}>
                                <tr className="hover:bg-slate-50/70">
                                  <td className="py-3 px-4">
                                    <div className="font-medium text-slate-900">{sub.name}</div>
                                    <div className="text-[11px] font-mono text-slate-400 truncate max-w-sm">
                                      {sub.url}
                                    </div>
                                    {sub.lastFetchStatus && (
                                      <div className="text-[11px] text-slate-500 mt-0.5">
                                        {sub.lastFetchStatus}
                                      </div>
                                    )}
                                  </td>
                                  <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                                    <div className="font-medium text-slate-800">
                                      {FETCH_MODE_LABELS[mode]}
                                    </div>
                                    <div className="text-[11px] text-slate-400">
                                      {sub.category} · 已知 {sub.seenUrls?.length ?? 0} 条链接
                                    </div>
                                  </td>
                                  <td className="py-3 px-4 whitespace-nowrap">
                                    <span
                                      className={
                                        sub.enabled
                                          ? 'text-emerald-700 font-medium'
                                          : 'text-slate-400'
                                      }
                                    >
                                      {sub.enabled ? '定时监控中' : '已暂停'}
                                    </span>
                                  </td>
                                  <td className="py-3 px-4 text-right whitespace-nowrap">
                                    <div className="inline-flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        disabled={refreshingSubId === sub.id}
                                        onClick={() => void handleRefreshSub(sub, false)}
                                        className="px-2.5 py-1 rounded-md border border-slate-200 hover:bg-slate-100 text-[#1D4ED8] inline-flex items-center gap-1 disabled:opacity-40"
                                      >
                                        <RefreshCw
                                          className={`w-3 h-3 ${
                                            refreshingSubId === sub.id ? 'animate-spin' : ''
                                          }`}
                                        />
                                        <span>增量刷新</span>
                                      </button>
                                      {sub.scraperRecipe && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setExpandedRecipeSubId(isExpanded ? null : sub.id)
                                          }
                                          className="px-2 py-1 rounded-md border border-slate-200 hover:bg-slate-100 text-slate-700 inline-flex items-center gap-1"
                                        >
                                          <Code2 className="w-3 h-3" />
                                          <span>AI 规则</span>
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => void handleToggleSubEnabled(sub)}
                                        className="px-2.5 py-1 rounded-md border border-slate-200 hover:bg-slate-100 text-slate-700"
                                      >
                                        {sub.enabled ? '暂停' : '启用'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleDeleteSub(sub.id)}
                                        className="px-2.5 py-1 rounded-md border border-slate-200 text-slate-500 hover:text-[#B91C1C] hover:bg-red-50"
                                      >
                                        删除
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                                {isExpanded && sub.scraperRecipe && (
                                  <tr className="bg-slate-50/90">
                                    <td colSpan={4} className="p-4 space-y-2">
                                      <div className="flex items-center justify-between text-xs">
                                        <span className="font-semibold text-slate-800">
                                          AI 动态增量抓取规则（生成时间：{new Date(sub.scraperRecipe.generatedAt).toLocaleString('zh-CN')}）
                                        </span>
                                        <button
                                          type="button"
                                          disabled={refreshingSubId === sub.id}
                                          onClick={() => void handleRefreshSub(sub, true)}
                                          className="text-[#1D4ED8] hover:underline"
                                        >
                                          重新用 AI 生成抓取规则
                                        </button>
                                      </div>
                                      <p className="text-[11px] text-slate-600">
                                        策略说明：{sub.scraperRecipe.strategy} ｜ 链接匹配正则：
                                        <code className="font-mono text-slate-800 ml-1">
                                          {sub.scraperRecipe.linkPattern}
                                        </code>
                                      </p>
                                      <pre className="p-3 rounded-lg bg-slate-900 text-slate-100 text-[11px] font-mono overflow-x-auto leading-relaxed">
                                        {sub.scraperRecipe.generatedScriptPreview}
                                      </pre>
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                      <PaginationBar
                        testId="subscriptions-pagination"
                        page={subsPage}
                        pageSize={subsPageSize}
                        total={subsTotal}
                        totalPages={subsTotalPages}
                        loading={subsLoading}
                        onPageChange={(p) => setSubsPage(p)}
                        onPageSizeChange={(sz) => {
                          setSubsPageSize(sz);
                          setSubsPage(1);
                        }}
                        pageSizeOptions={[6, 10, 20]}
                      />
                    </div>

                    {/* Recommended Subscription Sources Catalog */}
                    {recommendedSources.length > 0 && (
                      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                        <div className="flex items-center justify-between">
                          <div>
                            <h3 className="text-sm font-semibold text-slate-900">
                              基于用户兴趣画像的推荐订阅源
                            </h3>
                            <p className="text-xs text-slate-500 mt-0.5">
                              含 RSS 与无 RSS 网页（自动采用 AI 动态增量抓取）示例，支持一键接入服务端信源池
                            </p>
                          </div>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                          {recommendedSources.slice(0, 6).map((rec) => (
                            <div
                              key={rec.id}
                              className="p-3.5 rounded-xl border border-slate-200 flex flex-col justify-between gap-2.5"
                            >
                              <div className="space-y-1">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs font-semibold text-slate-900 truncate">
                                    {rec.name}
                                  </span>
                                  <span className="text-[10px] font-mono text-[#1D4ED8] shrink-0">
                                    {rec.fetchMode === 'ai-dynamic' ? 'AI 动态抓取' : rec.category}
                                  </span>
                                </div>
                                <p className="text-[11px] text-slate-600 leading-relaxed line-clamp-2">
                                  {rec.description}
                                </p>
                                <p className="text-[10px] text-emerald-700">{rec.matchReason}</p>
                              </div>
                              <button
                                type="button"
                                disabled={subscribingRecId === rec.id}
                                onClick={() => void handleSubscribeRecommended(rec)}
                                className="w-full h-8 rounded-lg border border-slate-300 hover:border-[#1D4ED8] hover:text-[#1D4ED8] text-xs font-medium text-slate-700 transition-colors disabled:opacity-40"
                              >
                                {subscribingRecId === rec.id ? '接入抓取中...' : '+ 一键接入信源'}
                              </button>
                            </div>
                          ))}
                        </div>
                      </section>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Tab 4: User Management */}
            {activeTab === 'users' && (
              <div className="space-y-6">
                <header className="pb-4 border-b border-slate-200">
                  <h2 className="text-xl font-semibold text-slate-900">用户与角色权限管理</h2>
                  <p className="text-xs text-slate-500 mt-1">
                    已清除预置测试演示账号；仅保留真实管理员及客户端登录自动同步的用户，每位用户均享有独立推荐画像
                  </p>
                </header>

                <form
                  onSubmit={handleCreateUser}
                  className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
                >
                  <div className="md:col-span-3 space-y-1">
                    <label className="text-xs text-slate-600 block">用户昵称</label>
                    <input
                      type="text"
                      required
                      value={newUserName}
                      onChange={(e) => setNewUserName(e.target.value)}
                      placeholder="例如：张三"
                      className="w-full h-10 px-3 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                  <div className="md:col-span-4 space-y-1">
                    <label className="text-xs text-slate-600 block">电子邮箱</label>
                    <input
                      type="email"
                      required
                      value={newUserEmail}
                      onChange={(e) => setNewUserEmail(e.target.value)}
                      placeholder="user@example.com"
                      className="w-full h-10 px-3 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                  <div className="md:col-span-3 space-y-1">
                    <label className="text-xs text-slate-600 block">角色</label>
                    <select
                      value={newUserRole}
                      onChange={(e) =>
                        setNewUserRole(e.target.value as 'admin' | 'editor' | 'reader')
                      }
                      className="w-full h-10 px-3 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#1D4ED8]"
                    >
                      <option value="reader">普通读者 (reader)</option>
                      <option value="editor">内容编辑 (editor)</option>
                      <option value="admin">管理员 (admin)</option>
                    </select>
                  </div>
                  <div className="md:col-span-2">
                    <button
                      type="submit"
                      disabled={creatingUser}
                      className="w-full h-10 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-xs font-medium text-white disabled:opacity-50"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>新增用户</span>
                    </button>
                  </div>
                </form>

                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                          <th className="py-3 px-4">用户</th>
                          <th className="py-3 px-4">角色</th>
                          <th className="py-3 px-4">状态</th>
                          <th className="py-3 px-4 text-right">独立行为 / 订阅</th>
                          <th className="py-3 px-4 text-right">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {paginatedUsers.map((u) => {
                          const isDefaultAdmin = u.id === 'usr-admin-1';
                          return (
                            <tr key={u.id} className="hover:bg-slate-50/70">
                              <td className="py-3 px-4">
                                <div className="font-medium text-slate-900">{u.displayName}</div>
                                <div className="text-[11px] font-mono text-slate-500">{u.email}</div>
                              </td>
                              <td className="py-3 px-4">
                                <select
                                  aria-label={`更改 ${u.displayName} 角色`}
                                  disabled={isDefaultAdmin}
                                  value={u.role}
                                  onChange={(e) =>
                                    void handleUpdateUser(u.id, {
                                      role: e.target.value as 'admin' | 'editor' | 'reader',
                                    })
                                  }
                                  className="h-8 px-2 text-xs border border-slate-200 rounded-md bg-white disabled:bg-slate-50"
                                >
                                  <option value="admin">admin</option>
                                  <option value="editor">editor</option>
                                  <option value="reader">reader</option>
                                </select>
                              </td>
                              <td className="py-3 px-4">
                                <span
                                  className={
                                    u.status === 'active'
                                      ? 'text-emerald-700 font-medium'
                                      : 'text-[#B91C1C] font-medium'
                                  }
                                >
                                  {u.status === 'active' ? '正常' : '已停用'}
                                </span>
                              </td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-600">
                                {u.eventsCount} 次行为 · {u.subscriptionsCount} 源
                              </td>
                              <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActiveTab('recommender');
                                    void handleSwitchTargetUser(u.id);
                                  }}
                                  className="px-2.5 py-1 rounded-md border border-slate-200 hover:bg-blue-50 text-[#1D4ED8]"
                                >
                                  查看推荐画像
                                </button>
                                <button
                                  type="button"
                                  disabled={isDefaultAdmin}
                                  onClick={() =>
                                    void handleUpdateUser(u.id, {
                                      status: u.status === 'active' ? 'suspended' : 'active',
                                    })
                                  }
                                  className="px-2.5 py-1 rounded-md border border-slate-200 hover:bg-slate-100 text-slate-700 disabled:opacity-40"
                                >
                                  {u.status === 'active' ? '停用' : '恢复'}
                                </button>
                                {!isDefaultAdmin && (
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteUser(u.id)}
                                    className="px-2.5 py-1 rounded-md border border-slate-200 text-slate-500 hover:text-[#B91C1C] hover:bg-red-50"
                                  >
                                    移除
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <PaginationBar
                    testId="users-pagination"
                    page={usersPage}
                    pageSize={usersPageSize}
                    total={usersTotal}
                    totalPages={usersTotalPages}
                    loading={usersLoading}
                    onPageChange={(p) => setUsersPage(p)}
                    onPageSizeChange={(sz) => {
                      setUsersPageSize(sz);
                      setUsersPage(1);
                    }}
                    pageSizeOptions={[8, 12, 20]}
                  />
                </div>
              </div>
            )}

            {/* Tab: Article Lifecycle & Gzip Compression Storage */}
            {activeTab === 'storage' && lifecycleConfig && storageStats && (
              <div className="space-y-6">
                <header className="pb-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="text-xl font-semibold text-slate-900">
                      文章生命周期与 Gzip 压缩存储
                    </h2>
                    <p className="text-xs text-slate-500 mt-1">
                      通过服务端透明 Gzip 无损压缩文章正文并按 TTL 生命周期自动归档清理，持续降低存储成本。
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid="run-lifecycle-btn"
                    disabled={runningLifecycle}
                    onClick={() => void handleRunLifecycleNow()}
                    className="inline-flex items-center gap-2 px-4 h-10 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-xs font-medium text-white transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    {runningLifecycle ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Archive className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {runningLifecycle ? '正在执行压缩与清理...' : '立即执行压缩与生命周期清理'}
                    </span>
                  </button>
                </header>

                {/* Storage Metrics Strip */}
                <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <div className="text-xs text-slate-500">已压缩文章 / 总数</div>
                    <div className="text-xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
                      {storageStats.compressedArticles} / {storageStats.totalArticles}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <div className="text-xs text-slate-500">原始正文体积</div>
                    <div className="text-xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
                      {formatBytes(storageStats.rawBytes)}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <div className="text-xs text-slate-500">压缩后实际占用</div>
                    <div className="text-xl font-semibold font-mono tabular-nums text-[#1D4ED8] mt-1">
                      {formatBytes(storageStats.compressedBytes)}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <div className="text-xs text-slate-500">累计节省存储</div>
                    <div
                      data-testid="storage-savings-metric"
                      className="text-xl font-semibold font-mono tabular-nums text-emerald-700 mt-1"
                    >
                      {formatBytes(storageStats.savedBytes)}
                      <span className="text-xs font-normal ml-1.5">
                        ({storageStats.compressionRatioPct}%)
                      </span>
                    </div>
                  </div>
                </section>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  {/* Left: Lifecycle & Compression Policy Form */}
                  <form
                    onSubmit={handleSaveLifecycleConfig}
                    className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5"
                  >
                    <h3 className="text-sm font-semibold text-slate-900">
                      生命周期淘汰与压缩策略配置
                    </h3>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="lifecycle-retention-days"
                          className="text-xs font-medium text-slate-700 block"
                        >
                          文章保留周期 (TTL)
                        </label>
                        <select
                          id="lifecycle-retention-days"
                          value={lifecycleConfig.retentionDays}
                          onChange={(e) =>
                            setLifecycleConfig({
                              ...lifecycleConfig,
                              retentionDays: Number(e.target.value),
                            })
                          }
                          className="w-full h-10 px-3 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#1D4ED8]"
                        >
                          <option value={14}>14 天（极简存储）</option>
                          <option value={30}>30 天</option>
                          <option value={60}>60 天</option>
                          <option value={90}>90 天（推荐）</option>
                          <option value={180}>180 天</option>
                          <option value={365}>365 天（长周期归档）</option>
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="lifecycle-compress-days"
                          className="text-xs font-medium text-slate-700 block"
                        >
                          正文压缩触发时机
                        </label>
                        <select
                          id="lifecycle-compress-days"
                          value={lifecycleConfig.compressAfterDays}
                          onChange={(e) =>
                            setLifecycleConfig({
                              ...lifecycleConfig,
                              compressAfterDays: Number(e.target.value),
                            })
                          }
                          className="w-full h-10 px-3 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#1D4ED8]"
                        >
                          <option value={0}>入库立即压缩（推荐）</option>
                          <option value={1}>发布 1 天后压缩</option>
                          <option value={3}>发布 3 天后压缩</option>
                          <option value={7}>发布 7 天后压缩</option>
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="lifecycle-max-articles"
                          className="text-xs font-medium text-slate-700 block"
                        >
                          文章池容量上限（篇）
                        </label>
                        <input
                          id="lifecycle-max-articles"
                          type="number"
                          min={20}
                          max={10000}
                          value={lifecycleConfig.maxArticles}
                          onChange={(e) =>
                            setLifecycleConfig({
                              ...lifecycleConfig,
                              maxArticles: Number(e.target.value),
                            })
                          }
                          className="w-full h-10 px-3 text-xs font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                        />
                      </div>
                    </div>

                    <div className="divide-y divide-slate-100 border-t border-b border-slate-100">
                      <label className="flex items-start gap-3 py-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={lifecycleConfig.compressionEnabled}
                          onChange={(e) =>
                            setLifecycleConfig({
                              ...lifecycleConfig,
                              compressionEnabled: e.target.checked,
                            })
                          }
                          className="mt-0.5 accent-[#1D4ED8]"
                        />
                        <span className="text-xs text-slate-700 leading-relaxed">
                          <strong className="text-slate-900 block">启用 Gzip 正文无损压缩存储</strong>
                          使用服务端 zlib (level 6) 透明压缩长正文内容，客户端请求时按需解压，典型长文可节省 50%~75% 空间。
                        </span>
                      </label>

                      <label className="flex items-start gap-3 py-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={lifecycleConfig.protectBookmarkedAndFeatured}
                          onChange={(e) =>
                            setLifecycleConfig({
                              ...lifecycleConfig,
                              protectBookmarkedAndFeatured: e.target.checked,
                            })
                          }
                          className="mt-0.5 accent-[#1D4ED8]"
                        />
                        <span className="text-xs text-slate-700 leading-relaxed">
                          <strong className="text-slate-900 block">保护收藏与精选文章不被自动淘汰</strong>
                          即使文章超过保留周期或容量上限，只要被用户收藏或管理员设为精选，均予以永久保留。
                        </span>
                      </label>

                      <label className="flex items-start gap-3 py-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={lifecycleConfig.autoCleanupEnabled}
                          onChange={(e) =>
                            setLifecycleConfig({
                              ...lifecycleConfig,
                              autoCleanupEnabled: e.target.checked,
                            })
                          }
                          className="mt-0.5 accent-[#1D4ED8]"
                        />
                        <span className="text-xs text-slate-700 leading-relaxed">
                          <strong className="text-slate-900 block">增量拉取时自动执行生命周期治理</strong>
                          在每次定时拉取或客户端主动刷新入库后，自动压缩新正文并清理过期内容。
                        </span>
                      </label>
                    </div>

                    <div className="flex items-center justify-between gap-3 text-[11px] text-slate-500">
                      <span>
                        上次治理：
                        {lifecycleConfig.lastCleanupAt
                          ? `${new Date(lifecycleConfig.lastCleanupAt).toLocaleString('zh-CN')}${lifecycleConfig.lastCleanupSummary ? `（${lifecycleConfig.lastCleanupSummary}）` : ''}`
                          : '尚未手动运行'}
                      </span>
                      <button
                        type="submit"
                        data-testid="save-lifecycle-btn"
                        disabled={savingLifecycle}
                        className="px-4 h-9 rounded-lg bg-slate-900 hover:bg-slate-800 text-xs font-medium text-white whitespace-nowrap shrink-0 disabled:opacity-50"
                      >
                        {savingLifecycle ? '保存中...' : '保存策略配置'}
                      </button>
                    </div>
                  </form>

                  {/* Right: Compression Ratio & Retention Visualization */}
                  <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
                    <h3 className="text-sm font-semibold text-slate-900">存储压缩效率概览</h3>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-600">当前正文体积压缩后占比</span>
                        <span className="font-mono tabular-nums font-semibold text-[#1D4ED8]">
                          {storageStats.rawBytes > 0
                            ? `${Math.round((storageStats.compressedBytes / storageStats.rawBytes) * 100)}%`
                            : '0%'}
                        </span>
                      </div>
                      <div className="w-full h-2.5 rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className="h-full bg-[#1D4ED8] rounded-full transition-all"
                          style={{
                            width: `${
                              storageStats.rawBytes > 0
                                ? Math.max(
                                    6,
                                    Math.min(
                                      100,
                                      Math.round(
                                        (storageStats.compressedBytes / storageStats.rawBytes) *
                                          100,
                                      ),
                                    ),
                                  )
                                : 0
                            }%`,
                          }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono tabular-nums">
                        <span>压缩后 {formatBytes(storageStats.compressedBytes)}</span>
                        <span>原始 {formatBytes(storageStats.rawBytes)}</span>
                      </div>
                    </div>

                    <dl className="divide-y divide-slate-100 text-xs">
                      <div className="py-2.5 flex items-center justify-between">
                        <dt className="text-slate-500">当前池容量使用率</dt>
                        <dd className="font-mono tabular-nums text-slate-900 font-medium">
                          {storageStats.totalArticles} / {lifecycleConfig.maxArticles} 篇
                        </dd>
                      </div>
                      <div className="py-2.5 flex items-center justify-between">
                        <dt className="text-slate-500">7 天内即将过期文章</dt>
                        <dd className="font-mono tabular-nums text-amber-600 font-medium">
                          {storageStats.expiringSoonCount} 篇
                        </dd>
                      </div>
                      <div className="py-2.5 flex items-center justify-between">
                        <dt className="text-slate-500">受保护免清理文章</dt>
                        <dd className="font-mono tabular-nums text-emerald-700 font-medium">
                          {articleCounts.protectedCount} 篇
                        </dd>
                      </div>
                    </dl>

                    <p className="text-[11px] text-slate-500 leading-relaxed pt-2 border-t border-slate-100">
                      说明：文章列表与正文在内存中以 Gzip 二进制缓冲区常驻，仅在响应客户端读取或服务端搜索时按需无损还原，对阅读体验完全无感。
                    </p>
                  </section>
                </div>
              </div>
            )}

            {/* Tab: Inbound & Per-User Outbound Traffic Management Dashboard */}
            {activeTab === 'traffic' && trafficOverview && (
              <div className="space-y-6">
                <header className="pb-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="text-xl font-semibold text-slate-900">
                      出入站流量管理面板
                    </h2>
                    <p className="text-xs text-slate-500 mt-1">
                      实时统计服务端上游信源抓取入站流量与各用户消费的出站下行流量，支持按用户归因分析（统计起点：
                      {new Date(trafficOverview.startedAt).toLocaleTimeString('zh-CN')}）。
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      data-testid="refresh-traffic-btn"
                      disabled={refreshingTraffic}
                      onClick={() => void handleRefreshTraffic()}
                      className="inline-flex items-center gap-1.5 px-3.5 h-9 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 whitespace-nowrap disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${refreshingTraffic ? 'animate-spin' : ''}`} />
                      <span>刷新统计</span>
                    </button>
                    <button
                      type="button"
                      data-testid="reset-traffic-btn"
                      disabled={refreshingTraffic}
                      onClick={() => void handleResetTraffic()}
                      className="inline-flex items-center gap-1.5 px-3.5 h-9 rounded-lg border border-slate-300 bg-white hover:text-[#B91C1C] hover:border-red-200 hover:bg-red-50 text-xs font-medium text-slate-600 whitespace-nowrap disabled:opacity-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>重置计数</span>
                    </button>
                  </div>
                </header>

                {/* Traffic 4-KPI Strip */}
                <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <div className="text-xs text-slate-500 flex items-center gap-1.5">
                      <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-600" />
                      <span>入站总流量 (Inbound)</span>
                    </div>
                    <div
                      data-testid="traffic-inbound-total"
                      className="text-2xl font-semibold font-mono tabular-nums text-emerald-700 mt-1"
                    >
                      {formatBytes(trafficOverview.totalInboundBytes)}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <div className="text-xs text-slate-500 flex items-center gap-1.5">
                      <ArrowUpRight className="w-3.5 h-3.5 text-[#1D4ED8]" />
                      <span>出站总流量 (Outbound)</span>
                    </div>
                    <div
                      data-testid="traffic-outbound-total"
                      className="text-2xl font-semibold font-mono tabular-nums text-[#1D4ED8] mt-1"
                    >
                      {formatBytes(trafficOverview.totalOutboundBytes)}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <div className="text-xs text-slate-500">累计请求次数</div>
                    <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
                      {trafficOverview.totalRequests}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <div className="text-xs text-slate-500">已归因活跃用户</div>
                    <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
                      {trafficOverview.userOutbound.length}
                      <span className="text-xs font-normal text-slate-400 ml-1">人/端</span>
                    </div>
                  </div>
                </section>

                {/* Inbound & Outbound Category Breakdown */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                    <h3 className="text-sm font-semibold text-slate-900">入站流量构成</h3>
                    <dl className="divide-y divide-slate-100 text-xs">
                      {(['feed-crawl', 'fulltext-crawl', 'client-upload'] as TrafficCategory[]).map(
                        (cat) => {
                          const bytes = trafficOverview.inboundByCategory[cat] ?? 0;
                          const pct =
                            trafficOverview.totalInboundBytes > 0
                              ? Math.round((bytes / trafficOverview.totalInboundBytes) * 100)
                              : 0;
                          return (
                            <div key={cat} className="py-2.5 flex items-center justify-between gap-4">
                              <dt className="text-slate-600">{TRAFFIC_CATEGORY_LABELS[cat]}</dt>
                              <dd className="font-mono tabular-nums text-slate-900">
                                {formatBytes(bytes)}
                                <span className="text-slate-400 ml-1.5">({pct}%)</span>
                              </dd>
                            </div>
                          );
                        },
                      )}
                    </dl>
                  </section>

                  <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                    <h3 className="text-sm font-semibold text-slate-900">出站流量构成</h3>
                    <dl className="divide-y divide-slate-100 text-xs">
                      {(
                        [
                          'feed-sync',
                          'fulltext-delivery',
                          'ai-cloud',
                          'admin-api',
                        ] as TrafficCategory[]
                      ).map((cat) => {
                        const bytes = trafficOverview.outboundByCategory[cat] ?? 0;
                        const pct =
                          trafficOverview.totalOutboundBytes > 0
                            ? Math.round((bytes / trafficOverview.totalOutboundBytes) * 100)
                            : 0;
                        return (
                          <div key={cat} className="py-2.5 flex items-center justify-between gap-4">
                            <dt className="text-slate-600">{TRAFFIC_CATEGORY_LABELS[cat]}</dt>
                            <dd className="font-mono tabular-nums text-slate-900">
                              {formatBytes(bytes)}
                              <span className="text-slate-400 ml-1.5">({pct}%)</span>
                            </dd>
                          </div>
                        );
                      })}
                    </dl>
                  </section>
                </div>

                {/* Per-User Outbound Attribution Table */}
                <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="p-4 border-b border-slate-200 flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        各用户出站流量归因明细
                      </h3>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        所有客户端出站响应均按用户 ID 精确关联，便于核算带宽与云端 AI 消耗
                      </p>
                    </div>
                  </div>

                  {trafficOverview.userOutbound.length === 0 ? (
                    <div className="p-10 text-center text-xs text-slate-500">
                      暂无用户出站流量记录，客户端同步信息流或调用云端摘要后将实时归因展示。
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table
                        data-testid="user-traffic-table"
                        className="w-full text-left border-collapse text-xs"
                      >
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                            <th className="py-3 px-4">关联用户</th>
                            <th className="py-3 px-4 text-right whitespace-nowrap">出站总流量</th>
                            <th className="py-3 px-4 whitespace-nowrap">出站占比</th>
                            <th className="py-3 px-4 text-right whitespace-nowrap">信息流下发</th>
                            <th className="py-3 px-4 text-right whitespace-nowrap">全文 / AI</th>
                            <th className="py-3 px-4 text-right whitespace-nowrap">入站上传</th>
                            <th className="py-3 px-4 text-right whitespace-nowrap">请求数</th>
                            <th className="py-3 px-4 text-right whitespace-nowrap">最近活跃</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {trafficOverview.userOutbound.map((row) => (
                            <tr key={row.userId} className="hover:bg-slate-50/70">
                              <td className="py-3 px-4">
                                <div className="font-medium text-slate-900">{row.displayName}</div>
                                <div className="text-[11px] font-mono text-slate-500">
                                  {row.email || row.userId}
                                </div>
                              </td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-[#1D4ED8] whitespace-nowrap">
                                {formatBytes(row.outboundBytes)}
                              </td>
                              <td className="py-3 px-4 whitespace-nowrap">
                                <div className="flex items-center gap-2 min-w-[110px]">
                                  <div className="flex-1 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                                    <div
                                      className="h-full bg-[#1D4ED8] rounded-full"
                                      style={{ width: `${Math.min(100, row.sharePct)}%` }}
                                    />
                                  </div>
                                  <span className="font-mono tabular-nums text-[11px] text-slate-600 w-10 text-right">
                                    {row.sharePct}%
                                  </span>
                                </div>
                              </td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                                {formatBytes(row.breakdown.feedSyncBytes)}
                              </td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                                {formatBytes(
                                  row.breakdown.fulltextBytes + row.breakdown.aiCloudBytes,
                                )}
                              </td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                                {formatBytes(row.inboundBytes)}
                              </td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                                {row.requestsCount}
                              </td>
                              <td className="py-3 px-4 text-right font-mono text-[11px] text-slate-500 whitespace-nowrap">
                                {new Date(row.lastActiveAt).toLocaleTimeString('zh-CN')}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {/* Paginated Recent Traffic Events Log */}
                <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="p-4 border-b border-slate-200 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-900">
                      近期流量明细流（分页懒加载）
                    </h3>
                    <span className="text-xs font-mono text-slate-500">
                      共 {trafficLogsTotal} 条记录
                    </span>
                  </div>
                  {trafficLogs.length === 0 ? (
                    <div className="p-8 text-center text-xs text-slate-500">暂无流量事件。</div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                            <th className="py-2.5 px-4 whitespace-nowrap">方向</th>
                            <th className="py-2.5 px-4 whitespace-nowrap">分类</th>
                            <th className="py-2.5 px-4 whitespace-nowrap">关联主体</th>
                            <th className="py-2.5 px-4">路径 / 目标</th>
                            <th className="py-2.5 px-4 text-right whitespace-nowrap">字节数</th>
                            <th className="py-2.5 px-4 text-right whitespace-nowrap">时间</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {trafficLogs.map((log) => {
                            const matchedUser = log.userId
                              ? users.find((u) => u.id === log.userId)
                              : undefined;
                            const actorLabel =
                              matchedUser?.displayName ||
                              (log.userId === 'admin-console'
                                ? '服务端管理台'
                                : log.userId || '系统抓取');
                            return (
                              <tr key={log.id} className="hover:bg-slate-50/70">
                                <td className="py-2 px-4 whitespace-nowrap font-medium">
                                  <span
                                    className={
                                      log.direction === 'inbound'
                                        ? 'text-emerald-700'
                                        : 'text-[#1D4ED8]'
                                    }
                                  >
                                    {log.direction === 'inbound' ? '入站' : '出站'}
                                  </span>
                                </td>
                                <td className="py-2 px-4 whitespace-nowrap text-slate-700">
                                  {TRAFFIC_CATEGORY_LABELS[log.category]}
                                </td>
                                <td className="py-2 px-4 whitespace-nowrap text-slate-600">
                                  {actorLabel}
                                </td>
                                <td className="py-2 px-4 font-mono text-[11px] text-slate-500 truncate max-w-xs">
                                  {log.label}
                                </td>
                                <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                                  {formatBytes(log.bytes)}
                                </td>
                                <td className="py-2 px-4 text-right font-mono text-[11px] text-slate-400 whitespace-nowrap">
                                  {new Date(log.timestamp).toLocaleTimeString('zh-CN')}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <PaginationBar
                    testId="traffic-logs-pagination"
                    page={trafficLogsPage}
                    pageSize={trafficLogsPageSize}
                    total={trafficLogsTotal}
                    totalPages={trafficLogsTotalPages}
                    loading={trafficLogsLoading}
                    onPageChange={(p) => setTrafficLogsPage(p)}
                    onPageSizeChange={(sz) => {
                      setTrafficLogsPageSize(sz);
                      setTrafficLogsPage(1);
                    }}
                    pageSizeOptions={[8, 12, 20]}
                  />
                </section>
              </div>
            )}

            {/* Tab: Cloud API Key Binding Status & Model Routing Policy */}
            {activeTab === 'cloud' && cloudConfig && (
              <div className="space-y-6">
                <header className="pb-4 border-b border-slate-200">
                  <h2 className="text-xl font-semibold text-slate-900">
                    云端 API Key 与统一模型路由配置
                  </h2>
                  <p className="text-xs text-slate-500 mt-1">
                    云端 Gemini 密钥与具体模型选型完全由服务端统一管控，客户端不再暴露云端模型下拉选项；端侧仅保留本地 LiteRT-LM Gemma 推理配置。
                  </p>
                </header>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  {/* Left: Server-Side Secret Binding Status */}
                  <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                    <div className="flex items-center gap-2">
                      <KeyRound className="w-4 h-4 text-[#1D4ED8]" />
                      <h3 className="text-sm font-semibold text-slate-900">
                        服务端环境变量密钥绑定状态
                      </h3>
                    </div>

                    <dl className="space-y-3 text-xs divide-y divide-slate-100">
                      <div className="flex items-start justify-between gap-4 pt-1">
                        <dt className="text-slate-500 whitespace-nowrap shrink-0">注入来源</dt>
                        <dd className="font-mono text-slate-900 text-right">{cloudConfig.keySource}</dd>
                      </div>
                      <div className="flex items-center justify-between gap-4 pt-3">
                        <dt className="text-slate-500 whitespace-nowrap shrink-0">服务端就绪状态</dt>
                        <dd
                          className={
                            cloudConfig.apiKeyConfigured
                              ? 'text-emerald-700 font-semibold'
                              : 'text-amber-600 font-semibold'
                          }
                        >
                          {cloudConfig.apiKeyConfigured ? '已绑定有效密钥' : '未配置或为占位符'}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-4 pt-3">
                        <dt className="text-slate-500 whitespace-nowrap shrink-0">不可逆摘要指纹</dt>
                        <dd className="font-mono text-slate-700">{cloudConfig.keyFingerprint}</dd>
                      </div>
                    </dl>

                    <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-4 space-y-2 text-xs text-slate-600 leading-relaxed">
                      <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                        <ShieldCheck className="w-4 h-4 text-emerald-600" />
                        <span>密钥安全隔离规范</span>
                      </div>
                      <p>
                        为防止密钥泄露，服务端不会向浏览器、客户端或外部云盘（如 Google Drive）导出明文私钥。如需轮换云端 Gemini API Key，请直接在平台顶部{' '}
                        <span className="font-medium text-slate-900">Settings &gt; Secrets</span>{' '}
                        中更新 <code className="font-mono">GEMINI_API_KEY</code>。
                      </p>
                    </div>
                  </section>

                  {/* Right: Cloud Model Routing & Quota Policy */}
                  <form
                    onSubmit={handleSaveCloudConfig}
                    className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5"
                  >
                    <h3 className="text-sm font-semibold text-slate-900">
                      云端模型路由与客户端回退策略
                    </h3>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="cloud-summary-model"
                          className="text-xs font-medium text-slate-700 block"
                        >
                          默认云端文章总结模型
                        </label>
                        <select
                          id="cloud-summary-model"
                          value={cloudConfig.defaultSummaryModel}
                          onChange={(e) =>
                            setCloudConfig({
                              ...cloudConfig,
                              defaultSummaryModel: e.target.value as GeminiSummaryModel,
                            })
                          }
                          className="w-full h-10 px-3 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#1D4ED8]"
                        >
                          <option value="gemini-4-hydrogen">gemini-4-hydrogen（高效均衡）</option>
                          <option value="gemini-4-neon">gemini-4-neon（深度精读）</option>
                          <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite（极速低延迟）</option>
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="cloud-chat-model"
                          className="text-xs font-medium text-slate-700 block"
                        >
                          默认云端多轮研读模型
                        </label>
                        <select
                          id="cloud-chat-model"
                          value={cloudConfig.defaultChatModel}
                          onChange={(e) =>
                            setCloudConfig({
                              ...cloudConfig,
                              defaultChatModel: e.target.value as GeminiChatModel,
                            })
                          }
                          className="w-full h-10 px-3 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#1D4ED8]"
                        >
                          <option value="gemini-4-hydrogen">gemini-4-hydrogen</option>
                          <option value="gemini-4-neon">gemini-4-neon</option>
                          <option value="gemini-4-carbon">gemini-4-carbon</option>
                          <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="cloud-quota-input"
                          className="text-xs font-medium text-slate-700 block"
                        >
                          单用户每日云端总结配额（次/日）
                        </label>
                        <input
                          id="cloud-quota-input"
                          type="number"
                          min={5}
                          max={2000}
                          value={cloudConfig.dailyCloudQuotaPerUser}
                          onChange={(e) =>
                            setCloudConfig({
                              ...cloudConfig,
                              dailyCloudQuotaPerUser: Number(e.target.value),
                            })
                          }
                          className="w-full h-10 px-3 text-xs font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <span className="text-xs font-medium text-slate-700 block">
                          多模态识图专用模型
                        </span>
                        <div className="h-10 px-3 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-slate-600 flex items-center">
                          {cloudConfig.visionModel}（服务端锁定）
                        </div>
                      </div>
                    </div>

                    <label className="flex items-start gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={cloudConfig.enableCloudFallback}
                        onChange={(e) =>
                          setCloudConfig({
                            ...cloudConfig,
                            enableCloudFallback: e.target.checked,
                          })
                        }
                        className="mt-0.5 accent-[#1D4ED8]"
                      />
                      <span className="text-xs text-slate-700 leading-relaxed">
                        允许 Android 客户端在端侧 LiteRT-LM Gemma 未就绪或用户主动选择云端模型时，经服务端安全通道调用云端 Gemini 完成摘要。
                      </span>
                    </label>

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={savingCloud}
                        className="px-5 h-10 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-xs font-medium text-white transition-colors disabled:opacity-50"
                      >
                        {savingCloud ? '保存中...' : '保存云端路由配置'}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}
          </>
        )}
      </main>
      </div>
    </div>
  );
};
