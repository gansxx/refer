import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AISummaryResult,
  Article,
  ArticleLifecycleConfig,
  ArticleTranslation,
  CloudAIConfig,
  DynamicScraperRecipe,
  FetchMode,
  FetchRunLog,
  GeminiChatModel,
  GeminiSummaryModel,
  InteractionType,
  ManagedUser,
  PaginatedResult,
  RankedArticle,
  ReadingEvent,
  RecommendedSource,
  RecommenderParams,
  SchedulerConfig,
  StorageCompressionStats,
  SubscriptionSource,
} from '../src/types.ts';
import {
  RECOMMENDED_SUBSCRIPTION_CATALOG,
  SEED_ARTICLES,
  SEED_READING_EVENTS,
  SEED_SUBSCRIPTIONS,
} from '../src/data/seedData.ts';
import {
  computeInterestProfile,
  DEFAULT_READ_PENALTY,
  DEFAULT_RECOMMENDER_PARAMS,
  INTERACTION_WEIGHTS,
  rankArticles,
} from '../src/lib/recommender.ts';
import { computeNextRunAt } from './schedulerPolicy.ts';
import {
  compressArticleBody,
  computeStorageCompressionStats,
  decompressArticleBody,
  DEFAULT_LIFECYCLE_CONFIG,
  evaluateArticleLifecycle,
  type CompressedArticleRecord,
} from './storageCompression.ts';

interface PasscodeRecord {
  salt: string;
  hash: string;
}

interface UserArticleState {
  read?: boolean;
  bookmarked?: boolean;
  liked?: boolean;
  dismissed?: boolean;
}

interface UserProfileState {
  recommenderParams: RecommenderParams;
  readingEvents: ReadingEvent[];
  articleStates: Record<string, UserArticleState>;
  refreshSeed: number;
}

export function paginateList<T>(
  items: T[],
  rawPage = 1,
  rawPageSize = 10,
): PaginatedResult<T> {
  const pageSize = Math.max(1, Math.min(100, Math.floor(Number(rawPageSize) || 10)));
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.max(1, Math.min(totalPages, Math.floor(Number(rawPage) || 1)));
  const start = (page - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    page,
    pageSize,
    total,
    totalPages,
  };
}

export const DEFAULT_ADMIN_USER_ID = 'usr-admin-1';
export const DEFAULT_ADMIN_EMAIL = (process.env.ADMIN_OWNER_EMAIL || 'gansxxzhgo@gmail.com')
  .trim()
  .toLowerCase();

// Real initial owner account only (no fake placeholder test accounts)
const INITIAL_USERS: ManagedUser[] = [
  {
    id: DEFAULT_ADMIN_USER_ID,
    displayName: '系统管理员',
    email: DEFAULT_ADMIN_EMAIL,
    role: 'admin',
    status: 'active',
    subscriptionsCount: SEED_SUBSCRIPTIONS.length,
    eventsCount: SEED_READING_EVENTS.length,
    lastActiveAt: new Date().toISOString(),
    preferredTopics: ['AI 前沿', '系统工程', '芯片硬件'],
  },
];

function normalizeUserId(raw?: string): string {
  const clean = (raw ?? '').trim().replace(/[^a-zA-Z0-9._@-]/g, '').slice(0, 80);
  return clean || DEFAULT_ADMIN_USER_ID;
}

export interface ServerAdminStoreOptions {
  persistMembersPath?: string | null;
  persistStatePath?: string | null;
}

interface PersistedSubscriptionMeta {
  seenUrls?: string[];
  lastFetchedAt?: string;
  lastFetchStatus?: string;
  scraperRecipe?: DynamicScraperRecipe;
}

interface PersistedSchedulerState {
  schedulerConfig?: SchedulerConfig;
  subscriptionMeta?: Record<string, PersistedSubscriptionMeta>;
}

export class ServerAdminStore {
  private subscriptions: SubscriptionSource[];
  private articles: Article[];
  private compressedBodies = new Map<string, CompressedArticleRecord>();
  private lifecycleConfig: ArticleLifecycleConfig = { ...DEFAULT_LIFECYCLE_CONFIG };
  private users: ManagedUser[];
  private userProfiles = new Map<string, UserProfileState>();
  private schedulerConfig: SchedulerConfig;
  private persistMembersPath: string | null;
  private persistStatePath: string | null;
  private cloudPolicy: {
    defaultSummaryModel: GeminiSummaryModel;
    defaultChatModel: GeminiChatModel;
    visionModel: 'gemini-4-neon';
    dailyCloudQuotaPerUser: number;
    enableCloudFallback: boolean;
  };

  constructor(options: ServerAdminStoreOptions = {}) {
    this.persistMembersPath =
      options.persistMembersPath === undefined
        ? path.resolve(process.cwd(), 'server', 'data', 'members.json')
        : options.persistMembersPath;
    this.persistStatePath =
      options.persistStatePath !== undefined
        ? options.persistStatePath
        : options.persistMembersPath === null
          ? null
          : path.resolve(process.cwd(), 'server', 'data', 'scheduler-state.json');
    this.subscriptions = SEED_SUBSCRIPTIONS.map((s) => ({
      ...s,
      seenUrls: [],
    }));
    this.articles = SEED_ARTICLES.map((a, idx) => ({
      ...a,
      published: true,
      featured: idx === 0,
      read: false,
    }));
    // Apply initial gzip storage compression for stored article bodies
    for (const art of this.articles) {
      this.compressArticleRecord(art);
    }
    this.users = this.loadPersistedMembers();

    // Initialize default owner's isolated recommendation profile
    this.userProfiles.set(DEFAULT_ADMIN_USER_ID, {
      recommenderParams: {
        ...DEFAULT_RECOMMENDER_PARAMS,
        topicBoosts: { ...DEFAULT_RECOMMENDER_PARAMS.topicBoosts },
      },
      readingEvents: SEED_READING_EVENTS.map((e) => ({ ...e })),
      articleStates: {},
      refreshSeed: 0,
    });

    this.schedulerConfig = {
      enabled: true,
      intervalMinutes: 60,
      fetchFullContent: true,
      autoSummarizeNew: false,
      nextRunAt: computeNextRunAt(60),
      lastRunSummary: '已启用持久化定时拉取，等待首个调度周期或点击立即拉取',
      logs: [],
    };
    this.loadPersistedSchedulerState();

    this.cloudPolicy = {
      defaultSummaryModel: 'gemini-4-hydrogen',
      defaultChatModel: 'gemini-4-hydrogen',
      visionModel: 'gemini-4-neon',
      dailyCloudQuotaPerUser: 120,
      enableCloudFallback: true,
    };
  }

  private loadPersistedMembers(): ManagedUser[] {
    const ownerEmail = DEFAULT_ADMIN_EMAIL;
    const defaultOwner: ManagedUser = { ...INITIAL_USERS[0], email: ownerEmail };
    if (!this.persistMembersPath) {
      return [defaultOwner];
    }
    try {
      if (!fs.existsSync(this.persistMembersPath)) {
        return [defaultOwner];
      }
      const raw = fs.readFileSync(this.persistMembersPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [defaultOwner];
      const loaded: ManagedUser[] = parsed
        .filter((u): u is ManagedUser => Boolean(u && typeof u.email === 'string' && u.email.includes('@')))
        .map((u) => ({
          ...u,
          email: u.email.trim().toLowerCase(),
        }));
      const hasOwner = loaded.some((u) => u.id === DEFAULT_ADMIN_USER_ID || u.email === ownerEmail);
      if (!hasOwner) {
        loaded.unshift(defaultOwner);
      } else {
        for (const u of loaded) {
          if (u.email === ownerEmail || u.id === DEFAULT_ADMIN_USER_ID) {
            u.id = DEFAULT_ADMIN_USER_ID;
            u.email = ownerEmail;
            u.role = 'admin';
            u.status = 'active';
          }
        }
      }
      return loaded;
    } catch {
      return [defaultOwner];
    }
  }

  private persistMembers(): void {
    if (!this.persistMembersPath) return;
    try {
      fs.mkdirSync(path.dirname(this.persistMembersPath), { recursive: true });
      fs.writeFileSync(this.persistMembersPath, JSON.stringify(this.users, null, 2), 'utf8');
    } catch {
      // Non-fatal in read-only environments
    }
  }

  private loadPersistedSchedulerState(): void {
    if (!this.persistStatePath) return;
    try {
      if (!fs.existsSync(this.persistStatePath)) return;
      const raw = fs.readFileSync(this.persistStatePath, 'utf8');
      const parsed = JSON.parse(raw) as PersistedSchedulerState;
      if (parsed.schedulerConfig && typeof parsed.schedulerConfig === 'object') {
        const sc = parsed.schedulerConfig;
        const intervalMinutes =
          typeof sc.intervalMinutes === 'number' && !Number.isNaN(sc.intervalMinutes)
            ? Math.max(5, Math.min(1440, Math.round(sc.intervalMinutes)))
            : this.schedulerConfig.intervalMinutes;
        const enabled =
          typeof sc.enabled === 'boolean' ? sc.enabled : this.schedulerConfig.enabled;
        this.schedulerConfig = {
          enabled,
          intervalMinutes,
          fetchFullContent:
            typeof sc.fetchFullContent === 'boolean'
              ? sc.fetchFullContent
              : this.schedulerConfig.fetchFullContent,
          autoSummarizeNew:
            typeof sc.autoSummarizeNew === 'boolean'
              ? sc.autoSummarizeNew
              : this.schedulerConfig.autoSummarizeNew,
          lastRunAt: typeof sc.lastRunAt === 'string' ? sc.lastRunAt : undefined,
          nextRunAt:
            typeof sc.nextRunAt === 'string'
              ? sc.nextRunAt
              : enabled
                ? computeNextRunAt(
                    intervalMinutes,
                    sc.lastRunAt && Number.isFinite(Date.parse(sc.lastRunAt))
                      ? Date.parse(sc.lastRunAt)
                      : Date.now(),
                  )
                : undefined,
          lastRunSummary:
            typeof sc.lastRunSummary === 'string'
              ? sc.lastRunSummary
              : this.schedulerConfig.lastRunSummary,
          logs: Array.isArray(sc.logs) ? sc.logs.slice(0, 20) : [],
        };
      }
      if (parsed.subscriptionMeta && typeof parsed.subscriptionMeta === 'object') {
        for (const sub of this.subscriptions) {
          const meta = parsed.subscriptionMeta[sub.id];
          if (!meta || typeof meta !== 'object') continue;
          if (Array.isArray(meta.seenUrls)) {
            sub.seenUrls = meta.seenUrls.filter((u): u is string => typeof u === 'string').slice(0, 200);
          }
          if (typeof meta.lastFetchedAt === 'string') sub.lastFetchedAt = meta.lastFetchedAt;
          if (typeof meta.lastFetchStatus === 'string') sub.lastFetchStatus = meta.lastFetchStatus;
          if (meta.scraperRecipe && typeof meta.scraperRecipe === 'object') {
            sub.scraperRecipe = meta.scraperRecipe;
          }
        }
      }
    } catch {
      // Non-fatal in read-only or corrupted state environments
    }
  }

  private persistSchedulerState(): void {
    if (!this.persistStatePath) return;
    try {
      const subscriptionMeta: Record<string, PersistedSubscriptionMeta> = {};
      for (const sub of this.subscriptions) {
        subscriptionMeta[sub.id] = {
          seenUrls: sub.seenUrls ? sub.seenUrls.slice(0, 200) : [],
          lastFetchedAt: sub.lastFetchedAt,
          lastFetchStatus: sub.lastFetchStatus,
          scraperRecipe: sub.scraperRecipe,
        };
      }
      const payload: PersistedSchedulerState = {
        schedulerConfig: this.schedulerConfig,
        subscriptionMeta,
      };
      fs.mkdirSync(path.dirname(this.persistStatePath), { recursive: true });
      fs.writeFileSync(this.persistStatePath, JSON.stringify(payload, null, 2), 'utf8');
    } catch {
      // Non-fatal in read-only environments
    }
  }

  private ensureUserProfile(rawUserId?: string): { userId: string; profile: UserProfileState } {
    const userId = normalizeUserId(rawUserId);
    let profile = this.userProfiles.get(userId);
    if (!profile) {
      // Fresh per-user profile starts neutral (isolated from every other user!)
      profile = {
        recommenderParams: {
          mmrLambda: DEFAULT_RECOMMENDER_PARAMS.mmrLambda,
          timeDecayRate: DEFAULT_RECOMMENDER_PARAMS.timeDecayRate,
          freshnessWeight: DEFAULT_RECOMMENDER_PARAMS.freshnessWeight ?? 0.32,
          readPenalty: DEFAULT_RECOMMENDER_PARAMS.readPenalty ?? DEFAULT_READ_PENALTY,
          explorationAlpha: DEFAULT_RECOMMENDER_PARAMS.explorationAlpha,
          topicBoosts: {
            'AI 前沿': 0,
            '系统工程': 0,
            '芯片硬件': 0,
            '产品设计': 0,
            '能源科学': 0,
            '行业观察': 0,
          },
        },
        readingEvents: [],
        articleStates: {},
        refreshSeed: 0,
      };
      this.userProfiles.set(userId, profile);
    }
    return { userId, profile };
  }

  // ---------- Firebase Allowlist Authorization ----------
  findMemberByEmail(email: string): ManagedUser | undefined {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) return undefined;
    const found = this.users.find((u) => u.email.trim().toLowerCase() === cleanEmail);
    return found ? { ...found } : undefined;
  }

  findActiveMemberByEmail(email: string): ManagedUser | undefined {
    const member = this.findMemberByEmail(email);
    if (!member || member.status !== 'active') return undefined;
    return member;
  }

  canAccessAdmin(email: string): boolean {
    const member = this.findActiveMemberByEmail(email);
    return Boolean(member && (member.role === 'admin' || member.role === 'editor'));
  }

  isAdminOwnerOrAdmin(email: string): boolean {
    const member = this.findActiveMemberByEmail(email);
    return Boolean(member && member.role === 'admin');
  }

  // ---------- Per-User Personalized Recommendation Engine ----------
  getRecommenderParams(rawUserId?: string): RecommenderParams {
    const { profile } = this.ensureUserProfile(rawUserId);
    return {
      ...profile.recommenderParams,
      topicBoosts: { ...profile.recommenderParams.topicBoosts },
    };
  }

  updateRecommenderParams(
    next: Partial<RecommenderParams>,
    rawUserId?: string,
  ): RecommenderParams {
    const { profile } = this.ensureUserProfile(rawUserId);
    if (typeof next.mmrLambda === 'number' && !Number.isNaN(next.mmrLambda)) {
      profile.recommenderParams.mmrLambda = Math.max(0.1, Math.min(0.99, next.mmrLambda));
    }
    if (typeof next.timeDecayRate === 'number' && !Number.isNaN(next.timeDecayRate)) {
      profile.recommenderParams.timeDecayRate = Math.max(0.01, Math.min(0.5, next.timeDecayRate));
    }
    if (typeof next.freshnessWeight === 'number' && !Number.isNaN(next.freshnessWeight)) {
      profile.recommenderParams.freshnessWeight = Math.max(
        0.1,
        Math.min(0.6, next.freshnessWeight),
      );
    }
    if (typeof next.readPenalty === 'number' && !Number.isNaN(next.readPenalty)) {
      profile.recommenderParams.readPenalty = Math.max(0, Math.min(0.95, next.readPenalty));
    }
    if (typeof next.explorationAlpha === 'number' && !Number.isNaN(next.explorationAlpha)) {
      profile.recommenderParams.explorationAlpha = Math.max(
        0,
        Math.min(0.8, next.explorationAlpha),
      );
    }
    if (next.topicBoosts && typeof next.topicBoosts === 'object') {
      const cleaned: Record<string, number> = { ...profile.recommenderParams.topicBoosts };
      for (const [k, v] of Object.entries(next.topicBoosts)) {
        if (typeof v === 'number' && !Number.isNaN(v)) {
          cleaned[k.slice(0, 40)] = Math.max(-1, Math.min(2, v));
        }
      }
      profile.recommenderParams.topicBoosts = cleaned;
    }
    return this.getRecommenderParams(rawUserId);
  }

  /**
   * Resets and rotates a user's recommendation exploration seed on every client refresh
   * so each refresh computes a fresh time-aware ranking pass.
   */
  resetUserRecommendationRefresh(rawUserId?: string): number {
    const { profile } = this.ensureUserProfile(rawUserId);
    const nextSeed = (profile.refreshSeed + 1 + (Date.now() % 997)) >>> 0;
    profile.refreshSeed = nextSeed === profile.refreshSeed ? profile.refreshSeed + 1 : nextSeed;
    return profile.refreshSeed;
  }

  getRankedFeed(includeUnpublished = false, rawUserId?: string): RankedArticle[] {
    const { profile } = this.ensureUserProfile(rawUserId);
    const enabledSourceIds = new Set(
      this.subscriptions.filter((s) => s.enabled).map((s) => s.id),
    );
    const pool = this.articles
      .filter((a) => {
        if (!includeUnpublished && a.published === false) return false;
        return a.sourceId === 'vision-archive' || enabledSourceIds.has(a.sourceId);
      })
      .map((a) => {
        const hydrated = this.hydrateArticle(a);
        const st = profile.articleStates[a.id];
        return {
          ...hydrated,
          read: st?.read ?? false,
          bookmarked: st?.bookmarked ?? false,
          liked: st?.liked ?? false,
          dismissed: st?.dismissed ?? false,
        };
      });

    return rankArticles(pool, profile.readingEvents, profile.recommenderParams, Date.now(), {
      refreshSeed: profile.refreshSeed,
    });
  }

  recordReadingEvent(input: {
    articleId: string;
    eventType: InteractionType;
    userId?: string;
  }): ReadingEvent | null {
    const article = this.articles.find((a) => a.id === input.articleId);
    if (!article) return null;

    const { userId, profile } = this.ensureUserProfile(input.userId);
    const st = profile.articleStates[article.id] ?? {};
    if (input.eventType === 'bookmark') {
      st.bookmarked = !st.bookmarked;
    } else if (input.eventType === 'like') {
      st.liked = !st.liked;
    } else if (input.eventType === 'dismiss') {
      st.dismissed = true;
    } else if (input.eventType === 'view') {
      st.read = true;
    }
    profile.articleStates[article.id] = st;

    const ev: ReadingEvent = {
      id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      articleId: article.id,
      articleTitle: article.title,
      category: article.category,
      tags: [...article.tags],
      eventType: input.eventType,
      weight: INTERACTION_WEIGHTS[input.eventType],
      timestamp: new Date().toISOString(),
    };

    profile.readingEvents = [ev, ...profile.readingEvents].slice(0, 120);

    const userRecord = this.users.find((u) => u.id === userId);
    if (userRecord) {
      userRecord.eventsCount = profile.readingEvents.length;
      userRecord.lastActiveAt = ev.timestamp;
      const topTopics = computeInterestProfile(
        profile.readingEvents,
        profile.recommenderParams.topicBoosts,
      )
        .slice(0, 3)
        .map((t) => t.category);
      userRecord.preferredTopics = topTopics;
    }
    return ev;
  }

  setUserArticleRead(
    articleId: string,
    read: boolean,
    rawUserId?: string,
  ): Article | null {
    const art = this.articles.find((a) => a.id === articleId);
    if (!art) return null;
    const { profile } = this.ensureUserProfile(rawUserId);
    profile.articleStates[articleId] = {
      ...(profile.articleStates[articleId] ?? {}),
      read,
    };
    return {
      ...this.hydrateArticle(art),
      ...profile.articleStates[articleId],
    };
  }

  markAllRead(sourceId?: string, rawUserId?: string): number {
    const { profile } = this.ensureUserProfile(rawUserId);
    let count = 0;
    for (const art of this.articles) {
      if (!sourceId || sourceId === 'all' || art.sourceId === sourceId) {
        const st = profile.articleStates[art.id] ?? {};
        if (!st.read) {
          profile.articleStates[art.id] = { ...st, read: true };
          count++;
        }
      }
    }
    return count;
  }

  clearReadingEvents(rawUserId?: string): void {
    const { userId, profile } = this.ensureUserProfile(rawUserId);
    profile.readingEvents = [];
    const userRecord = this.users.find((u) => u.id === userId);
    if (userRecord) userRecord.eventsCount = 0;
  }

  getReadingEvents(rawUserId?: string): ReadingEvent[] {
    const { profile } = this.ensureUserProfile(rawUserId);
    return [...profile.readingEvents];
  }

  // ---------- Personalized Recommended Subscriptions ----------
  getRecommendedSources(rawUserId?: string): RecommendedSource[] {
    const { profile } = this.ensureUserProfile(rawUserId);
    const interestList = computeInterestProfile(
      profile.readingEvents,
      profile.recommenderParams.topicBoosts,
    );
    const topicScoreMap = new Map(interestList.map((t) => [t.category, t.score]));
    const subscribedUrls = new Set(
      this.subscriptions.map((s) => s.url.trim().toLowerCase().replace(/\/+$/, '')),
    );

    return RECOMMENDED_SUBSCRIPTION_CATALOG.filter(
      (rec) => !subscribedUrls.has(rec.url.trim().toLowerCase().replace(/\/+$/, '')),
    )
      .map((rec) => {
        const baseTopicScore = topicScoreMap.get(rec.category) ?? 50;
        const modeBonus = rec.fetchMode === 'ai-dynamic' ? 4 : 0;
        const score = Math.min(99, Math.round(baseTopicScore + modeBonus));
        const reason =
          rec.fetchMode === 'ai-dynamic'
            ? '支持无 RSS 网页 AI 动态增量抓取示例'
            : baseTopicScore >= 65
              ? `高度契合你的「${rec.category}」阅读偏好`
              : `拓展「${rec.category}」高质量信源`;
        return {
          ...rec,
          matchScore: score,
          matchReason: reason,
        };
      })
      .sort((a, b) => (b.matchScore ?? 0) - (a.matchScore ?? 0));
  }

  // ---------- Scheduler Config & Logs ----------
  getSchedulerConfig(): SchedulerConfig {
    return {
      ...this.schedulerConfig,
      logs: [...this.schedulerConfig.logs],
    };
  }

  updateSchedulerConfig(
    patch: Partial<
      Pick<SchedulerConfig, 'enabled' | 'intervalMinutes' | 'fetchFullContent' | 'autoSummarizeNew'>
    >,
  ): SchedulerConfig {
    if (typeof patch.enabled === 'boolean') {
      this.schedulerConfig.enabled = patch.enabled;
    }
    if (typeof patch.intervalMinutes === 'number' && !Number.isNaN(patch.intervalMinutes)) {
      this.schedulerConfig.intervalMinutes = Math.max(
        5,
        Math.min(1440, Math.round(patch.intervalMinutes)),
      );
    }
    if (typeof patch.fetchFullContent === 'boolean') {
      this.schedulerConfig.fetchFullContent = patch.fetchFullContent;
    }
    if (typeof patch.autoSummarizeNew === 'boolean') {
      this.schedulerConfig.autoSummarizeNew = patch.autoSummarizeNew;
    }
    this.schedulerConfig.nextRunAt = this.schedulerConfig.enabled
      ? computeNextRunAt(this.schedulerConfig.intervalMinutes)
      : undefined;
    this.persistSchedulerState();
    return this.getSchedulerConfig();
  }

  recordFetchRunLog(log: FetchRunLog): SchedulerConfig {
    this.schedulerConfig.lastRunAt = log.timestamp;
    this.schedulerConfig.nextRunAt = this.schedulerConfig.enabled
      ? computeNextRunAt(this.schedulerConfig.intervalMinutes)
      : undefined;
    this.schedulerConfig.lastRunSummary = `检查 ${log.sourcesChecked} 源 · 新增 ${log.newArticlesAdded} 篇 · 跳过重复 ${log.skippedDuplicates} 篇 · 全文补全 ${log.fullTextFetched} 篇`;
    this.schedulerConfig.logs = [log, ...this.schedulerConfig.logs].slice(0, 20);
    this.persistSchedulerState();
    return this.getSchedulerConfig();
  }

  // ---------- Content & Subscriptions Management ----------
  getSubscriptions(): SubscriptionSource[] {
    return this.subscriptions.map((s) => ({
      ...s,
      seenUrls: s.seenUrls ? [...s.seenUrls] : [],
    }));
  }

  getSubscriptionById(id: string): SubscriptionSource | undefined {
    return this.subscriptions.find((s) => s.id === id);
  }

  addSubscription(sub: SubscriptionSource, newArticles: Article[]): number {
    const existingUrls = new Set(this.articles.map((a) => a.url));
    const uniqueNew = newArticles
      .filter((a) => !existingUrls.has(a.url))
      .map((a) => ({ ...a, published: true, read: false }));
    const seen = Array.from(
      new Set([...(sub.seenUrls ?? []), ...newArticles.map((a) => a.url)]),
    ).slice(0, 200);
    this.subscriptions = [{ ...sub, seenUrls: seen }, ...this.subscriptions];
    this.articles = [...uniqueNew, ...this.articles];
    this.persistSchedulerState();
    return uniqueNew.length;
  }

  appendArticlesToSubscription(
    subId: string,
    newArticles: Article[],
    statusMessage: string,
    recipe?: DynamicScraperRecipe,
  ): { addedCount: number; skippedCount: number } {
    const sub = this.subscriptions.find((s) => s.id === subId);
    const existingUrls = new Set([
      ...this.articles.map((a) => a.url),
      ...(sub?.seenUrls ?? []),
    ]);
    const uniqueNew: Article[] = [];
    let skippedCount = 0;
    for (const art of newArticles) {
      if (existingUrls.has(art.url)) {
        skippedCount++;
        continue;
      }
      existingUrls.add(art.url);
      uniqueNew.push({ ...art, published: true, read: false });
    }
    if (uniqueNew.length > 0) {
      this.articles = [...uniqueNew, ...this.articles];
    }
    if (sub) {
      sub.lastFetchedAt = new Date().toISOString();
      sub.lastFetchStatus = statusMessage;
      sub.seenUrls = Array.from(
        new Set([...(sub.seenUrls ?? []), ...newArticles.map((a) => a.url)]),
      ).slice(0, 200);
      if (recipe) sub.scraperRecipe = recipe;
    }
    this.persistSchedulerState();
    return { addedCount: uniqueNew.length, skippedCount };
  }

  updateSubscription(
    id: string,
    patch: Partial<
      Pick<
        SubscriptionSource,
        | 'name'
        | 'category'
        | 'enabled'
        | 'lastFetchedAt'
        | 'fetchMode'
        | 'fetchFullContent'
        | 'lastFetchStatus'
        | 'scraperRecipe'
      >
    >,
  ): SubscriptionSource | null {
    const sub = this.subscriptions.find((s) => s.id === id);
    if (!sub) return null;
    if (typeof patch.name === 'string' && patch.name.trim()) {
      sub.name = patch.name.trim().slice(0, 100);
    }
    if (typeof patch.category === 'string' && patch.category.trim()) {
      sub.category = patch.category.trim().slice(0, 40);
    }
    if (typeof patch.enabled === 'boolean') sub.enabled = patch.enabled;
    if (typeof patch.lastFetchedAt === 'string') sub.lastFetchedAt = patch.lastFetchedAt;
    if (patch.fetchMode && (['rss', 'html-auto', 'ai-dynamic'] as FetchMode[]).includes(patch.fetchMode)) {
      sub.fetchMode = patch.fetchMode;
    }
    if (typeof patch.fetchFullContent === 'boolean') {
      sub.fetchFullContent = patch.fetchFullContent;
    }
    if (typeof patch.lastFetchStatus === 'string') {
      sub.lastFetchStatus = patch.lastFetchStatus.slice(0, 200);
    }
    if (patch.scraperRecipe) {
      sub.scraperRecipe = patch.scraperRecipe;
    }
    this.persistSchedulerState();
    return { ...sub };
  }

  deleteSubscription(id: string): boolean {
    const before = this.subscriptions.length;
    this.subscriptions = this.subscriptions.filter((s) => s.id !== id);
    return this.subscriptions.length < before;
  }

  private compressArticleRecord(art: Article): void {
    const plain = art.content || (this.compressedBodies.get(art.id)
      ? decompressArticleBody(this.compressedBodies.get(art.id)!.gzipContent)
      : '');
    if (!plain) return;
    const { gzipContent, rawBytes, compressedBytes } = compressArticleBody(plain);
    this.compressedBodies.set(art.id, {
      articleId: art.id,
      gzipContent,
      rawBytes,
      compressedBytes,
      compressedAt: new Date().toISOString(),
    });
    art.content = '';
    art.compressedStored = true;
    art.rawContentBytes = rawBytes;
    art.compressedContentBytes = compressedBytes;
  }

  private hydrateArticle(art: Article): Article {
    const rec = this.compressedBodies.get(art.id);
    if (rec && !art.content) {
      return {
        ...art,
        content: decompressArticleBody(rec.gzipContent),
        compressedStored: true,
        rawContentBytes: rec.rawBytes,
        compressedContentBytes: rec.compressedBytes,
      };
    }
    return { ...art };
  }

  private collectProtectedArticleIds(): Set<string> {
    const protectedSet = new Set<string>();
    for (const profile of this.userProfiles.values()) {
      for (const [artId, st] of Object.entries(profile.articleStates)) {
        if (st.bookmarked) protectedSet.add(artId);
      }
    }
    return protectedSet;
  }

  private toLightweightArticle(art: Article): Article {
    const rec = this.compressedBodies.get(art.id);
    const plainLen = rec
      ? decompressArticleBody(rec.gzipContent).length
      : (art.content || '').length;
    return {
      ...art,
      content: '',
      contentLength: plainLen,
      compressedStored: Boolean(rec || art.compressedStored),
      rawContentBytes: rec?.rawBytes ?? art.rawContentBytes,
      compressedContentBytes: rec?.compressedBytes ?? art.compressedContentBytes,
    };
  }

  getAllArticles(): Article[] {
    return this.articles.map((a) => this.hydrateArticle(a));
  }

  getArticleCountsSummary(): {
    total: number;
    published: number;
    fullTextCount: number;
    videoCount: number;
    protectedCount: number;
  } {
    const protectedIds = this.collectProtectedArticleIds();
    let published = 0;
    let fullTextCount = 0;
    let videoCount = 0;
    let protectedCount = 0;
    for (const a of this.articles) {
      if (a.published !== false) published++;
      if (a.fullTextFetched) fullTextCount++;
      if (a.sourceType === 'video' || a.videoMeta?.metadataOnly) videoCount++;
      if (a.featured || a.bookmarked || protectedIds.has(a.id)) protectedCount++;
    }
    return {
      total: this.articles.length,
      published,
      fullTextCount,
      videoCount,
      protectedCount,
    };
  }

  getPaginatedArticles(options: {
    page?: number;
    pageSize?: number;
    search?: string;
    filter?: string;
  }): PaginatedResult<Article> {
    const q = (options.search ?? '').trim().toLowerCase();
    const filter = (options.filter ?? 'all').trim();
    const filtered = this.articles.filter((a) => {
      if (filter === 'fulltext' && !a.fullTextFetched) return false;
      if (filter === 'excerpt' && (a.fullTextFetched || a.sourceType === 'video' || a.videoMeta)) {
        return false;
      }
      if (filter === 'video' && a.sourceType !== 'video' && !a.videoMeta) return false;
      if (filter === 'social' && a.sourceType !== 'social') return false;
      if (!q) return true;
      return (
        a.title.toLowerCase().includes(q) ||
        a.sourceName.toLowerCase().includes(q) ||
        a.category.toLowerCase().includes(q)
      );
    });
    const paged = paginateList(filtered, options.page, options.pageSize);
    return {
      ...paged,
      items: paged.items.map((a) => this.toLightweightArticle(a)),
    };
  }

  getPaginatedRankedFeed(
    includeUnpublished = true,
    rawUserId?: string,
    page = 1,
    pageSize = 10,
  ): PaginatedResult<RankedArticle> {
    const full = this.getRankedFeed(includeUnpublished, rawUserId);
    const paged = paginateList(full, page, pageSize);
    return {
      ...paged,
      items: paged.items.map((entry) => ({
        ...entry,
        article: this.toLightweightArticle(entry.article),
      })),
    };
  }

  getPaginatedSubscriptions(page = 1, pageSize = 8): PaginatedResult<SubscriptionSource> {
    return paginateList(this.getSubscriptions(), page, pageSize);
  }

  getPaginatedUsers(page = 1, pageSize = 10): PaginatedResult<ManagedUser> {
    return paginateList(this.getUsers(), page, pageSize);
  }

  getPaginatedSchedulerLogs(page = 1, pageSize = 8): PaginatedResult<FetchRunLog> {
    return paginateList(this.schedulerConfig.logs, page, pageSize);
  }

  getArticleById(id: string): Article | undefined {
    const art = this.articles.find((a) => a.id === id);
    return art ? this.hydrateArticle(art) : undefined;
  }

  getUserArticleById(id: string, rawUserId?: string): Article | undefined {
    const art = this.articles.find((a) => a.id === id);
    if (!art) return undefined;
    const { profile } = this.ensureUserProfile(rawUserId);
    const st = profile.articleStates[id];
    return {
      ...this.hydrateArticle(art),
      read: st?.read ?? false,
      bookmarked: st?.bookmarked ?? false,
      liked: st?.liked ?? false,
      dismissed: st?.dismissed ?? false,
    };
  }

  addArticle(article: Article): Article {
    const entry: Article = {
      ...article,
      published: article.published ?? true,
      read: article.read ?? false,
    };
    this.articles = [entry, ...this.articles];
    if (this.lifecycleConfig.compressionEnabled && this.lifecycleConfig.compressAfterDays === 0) {
      this.compressArticleRecord(entry);
    }
    return this.hydrateArticle(entry);
  }

  updateArticle(
    id: string,
    patch: Partial<
      Pick<
        Article,
        | 'title'
        | 'category'
        | 'published'
        | 'featured'
        | 'read'
        | 'bookmarked'
        | 'liked'
        | 'dismissed'
        | 'content'
        | 'excerpt'
        | 'coverImage'
        | 'fullTextFetched'
        | 'readMinutes'
      >
    > & { aiSummary?: AISummaryResult; tags?: string[]; translation?: ArticleTranslation },
  ): Article | null {
    const art = this.articles.find((a) => a.id === id);
    if (!art) return null;
    if (typeof patch.title === 'string' && patch.title.trim()) {
      art.title = patch.title.trim().slice(0, 240);
    }
    if (typeof patch.category === 'string' && patch.category.trim()) {
      art.category = patch.category.trim().slice(0, 40);
    }
    if (typeof patch.published === 'boolean') art.published = patch.published;
    if (typeof patch.featured === 'boolean') art.featured = patch.featured;
    if (typeof patch.read === 'boolean') art.read = patch.read;
    if (typeof patch.bookmarked === 'boolean') art.bookmarked = patch.bookmarked;
    if (typeof patch.liked === 'boolean') art.liked = patch.liked;
    if (typeof patch.dismissed === 'boolean') art.dismissed = patch.dismissed;
    if (typeof patch.content === 'string' && patch.content.trim()) {
      art.content = patch.content.slice(0, 18000);
      this.compressedBodies.delete(art.id);
      art.compressedStored = false;
      if (this.lifecycleConfig.compressionEnabled && this.lifecycleConfig.compressAfterDays === 0) {
        this.compressArticleRecord(art);
      }
    }
    if (typeof patch.excerpt === 'string' && patch.excerpt.trim()) {
      art.excerpt = patch.excerpt.slice(0, 400);
    }
    if (typeof patch.coverImage === 'string' && /^https?:\/\//i.test(patch.coverImage)) {
      art.coverImage = patch.coverImage;
    }
    if (typeof patch.fullTextFetched === 'boolean') art.fullTextFetched = patch.fullTextFetched;
    if (typeof patch.readMinutes === 'number' && !Number.isNaN(patch.readMinutes)) {
      art.readMinutes = Math.max(1, Math.min(45, Math.round(patch.readMinutes)));
    }
    if (Array.isArray(patch.tags) && patch.tags.length > 0) art.tags = patch.tags.slice(0, 8);
    if (patch.aiSummary) art.aiSummary = patch.aiSummary;
    if (patch.translation) art.translation = patch.translation;
    return this.hydrateArticle(art);
  }

  deleteArticle(id: string): boolean {
    const before = this.articles.length;
    this.articles = this.articles.filter((a) => a.id !== id);
    this.compressedBodies.delete(id);
    return this.articles.length < before;
  }

  // ---------- Article Lifecycle & Gzip Compression Storage ----------
  getLifecycleConfig(): ArticleLifecycleConfig {
    return { ...this.lifecycleConfig };
  }

  updateLifecycleConfig(patch: Partial<ArticleLifecycleConfig>): ArticleLifecycleConfig {
    if (typeof patch.retentionDays === 'number' && !Number.isNaN(patch.retentionDays)) {
      this.lifecycleConfig.retentionDays = Math.max(1, Math.min(3650, Math.round(patch.retentionDays)));
    }
    if (typeof patch.compressAfterDays === 'number' && !Number.isNaN(patch.compressAfterDays)) {
      this.lifecycleConfig.compressAfterDays = Math.max(0, Math.min(365, Math.round(patch.compressAfterDays)));
    }
    if (typeof patch.compressionEnabled === 'boolean') {
      this.lifecycleConfig.compressionEnabled = patch.compressionEnabled;
      if (!patch.compressionEnabled) {
        // Decompress stored articles if admin turns compression off
        for (const art of this.articles) {
          const rec = this.compressedBodies.get(art.id);
          if (rec) {
            art.content = decompressArticleBody(rec.gzipContent);
            art.compressedStored = false;
            this.compressedBodies.delete(art.id);
          }
        }
      }
    }
    if (typeof patch.maxArticles === 'number' && !Number.isNaN(patch.maxArticles)) {
      this.lifecycleConfig.maxArticles = Math.max(10, Math.min(50000, Math.round(patch.maxArticles)));
    }
    if (typeof patch.protectBookmarkedAndFeatured === 'boolean') {
      this.lifecycleConfig.protectBookmarkedAndFeatured = patch.protectBookmarkedAndFeatured;
    }
    if (typeof patch.autoCleanupEnabled === 'boolean') {
      this.lifecycleConfig.autoCleanupEnabled = patch.autoCleanupEnabled;
    }
    return this.getLifecycleConfig();
  }

  getStorageStats(): StorageCompressionStats {
    return computeStorageCompressionStats(
      this.articles,
      this.compressedBodies,
      this.lifecycleConfig,
      this.collectProtectedArticleIds(),
    );
  }

  runLifecycleAndCompression(): {
    purgedCount: number;
    compressedCount: number;
    stats: StorageCompressionStats;
    config: ArticleLifecycleConfig;
  } {
    const protectedIds = this.collectProtectedArticleIds();
    const evalRes = evaluateArticleLifecycle(this.articles, this.lifecycleConfig, protectedIds);

    const purgedSet = new Set(evalRes.purgedIds);
    if (purgedSet.size > 0) {
      this.articles = this.articles.filter((a) => !purgedSet.has(a.id));
      for (const id of purgedSet) {
        this.compressedBodies.delete(id);
      }
    }

    let compressedCount = 0;
    const candidateSet = new Set(evalRes.compressCandidateIds);
    for (const art of this.articles) {
      if (candidateSet.has(art.id)) {
        if (!this.compressedBodies.has(art.id)) {
          this.compressArticleRecord(art);
          compressedCount++;
        }
      }
    }

    const stats = this.getStorageStats();
    this.lifecycleConfig.lastCleanupAt = new Date().toISOString();
    this.lifecycleConfig.lastCleanupSummary = `清理过期 ${evalRes.purgedIds.length} 篇 · 新压缩 ${compressedCount} 篇 · 累计压缩率 ${stats.compressionRatioPct}%`;

    return {
      purgedCount: evalRes.purgedIds.length,
      compressedCount,
      stats,
      config: this.getLifecycleConfig(),
    };
  }

  // ---------- User Management ----------
  getUsers(): ManagedUser[] {
    return this.users.map((u) => ({ ...u }));
  }

  syncAuthenticatedFirebaseUser(input: { uid: string; displayName: string; email: string }): ManagedUser | null {
    const cleanEmail = input.email.trim().toLowerCase().slice(0, 120);
    if (!cleanEmail) return null;
    const member = this.users.find(
      (u) => u.email.trim().toLowerCase() === cleanEmail && u.status === 'active',
    );
    if (!member) {
      // Strictly reject unlisted or suspended users — never auto-register strangers
      return null;
    }
    member.lastActiveAt = new Date().toISOString();
    const cleanName = input.displayName.trim().slice(0, 80);
    if (cleanName && member.id !== DEFAULT_ADMIN_USER_ID) {
      member.displayName = cleanName;
    }
    this.ensureUserProfile(member.id);
    this.persistMembers();
    return { ...member };
  }

  addUser(input: {
    displayName: string;
    email: string;
    role: 'admin' | 'editor' | 'reader';
  }): ManagedUser {
    const cleanEmail = input.email.trim().toLowerCase().slice(0, 120);
    const cleanName = input.displayName.trim().slice(0, 80);
    if (!cleanName || !cleanEmail.includes('@')) {
      throw new Error('请输入有效的用户昵称与邮箱地址。');
    }
    if (this.users.some((u) => u.email === cleanEmail)) {
      throw new Error('该邮箱已存在用户记录。');
    }
    const newUser: ManagedUser = {
      id: `usr-${Date.now()}`,
      displayName: cleanName,
      email: cleanEmail,
      role: ['admin', 'editor', 'reader'].includes(input.role) ? input.role : 'reader',
      status: 'active',
      subscriptionsCount: this.subscriptions.length,
      eventsCount: 0,
      lastActiveAt: new Date().toISOString(),
      preferredTopics: [],
    };
    this.users = [...this.users, newUser];
    this.ensureUserProfile(newUser.id);
    this.persistMembers();
    return { ...newUser };
  }

  updateUser(
    id: string,
    patch: Partial<Pick<ManagedUser, 'role' | 'status' | 'displayName'>>,
  ): ManagedUser | null {
    const user = this.users.find((u) => u.id === id);
    if (!user) return null;
    if (user.id === DEFAULT_ADMIN_USER_ID) {
      if (patch.role && patch.role !== 'admin') {
        throw new Error('默认系统管理员不可降级角色。');
      }
      if (patch.status && patch.status !== 'active') {
        throw new Error('默认系统管理员不可停用。');
      }
    }
    if (patch.role && ['admin', 'editor', 'reader'].includes(patch.role)) user.role = patch.role;
    if (patch.status && ['active', 'suspended'].includes(patch.status)) user.status = patch.status;
    if (typeof patch.displayName === 'string' && patch.displayName.trim()) {
      user.displayName = patch.displayName.trim().slice(0, 80);
    }
    this.persistMembers();
    return { ...user };
  }

  deleteUser(id: string): boolean {
    if (id === DEFAULT_ADMIN_USER_ID) {
      throw new Error('默认系统管理员不可删除。');
    }
    const before = this.users.length;
    this.users = this.users.filter((u) => u.id !== id);
    this.userProfiles.delete(id);
    if (this.users.length < before) {
      this.persistMembers();
      return true;
    }
    return false;
  }

  // ---------- Cloud API Key Status & Routing Policy (Never Exposes Raw Secret) ----------
  getCloudAIConfig(): CloudAIConfig {
    const rawKey = (process.env.GEMINI_API_KEY ?? '').trim();
    const configured = rawKey.length > 0 && rawKey !== 'MY_GEMINI_API_KEY';
    const fingerprint = configured
      ? `sha256:${crypto.createHash('sha256').update(rawKey).digest('hex').slice(0, 12)}`
      : '未检测到有效密钥';

    return {
      ...this.cloudPolicy,
      apiKeyConfigured: configured,
      keySource: configured
        ? '服务端环境变量 process.env.GEMINI_API_KEY（严格仅服务端可读）'
        : '未注入（请在 AI Studio Settings > Secrets 配置）',
      keyFingerprint: fingerprint,
    };
  }

  updateCloudAIConfig(
    patch: Partial<{
      defaultSummaryModel: GeminiSummaryModel;
      defaultChatModel: GeminiChatModel;
      dailyCloudQuotaPerUser: number;
      enableCloudFallback: boolean;
    }>,
  ): CloudAIConfig {
    if (
      patch.defaultSummaryModel &&
      (['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-3.5-flash-lite'] as GeminiSummaryModel[]).includes(
        patch.defaultSummaryModel,
      )
    ) {
      this.cloudPolicy.defaultSummaryModel = patch.defaultSummaryModel;
    }
    if (
      patch.defaultChatModel &&
      ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-3.5-flash-lite'].includes(
        patch.defaultChatModel,
      )
    ) {
      this.cloudPolicy.defaultChatModel = patch.defaultChatModel;
    }
    if (
      typeof patch.dailyCloudQuotaPerUser === 'number' &&
      !Number.isNaN(patch.dailyCloudQuotaPerUser)
    ) {
      this.cloudPolicy.dailyCloudQuotaPerUser = Math.max(
        10,
        Math.min(5000, Math.round(patch.dailyCloudQuotaPerUser)),
      );
    }
    if (typeof patch.enableCloudFallback === 'boolean') {
      this.cloudPolicy.enableCloudFallback = patch.enableCloudFallback;
    }
    return this.getCloudAIConfig();
  }
}
