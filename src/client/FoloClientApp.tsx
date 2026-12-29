import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  handleCfOAuthCallback,
  onCfAuthStateChange,
  signOutFromCfAuth,
  type CfAuthUser,
} from '../lib/cfAuthClient';
import {
  identifyUser,
  initAnalytics,
  resetAnalyticsIdentity,
  trackEvent,
} from '../lib/analytics';
import {
  ArrowDown,
  ArrowRight,
  Bookmark,
  Check,
  CheckCheck,
  ChevronDown,
  Circle,
  Compass,
  FileText,
  Home,
  Image as ImageIcon,
  Layers,
  MessageSquarePlus,
  MessageSquareText,
  Moon,
  MoreHorizontal,
  Play,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings,
  Sparkles,
  Sun,
  Users,
  Video,
  WifiOff,
} from 'lucide-react';
import type {
  Article,
  ChatMessage,
  ClientThemeMode,
  FetchMode,
  ImageAnalysisRecord,
  InteractionType,
  LiteRTLMConfig,
  OfflineCachedArticle,
  RankedArticle,
  RecommendedSource,
  SourceType,
  SubscriptionSource,
  TranslationTargetLang,
} from '../types';
import {
  addFeedSubscriptionOnServer,
  archiveVisionArticleToServer,
  fetchArticleFullText,
  fetchClientFeed,
  fetchRecommendedSources,
  markAllClientArticlesRead,
  markClientArticleRead,
  postClientEvent,
  refreshClientSubscriptions,
  saveClientArticleSummary,
  saveClientArticleTranslation,
  summarizeViaCloudGemini,
  syncClientUserToServer,
  translateArticleViaCloudGemini,
} from '../lib/serverApi';
import {
  DEFAULT_LITERT_CONFIG,
  summarizeWithLiteRTLM,
  translateWithLiteRTLM,
} from './litertLmClient';
import {
  cacheArticleOffline,
  cacheArticlesBatch,
  clearOfflineCache,
  loadOfflineCache,
} from './offlineCacheStore';
import { FoloReaderSheet } from './FoloReaderSheet';
import { SurveyFeedbackSheet } from './SurveyFeedbackSheet';
import { LiteRTLMSettingsPanel } from './LiteRTLMSettingsPanel';
import { TagCloudBar } from './TagCloudBar';
import { matchesArticleTagFilter, type ActiveTagFilter } from './tagCloud';
import { GeminiChatPanel } from '../components/GeminiChatPanel';
import { ImageAnalyzerView } from '../components/ImageAnalyzerView';
import {
  mergeArticlePreservingFullText,
  mergeRankedArticlesSafely,
  patchArticleInRankedList,
} from './articleStateMerge';
import {
  pushNavigationHistory,
  resolveBackNavigation,
  snapshotsEqual,
  type BackBottomTab,
  type BackContentFilterMode,
  type NavigationSnapshot,
} from './backNavigation';

type BottomTab = BackBottomTab;
type ContentFilterMode = BackContentFilterMode;

declare global {
  interface Window {
    __foliostreamHandleBack?: () => boolean;
  }
}

const LITERT_STORAGE_KEY = 'foliostream_litert_config_v1';
const THEME_STORAGE_KEY = 'foliostream_client_theme_v1';
const DEFAULT_USER_ID = 'usr-admin-1';

interface Props {
  onOpenAdminConsole: () => void;
}

function formatRelativeTimeZh(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const hours = Math.max(0, Math.floor(diffMs / 3600_000));
  if (hours < 1) return '刚刚';
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

function formatVideoDurationShort(seconds?: number): string | null {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return null;
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function getSourceBadge(
  sourceName: string,
  sourceType: SourceType,
): { letter: string; bgClass: string } {
  const lower = sourceName.toLowerCase();
  if (sourceType === 'video' || lower.includes('youtube') || lower.includes('bilibili')) {
    return { letter: '▶', bgClass: 'bg-[#DC2626] text-white' };
  }
  if (lower.includes('hacker') || lower.includes('hn')) {
    return { letter: 'Y', bgClass: 'bg-[#FF6600] text-white' };
  }
  if (lower.includes('product') || lower.includes('stratechery')) {
    return { letter: 'P', bgClass: 'bg-[#DA552F] text-white' };
  }
  if (lower.includes('openai') || lower.includes('anthropic') || lower.includes('ai')) {
    return { letter: 'A', bgClass: 'bg-slate-900 text-white border border-white/20' };
  }
  if (lower.includes('github') || lower.includes('x') || sourceType === 'social') {
    return { letter: 'X', bgClass: 'bg-[#2C2C2E] text-white' };
  }
  if (sourceType === 'blog') {
    return { letter: sourceName.slice(0, 1).toUpperCase(), bgClass: 'bg-[#3B82F6] text-white' };
  }
  return { letter: sourceName.slice(0, 1).toUpperCase() || 'F', bgClass: 'bg-[#FF5C00] text-white' };
}

function loadLiteRTConfig(): LiteRTLMConfig {
  try {
    const raw = localStorage.getItem(LITERT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LiteRTLMConfig>;
      return {
        ...DEFAULT_LITERT_CONFIG,
        ...parsed,
        preferredEngine: parsed.preferredEngine === 'gemini' ? 'gemini' : 'gemma',
        autoSummarize: typeof parsed.autoSummarize === 'boolean' ? parsed.autoSummarize : true,
        autoFetchFullText:
          typeof parsed.autoFetchFullText === 'boolean' ? parsed.autoFetchFullText : false,
        autoCheckOnLaunch:
          typeof parsed.autoCheckOnLaunch === 'boolean' ? parsed.autoCheckOnLaunch : true,
      };
    }
  } catch {
    // Ignore storage issues
  }
  return { ...DEFAULT_LITERT_CONFIG, autoFetchFullText: false, autoCheckOnLaunch: true };
}

function loadThemeMode(): ClientThemeMode {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark') return raw;
  } catch {
    // Ignore storage issues
  }
  return 'dark';
}

export const FoloClientApp: React.FC<Props> = ({ onOpenAdminConsole }) => {
  const [themeMode, setThemeMode] = useState<ClientThemeMode>(loadThemeMode);
  const isDark = themeMode === 'dark';

  const [bottomTab, setBottomTab] = useState<BottomTab>('home');
  const [contentMode, setContentMode] = useState<ContentFilterMode>('articles');
  const [rankedArticles, setRankedArticles] = useState<RankedArticle[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionSource[]>([]);
  const [recommendedSources, setRecommendedSources] = useState<RecommendedSource[]>([]);
  const [subscribingRecId, setSubscribingRecId] = useState<string | null>(null);
  const [recBannerMsg, setRecBannerMsg] = useState<string | null>(null);

  const [cloudPolicy, setCloudPolicy] = useState({
    enableCloudFallback: true,
    defaultSummaryModel: 'gemini-4-hydrogen',
    defaultChatModel: 'gemini-4-hydrogen',
    apiKeyConfigured: true,
  });
  const [loadingFeed, setLoadingFeed] = useState(true);
  const [refreshingSubs, setRefreshingSubs] = useState(false);
  const [refreshBanner, setRefreshBanner] = useState<string | null>(null);
  const [pullDistance, setPullDistance] = useState(0);
  const [offlineFallbackActive, setOfflineFallbackActive] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);

  const feedScrollRef = useRef<HTMLDivElement | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  const autoCheckedUserRef = useRef<string | null>(null);
  const lastRefreshAtRef = useRef<number>(0);

  // Per-User Identity (Firebase UID when signed in, or owner default)
  const [user, setUser] = useState<CfAuthUser | null>(null);
  const [activeUserId, setActiveUserId] = useState<string>(DEFAULT_USER_ID);
  const [authLoading, setAuthLoading] = useState(false);

  // Offline Article Cache
  const [offlineCache, setOfflineCache] = useState<Record<string, OfflineCachedArticle>>(() =>
    loadOfflineCache(),
  );

  // Filters matching Folo Android top bar + Interactive Tag Cloud
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string>('全部');
  const [activeTagFilter, setActiveTagFilter] = useState<ActiveTagFilter | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [showCategoryMenu, setShowCategoryMenu] = useState(false);

  // Floating row action popover ("标记为已读") & PostHog Survey feedback sheet
  const [openPopoverArticleId, setOpenPopoverArticleId] = useState<string | null>(null);
  const [surveyOpen, setSurveyOpen] = useState(false);

  // Selected article
  const [activeArticleId, setActiveArticleId] = useState<string | null>(null);
  const [mobileReaderOpen, setMobileReaderOpen] = useState(false);

  // Client AI & LiteRT-LM Config (Auto-Summarize ON by default)
  const [liteRTConfig, setLiteRTConfig] = useState<LiteRTLMConfig>(loadLiteRTConfig);
  const [summarizingId, setSummarizingId] = useState<string | null>(null);
  const [summaryNotice, setSummaryNotice] = useState<string | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [fetchingFullTextId, setFetchingFullTextId] = useState<string | null>(null);
  const [fullTextNotice, setFullTextNotice] = useState<string | null>(null);
  const [translatingId, setTranslatingId] = useState<string | null>(null);
  const [translationNotice, setTranslationNotice] = useState<string | null>(null);
  const [translationError, setTranslationError] = useState<string | null>(null);

  // Discover / Add RSS or AI Dynamic Webpage form
  const [feedUrlInput, setFeedUrlInput] = useState('');
  const [feedNameInput, setFeedNameInput] = useState('');
  const [feedModeInput, setFeedModeInput] = useState<FetchMode>('html-auto');
  const [fetchFullInput, setFetchFullInput] = useState(true);
  const [addingFeed, setAddingFeed] = useState(false);
  const [addFeedMsg, setAddFeedMsg] = useState<string | null>(null);

  // Chat & Vision states
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatContextArticle, setChatContextArticle] = useState<Article | null>(null);
  const [visionRecords, setVisionRecords] = useState<ImageAnalysisRecord[]>([]);

  const updateThemeMode = useCallback((next: ClientThemeMode) => {
    setThemeMode(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage error
    }
    try {
      (window as Window & { AndroidSystemUi?: { setThemeMode?: (m: string) => void } })
        .AndroidSystemUi?.setThemeMode?.(next);
    } catch {
      // Ignore bridge issues
    }
  }, []);

  useEffect(() => {
    try {
      (window as Window & { AndroidSystemUi?: { setThemeMode?: (m: string) => void } })
        .AndroidSystemUi?.setThemeMode?.(themeMode);
    } catch {
      // Ignore bridge issues
    }
  }, [themeMode]);

  const updateLiteRTConfig = useCallback((next: LiteRTLMConfig) => {
    setLiteRTConfig(next);
    try {
      localStorage.setItem(LITERT_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
  }, []);

  const showRefreshBanner = useCallback((msg: string) => {
    setRefreshBanner(msg);
    window.setTimeout(() => {
      setRefreshBanner((curr) => (curr === msg ? null : curr));
    }, 4500);
  }, []);

  const loadFeedFromServer = useCallback(async (targetUserId: string) => {
    setLoadingFeed(true);
    setFeedError(null);
    setOfflineFallbackActive(false);
    try {
      const [feedData, recData] = await Promise.all([
        fetchClientFeed(targetUserId),
        fetchRecommendedSources(targetUserId).catch(() => ({
          userId: targetUserId,
          recommendedSources: [],
        })),
      ]);
      setRankedArticles((prev) => mergeRankedArticlesSafely(prev, feedData.rankedArticles));
      setSubscriptions(feedData.subscriptions);
      setCloudPolicy(feedData.cloudPolicy);
      setRecommendedSources(recData.recommendedSources);
      // Silently cache loaded articles in background for seamless offline access
      setOfflineCache((prev) =>
        cacheArticlesBatch(
          feedData.rankedArticles.map((r) => r.article),
          prev,
        ),
      );
      if (feedData.rankedArticles.length > 0) {
        setActiveArticleId((prev) => prev || feedData.rankedArticles[0].article.id);
      }
    } catch (err) {
      const cachedList = Object.values(loadOfflineCache());
      if (cachedList.length > 0) {
        setOfflineFallbackActive(true);
        setRankedArticles(
          cachedList.map((c) => ({
            article: c.article,
            finalScore: 0.85,
            breakdown: {
              contentRelevance: 0.85,
              freshness: 0.8,
              explorationBonus: 0,
              qualityPrior: 0.85,
              readPenalty: 0,
              mmrPenalty: 0,
            },
            reason: '来自设备本地离线缓存',
          })),
        );
      } else {
        setFeedError(err instanceof Error ? err.message : '加载服务端推荐流失败');
      }
    } finally {
      setLoadingFeed(false);
    }
  }, []);

  const handleActiveRefresh = useCallback(
    async (force: boolean, silentWhenUpToDate = false) => {
      if (refreshingSubs) return;
      setRefreshingSubs(true);
      setOfflineFallbackActive(false);
      try {
        const res = await refreshClientSubscriptions(activeUserId, {
          force,
          sourceId: selectedSourceId || undefined,
        });
        lastRefreshAtRef.current = Date.now();
        setRankedArticles((prev) => mergeRankedArticlesSafely(prev, res.rankedArticles));
        setSubscriptions(res.subscriptions);
        setOfflineCache((prev) =>
          cacheArticlesBatch(
            res.rankedArticles.map((r) => r.article),
            prev,
          ),
        );
        if (res.newArticlesCount > 0) {
          showRefreshBanner(
            `已重置推荐排序并检查 ${res.checkedSources} 个订阅源，发现 ${res.newArticlesCount} 篇新内容`,
          );
        } else if (!silentWhenUpToDate) {
          showRefreshBanner(res.message || '已按最新时效重置推荐排序，订阅源均为最新内容');
        }
      } catch (err) {
        if (force) {
          showRefreshBanner(
            err instanceof Error ? err.message : '检查订阅更新失败，请稍后重试',
          );
        }
      } finally {
        setRefreshingSubs(false);
      }
    },
    [activeUserId, selectedSourceId, refreshingSubs, showRefreshBanner],
  );

  useEffect(() => {
    void loadFeedFromServer(activeUserId);
  }, [activeUserId, loadFeedFromServer]);

  // Automatically check subscriptions for new articles when entering the client
  useEffect(() => {
    if (loadingFeed) return;
    if (liteRTConfig.autoCheckOnLaunch === false) return;
    if (autoCheckedUserRef.current === activeUserId) return;
    autoCheckedUserRef.current = activeUserId;
    const timer = window.setTimeout(() => {
      void handleActiveRefresh(false, false);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [loadingFeed, activeUserId, liteRTConfig.autoCheckOnLaunch, handleActiveRefresh]);

  // Re-check gently when returning to the app after 5+ minutes
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (liteRTConfig.autoCheckOnLaunch === false) return;
      if (Date.now() - lastRefreshAtRef.current < 5 * 60_000) return;
      void handleActiveRefresh(false, true);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [liteRTConfig.autoCheckOnLaunch, handleActiveRefresh]);

  const PULL_THRESHOLD = 56;

  const handleFeedTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (refreshingSubs) return;
    const container = feedScrollRef.current;
    const scrollTop = container ? container.scrollTop : window.scrollY;
    if (scrollTop <= 2 && e.touches.length === 1) {
      touchStartYRef.current = e.touches[0].clientY;
    } else {
      touchStartYRef.current = null;
    }
  };

  const handleFeedTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (touchStartYRef.current === null || refreshingSubs) return;
    const deltaY = e.touches[0].clientY - touchStartYRef.current;
    if (deltaY > 0) {
      // Smooth rubber-band resistance
      setPullDistance(Math.min(84, Math.round(deltaY * 0.48)));
    } else {
      setPullDistance(0);
    }
  };

  const handleFeedTouchEnd = () => {
    if (touchStartYRef.current === null) return;
    const shouldRefresh = pullDistance >= PULL_THRESHOLD;
    touchStartYRef.current = null;
    setPullDistance(0);
    if (shouldRefresh) {
      void handleActiveRefresh(true, false);
    }
  };

  useEffect(() => {
    const isAndroid = Boolean((window as Window & { AndroidUpdater?: unknown }).AndroidUpdater);
    initAnalytics(isAndroid ? 'client-android' : 'client-web');
    void handleCfOAuthCallback().then((cb) => {
      if (cb.handled && cb.error) {
        setFeedError(cb.error);
      }
    });
    const unsub = onCfAuthStateChange((nextUser) => {
      setUser(nextUser);
      if (nextUser) {
        const uid = nextUser.email.toLowerCase() === 'gansxxzhgo@gmail.com' ? DEFAULT_USER_ID : nextUser.id;
        const displayName =
          typeof nextUser.user_metadata?.full_name === 'string'
            ? nextUser.user_metadata.full_name
            : nextUser.email;
        setActiveUserId(uid);
        identifyUser(nextUser.email, { display_name: displayName, surface: isAndroid ? 'client-android' : 'client-web' });
        void syncClientUserToServer({
          id: uid,
          displayName,
          email: nextUser.email,
        }).catch(() => undefined);
        void loadFeedFromServer(uid);
      } else {
        resetAnalyticsIdentity();
        setActiveUserId(DEFAULT_USER_ID);
      }
    });
    return () => unsub();
  }, [loadFeedFromServer]);

  const allArticles = useMemo(() => rankedArticles.map((r) => r.article), [rankedArticles]);

  const activeArticle: Article | null = useMemo(
    () =>
      allArticles.find((a) => a.id === activeArticleId) ??
      (activeArticleId ? offlineCache[activeArticleId]?.article : undefined) ??
      allArticles[0] ??
      null,
    [allArticles, activeArticleId, offlineCache],
  );

  const categories = useMemo(() => {
    const set = new Set<string>(['全部']);
    for (const r of rankedArticles) {
      if (r.article.category) set.add(r.article.category);
    }
    return Array.from(set);
  }, [rankedArticles]);

  // Navigation history for Android right-swipe / system back gesture
  const navHistoryRef = useRef<NavigationSnapshot[]>([]);
  const navSnapshotRef = useRef<NavigationSnapshot>({
    bottomTab: 'home',
    contentMode: 'articles',
    selectedSourceId: null,
    selectedCategory: '全部',
    activeTagFilter: null,
    mobileReaderOpen: false,
  });
  const overlaysRef = useRef({ surveyOpen: false, popoverOpen: false, categoryMenuOpen: false });

  useEffect(() => {
    navSnapshotRef.current = {
      bottomTab,
      contentMode,
      selectedSourceId,
      selectedCategory,
      activeTagFilter,
      mobileReaderOpen,
    };
  }, [bottomTab, contentMode, selectedSourceId, selectedCategory, activeTagFilter, mobileReaderOpen]);

  useEffect(() => {
    overlaysRef.current = {
      surveyOpen,
      popoverOpen: openPopoverArticleId !== null,
      categoryMenuOpen: showCategoryMenu,
    };
  }, [surveyOpen, openPopoverArticleId, showCategoryMenu]);

  const applyNavigationSnapshot = useCallback((next: NavigationSnapshot) => {
    setBottomTab(next.bottomTab);
    setContentMode(next.contentMode);
    setSelectedSourceId(next.selectedSourceId);
    setSelectedCategory(next.selectedCategory);
    setActiveTagFilter(next.activeTagFilter);
    setMobileReaderOpen(next.mobileReaderOpen);
  }, []);

  const recordBeforeNavigate = useCallback(
    (nextPartial: Partial<NavigationSnapshot>) => {
      const current = navSnapshotRef.current;
      const target: NavigationSnapshot = { ...current, ...nextPartial };
      if (!snapshotsEqual(current, target)) {
        navHistoryRef.current = pushNavigationHistory(navHistoryRef.current, current);
      }
    },
    [],
  );

  const handleNavigateBack = useCallback((): boolean => {
    const resolution = resolveBackNavigation(
      navSnapshotRef.current,
      overlaysRef.current,
      navHistoryRef.current,
    );
    if (resolution.action === 'close-survey') {
      setSurveyOpen(false);
      return true;
    }
    if (resolution.action === 'close-popover') {
      setOpenPopoverArticleId(null);
      return true;
    }
    if (resolution.action === 'close-category-menu') {
      setShowCategoryMenu(false);
      return true;
    }
    if (resolution.action === 'restore-snapshot') {
      navHistoryRef.current = resolution.nextHistory;
      applyNavigationSnapshot(resolution.nextState);
      return true;
    }
    return false;
  }, [applyNavigationSnapshot]);

  useEffect(() => {
    window.__foliostreamHandleBack = handleNavigateBack;
    return () => {
      if (window.__foliostreamHandleBack === handleNavigateBack) {
        delete window.__foliostreamHandleBack;
      }
    };
  }, [handleNavigateBack]);

  const handleSelectTagCloudFilter = useCallback((next: ActiveTagFilter | null) => {
    const nextCategory = next?.kind === 'category' ? next.label : '全部';
    const nextMode =
      contentMode !== 'articles' && contentMode !== 'social' && contentMode !== 'video'
        ? 'articles'
        : contentMode;
    recordBeforeNavigate({
      activeTagFilter: next,
      selectedCategory: nextCategory,
      bottomTab: 'home',
      contentMode: nextMode,
    });
    setActiveTagFilter(next);
    setShowCategoryMenu(false);
    setSelectedCategory(nextCategory);
    setBottomTab('home');
    if (nextMode !== contentMode) {
      setContentMode(nextMode);
    }
  }, [contentMode, recordBeforeNavigate]);

  const filteredFeed = useMemo(() => {
    return rankedArticles.filter(({ article }) => {
      if (unreadOnly && article.read) return false;
      if (selectedCategory !== '全部' && article.category !== selectedCategory) return false;
      if (activeTagFilter && !matchesArticleTagFilter(article, activeTagFilter)) return false;
      if (selectedSourceId && article.sourceId !== selectedSourceId) return false;
      if (contentMode === 'social' && article.sourceType !== 'social') return false;
      if (contentMode === 'video' && !(article.sourceType === 'video' || article.videoMeta)) {
        return false;
      }
      if (
        contentMode === 'articles' &&
        (article.sourceType === 'video' || article.videoMeta?.metadataOnly)
      ) {
        return false;
      }
      return true;
    });
  }, [rankedArticles, unreadOnly, selectedCategory, activeTagFilter, selectedSourceId, contentMode]);

  // Hero Core Recommendation Spotlight (Top 1 primary + 2 secondary visual picks)
  const showHeroSpotlight =
    bottomTab === 'home' &&
    contentMode === 'articles' &&
    !selectedSourceId &&
    selectedCategory === '全部' &&
    !activeTagFilter &&
    filteredFeed.length > 0;

  const heroPrimary = useMemo(() => {
    if (!showHeroSpotlight) return null;
    const unreadFeed = filteredFeed.filter((r) => !r.article.read);
    const pool = unreadFeed.length > 0 ? unreadFeed : filteredFeed;
    return pool.find((r) => r.article.coverImage) ?? pool[0];
  }, [showHeroSpotlight, filteredFeed]);

  const heroSecondary = useMemo(() => {
    if (!showHeroSpotlight || !heroPrimary) return [];
    return filteredFeed
      .filter((r) => r.article.id !== heroPrimary.article.id)
      .slice(0, 2);
  }, [showHeroSpotlight, filteredFeed, heroPrimary]);

  const unreadCount = useMemo(
    () => rankedArticles.filter((r) => !r.article.read).length,
    [rankedArticles],
  );

  const reportEvent = useCallback(
    async (article: Article, eventType: InteractionType) => {
      try {
        trackEvent('article_' + eventType, { article_id: article.id, category: article.category });
      const res = await postClientEvent(article.id, eventType, activeUserId);
        // Merge safely so an in-flight/earlier event response can NEVER revert freshly fetched full text
        setRankedArticles((prev) => mergeRankedArticlesSafely(prev, res.rankedArticles));
      } catch {
        // Keep UI responsive offline
      }
    },
    [activeUserId],
  );

  const handleOpenArticle = useCallback(
    (article: Article) => {
      recordBeforeNavigate({ mobileReaderOpen: true });
      setActiveArticleId(article.id);
      setMobileReaderOpen(true);
      setShowCategoryMenu(false);
      setOpenPopoverArticleId(null);
      setSummaryError(null);
      setSummaryNotice(null);
      setFullTextNotice(null);
      setTranslationNotice(null);
      setTranslationError(null);
      setOfflineCache((prev) => cacheArticleOffline(article, prev));
      void reportEvent(article, 'view');
      if (!article.read) {
        setRankedArticles((prev) =>
          patchArticleInRankedList(prev, article.id, (curr) => ({ ...curr, read: true })),
        );
        void markClientArticleRead(article.id, true, activeUserId);
      }
    },
    [recordBeforeNavigate, reportEvent, activeUserId],
  );

  const handleToggleRead = useCallback(
    async (article: Article) => {
      const nextRead = !article.read;
      setOpenPopoverArticleId(null);
      setRankedArticles((prev) =>
        patchArticleInRankedList(prev, article.id, (curr) => ({ ...curr, read: nextRead })),
      );
      try {
        await markClientArticleRead(article.id, nextRead, activeUserId);
      } catch {
        // Ignore offline
      }
    },
    [activeUserId],
  );

  const handleMarkAllRead = useCallback(async () => {
    setRankedArticles((prev) =>
      prev.map((r) =>
        !selectedSourceId || r.article.sourceId === selectedSourceId
          ? { ...r, article: { ...r.article, read: true } }
          : r,
      ),
    );
    try {
      const res = await markAllClientArticlesRead(activeUserId, selectedSourceId ?? undefined);
      setRankedArticles((prev) => mergeRankedArticlesSafely(prev, res.rankedArticles));
    } catch {
      // Ignore offline
    }
  }, [selectedSourceId, activeUserId]);

  const handleBookmark = useCallback(
    async (article: Article) => {
      const nextBookmarked = !article.bookmarked;
      setOpenPopoverArticleId(null);
      let latestForCloud: Article = { ...article, bookmarked: nextBookmarked };
      setRankedArticles((prev) =>
        patchArticleInRankedList(prev, article.id, (curr) => {
          latestForCloud = { ...curr, bookmarked: nextBookmarked };
          return latestForCloud;
        }),
      );
      void reportEvent(article, 'bookmark');
    },
    [reportEvent, user],
  );

  const handleLike = useCallback(
    async (article: Article) => {
      const nextLiked = !article.liked;
      let latestForCloud: Article = { ...article, liked: nextLiked };
      setRankedArticles((prev) =>
        patchArticleInRankedList(prev, article.id, (curr) => {
          latestForCloud = { ...curr, liked: nextLiked };
          return latestForCloud;
        }),
      );
      void reportEvent(article, 'like');
    },
    [reportEvent, user],
  );

  const handleDismiss = useCallback(
    async (article: Article) => {
      setRankedArticles((prev) => prev.filter((r) => r.article.id !== article.id));
      setMobileReaderOpen(false);
      void reportEvent(article, 'dismiss');
    },
    [reportEvent],
  );

  const handleFetchFullText = useCallback(
    async (article: Article) => {
      setFetchingFullTextId(article.id);
      setFullTextNotice(null);
      try {
        const res = await fetchArticleFullText(article.id, activeUserId);
        let mergedForCache: Article = res.article;
        setRankedArticles((prev) =>
          patchArticleInRankedList(prev, article.id, (curr) => {
            mergedForCache = mergeArticlePreservingFullText(curr, {
              ...res.article,
              read: curr.read || res.article.read,
            });
            return mergedForCache;
          }),
        );
        setOfflineCache((prev) => cacheArticleOffline(mergedForCache, prev));
        setFullTextNotice(`已成功抓取并提取完整正文（共 ${res.paragraphsCount} 段），已标记「已抓取原文」。`);
      } catch (err) {
        setFullTextNotice(
          err instanceof Error ? err.message : '抓取原文正文失败，源站可能限制了自动化访问。',
        );
      } finally {
        setFetchingFullTextId(null);
      }
    },
    [activeUserId],
  );

  const handleTranslateArticle = useCallback(
    async (article: Article, targetLang: TranslationTargetLang) => {
      setTranslatingId(article.id);
      setTranslationNotice(null);
      setTranslationError(null);
      try {
        let translation;
        if (liteRTConfig.preferredEngine === 'gemini') {
          translation = await translateArticleViaCloudGemini(article, {
            targetLang,
            userId: activeUserId,
          });
        } else {
          try {
            translation = await translateWithLiteRTLM(article, targetLang, liteRTConfig);
            await saveClientArticleTranslation(article.id, translation, activeUserId).catch(
              () => undefined,
            );
          } catch (localErr) {
            const localMsg = localErr instanceof Error ? localErr.message : '';
            if (
              localMsg.startsWith('LITERT_UNAVAILABLE') &&
              liteRTConfig.allowCloudFallback &&
              cloudPolicy.enableCloudFallback
            ) {
              setTranslationNotice('端侧 LiteRT-LM 未连接，已自动经服务端安全通道调用云端 Gemini 完成翻译。');
              translation = await translateArticleViaCloudGemini(article, {
                targetLang,
                userId: activeUserId,
              });
            } else {
              throw localErr;
            }
          }
        }

        let latestForCache: Article = { ...article, translation };
        setRankedArticles((prev) =>
          patchArticleInRankedList(prev, article.id, (curr) => {
            latestForCache = { ...curr, translation };
            return latestForCache;
          }),
        );
        setOfflineCache((prev) => cacheArticleOffline(latestForCache, prev));
      } catch (err) {
        setTranslationError(err instanceof Error ? err.message : '翻译文章失败，请稍后重试。');
      } finally {
        setTranslatingId(null);
      }
    },
    [liteRTConfig, cloudPolicy.enableCloudFallback, activeUserId],
  );

  const handleRunSummary = useCallback(
    async (article: Article, mode: 'litert' | 'cloud' | 'auto') => {
      setSummarizingId(article.id);
      setSummaryError(null);
      setSummaryNotice(null);

      try {
        let result;
        const shouldUseCloudDirect =
          mode === 'cloud' || (mode === 'auto' && liteRTConfig.preferredEngine === 'gemini');

        if (shouldUseCloudDirect) {
          result = await summarizeViaCloudGemini(article, {
            userId: activeUserId,
          });
        } else {
          try {
            result = await summarizeWithLiteRTLM(article, liteRTConfig);
            await saveClientArticleSummary(article.id, result, activeUserId).catch(() => undefined);
          } catch (localErr) {
            const localMsg = localErr instanceof Error ? localErr.message : '';
            if (
              (mode === 'auto' || localMsg.startsWith('LITERT_UNAVAILABLE')) &&
              liteRTConfig.allowCloudFallback &&
              cloudPolicy.enableCloudFallback
            ) {
              setSummaryNotice(
                '当前浏览器未挂载 Android 原生 LiteRT-LM 运行时，已自动经服务端调度云端 Gemini 完成摘要。',
              );
              result = await summarizeViaCloudGemini(article, {
                userId: activeUserId,
              });
            } else {
              throw localErr;
            }
          }
        }

        // Patch onto latest `curr` inside state so a stale closure NEVER overwrites newly fetched full text
        let latestMerged: Article = {
          ...article,
          category: result.category || article.category,
          tags: result.tags.length > 0 ? result.tags : article.tags,
          aiSummary: result,
        };
        setRankedArticles((prev) =>
          patchArticleInRankedList(prev, article.id, (curr) => {
            latestMerged = {
              ...curr,
              category: result.category || curr.category,
              tags: result.tags.length > 0 ? result.tags : curr.tags,
              aiSummary: result,
            };
            return latestMerged;
          }),
        );
        // Silently cache updated article & summary in the background
        setOfflineCache((prev) => cacheArticleOffline(latestMerged, prev));
      } catch (err) {
        setSummaryError(err instanceof Error ? err.message : '生成摘要失败，请检查模型配置。');
      } finally {
        setSummarizingId(null);
      }
    },
    [liteRTConfig, cloudPolicy.enableCloudFallback, user, activeUserId],
  );

  const handleAddFeed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!feedUrlInput.trim()) return;
    setAddingFeed(true);
    setAddFeedMsg(null);
    try {
      const res = await addFeedSubscriptionOnServer({
        url: feedUrlInput.trim(),
        name: feedNameInput.trim() || undefined,
        fetchMode: feedModeInput,
        fetchFullContent: fetchFullInput,
        userId: activeUserId,
      });
      setRankedArticles((prev) => mergeRankedArticlesSafely(prev, res.rankedArticles));
      setSubscriptions(res.subscriptions);
      if (res.recommendedSources) setRecommendedSources(res.recommendedSources);
      setFeedUrlInput('');
      setFeedNameInput('');
      setAddFeedMsg(
        res.statusMessage ||
          `已成功订阅「${res.subscription.name}」，导入 ${res.addedArticlesCount} 篇文章。`,
      );
    } catch (err) {
      setAddFeedMsg(err instanceof Error ? err.message : '添加订阅源失败');
    } finally {
      setAddingFeed(false);
    }
  };

  const handleSubscribeRecommended = async (rec: RecommendedSource) => {
    setSubscribingRecId(rec.id);
    setRecBannerMsg(null);
    try {
      const res = await addFeedSubscriptionOnServer({
        url: rec.url,
        name: rec.name,
        sourceType: rec.sourceType,
        category: rec.category,
        fetchMode: rec.fetchMode,
        fetchFullContent: rec.sourceType !== 'video',
        userId: activeUserId,
      });
      setRankedArticles((prev) => mergeRankedArticlesSafely(prev, res.rankedArticles));
      setSubscriptions(res.subscriptions);
      if (res.recommendedSources) {
        setRecommendedSources(res.recommendedSources);
      } else {
        setRecommendedSources((prev) => prev.filter((item) => item.id !== rec.id));
      }
      setRecBannerMsg(
        `已订阅「${rec.name}」（新增 ${res.addedArticlesCount} 篇，${
          rec.sourceType === 'video'
            ? '视频仅元信息模式'
            : res.effectiveMode === 'ai-dynamic'
              ? 'AI 动态增量模式'
              : 'RSS 全文模式'
        }）。`,
      );
    } catch (err) {
      setRecBannerMsg(
        `订阅「${rec.name}」失败：${err instanceof Error ? err.message : '网络访问受限'}`,
      );
    } finally {
      setSubscribingRecId(null);
    }
  };

  const handleSaveVisionAsArticle = async (rec: ImageAnalysisRecord) => {
    try {
      const res = await archiveVisionArticleToServer(
        {
          id: `art-vision-${Date.now()}`,
          sourceId: 'vision-archive',
          sourceName: '图文识图归档',
          sourceType: 'blog',
          title: rec.title,
          url: '',
          author: 'Gemini 4 Neon 视觉解析',
          publishedAt: rec.createdAt,
          excerpt: rec.summary,
          content: rec.detailedAnalysis,
          category: rec.category,
          tags: rec.tags,
          readMinutes: 3,
          coverImage: rec.previewUrl,
          aiSummary: {
            summary: rec.summary,
            keyPoints: rec.keyInsights,
            category: rec.category,
            tags: rec.tags,
            qualityScore: 90,
            sentiment: '客观深度',
            engineUsed: 'gemini',
            modelName: 'gemini-4-neon',
            runtimeLabel: 'Cloud Gemini Vision',
            generatedAt: rec.createdAt,
          },
        },
        activeUserId,
      );
      setRankedArticles((prev) => mergeRankedArticlesSafely(prev, res.rankedArticles));
    } catch {
      // Ignore archive error
    }
  };

  const handleSignIn = () => {
    recordBeforeNavigate({ bottomTab: 'settings' });
    setBottomTab('settings');
  };

  const handleSignOut = async () => {
    setAuthLoading(true);
    try {
      trackEvent('client_logout');
      await signOutFromCfAuth();
    } finally {
      setAuthLoading(false);
    }
  };

  const topTitle =
    bottomTab === 'home'
      ? contentMode === 'chat'
        ? 'AI 研读'
        : contentMode === 'vision'
          ? '识图'
          : activeTagFilter
            ? activeTagFilter.label
            : selectedSourceId
              ? subscriptions.find((s) => s.id === selectedSourceId)?.name || '文章'
              : contentMode === 'video'
                ? '视频'
                : contentMode === 'social'
                  ? '社交'
                  : selectedCategory === '全部'
                    ? '文章'
                    : selectedCategory
      : bottomTab === 'subscriptions'
        ? '订阅'
        : bottomTab === 'discover'
          ? '发现'
          : '设置';

  // Theme tokens
  const appBg = isDark ? 'bg-black text-white' : 'bg-[#F7F7F8] text-slate-900';
  const railBg = isDark
    ? 'bg-[#09090B] border-white/[0.08]'
    : 'bg-white border-slate-200';
  const headerBg = isDark
    ? 'bg-black/95 border-white/[0.06]'
    : 'bg-white/95 border-slate-200';
  const borderCol = isDark ? 'border-white/[0.08]' : 'border-slate-200';
  const divideCol = isDark ? 'divide-white/[0.08]' : 'divide-slate-200';
  const cardBg = isDark
    ? 'bg-[#141416] border-white/[0.08]'
    : 'bg-white border-slate-200';
  const subtleSurface = isDark
    ? 'bg-[#1C1C1E] hover:bg-[#2C2C2E] text-[#A1A1AA] hover:text-white'
    : 'bg-slate-100 hover:bg-slate-200 text-slate-600 hover:text-slate-900';
  const mutedText = isDark ? 'text-[#8E8E93]' : 'text-slate-500';
  const primaryText = isDark ? 'text-white' : 'text-slate-900';

  return (
    <div className={`min-h-screen flex flex-col lg:flex-row transition-colors ${appBg}`}>
      {/* Desktop Left Navigation Rail (lg+) */}
      <aside className={`hidden lg:flex lg:w-60 xl:w-64 shrink-0 flex-col border-r h-screen sticky top-0 ${railBg}`}>
        <div className={`h-14 px-5 flex items-center justify-between border-b ${borderCol}`}>
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-[#FF5C00] flex items-center justify-center text-xs font-bold text-white">
              墨
            </div>
            <span className={`font-semibold text-sm tracking-tight ${primaryText}`}>墨流 Folio</span>
          </div>
          <span className={`text-[11px] font-mono ${mutedText}`}>Android</span>
        </div>

        <nav className="p-3 space-y-1 flex-1 overflow-y-auto" aria-label="客户端主导航">
          {[
            { id: 'home' as const, label: '首页', icon: Home, badge: unreadCount },
            { id: 'subscriptions' as const, label: '订阅', icon: Layers, badge: subscriptions.length },
            { id: 'discover' as const, label: '发现', icon: Search, badge: undefined },
            { id: 'settings' as const, label: '设置', icon: Settings, badge: undefined },
          ].map((item) => {
            const Icon = item.icon;
            const active = bottomTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  const nextSourceId = item.id === 'home' ? null : selectedSourceId;
                  recordBeforeNavigate({ bottomTab: item.id, selectedSourceId: nextSourceId });
                  setBottomTab(item.id);
                  if (item.id === 'home') setSelectedSourceId(null);
                }}
                className={`w-full flex items-center justify-between px-3.5 h-11 rounded-xl text-sm font-medium transition-colors ${
                  active
                    ? 'bg-[#FF5C00] text-white'
                    : isDark
                      ? 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.05]'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="w-4 h-4" />
                  <span>{item.label}</span>
                </span>
                {typeof item.badge === 'number' && item.badge > 0 && (
                  <span className={`text-xs font-mono tabular-nums ${active ? 'text-white/90' : mutedText}`}>
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}

          <div className={`pt-4 mt-4 border-t space-y-1 ${borderCol}`}>
            <p className={`px-3.5 pb-1 text-[11px] font-medium ${mutedText}`}>订阅源直达</p>
            {subscriptions.slice(0, 8).map((sub) => {
              const badge = getSourceBadge(sub.name, sub.sourceType);
              const isSelected = selectedSourceId === sub.id && bottomTab === 'home';
              return (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => {
                    const nextSourceId = isSelected ? null : sub.id;
                    const nextMode =
                      sub.sourceType === 'video'
                        ? 'video'
                        : sub.sourceType === 'social'
                          ? 'social'
                          : 'articles';
                    recordBeforeNavigate({
                      selectedSourceId: nextSourceId,
                      bottomTab: 'home',
                      contentMode: nextMode,
                    });
                    setSelectedSourceId(nextSourceId);
                    setBottomTab('home');
                    setContentMode(nextMode);
                  }}
                  className={`w-full flex items-center gap-2.5 px-3.5 py-2 rounded-xl text-xs transition-colors ${
                    isSelected
                      ? isDark
                        ? 'bg-[#1C1C1E] text-white font-medium'
                        : 'bg-slate-100 text-slate-900 font-medium'
                      : isDark
                        ? 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.04]'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                  }`}
                >
                  <span
                    className={`w-5 h-5 rounded-md text-[10px] font-bold flex items-center justify-center shrink-0 ${badge.bgClass}`}
                  >
                    {badge.letter}
                  </span>
                  <span className="truncate">{sub.name}</span>
                </button>
              );
            })}
          </div>

          {/* Interactive Weighted Category & Tag Cloud in Desktop Sidebar */}
          <TagCloudBar
            theme={themeMode}
            articles={allArticles}
            activeFilter={activeTagFilter}
            onSelectFilter={handleSelectTagCloudFilter}
            variant="sidebar"
          />
        </nav>

        {/* Bottom Survey & Decoupled Server Web Admin Console Entry */}
        <div className={`p-3 border-t space-y-2 ${borderCol}`}>
          <button
            type="button"
            data-testid="sidebar-open-survey-btn"
            onClick={() => setSurveyOpen(true)}
            className={`w-full flex items-center justify-center gap-2 h-10 rounded-xl border text-xs font-medium transition-colors ${
              isDark
                ? 'bg-[#141416] hover:bg-[#1C1C1E] border-white/10 text-white'
                : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-900'
            }`}
          >
            <MessageSquarePlus className="w-3.5 h-3.5 text-[#FF5C00]" />
            <span>提出新需求 / 反馈</span>
          </button>
          <button
            type="button"
            onClick={onOpenAdminConsole}
            className={`w-full flex items-center justify-center gap-2 h-10 rounded-xl border text-xs font-medium transition-colors ${
              isDark
                ? 'bg-[#1C1C1E] hover:bg-[#2C2C2E] border-white/10 text-white'
                : 'bg-slate-900 hover:bg-slate-800 border-slate-900 text-white'
            }`}
          >
            <Server className="w-3.5 h-3.5 text-[#FF5C00]" />
            <span>服务端 Web 管理面板</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Folo Android Top Bar (h-14) */}
        <header className={`sticky top-0 z-30 h-14 px-4 backdrop-blur-md border-b flex items-center justify-between gap-3 ${headerBg}`}>
          {/* Left Avatar Circle */}
          <button
            type="button"
            onClick={() => {
              recordBeforeNavigate({ bottomTab: 'settings' });
              setBottomTab('settings');
            }}
            aria-label="个人账号与设置"
            className={`w-9 h-9 rounded-full border flex items-center justify-center text-xs font-semibold shrink-0 overflow-hidden ${
              isDark
                ? 'bg-[#242426] border-white/10 text-white'
                : 'bg-slate-100 border-slate-200 text-slate-900'
            }`}
          >
            <span>{(typeof user?.user_metadata?.full_name === 'string' && user.user_metadata.full_name.slice(0, 1)) || user?.email?.slice(0, 1)?.toUpperCase() || '墨'}</span>
          </button>

          {/* Center Title Dropdown ("文章 ⌄") */}
          <div className="relative">
            <button
              type="button"
              onClick={() => bottomTab === 'home' && setShowCategoryMenu((v) => !v)}
              className={`inline-flex items-center gap-1.5 text-base font-semibold px-2 py-1 rounded-lg ${primaryText} ${
                isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-slate-100'
              }`}
            >
              <span className="truncate max-w-[170px]">{topTitle}</span>
              {bottomTab === 'home' && <ChevronDown className={`w-4 h-4 ${mutedText}`} />}
            </button>

            {showCategoryMenu && bottomTab === 'home' && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setShowCategoryMenu(false)} />
                <div
                  className={`absolute left-1/2 -translate-x-1/2 top-11 z-40 w-44 rounded-2xl border py-1.5 shadow-2xl ${
                    isDark ? 'bg-[#1C1C1E] border-white/10' : 'bg-white border-slate-200'
                  }`}
                >
                  {categories.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => {
                        const nextTag = cat === '全部' ? null : ({ kind: 'category', label: cat } as ActiveTagFilter);
                        recordBeforeNavigate({
                          selectedCategory: cat,
                          activeTagFilter: nextTag,
                          selectedSourceId: null,
                        });
                        setSelectedCategory(cat);
                        setActiveTagFilter(nextTag);
                        setSelectedSourceId(null);
                        setShowCategoryMenu(false);
                      }}
                      className={`w-full text-left px-4 py-2.5 text-xs flex items-center justify-between ${
                        selectedCategory === cat && !selectedSourceId
                          ? 'text-[#FF5C00] font-semibold'
                          : isDark
                            ? 'text-[#E5E5EA] hover:bg-white/[0.05]'
                            : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span>{cat}</span>
                      {selectedCategory === cat && !selectedSourceId && <Check className="w-3.5 h-3.5" />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          {/* Right Action Icons: Feedback Survey + Light/Dark Theme + Unread Toggle + Mark All Read */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              data-testid="header-open-survey-btn"
              onClick={() => setSurveyOpen(true)}
              aria-label="提出新需求或反馈"
              title="提出新需求 / 反馈"
              className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
                isDark ? 'text-white/90 hover:bg-white/10' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <MessageSquarePlus className="w-4 h-4 text-[#FF5C00]" />
            </button>

            <button
              type="button"
              onClick={() => updateThemeMode(isDark ? 'light' : 'dark')}
              aria-label={isDark ? '切换浅色模式' : '切换深色 OLED 模式'}
              title={isDark ? '切换浅色模式' : '切换深色 OLED 模式'}
              className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
                isDark ? 'text-white/90 hover:bg-white/10' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => setUnreadOnly((v) => !v)}
              aria-label={unreadOnly ? '显示全部文章' : '仅看未读'}
              title={unreadOnly ? '当前仅看未读，点击显示全部' : '仅看未读'}
              className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
                unreadOnly
                  ? 'bg-[#FF5C00]/20 text-[#FF5C00]'
                  : isDark
                    ? 'text-white/90 hover:bg-white/10'
                    : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Circle className={`w-5 h-5 ${unreadOnly ? 'fill-current' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => void handleMarkAllRead()}
              aria-label="全部标为已读"
              title="全部标为已读"
              className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
                isDark ? 'text-white/90 hover:bg-white/10' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <CheckCheck className="w-5 h-5" />
            </button>
          </div>
        </header>

        {/* Body Content */}
        <main className="flex-1 pb-20 lg:pb-0">
          {bottomTab === 'home' && (
            <div className="lg:grid lg:grid-cols-12 lg:h-[calc(100vh-56px)]">
              {/* Feed Stream Column with Pull-to-Refresh */}
              <div
                ref={feedScrollRef}
                onTouchStart={handleFeedTouchStart}
                onTouchMove={handleFeedTouchMove}
                onTouchEnd={handleFeedTouchEnd}
                className={`${
                  contentMode === 'articles' || contentMode === 'social' || contentMode === 'video'
                    ? `lg:col-span-5 xl:col-span-5 lg:border-r ${borderCol} lg:overflow-y-auto`
                    : 'lg:col-span-12 lg:overflow-y-auto'
                }`}
              >
                {/* Pull-to-Refresh & Active Check Indicator */}
                {(pullDistance > 0 || refreshingSubs) && (
                  <div
                    data-testid="pull-refresh-indicator"
                    style={{ height: refreshingSubs ? 44 : Math.max(28, pullDistance) }}
                    className={`flex items-center justify-center gap-2 text-xs font-medium transition-all overflow-hidden border-b ${borderCol} ${
                      isDark ? 'bg-[#0C0C0E] text-[#A1A1AA]' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {refreshingSubs ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#FF5C00]" />
                        <span>正在重置推荐并检查订阅源更新...</span>
                      </>
                    ) : pullDistance >= PULL_THRESHOLD ? (
                      <>
                        <ArrowDown className="w-3.5 h-3.5 text-[#FF5C00] rotate-180 transition-transform" />
                        <span className="text-[#FF5C00]">松开重置推荐并检查新文章</span>
                      </>
                    ) : (
                      <>
                        <ArrowDown className="w-3.5 h-3.5 transition-transform" />
                        <span>下拉刷新订阅内容</span>
                      </>
                    )}
                  </div>
                )}

                {/* Folo Content-Type Horizontal Switcher Strip (Matches Folo: Articles / Social / Video / Vision / AI Chat) */}
                <div className={`px-4 py-3 flex items-center gap-2 overflow-x-auto no-scrollbar border-b ${borderCol}`}>
                  {[
                    { id: 'articles' as const, label: '文章', icon: FileText },
                    { id: 'social' as const, label: '社交', icon: Users },
                    { id: 'video' as const, label: '视频', icon: Video },
                    { id: 'vision' as const, label: '识图', icon: ImageIcon },
                    { id: 'chat' as const, label: 'AI 研读', icon: MessageSquareText },
                  ].map((tab) => {
                    const Icon = tab.icon;
                    const active = contentMode === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        data-testid={`content-tab-${tab.id}`}
                        onClick={() => {
                          recordBeforeNavigate({ contentMode: tab.id });
                          setContentMode(tab.id);
                        }}
                        aria-label={tab.label}
                        className={
                          active
                            ? 'h-11 px-4 rounded-full bg-[#FF5C00] text-white inline-flex items-center gap-2 text-sm font-semibold shrink-0 transition-colors'
                            : `w-11 h-11 rounded-full inline-flex items-center justify-center shrink-0 transition-colors ${subtleSurface}`
                        }
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        {active && <span className="whitespace-nowrap">{tab.label}</span>}
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    data-testid="client-refresh-btn"
                    disabled={refreshingSubs}
                    onClick={() => void handleActiveRefresh(true, false)}
                    aria-label="检查新订阅文章并重置推荐"
                    title="下拉或点击立即重置推荐排序并检查订阅源更新"
                    className={`ml-auto h-11 px-3.5 rounded-full inline-flex items-center justify-center gap-1.5 shrink-0 text-xs font-medium whitespace-nowrap ${subtleSurface}`}
                  >
                    <RefreshCw
                      className={`w-4 h-4 ${loadingFeed || refreshingSubs ? 'animate-spin text-[#FF5C00]' : ''}`}
                    />
                    <span className="hidden sm:inline">
                      {refreshingSubs ? '检测中' : '刷新'}
                    </span>
                  </button>
                </div>

                {/* Interactive Category & Tag Cloud Bar right below Top Navigation */}
                {(contentMode === 'articles' || contentMode === 'social' || contentMode === 'video') && (
                  <TagCloudBar
                    theme={themeMode}
                    articles={allArticles}
                    activeFilter={activeTagFilter}
                    onSelectFilter={handleSelectTagCloudFilter}
                    variant="top-strip"
                  />
                )}

                {refreshBanner && (
                  <div
                    role="status"
                    data-testid="refresh-status-banner"
                    className={`mx-4 mt-3 px-3.5 py-2 rounded-xl border text-xs flex items-center justify-between gap-2 ${
                      isDark
                        ? 'bg-[#141416] border-[#FF5C00]/30 text-[#E5E5EA]'
                        : 'bg-orange-50/80 border-orange-200 text-slate-800'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <Check className="w-3.5 h-3.5 text-[#FF5C00] shrink-0" />
                      <span>{refreshBanner}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setRefreshBanner(null)}
                      className={`text-[11px] shrink-0 ${mutedText}`}
                    >
                      关闭
                    </button>
                  </div>
                )}

                {offlineFallbackActive && (
                  <div className="mx-4 mt-3 px-3.5 py-2.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-500 text-xs flex items-center gap-2">
                    <WifiOff className="w-4 h-4 shrink-0" />
                    <span>当前处于离线状态，已无缝切换至本地缓存继续阅读。</span>
                  </div>
                )}

                {/* Vision Mode */}
                {contentMode === 'vision' && (
                  <div className="p-4 max-w-5xl mx-auto">
                    <ImageAnalyzerView
                      theme={themeMode}
                      records={visionRecords}
                      onAddRecord={(rec) => setVisionRecords((prev) => [rec, ...prev])}
                      onSaveAsArticle={(rec) => void handleSaveVisionAsArticle(rec)}
                    />
                  </div>
                )}

                {/* Chat Mode */}
                {contentMode === 'chat' && (
                  <div className="p-4 max-w-5xl mx-auto">
                    <GeminiChatPanel
                      theme={themeMode}
                      userId={activeUserId}
                      articles={allArticles}
                      contextArticle={chatContextArticle}
                      onSelectContextArticle={setChatContextArticle}
                      messages={chatMessages}
                      onMessagesChange={setChatMessages}
                    />
                  </div>
                )}

                {/* Hero Featured Core Recommendation Spotlight + Dense Folo List */}
                {(contentMode === 'articles' || contentMode === 'social' || contentMode === 'video') && (
                  <div>
                    {feedError && (
                      <div className="m-4 p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-400">
                        {feedError}
                      </div>
                    )}

                    {/* Core Featured Recommendation Hero Spotlight (Large Visual Card) */}
                    {showHeroSpotlight && heroPrimary && (
                      <section aria-label="核心推荐头条" className={`p-4 border-b ${borderCol} space-y-3`}>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[#FF5C00] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0">
                            <Sparkles className="w-3.5 h-3.5 shrink-0" />
                            <span>为你核心推荐</span>
                          </span>
                          <span className={`text-[11px] font-mono tabular-nums truncate ${mutedText}`}>
                            匹配度 {(heroPrimary.finalScore * 100).toFixed(0)}% · {heroPrimary.reason}
                          </span>
                        </div>

                        {/* Hero Card */}
                        <button
                          type="button"
                          onClick={() => handleOpenArticle(heroPrimary.article)}
                          className="group relative w-full min-h-[250px] sm:min-h-[280px] rounded-2xl overflow-hidden text-left block border border-white/10 bg-[#141416]"
                        >
                          {heroPrimary.article.coverImage ? (
                            <img
                              src={heroPrimary.article.coverImage}
                              alt={heroPrimary.article.title}
                              className="absolute inset-0 w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300"
                            />
                          ) : (
                            <div className="absolute inset-0 bg-gradient-to-br from-[#FF5C00]/40 via-[#1C1C1E] to-black" />
                          )}
                          <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/55 to-black/15" />

                          <div className="relative h-full min-h-[250px] sm:min-h-[280px] p-5 flex flex-col justify-end gap-2">
                            <div className="flex items-center gap-2 text-xs text-white/80">
                              <span className="font-semibold text-[#FF5C00]">
                                {heroPrimary.article.category}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{heroPrimary.article.sourceName}</span>
                              <span aria-hidden="true">·</span>
                              <span>{formatRelativeTimeZh(heroPrimary.article.publishedAt)}</span>
                            </div>

                            <h2 className="text-lg sm:text-xl font-bold text-white leading-snug tracking-tight">
                              {heroPrimary.article.title}
                            </h2>

                            <p className="text-xs sm:text-sm text-white/80 line-clamp-2 leading-relaxed">
                              {heroPrimary.article.aiSummary?.summary || heroPrimary.article.excerpt}
                            </p>

                            <div className="pt-1 flex items-center justify-between text-xs text-white/90">
                              <span className="inline-flex items-center gap-1 font-semibold text-[#FF5C00]">
                                <span>进入深度阅读</span>
                                <ArrowRight className="w-3.5 h-3.5" />
                              </span>
                            </div>
                          </div>
                        </button>

                        {/* 2-Card Visual Secondary Spotlight Strip */}
                        {heroSecondary.length > 0 && (
                          <div className="grid grid-cols-2 gap-2.5">
                            {heroSecondary.map((item) => (
                              <button
                                key={item.article.id}
                                type="button"
                                onClick={() => handleOpenArticle(item.article)}
                                className={`rounded-xl border overflow-hidden text-left flex flex-col transition-colors ${cardBg} hover:border-[#FF5C00]/60`}
                              >
                                <div className="h-24 w-full bg-[#1C1C1E] overflow-hidden relative">
                                  {item.article.coverImage ? (
                                    <img
                                      src={item.article.coverImage}
                                      alt={item.article.title}
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    <div className="w-full h-full bg-gradient-to-br from-[#FF5C00]/25 to-[#1C1C1E] flex items-center justify-center text-xs font-semibold text-white/70">
                                      {item.article.category}
                                    </div>
                                  )}
                                </div>
                                <div className="p-2.5 space-y-1 flex-1 flex flex-col justify-between">
                                  <div className={`text-[10px] truncate ${mutedText}`}>
                                    {item.article.sourceName} · {(item.finalScore * 100).toFixed(0)}%
                                  </div>
                                  <h3 className={`text-xs font-semibold line-clamp-2 leading-snug ${primaryText}`}>
                                    {item.article.title}
                                  </h3>
                                </div>
                              </button>
                            ))}
                          </div>
                        )}
                      </section>
                    )}

                    {/* Dense Folo Article List */}
                    {loadingFeed && filteredFeed.length === 0 ? (
                      <div className={`divide-y ${divideCol}`}>
                        {[1, 2, 3, 4].map((i) => (
                          <div key={i} className="px-4 py-4 space-y-2.5 animate-pulse">
                            <div className={`h-3.5 w-36 rounded ${isDark ? 'bg-[#1C1C1E]' : 'bg-slate-200'}`} />
                            <div className={`h-5 w-4/5 rounded ${isDark ? 'bg-[#1C1C1E]' : 'bg-slate-200'}`} />
                            <div className={`h-3.5 w-full rounded ${isDark ? 'bg-[#141416]' : 'bg-slate-100'}`} />
                          </div>
                        ))}
                      </div>
                    ) : filteredFeed.length === 0 ? (
                      <div className="py-20 px-6 text-center space-y-2">
                        <p className={`text-sm font-medium ${primaryText}`}>当前筛选条件下暂无条目</p>
                        <p className={`text-xs ${mutedText}`}>
                          可关闭「仅看未读」或切换其他分类查看全部推荐内容。
                        </p>
                      </div>
                    ) : (
                      <ul className={`divide-y ${divideCol}`}>
                        {(showHeroSpotlight && filteredFeed.length > 3
                          ? filteredFeed.filter(
                              (item) =>
                                item.article.id !== heroPrimary?.article.id &&
                                !heroSecondary.some((h) => h.article.id === item.article.id),
                            )
                          : filteredFeed
                        ).map(({ article }) => {
                          const badge = getSourceBadge(article.sourceName, article.sourceType);
                          const isSelected = activeArticle?.id === article.id;
                          const popoverOpen = openPopoverArticleId === article.id;
                          const isVideo =
                            article.sourceType === 'video' || Boolean(article.videoMeta?.metadataOnly);
                          const videoDuration = formatVideoDurationShort(
                            article.videoMeta?.durationSeconds,
                          );

                          return (
                            <li
                              key={article.id}
                              data-testid={`feed-item-${article.id}`}
                              className={`relative px-4 py-3.5 transition-colors ${
                                isSelected
                                  ? isDark
                                    ? 'lg:bg-[#141416]'
                                    : 'lg:bg-white'
                                  : isDark
                                    ? 'hover:bg-white/[0.03]'
                                    : 'hover:bg-white'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-3">
                                <button
                                  type="button"
                                  onClick={() => handleOpenArticle(article)}
                                  className="flex-1 min-w-0 text-left space-y-1.5"
                                >
                                  <div className={`flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs ${mutedText}`}>
                                    <span
                                      className={`w-4 h-4 rounded-[4px] text-[10px] font-bold flex items-center justify-center shrink-0 ${badge.bgClass}`}
                                    >
                                      {badge.letter}
                                    </span>
                                    <span className="truncate max-w-[140px]">{article.sourceName}</span>
                                    <span aria-hidden="true">·</span>
                                    <span className="whitespace-nowrap shrink-0 tabular-nums">
                                      {formatRelativeTimeZh(article.publishedAt)}
                                    </span>
                                    {isVideo ? (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <span className="text-indigo-400 whitespace-nowrap shrink-0">
                                          仅元信息{videoDuration ? ` · ${videoDuration}` : ''}
                                        </span>
                                      </>
                                    ) : (
                                      article.fullTextFetched && (
                                        <>
                                          <span aria-hidden="true">·</span>
                                          <span
                                            data-testid={`fulltext-tag-${article.id}`}
                                            className="text-emerald-500 font-medium whitespace-nowrap shrink-0"
                                          >
                                            已抓取原文
                                          </span>
                                        </>
                                      )
                                    )}
                                    {!article.read && (
                                      <span
                                        className="w-1.5 h-1.5 rounded-full bg-[#FF5C00] shrink-0"
                                        aria-label="未读"
                                      />
                                    )}
                                  </div>

                                  <h3
                                    className={`text-[16px] font-semibold leading-snug tracking-tight ${
                                      article.read
                                        ? isDark
                                          ? 'text-[#A1A1AA]'
                                          : 'text-slate-500'
                                        : primaryText
                                    }`}
                                  >
                                    {article.title}
                                  </h3>

                                  <p className={`text-[13px] line-clamp-2 leading-relaxed ${mutedText}`}>
                                    {article.aiSummary?.summary || article.excerpt}
                                  </p>
                                </button>

                                <div className="flex flex-col items-end gap-2 shrink-0">
                                  <button
                                    type="button"
                                    aria-label="文章快捷操作"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setOpenPopoverArticleId(popoverOpen ? null : article.id);
                                    }}
                                    className={`w-8 h-8 rounded-full flex items-center justify-center ${
                                      isDark
                                        ? 'text-[#8E8E93] hover:text-white hover:bg-white/10'
                                        : 'text-slate-400 hover:text-slate-900 hover:bg-slate-200/70'
                                    }`}
                                  >
                                    <MoreHorizontal className="w-4 h-4" />
                                  </button>
                                  {(article.videoMeta?.thumbnailUrl || article.coverImage) && (
                                    <div
                                      onClick={() => handleOpenArticle(article)}
                                      className={`relative rounded-lg overflow-hidden border cursor-pointer ${
                                        isVideo ? 'w-24 h-16' : 'w-16 h-16'
                                      } ${borderCol}`}
                                    >
                                      <img
                                        src={article.videoMeta?.thumbnailUrl || article.coverImage}
                                        alt=""
                                        referrerPolicy="no-referrer"
                                        className="w-full h-full object-cover"
                                      />
                                      {isVideo && (
                                        <span className="absolute inset-0 bg-black/35 flex items-center justify-center">
                                          <Play className="w-5 h-5 text-white fill-white" />
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </div>

                              {/* Floating Folo Action Popover */}
                              {popoverOpen && (
                                <>
                                  <div
                                    className="fixed inset-0 z-30"
                                    onClick={() => setOpenPopoverArticleId(null)}
                                  />
                                  <div
                                    className={`absolute right-4 top-11 z-40 w-44 rounded-xl backdrop-blur-md border py-1 shadow-2xl ${
                                      isDark
                                        ? 'bg-[#242426]/95 border-white/10 text-white'
                                        : 'bg-white border-slate-200 text-slate-900'
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => void handleToggleRead(article)}
                                      className={`w-full text-left px-3.5 py-2.5 text-sm flex items-center gap-2.5 ${
                                        isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                                      }`}
                                    >
                                      <Check className="w-4 h-4 text-[#FF5C00]" />
                                      <span>{article.read ? '标记为未读' : '标记为已读'}</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        recordBeforeNavigate({ mobileReaderOpen: true });
                                        setOpenPopoverArticleId(null);
                                        setActiveArticleId(article.id);
                                        setMobileReaderOpen(true);
                                        void handleRunSummary(article, 'auto');
                                      }}
                                      className={`w-full text-left px-3.5 py-2.5 text-sm flex items-center gap-2.5 ${
                                        isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                                      }`}
                                    >
                                      <Sparkles className="w-4 h-4 text-[#FF5C00]" />
                                      <span>立即 AI 总结</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleBookmark(article)}
                                      className={`w-full text-left px-3.5 py-2.5 text-sm flex items-center gap-2.5 ${
                                        isDark ? 'hover:bg-white/10' : 'hover:bg-slate-100'
                                      }`}
                                    >
                                      <Bookmark className="w-4 h-4 text-[#A1A1AA]" />
                                      <span>{article.bookmarked ? '取消收藏' : '收藏文章'}</span>
                                    </button>
                                  </div>
                                </>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              {/* Desktop Inline Reading Pane (lg+) */}
              {(contentMode === 'articles' || contentMode === 'social' || contentMode === 'video') && (
                <div className="hidden lg:block lg:col-span-7 xl:col-span-7 h-full overflow-hidden">
                  <FoloReaderSheet
                    theme={themeMode}
                    article={activeArticle}
                    liteRTConfig={liteRTConfig}
                    onToggleAutoSummarize={(enabled) =>
                      updateLiteRTConfig({ ...liteRTConfig, autoSummarize: enabled })
                    }
                    summarizingId={summarizingId}
                    summaryNotice={summaryNotice}
                    summaryError={summaryError}
                    fetchingFullTextId={fetchingFullTextId}
                    fullTextNotice={fullTextNotice}
                    translatingId={translatingId}
                    translationNotice={translationNotice}
                    translationError={translationError}
                    onTranslateArticle={(art, lang) => void handleTranslateArticle(art, lang)}
                    onFetchFullText={(art) => void handleFetchFullText(art)}
                    onRunSummary={(art, mode) => void handleRunSummary(art, mode)}
                    onSelectTag={(tag) => handleSelectTagCloudFilter({ kind: 'tag', label: tag })}
                    onToggleRead={(art) => void handleToggleRead(art)}
                    onBookmark={(art) => void handleBookmark(art)}
                    onLike={(art) => void handleLike(art)}
                    onDismiss={(art) => void handleDismiss(art)}
                    onAskGemini={(art) => {
                      recordBeforeNavigate({ contentMode: 'chat' });
                      setChatContextArticle(art);
                      setContentMode('chat');
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {/* Tab 2: Subscriptions + Personalized Recommended Sources */}
          {bottomTab === 'subscriptions' && (
            <div className="max-w-3xl mx-auto px-4 py-5 space-y-6">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className={`text-sm font-semibold ${primaryText}`}>
                    我的订阅源 ({subscriptions.length})
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      recordBeforeNavigate({ bottomTab: 'discover' });
                      setBottomTab('discover');
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#FF5C00]"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>自定义添加</span>
                  </button>
                </div>

                <ul className={`rounded-2xl border divide-y overflow-hidden ${cardBg} ${divideCol}`}>
                  {subscriptions.map((sub) => {
                    const badge = getSourceBadge(sub.name, sub.sourceType);
                    const count = rankedArticles.filter(
                      (r) => r.article.sourceId === sub.id && !r.article.read,
                    ).length;
                    return (
                      <li key={sub.id}>
                        <button
                          type="button"
                          onClick={() => {
                            const nextMode =
                              sub.sourceType === 'video'
                                ? 'video'
                                : sub.sourceType === 'social'
                                  ? 'social'
                                  : 'articles';
                            recordBeforeNavigate({
                              selectedSourceId: sub.id,
                              bottomTab: 'home',
                              contentMode: nextMode,
                            });
                            setSelectedSourceId(sub.id);
                            setBottomTab('home');
                            setContentMode(nextMode);
                          }}
                          className={`w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left ${
                            isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span
                              className={`w-8 h-8 rounded-lg text-xs font-bold flex items-center justify-center shrink-0 ${badge.bgClass}`}
                            >
                              {badge.letter}
                            </span>
                            <div className="min-w-0">
                              <div className={`text-sm font-medium truncate ${primaryText}`}>
                                {sub.name}
                              </div>
                              <div className={`text-xs truncate ${mutedText}`}>
                                {sub.category} ·{' '}
                                {sub.fetchMode === 'ai-dynamic' ? 'AI 动态抓取' : sub.sourceType.toUpperCase()}
                              </div>
                            </div>
                          </div>
                          <span className={`text-xs font-mono tabular-nums shrink-0 ${mutedText}`}>
                            {count > 0 ? `${count} 未读` : '已读完'}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>

              {/* Personalized Recommended Subscription Sources */}
              <section className="space-y-3" aria-label="为你推荐的订阅源">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className={`text-sm font-semibold flex items-center gap-1.5 ${primaryText}`}>
                      <Sparkles className="w-4 h-4 text-[#FF5C00]" />
                      <span>为你推荐的优质订阅源</span>
                    </h2>
                    <p className={`text-xs mt-0.5 ${mutedText}`}>
                      基于你当前个人阅读画像匹配，支持 RSS 全文补全与无 RSS 网页 AI 动态抓取
                    </p>
                  </div>
                </div>

                {recBannerMsg && (
                  <p className={`text-xs rounded-xl px-3.5 py-2.5 border ${cardBg} ${primaryText}`}>
                    {recBannerMsg}
                  </p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {recommendedSources.map((rec) => {
                    const badge = getSourceBadge(rec.name, rec.sourceType);
                    const busy = subscribingRecId === rec.id;
                    return (
                      <div
                        key={rec.id}
                        className={`rounded-2xl border p-4 flex flex-col justify-between gap-3 ${cardBg}`}
                      >
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={`w-7 h-7 rounded-lg text-xs font-bold flex items-center justify-center shrink-0 ${badge.bgClass}`}
                              >
                                {badge.letter}
                              </span>
                              <div className="min-w-0">
                                <div className={`text-sm font-semibold truncate ${primaryText}`}>
                                  {rec.name}
                                </div>
                                <div className={`text-[11px] ${mutedText}`}>
                                  {rec.category} ·{' '}
                                  {rec.fetchMode === 'ai-dynamic' ? 'AI 动态网页' : rec.sourceType.toUpperCase()}
                                </div>
                              </div>
                            </div>
                            {rec.matchScore && (
                              <span className="text-[11px] font-mono tabular-nums text-[#FF5C00] font-semibold shrink-0">
                                {rec.matchScore}%
                              </span>
                            )}
                          </div>
                          <p className={`text-xs leading-relaxed line-clamp-2 ${mutedText}`}>
                            {rec.description}
                          </p>
                          {rec.matchReason && (
                            <p className="text-[11px] text-[#FF5C00]">{rec.matchReason}</p>
                          )}
                        </div>

                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleSubscribeRecommended(rec)}
                          className="w-full h-10 rounded-xl bg-[#FF5C00] hover:bg-[#E05100] text-xs font-semibold text-white disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
                        >
                          {busy ? (
                            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Plus className="w-3.5 h-3.5" />
                          )}
                          <span>{busy ? '正在抓取订阅...' : '一键订阅'}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          )}

          {/* Tab 3: Discover & Multi-Mode Add Source (RSS / Auto / AI Dynamic Webpage) */}
          {bottomTab === 'discover' && (
            <div className="max-w-2xl mx-auto px-4 py-5 space-y-5">
              <form
                onSubmit={handleAddFeed}
                className={`rounded-2xl border p-4 sm:p-5 space-y-3.5 ${cardBg}`}
              >
                <div className="flex items-center gap-2">
                  <Compass className="w-4 h-4 text-[#FF5C00]" />
                  <h3 className={`text-sm font-semibold ${primaryText}`}>
                    多模式订阅（RSS / 社交 / 视频频道 / 无 RSS 网页 AI 抓取）
                  </h3>
                </div>
                <p className={`text-xs leading-relaxed ${mutedText}`}>
                  支持标准 RSS、Bluesky/Mastodon/Reddit 社交主页与 YouTube/Bilibili 视频频道（自动转换订阅流，视频类仅保留标题、封面与简介元信息）；无 RSS 网页将由 AI 自动生成增量抓取规则。
                </p>

                <input
                  type="url"
                  required
                  value={feedUrlInput}
                  onChange={(e) => setFeedUrlInput(e.target.value)}
                  placeholder="输入 RSS、YouTube 频道、Bluesky/Mastodon 主页或任意文章列表 URL"
                  className={`w-full h-11 px-3.5 rounded-xl border text-sm focus:outline-none focus:border-[#FF5C00] ${
                    isDark
                      ? 'bg-[#1C1C1E] border-white/10 text-white placeholder:text-[#636366]'
                      : 'bg-slate-50 border-slate-300 text-slate-900 placeholder:text-slate-400'
                  }`}
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={feedNameInput}
                    onChange={(e) => setFeedNameInput(e.target.value)}
                    placeholder="自定义来源名称（选填）"
                    className={`h-11 px-3.5 rounded-xl border text-sm focus:outline-none focus:border-[#FF5C00] ${
                      isDark
                        ? 'bg-[#1C1C1E] border-white/10 text-white placeholder:text-[#636366]'
                        : 'bg-slate-50 border-slate-300 text-slate-900 placeholder:text-slate-400'
                    }`}
                  />
                  <select
                    aria-label="选择信源抓取模式"
                    value={feedModeInput}
                    onChange={(e) => setFeedModeInput(e.target.value as FetchMode)}
                    className={`h-11 px-3 rounded-xl border text-xs focus:outline-none focus:border-[#FF5C00] ${
                      isDark
                        ? 'bg-[#1C1C1E] border-white/10 text-white'
                        : 'bg-slate-50 border-slate-300 text-slate-900'
                    }`}
                  >
                    <option value="html-auto">自动模式（优先 RSS，无 RSS 启 AI 动态抓取）</option>
                    <option value="rss">标准 RSS / Atom 模式</option>
                    <option value="ai-dynamic">强制 AI 动态网页增量抓取模式</option>
                  </select>
                </div>

                <label className={`flex items-center gap-2 text-xs cursor-pointer ${mutedText}`}>
                  <input
                    type="checkbox"
                    checked={fetchFullInput}
                    onChange={(e) => setFetchFullInput(e.target.checked)}
                    className="accent-[#FF5C00]"
                  />
                  <span>当 RSS 仅提供简短摘要时，自动跟进原文链接提取完整正文</span>
                </label>

                <button
                  type="submit"
                  disabled={addingFeed}
                  className="w-full h-11 rounded-xl bg-[#FF5C00] hover:bg-[#E05100] text-sm font-semibold text-white disabled:opacity-50"
                >
                  {addingFeed ? '正在智能抓取并分析正文...' : '抓取并订阅'}
                </button>
                {addFeedMsg && (
                  <p className={`text-xs rounded-xl px-3.5 py-2.5 border ${borderCol} ${primaryText}`}>
                    {addFeedMsg}
                  </p>
                )}
              </form>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    recordBeforeNavigate({ bottomTab: 'home', contentMode: 'vision' });
                    setBottomTab('home');
                    setContentMode('vision');
                  }}
                  className={`p-4 rounded-2xl border hover:border-[#FF5C00] text-left space-y-1.5 ${cardBg}`}
                >
                  <ImageIcon className="w-5 h-5 text-[#FF5C00]" />
                  <div className={`text-sm font-semibold ${primaryText}`}>Gemini 4 Neon 识图归档</div>
                  <p className={`text-xs ${mutedText}`}>上传长图或研报图表，自动解析摘要并入库</p>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    recordBeforeNavigate({ bottomTab: 'home', contentMode: 'chat' });
                    setBottomTab('home');
                    setContentMode('chat');
                  }}
                  className={`p-4 rounded-2xl border hover:border-[#FF5C00] text-left space-y-1.5 ${cardBg}`}
                >
                  <MessageSquareText className="w-5 h-5 text-[#FF5C00]" />
                  <div className={`text-sm font-semibold ${primaryText}`}>云端 Gemini 多轮研读</div>
                  <p className={`text-xs ${mutedText}`}>由服务端统一调度云端研读模型，深度剖析订阅长文</p>
                </button>
              </div>
            </div>
          )}

          {/* Tab 4: Settings (Organized into 4 clean groups; cloud models managed server-side) */}
          {bottomTab === 'settings' && (
            <LiteRTLMSettingsPanel
              theme={themeMode}
              onThemeChange={updateThemeMode}
              config={liteRTConfig}
              onChange={updateLiteRTConfig}
              offlineCache={offlineCache}
              onClearAllCache={() => setOfflineCache(clearOfflineCache())}
              user={user}
              activeUserId={activeUserId}
              authLoading={authLoading}
              onSignIn={handleSignIn}
              onSignOut={() => void handleSignOut()}
              onOpenAdminConsole={onOpenAdminConsole}
              onOpenSurvey={() => setSurveyOpen(true)}
              cloudApiConfigured={cloudPolicy.apiKeyConfigured}
            />
          )}
        </main>
      </div>

      {/* Mobile Full-Screen Reader Sheet (< lg) */}
      {mobileReaderOpen && activeArticle && (
        <div className="lg:hidden">
          <FoloReaderSheet
            theme={themeMode}
            isModalOverlay
            article={activeArticle}
            liteRTConfig={liteRTConfig}
            onToggleAutoSummarize={(enabled) =>
              updateLiteRTConfig({ ...liteRTConfig, autoSummarize: enabled })
            }
            summarizingId={summarizingId}
            summaryNotice={summaryNotice}
            summaryError={summaryError}
            fetchingFullTextId={fetchingFullTextId}
            fullTextNotice={fullTextNotice}
            translatingId={translatingId}
            translationNotice={translationNotice}
            translationError={translationError}
            onTranslateArticle={(art, lang) => void handleTranslateArticle(art, lang)}
            onFetchFullText={(art) => void handleFetchFullText(art)}
            onRunSummary={(art, mode) => void handleRunSummary(art, mode)}
            onSelectTag={(tag) => {
              handleSelectTagCloudFilter({ kind: 'tag', label: tag });
              setMobileReaderOpen(false);
            }}
            onToggleRead={(art) => void handleToggleRead(art)}
            onBookmark={(art) => void handleBookmark(art)}
            onLike={(art) => void handleLike(art)}
            onDismiss={(art) => void handleDismiss(art)}
            onAskGemini={(art) => {
              recordBeforeNavigate({
                mobileReaderOpen: false,
                bottomTab: 'home',
                contentMode: 'chat',
              });
              setChatContextArticle(art);
              setMobileReaderOpen(false);
              setBottomTab('home');
              setContentMode('chat');
            }}
            onCloseMobile={() => {
              if (!handleNavigateBack()) {
                setMobileReaderOpen(false);
              }
            }}
          />
        </div>
      )}

      {/* PostHog Survey Feedback & Feature Demand Sheet */}
      <SurveyFeedbackSheet
        open={surveyOpen}
        theme={themeMode}
        currentTab={bottomTab}
        contentMode={contentMode}
        activeArticleTitle={mobileReaderOpen ? activeArticle?.title : undefined}
        onClose={() => setSurveyOpen(false)}
      />

      {/* Android Folo Bottom 4-Tab Thumb Bar (Mobile & Tablet < lg) */}
      <nav
        aria-label="底部导航"
        className={`lg:hidden fixed bottom-0 inset-x-0 z-30 h-14 backdrop-blur-md border-t grid grid-cols-4 pb-[env(safe-area-inset-bottom)] ${
          isDark ? 'bg-black/95 border-white/[0.08]' : 'bg-white/95 border-slate-200'
        }`}
      >
        {[
          { id: 'home' as const, label: '首页', icon: Home },
          { id: 'subscriptions' as const, label: '订阅', icon: Layers },
          { id: 'discover' as const, label: '发现', icon: Search },
          { id: 'settings' as const, label: '设置', icon: Settings },
        ].map((item) => {
          const Icon = item.icon;
          const active = bottomTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                recordBeforeNavigate({ bottomTab: item.id, mobileReaderOpen: false });
                setBottomTab(item.id);
                setMobileReaderOpen(false);
              }}
              className={`flex flex-col items-center justify-center gap-0.5 min-h-[44px] transition-colors ${
                active
                  ? 'text-[#FF5C00]'
                  : isDark
                    ? 'text-[#8E8E93] hover:text-white'
                    : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className="text-[11px] font-medium">{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};
