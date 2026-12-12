import React, { useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  LogIn,
  LogOut,
  Menu,
  Plus,
  Rss,
  Sliders,
  X,
} from 'lucide-react';
import type {
  AIEngine,
  Article,
  ChatMessage,
  GemmaConfig,
  ImageAnalysisRecord,
  InteractionType,
  ReadingEvent,
  RecommenderParams,
  SourceType,
  SubscriptionSource,
} from './types';
import { SEED_ARTICLES, SEED_READING_EVENTS, SEED_SUBSCRIPTIONS } from './data/seedData';
import {
  DEFAULT_RECOMMENDER_PARAMS,
  INTERACTION_WEIGHTS,
  rankArticles,
} from './lib/recommender';
import {
  fetchExternalFeed,
  summarizeWithGemini,
  summarizeWithLocalGemma,
} from './lib/aiClient';
import {
  auth,
  deleteSubscriptionFromCloud,
  ensureUserProfile,
  loadUserCloudData,
  logReadingEventToCloud,
  saveArticleStateToCloud,
  saveProfilePreferencesToCloud,
  saveSubscriptionToCloud,
  signInWithGoogle,
  signOutUser,
} from './lib/firebase';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FeedWorkspace } from './components/FeedWorkspace';
import { ArticleReaderDrawer } from './components/ArticleReaderDrawer';
import { SubscriptionsModal } from './components/SubscriptionsModal';
import { RecommendationLab } from './components/RecommendationLab';
import { GeminiChatPanel } from './components/GeminiChatPanel';
import { ImageAnalyzerView } from './components/ImageAnalyzerView';

type ActiveView = 'feed' | 'recommender' | 'chat' | 'vision';

const STORAGE_KEYS = {
  subscriptions: 'foliostream_subs_v1',
  articles: 'foliostream_articles_v1',
  events: 'foliostream_events_v1',
  params: 'foliostream_rec_params_v1',
  engine: 'foliostream_engine_v1',
  gemma: 'foliostream_gemma_v1',
};

const DEFAULT_GEMMA_CONFIG: GemmaConfig = {
  endpoint: 'http://localhost:11434',
  model: 'gemma3:4b',
  apiFormat: 'ollama',
};

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function FolioStreamApp() {
  const [activeView, setActiveView] = useState<ActiveView>('feed');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Auth & Cloud Sync State
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  // Core Domain State (hydrated from localStorage & upgraded by Firestore when signed in)
  const [subscriptions, setSubscriptions] = useState<SubscriptionSource[]>(() =>
    readStorage(STORAGE_KEYS.subscriptions, SEED_SUBSCRIPTIONS),
  );
  const [articles, setArticles] = useState<Article[]>(() =>
    readStorage(STORAGE_KEYS.articles, SEED_ARTICLES),
  );
  const [readingEvents, setReadingEvents] = useState<ReadingEvent[]>(() =>
    readStorage(STORAGE_KEYS.events, SEED_READING_EVENTS),
  );
  const [recommenderParams, setRecommenderParams] = useState<RecommenderParams>(() =>
    readStorage(STORAGE_KEYS.params, DEFAULT_RECOMMENDER_PARAMS),
  );
  const [aiEngine, setAiEngine] = useState<AIEngine>(() =>
    readStorage(STORAGE_KEYS.engine, 'gemini'),
  );
  const [gemmaConfig, setGemmaConfig] = useState<GemmaConfig>(() =>
    readStorage(STORAGE_KEYS.gemma, DEFAULT_GEMMA_CONFIG),
  );

  // Feed Filters & Active Reader State
  const [sourceFilter, setSourceFilter] = useState<'all' | SourceType>('all');
  const [selectedSourceId, setSelectedSourceId] = useState<string>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [sortMode, setSortMode] = useState<'recommended' | 'latest' | 'bookmarked'>('recommended');
  const [searchQuery, setSearchQuery] = useState('');

  const [activeArticleId, setActiveArticleId] = useState<string | null>(null);
  const [summarizingId, setSummarizingId] = useState<string | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [subsModalOpen, setSubsModalOpen] = useState(false);

  // Chat & Vision State
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatContextArticle, setChatContextArticle] = useState<Article | null>(null);
  const [visionRecords, setVisionRecords] = useState<ImageAnalysisRecord[]>([]);

  // Persist local state
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.subscriptions, JSON.stringify(subscriptions));
      localStorage.setItem(STORAGE_KEYS.articles, JSON.stringify(articles));
      localStorage.setItem(STORAGE_KEYS.events, JSON.stringify(readingEvents));
      localStorage.setItem(STORAGE_KEYS.params, JSON.stringify(recommenderParams));
      localStorage.setItem(STORAGE_KEYS.engine, JSON.stringify(aiEngine));
      localStorage.setItem(STORAGE_KEYS.gemma, JSON.stringify(gemmaConfig));
    } catch {
      // Ignore quota errors on local cache
    }
  }, [subscriptions, articles, readingEvents, recommenderParams, aiEngine, gemmaConfig]);

  // Firebase Auth listener + one-time cloud hydration
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      setAuthLoading(false);
      if (!currentUser) return;

      try {
        await ensureUserProfile(currentUser, {
          engine: aiEngine,
          gemma: gemmaConfig,
          params: recommenderParams,
        });
        const cloud = await loadUserCloudData(currentUser);
        if (cloud.preferredEngine) setAiEngine(cloud.preferredEngine);
        if (cloud.gemmaEndpoint || cloud.gemmaModel) {
          setGemmaConfig((prev) => ({
            ...prev,
            endpoint: cloud.gemmaEndpoint || prev.endpoint,
            model: cloud.gemmaModel || prev.model,
          }));
        }
        if (
          cloud.mmrLambda !== undefined &&
          cloud.timeDecayRate !== undefined &&
          cloud.explorationAlpha !== undefined
        ) {
          setRecommenderParams((prev) => ({
            ...prev,
            mmrLambda: cloud.mmrLambda!,
            timeDecayRate: cloud.timeDecayRate!,
            explorationAlpha: cloud.explorationAlpha!,
          }));
        }
        if (cloud.subscriptions.length > 0) {
          setSubscriptions((prev) => {
            const byId = new Map(prev.map((s) => [s.id, s]));
            for (const sub of cloud.subscriptions) {
              byId.set(sub.id, sub);
            }
            return Array.from(byId.values());
          });
        }
        if (Object.keys(cloud.savedArticles).length > 0) {
          setArticles((prev) =>
            prev.map((art) => {
              const saved = cloud.savedArticles[art.id];
              if (!saved) return art;
              return {
                ...art,
                bookmarked: saved.bookmarked,
                liked: saved.liked,
                dismissed: saved.dismissed,
                category: saved.category ?? art.category,
                tags: saved.tags && saved.tags.length > 0 ? saved.tags : art.tags,
                aiSummary:
                  saved.summary && saved.engineUsed
                    ? {
                        summary: saved.summary,
                        keyPoints: saved.keyPoints ?? [],
                        category: saved.category ?? art.category,
                        tags: saved.tags ?? art.tags,
                        qualityScore: art.aiSummary?.qualityScore ?? 86,
                        sentiment: art.aiSummary?.sentiment ?? '客观深度',
                        engineUsed: saved.engineUsed,
                        modelName: saved.engineUsed === 'gemini' ? 'gemini-4-hydrogen' : gemmaConfig.model,
                        generatedAt: new Date().toISOString(),
                      }
                    : art.aiSummary,
              };
            }),
          );
        }
        if (cloud.readingEvents.length > 0) {
          setReadingEvents(cloud.readingEvents);
        }
      } catch (err) {
        console.error('Cloud sync warning:', err);
      }
    });

    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Debounced cloud profile sync on preference change
  useEffect(() => {
    if (!user) return;
    const timer = setTimeout(() => {
      void saveProfilePreferencesToCloud(user, aiEngine, gemmaConfig, recommenderParams).catch(
        (err) => console.error('Failed to sync profile:', err),
      );
    }, 1200);
    return () => clearTimeout(timer);
  }, [user, aiEngine, gemmaConfig, recommenderParams]);

  const activeArticle = useMemo(
    () => articles.find((a) => a.id === activeArticleId) ?? null,
    [articles, activeArticleId],
  );

  const enabledSourceIds = useMemo(
    () => new Set(subscriptions.filter((s) => s.enabled).map((s) => s.id)),
    [subscriptions],
  );

  const categories = useMemo(() => {
    const set = new Set<string>(['AI 前沿', '系统工程', '芯片硬件', '产品设计', '能源科学', '行业观察']);
    for (const art of articles) set.add(art.category);
    return Array.from(set);
  }, [articles]);

  // Run multi-stage hybrid recommender across all active articles
  const allRankedArticles = useMemo(() => {
    const activePool = articles.filter(
      (a) => a.sourceId === 'vision-archive' || enabledSourceIds.has(a.sourceId),
    );
    return rankArticles(activePool, readingEvents, recommenderParams);
  }, [articles, enabledSourceIds, readingEvents, recommenderParams]);

  // Apply feed filters & sort mode
  const filteredRankedArticles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = allRankedArticles.filter(({ article }) => {
      if (sourceFilter !== 'all' && article.sourceType !== sourceFilter) return false;
      if (selectedSourceId !== 'all' && article.sourceId !== selectedSourceId) return false;
      if (selectedCategory !== 'all' && article.category !== selectedCategory) return false;
      if (sortMode === 'bookmarked' && !article.bookmarked) return false;
      if (q) {
        const hay = `${article.title} ${article.excerpt} ${article.sourceName} ${article.category} ${article.tags.join(' ')} ${article.aiSummary?.summary ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sortMode === 'latest') {
      return [...list].sort(
        (a, b) => Date.parse(b.article.publishedAt) - Date.parse(a.article.publishedAt),
      );
    }
    return list;
  }, [allRankedArticles, sourceFilter, selectedSourceId, selectedCategory, sortMode, searchQuery]);

  const recordInteraction = (article: Article, eventType: InteractionType) => {
    const ev: ReadingEvent = {
      id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      articleId: article.id,
      articleTitle: article.title,
      category: article.category,
      tags: article.tags,
      eventType,
      weight: INTERACTION_WEIGHTS[eventType],
      timestamp: new Date().toISOString(),
    };
    setReadingEvents((prev) => [ev, ...prev].slice(0, 80));
    if (user) {
      void logReadingEventToCloud(user, ev).catch((err) => console.error(err));
    }
  };

  const handleOpenArticle = (article: Article) => {
    setActiveArticleId(article.id);
    setSummaryError(null);
    recordInteraction(article, 'view');
  };

  const handleSummarize = async (
    article: Article,
    engineOverride?: AIEngine,
    deepMode = false,
  ) => {
    const targetEngine = engineOverride ?? aiEngine;
    setSummarizingId(article.id);
    setSummaryError(null);
    setActiveArticleId(article.id);

    try {
      const result =
        targetEngine === 'gemini'
          ? await summarizeWithGemini(article, deepMode)
          : await summarizeWithLocalGemma(article, gemmaConfig);

      const updatedArticle: Article = {
        ...article,
        category: result.category,
        tags: result.tags.length > 0 ? result.tags : article.tags,
        aiSummary: result,
      };

      setArticles((prev) => prev.map((a) => (a.id === article.id ? updatedArticle : a)));
      recordInteraction(updatedArticle, 'summarize');
      if (user) {
        void saveArticleStateToCloud(user, updatedArticle, 'summary').catch((err) =>
          console.error(err),
        );
      }
    } catch (err) {
      setSummaryError(err instanceof Error ? err.message : '生成摘要失败，请重试。');
    } finally {
      setSummarizingId(null);
    }
  };

  const handleToggleBookmark = (article: Article) => {
    const nextBookmarked = !article.bookmarked;
    const updated = { ...article, bookmarked: nextBookmarked };
    setArticles((prev) => prev.map((a) => (a.id === article.id ? updated : a)));
    if (nextBookmarked) {
      recordInteraction(updated, 'bookmark');
    }
    if (user) {
      void saveArticleStateToCloud(user, updated, 'feedback').catch((err) => console.error(err));
    }
  };

  const handleToggleLike = (article: Article) => {
    const nextLiked = !article.liked;
    const updated = { ...article, liked: nextLiked };
    setArticles((prev) => prev.map((a) => (a.id === article.id ? updated : a)));
    if (nextLiked) {
      recordInteraction(updated, 'like');
    }
    if (user) {
      void saveArticleStateToCloud(user, updated, 'feedback').catch((err) => console.error(err));
    }
  };

  const handleDismissArticle = (article: Article) => {
    const updated = { ...article, dismissed: true };
    setArticles((prev) => prev.map((a) => (a.id === article.id ? updated : a)));
    recordInteraction(updated, 'dismiss');
    setActiveArticleId(null);
    if (user) {
      void saveArticleStateToCloud(user, updated, 'feedback').catch((err) => console.error(err));
    }
  };

  const handleAddSubscription = async (input: {
    name: string;
    url: string;
    sourceType: SourceType;
    category: string;
  }) => {
    const payload = await fetchExternalFeed(input.url);
    const subId = `sub-${Date.now()}`;
    const newSub: SubscriptionSource = {
      id: subId,
      name: input.name || payload.feedTitle,
      url: input.url,
      sourceType: input.sourceType || payload.inferredSourceType,
      category: input.category,
      description: payload.feedDescription || '自定义订阅源',
      enabled: true,
      lastFetchedAt: new Date().toISOString(),
    };

    const incomingArticles: Article[] = payload.items.map((item, idx) => ({
      id: `art-${subId}-${idx}`,
      sourceId: subId,
      sourceName: newSub.name,
      sourceType: newSub.sourceType,
      title: item.title,
      url: item.url,
      author: item.author,
      publishedAt: item.publishedAt,
      excerpt: item.excerpt,
      content: item.content,
      category: newSub.category,
      tags: item.tags.length > 0 ? item.tags : [newSub.category],
      readMinutes: Math.max(2, Math.min(18, Math.round(item.content.length / 320))),
    }));

    setSubscriptions((prev) => [newSub, ...prev]);
    setArticles((prev) => [...incomingArticles, ...prev]);
    if (user) {
      void saveSubscriptionToCloud(user, newSub).catch((err) => console.error(err));
    }
  };

  const handleRefreshSubscription = async (sub: SubscriptionSource) => {
    const payload = await fetchExternalFeed(sub.url);
    setArticles((prev) => {
      const existingUrls = new Set(prev.map((a) => a.url));
      const fresh: Article[] = payload.items
        .filter((item) => !existingUrls.has(item.url))
        .map((item, idx) => ({
          id: `art-${sub.id}-${Date.now()}-${idx}`,
          sourceId: sub.id,
          sourceName: sub.name,
          sourceType: sub.sourceType,
          title: item.title,
          url: item.url,
          author: item.author,
          publishedAt: item.publishedAt,
          excerpt: item.excerpt,
          content: item.content,
          category: sub.category,
          tags: item.tags.length > 0 ? item.tags : [sub.category],
          readMinutes: Math.max(2, Math.min(18, Math.round(item.content.length / 320))),
        }));
      return [...fresh, ...prev];
    });
    setSubscriptions((prev) =>
      prev.map((s) => (s.id === sub.id ? { ...s, lastFetchedAt: new Date().toISOString() } : s)),
    );
  };

  const handleToggleSubscription = (sub: SubscriptionSource) => {
    const updated = { ...sub, enabled: !sub.enabled };
    setSubscriptions((prev) => prev.map((s) => (s.id === sub.id ? updated : s)));
    if (user) {
      void saveSubscriptionToCloud(user, updated).catch((err) => console.error(err));
    }
  };

  const handleDeleteSubscription = (sub: SubscriptionSource) => {
    setSubscriptions((prev) => prev.filter((s) => s.id !== sub.id));
    if (selectedSourceId === sub.id) setSelectedSourceId('all');
    if (user) {
      void deleteSubscriptionFromCloud(user, sub.id).catch((err) => console.error(err));
    }
  };

  const handleSaveVisionAsArticle = (record: ImageAnalysisRecord) => {
    const newArticle: Article = {
      id: `art-vision-${record.id}`,
      sourceId: 'vision-archive',
      sourceName: '图文识图归档',
      sourceType: 'blog',
      title: record.title,
      url: '#vision-archive',
      author: 'Gemini 4 Neon 视觉解析',
      publishedAt: record.createdAt,
      excerpt: record.summary,
      content: `${record.summary}\n\n${record.detailedAnalysis}`,
      category: record.category,
      tags: record.tags.length > 0 ? record.tags : [record.category],
      readMinutes: 3,
      bookmarked: true,
      aiSummary: {
        summary: record.summary,
        keyPoints: record.keyInsights,
        category: record.category,
        tags: record.tags,
        qualityScore: 88,
        sentiment: '客观深度',
        engineUsed: 'gemini',
        modelName: 'gemini-4-neon',
        generatedAt: record.createdAt,
      },
    };
    setArticles((prev) => [newArticle, ...prev]);
    recordInteraction(newArticle, 'bookmark');
  };

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google 登录取消或失败。');
    }
  };

  const NAV_ITEMS: Array<{ id: ActiveView; label: string }> = [
    { id: 'feed', label: '资讯阅读' },
    { id: 'recommender', label: '推荐引擎' },
    { id: 'chat', label: 'AI 研读助手' },
    { id: 'vision', label: '识图解析' },
  ];

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-[#111827] flex flex-col">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-xs border-b border-slate-200 px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Single-line Brand Wordmark */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-label="切换侧边订阅栏"
            aria-expanded={mobileMenuOpen}
            className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-md"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveView('feed');
              setSelectedSourceId('all');
            }}
            className="text-lg font-serif font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            墨流 FolioStream
          </a>
        </div>

        {/* Zone 2: 4 Clean Single-Line Navigation Links */}
        <nav
          aria-label="主导航"
          className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600"
        >
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setActiveArticleId(null);
                setActiveView(item.id);
              }}
              aria-current={activeView === item.id ? 'page' : undefined}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                activeView === item.id
                  ? 'text-[#1D4ED8] border-[#1D4ED8]'
                  : 'border-transparent hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        {/* Zone 3: 1 Primary Action Button */}
        <div className="shrink-0">
          <button
            type="button"
            onClick={() => setSubsModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>添加订阅源</span>
          </button>
        </div>
      </header>

      {/* Mobile Primary View Switcher */}
      <nav
        aria-label="移动端视图切换"
        className="md:hidden bg-white border-b border-slate-200 px-4 py-2 flex items-center gap-2 overflow-x-auto"
      >
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveView(item.id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
              activeView === item.id
                ? 'bg-[#1D4ED8]/10 text-[#1D4ED8]'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {/* Main Workspace Canvas: 256px Sidebar + Fluid Editorial Main Content */}
      <div className="flex-1 max-w-[1440px] w-full mx-auto flex relative">
        {/* Left Sidebar */}
        <aside
          aria-label="订阅源与引擎侧边栏"
          className={`${
            mobileMenuOpen ? 'fixed inset-y-16 left-0 z-30 shadow-xl' : 'hidden'
          } lg:block lg:sticky lg:top-16 lg:h-[calc(100vh-4rem)] w-64 shrink-0 bg-white border-r border-slate-200 overflow-y-auto px-4 py-6 space-y-7`}
        >
          {/* Active Summarization Engine Switch */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900">默认摘要推理引擎</span>
              <span className="text-[11px] font-mono text-slate-500">
                {aiEngine === 'gemini' ? '云端' : '本地'}
              </span>
            </div>
            <div
              className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg"
              role="group"
              aria-label="切换全局摘要引擎"
            >
              <button
                type="button"
                onClick={() => setAiEngine('gemini')}
                className={`py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  aiEngine === 'gemini'
                    ? 'bg-white text-[#1D4ED8] shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Gemini
              </button>
              <button
                type="button"
                onClick={() => setAiEngine('gemma')}
                className={`py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  aiEngine === 'gemma'
                    ? 'bg-white text-amber-800 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                本地 Gemma
              </button>
            </div>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              {aiEngine === 'gemini'
                ? '使用云端 Gemini 4 模型进行高精度总结与分类。'
                : `使用本地 ${gemmaConfig.model}（可在文章面板微调端点）。`}
            </p>
          </div>

          {/* Subscription Directory */}
          <div className="space-y-2 pt-5 border-t border-slate-100">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900">我的订阅源</span>
              <button
                type="button"
                onClick={() => setSubsModalOpen(true)}
                className="text-xs text-[#1D4ED8] hover:underline whitespace-nowrap"
              >
                管理
              </button>
            </div>

            <ul className="space-y-0.5">
              <li>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedSourceId('all');
                    setActiveView('feed');
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center justify-between px-2.5 py-2 text-xs rounded-md transition-colors ${
                    selectedSourceId === 'all' && activeView === 'feed'
                      ? 'bg-[#1D4ED8]/10 text-[#1D4ED8] font-medium'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 truncate">
                    <Rss className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">全部订阅聚合</span>
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-slate-500">
                    {articles.filter((a) => !a.dismissed).length}
                  </span>
                </button>
              </li>

              {subscriptions.map((sub) => {
                const count = articles.filter(
                  (a) => a.sourceId === sub.id && !a.dismissed,
                ).length;
                return (
                  <li key={sub.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSourceId(sub.id);
                        setActiveView('feed');
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center justify-between px-2.5 py-2 text-xs rounded-md transition-colors ${
                        selectedSourceId === sub.id && activeView === 'feed'
                          ? 'bg-[#1D4ED8]/10 text-[#1D4ED8] font-medium'
                          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                      } ${!sub.enabled ? 'opacity-50' : ''}`}
                    >
                      <span className="truncate pr-2">{sub.name}</span>
                      <span className="font-mono tabular-nums text-[11px] text-slate-400 shrink-0">
                        {count}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Recommendation Quick Summary */}
          <div className="space-y-2.5 pt-5 border-t border-slate-100">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900">推荐算法参数</span>
              <button
                type="button"
                onClick={() => {
                  setActiveView('recommender');
                  setMobileMenuOpen(false);
                }}
                className="inline-flex items-center gap-1 text-xs text-[#1D4ED8] hover:underline"
              >
                <Sliders className="w-3 h-3" />
                <span>调参</span>
              </button>
            </div>
            <dl className="space-y-1.5 text-[11px]">
              <div className="flex justify-between">
                <dt className="text-slate-500">MMR 平衡 (θ)</dt>
                <dd className="font-mono tabular-nums text-slate-800">
                  {recommenderParams.mmrLambda.toFixed(2)}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">时间衰减 (λ)</dt>
                <dd className="font-mono tabular-nums text-slate-800">
                  {recommenderParams.timeDecayRate.toFixed(2)}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">LinUCB 探索 (α)</dt>
                <dd className="font-mono tabular-nums text-slate-800">
                  {recommenderParams.explorationAlpha.toFixed(2)}
                </dd>
              </div>
            </dl>
          </div>

          {/* Firebase Account Cloud Sync */}
          <div className="space-y-2.5 pt-5 border-t border-slate-100">
            <span className="text-xs font-semibold text-slate-900 block">云端同步账号</span>
            {authLoading ? (
              <p className="text-xs text-slate-500">正在检查登录状态...</p>
            ) : user ? (
              <div className="space-y-2">
                <p className="text-xs font-medium text-slate-800 truncate">
                  {user.displayName || user.email}
                </p>
                <p className="text-[11px] text-[#15803D]">
                  已连接 Firestore 云端持久化
                </p>
                <button
                  type="button"
                  onClick={() => void signOutUser()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>退出账号</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  当前为本地存储模式，登录 Google 账号即可跨设备同步订阅、摘要与推荐画像。
                </p>
                <button
                  type="button"
                  onClick={handleSignIn}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Google 账号云端同步</span>
                </button>
                {authError && <p className="text-[11px] text-[#B91C1C]">{authError}</p>}
              </div>
            )}
          </div>
        </aside>

        {/* Main Content Viewport */}
        <main className="flex-1 min-w-0 px-4 sm:px-8 py-7 max-w-[1160px]">
          {activeView === 'feed' && (
            <FeedWorkspace
              rankedArticles={filteredRankedArticles}
              allArticlesCount={articles.length}
              selectedSourceFilter={sourceFilter}
              onSourceFilterChange={setSourceFilter}
              selectedCategory={selectedCategory}
              onCategoryChange={setSelectedCategory}
              sortMode={sortMode}
              onSortModeChange={setSortMode}
              searchQuery={searchQuery}
              onSearchQueryChange={setSearchQuery}
              categories={categories}
              summarizingId={summarizingId}
              onOpenArticle={handleOpenArticle}
              onQuickSummarize={(art) => void handleSummarize(art)}
              onToggleBookmark={handleToggleBookmark}
              onOpenAddSubscription={() => setSubsModalOpen(true)}
            />
          )}

          {activeView === 'recommender' && (
            <RecommendationLab
              params={recommenderParams}
              onParamsChange={setRecommenderParams}
              rankedArticles={allRankedArticles}
              events={readingEvents}
              onOpenArticle={handleOpenArticle}
              onClearHistory={() => setReadingEvents([])}
            />
          )}

          {activeView === 'chat' && (
            <GeminiChatPanel
              articles={articles.filter((a) => !a.dismissed)}
              contextArticle={chatContextArticle}
              onSelectContextArticle={setChatContextArticle}
              messages={chatMessages}
              onMessagesChange={setChatMessages}
            />
          )}

          {activeView === 'vision' && (
            <ImageAnalyzerView
              records={visionRecords}
              onAddRecord={(rec) => setVisionRecords((prev) => [rec, ...prev])}
              onSaveAsArticle={handleSaveVisionAsArticle}
            />
          )}
        </main>
      </div>

      {/* Article Reader & Dual-Engine Summarizer Drawer */}
      <ArticleReaderDrawer
        article={activeArticle}
        engine={aiEngine}
        onEngineChange={setAiEngine}
        gemmaConfig={gemmaConfig}
        onGemmaConfigChange={setGemmaConfig}
        isSummarizing={Boolean(activeArticle && summarizingId === activeArticle.id)}
        summaryError={summaryError}
        onSummarize={(art, eng, deep) => void handleSummarize(art, eng, deep)}
        onToggleBookmark={handleToggleBookmark}
        onToggleLike={handleToggleLike}
        onDismiss={handleDismissArticle}
        onAskAboutArticle={(art) => {
          setChatContextArticle(art);
          setActiveArticleId(null);
          setActiveView('chat');
        }}
        onClose={() => setActiveArticleId(null)}
      />

      {/* Multi-Source Subscriptions Manager Modal */}
      <SubscriptionsModal
        isOpen={subsModalOpen}
        subscriptions={subscriptions}
        onClose={() => setSubsModalOpen(false)}
        onAddSubscription={handleAddSubscription}
        onRefreshSubscription={handleRefreshSubscription}
        onToggleSubscription={handleToggleSubscription}
        onDeleteSubscription={handleDeleteSubscription}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <FolioStreamApp />
    </ErrorBoundary>
  );
}
