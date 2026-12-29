/**
 * D1-backed Store for FolioStream Cloudflare Worker API
 * Uses parameterized prepared statements and Web-standard APIs only.
 */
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
  TrafficCategory,
  TrafficLogItem,
  TrafficOverview,
} from '../../src/types.ts';
import {
  RECOMMENDED_SUBSCRIPTION_CATALOG,
  SEED_ARTICLES,
  SEED_READING_EVENTS,
  SEED_SUBSCRIPTIONS,
} from '../../src/data/seedData.ts';
import {
  computeInterestProfile,
  DEFAULT_READ_PENALTY,
  DEFAULT_RECOMMENDER_PARAMS,
  INTERACTION_WEIGHTS,
  rankArticles,
} from '../../src/lib/recommender.ts';
import { computeNextRunAt } from '../../server/schedulerPolicy.ts';

export const DEFAULT_ADMIN_USER_ID = 'usr-admin-1';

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

interface CloudPolicyState {
  defaultSummaryModel: GeminiSummaryModel;
  defaultChatModel: GeminiChatModel;
  visionModel: 'gemini-4-neon';
  dailyCloudQuotaPerUser: number;
  enableCloudFallback: boolean;
}

const DEFAULT_LIFECYCLE_CONFIG: ArticleLifecycleConfig = {
  retentionDays: 90,
  compressAfterDays: 0,
  compressionEnabled: true,
  maxArticles: 1000,
  protectBookmarkedAndFeatured: true,
  autoCleanupEnabled: true,
  lastCleanupSummary: '尚未执行手动压缩或清理',
};

const DEFAULT_SCHEDULER_CONFIG: SchedulerConfig = {
  enabled: true,
  intervalMinutes: 60,
  fetchFullContent: true,
  autoSummarizeNew: false,
  lastRunSummary: '已启用持久化定时拉取，等待首个调度周期或点击立即拉取',
  logs: [],
};

const DEFAULT_CLOUD_POLICY: CloudPolicyState = {
  defaultSummaryModel: 'gemini-4-hydrogen',
  defaultChatModel: 'gemini-4-hydrogen',
  visionModel: 'gemini-4-neon',
  dailyCloudQuotaPerUser: 120,
  enableCloudFallback: true,
};

function createEmptyTraffic(): TrafficOverview {
  return {
    startedAt: new Date().toISOString(),
    totalInboundBytes: 0,
    totalOutboundBytes: 0,
    totalRequests: 0,
    inboundByCategory: {},
    outboundByCategory: {},
    userOutbound: [],
    recentLogs: [],
  };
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

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function sha256HexPrefix(input: string, len = 12): Promise<string> {
  const enc = new TextEncoder();
  const raw = enc.encode(input);
  const buf = new ArrayBuffer(raw.byteLength);
  new Uint8Array(buf).set(raw);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex.slice(0, len);
}

export class D1FolioStore {
  private db: D1Database;
  private ownerEmail: string;
  private seeded = false;

  constructor(db: D1Database, ownerEmail = 'gansxxzhgo@gmail.com') {
    this.db = db;
    this.ownerEmail = ownerEmail.trim().toLowerCase() || 'gansxxzhgo@gmail.com';
  }

  async ensureSeeded(): Promise<void> {
    if (this.seeded) return;
    const now = new Date().toISOString();

    await this.db
      .prepare(
        `INSERT OR IGNORE INTO users (id, display_name, email, role, status, subscriptions_count, events_count, last_active_at, preferred_topics_json)
         VALUES (?, ?, ?, 'admin', 'active', ?, ?, ?, ?)`,
      )
      .bind(
        DEFAULT_ADMIN_USER_ID,
        '系统管理员',
        this.ownerEmail,
        SEED_SUBSCRIPTIONS.length,
        SEED_READING_EVENTS.length,
        now,
        JSON.stringify(['AI 前沿', '系统工程', '芯片硬件']),
      )
      .run();

    const subCountRow = await this.db
      .prepare('SELECT COUNT(*) as cnt FROM subscriptions')
      .first<{ cnt: number }>();
    if ((subCountRow?.cnt ?? 0) === 0) {
      const subStmts = SEED_SUBSCRIPTIONS.map((s) =>
        this.db
          .prepare(
            `INSERT OR IGNORE INTO subscriptions
             (id, name, url, source_type, category, description, enabled, fetch_mode, fetch_full_content, scraper_recipe_json, seen_urls_json, last_fetched_at, last_fetch_status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            s.id,
            s.name,
            s.url,
            s.sourceType,
            s.category,
            s.description || '',
            s.enabled ? 1 : 0,
            s.fetchMode || 'rss',
            s.fetchFullContent === false ? 0 : 1,
            s.scraperRecipe ? JSON.stringify(s.scraperRecipe) : null,
            JSON.stringify(s.seenUrls || []),
            s.lastFetchedAt || null,
            s.lastFetchStatus || null,
          ),
      );
      if (subStmts.length > 0) {
        await this.db.batch(subStmts);
      }
    }

    const artCountRow = await this.db
      .prepare('SELECT COUNT(*) as cnt FROM articles')
      .first<{ cnt: number }>();
    if ((artCountRow?.cnt ?? 0) === 0) {
      const artStmts = SEED_ARTICLES.map((a, idx) =>
        this.db
          .prepare(
            `INSERT OR IGNORE INTO articles
             (id, source_id, source_name, source_type, title, url, author, published_at, excerpt, content, raw_content_bytes, compressed_content_bytes, full_text_fetched, category, tags_json, read_minutes, cover_image, video_meta_json, social_meta_json, ai_summary_json, translation_json, published, featured)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            a.id,
            a.sourceId,
            a.sourceName,
            a.sourceType,
            a.title,
            a.url,
            a.author || '',
            a.publishedAt,
            a.excerpt || '',
            a.content || '',
            new TextEncoder().encode(a.content || '').byteLength,
            new TextEncoder().encode(a.content || '').byteLength,
            a.fullTextFetched ? 1 : 0,
            a.category,
            JSON.stringify(a.tags || []),
            a.readMinutes || 3,
            a.coverImage || null,
            a.videoMeta ? JSON.stringify(a.videoMeta) : null,
            a.socialMeta ? JSON.stringify(a.socialMeta) : null,
            a.aiSummary ? JSON.stringify(a.aiSummary) : null,
            a.translation ? JSON.stringify(a.translation) : null,
            1,
            idx === 0 ? 1 : 0,
          ),
      );
      if (artStmts.length > 0) {
        await this.db.batch(artStmts);
      }
    }

    await this.db
      .prepare(
        `INSERT OR IGNORE INTO user_profiles (user_id, recommender_params_json, reading_events_json, article_states_json, refresh_seed, updated_at)
         VALUES (?, ?, ?, '{}', 0, ?)`,
      )
      .bind(
        DEFAULT_ADMIN_USER_ID,
        JSON.stringify({
          ...DEFAULT_RECOMMENDER_PARAMS,
          topicBoosts: { ...DEFAULT_RECOMMENDER_PARAMS.topicBoosts },
        }),
        JSON.stringify(SEED_READING_EVENTS),
        now,
      )
      .run();

    this.seeded = true;
  }

  private mapUserRow(row: Record<string, unknown>): ManagedUser {
    return {
      id: String(row.id),
      displayName: String(row.display_name),
      email: String(row.email).toLowerCase(),
      role: (row.role === 'admin' || row.role === 'editor' ? row.role : 'reader') as ManagedUser['role'],
      status: row.status === 'suspended' ? 'suspended' : 'active',
      subscriptionsCount: Number(row.subscriptions_count ?? 0),
      eventsCount: Number(row.events_count ?? 0),
      lastActiveAt: String(row.last_active_at ?? new Date().toISOString()),
      preferredTopics: safeJsonParse<string[]>(row.preferred_topics_json as string, []),
    };
  }

  private mapSubRow(row: Record<string, unknown>): SubscriptionSource {
    return {
      id: String(row.id),
      name: String(row.name),
      url: String(row.url),
      sourceType: (row.source_type as SubscriptionSource['sourceType']) || 'rss',
      category: String(row.category || '行业观察'),
      description: String(row.description || ''),
      enabled: Number(row.enabled) === 1,
      fetchMode: (row.fetch_mode as FetchMode) || 'rss',
      fetchFullContent: Number(row.fetch_full_content) === 1,
      scraperRecipe: safeJsonParse<DynamicScraperRecipe | undefined>(
        row.scraper_recipe_json as string | null,
        undefined,
      ),
      seenUrls: safeJsonParse<string[]>(row.seen_urls_json as string, []),
      lastFetchedAt: row.last_fetched_at ? String(row.last_fetched_at) : undefined,
      lastFetchStatus: row.last_fetch_status ? String(row.last_fetch_status) : undefined,
    };
  }

  private mapArticleRow(row: Record<string, unknown>, lightweight = false): Article {
    const content = String(row.content ?? '');
    const rawBytes = Number(row.raw_content_bytes ?? new TextEncoder().encode(content).byteLength);
    const compBytes = Number(row.compressed_content_bytes ?? rawBytes);
    return {
      id: String(row.id),
      sourceId: String(row.source_id),
      sourceName: String(row.source_name),
      sourceType: (row.source_type as Article['sourceType']) || 'rss',
      title: String(row.title),
      url: String(row.url),
      author: String(row.author || ''),
      publishedAt: String(row.published_at),
      excerpt: String(row.excerpt || ''),
      content: lightweight ? '' : content,
      contentLength: content.length,
      fullTextFetched: Number(row.full_text_fetched) === 1,
      category: String(row.category || '行业观察'),
      tags: safeJsonParse<string[]>(row.tags_json as string, []),
      readMinutes: Number(row.read_minutes ?? 3),
      coverImage: row.cover_image ? String(row.cover_image) : undefined,
      videoMeta: safeJsonParse<Article['videoMeta']>(row.video_meta_json as string | null, undefined),
      socialMeta: safeJsonParse<Article['socialMeta']>(row.social_meta_json as string | null, undefined),
      aiSummary: safeJsonParse<AISummaryResult | undefined>(row.ai_summary_json as string | null, undefined),
      translation: safeJsonParse<ArticleTranslation | undefined>(row.translation_json as string | null, undefined),
      published: Number(row.published) === 1,
      featured: Number(row.featured) === 1,
      read: false,
      compressedStored: compBytes < rawBytes,
      rawContentBytes: rawBytes,
      compressedContentBytes: compBytes,
    };
  }

  // ---------- App State KV ----------
  private async getState<T>(key: string, fallback: T): Promise<T> {
    const row = await this.db
      .prepare('SELECT value_json FROM app_state WHERE key = ?')
      .bind(key)
      .first<{ value_json: string }>();
    return safeJsonParse<T>(row?.value_json, fallback);
  }

  private async setState<T>(key: string, value: T): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO app_state (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .bind(key, JSON.stringify(value), new Date().toISOString())
      .run();
  }

  // ---------- Users / Allowlist ----------
  async getUsers(): Promise<ManagedUser[]> {
    const res = await this.db.prepare('SELECT * FROM users ORDER BY rowid ASC').all();
    return (res.results ?? []).map((r) => this.mapUserRow(r as Record<string, unknown>));
  }

  async findActiveMemberByEmail(email: string): Promise<ManagedUser | undefined> {
    const clean = email.trim().toLowerCase();
    if (!clean) return undefined;
    const row = await this.db
      .prepare('SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1')
      .bind(clean)
      .first<Record<string, unknown>>();
    if (!row) return undefined;
    const user = this.mapUserRow(row);
    return user.status === 'active' ? user : undefined;
  }

  async syncAuthenticatedMember(input: {
    email: string;
    displayName: string;
  }): Promise<ManagedUser | null> {
    const member = await this.findActiveMemberByEmail(input.email);
    if (!member) return null;
    const now = new Date().toISOString();
    const nextName =
      member.id === DEFAULT_ADMIN_USER_ID
        ? member.displayName
        : input.displayName.trim().slice(0, 80) || member.displayName;
    await this.db
      .prepare('UPDATE users SET last_active_at = ?, display_name = ? WHERE id = ?')
      .bind(now, nextName, member.id)
      .run();
    return { ...member, lastActiveAt: now, displayName: nextName };
  }

  async addUser(input: {
    displayName: string;
    email: string;
    role: 'admin' | 'editor' | 'reader';
  }): Promise<ManagedUser> {
    const cleanEmail = input.email.trim().toLowerCase().slice(0, 120);
    const cleanName = input.displayName.trim().slice(0, 80);
    if (!cleanName || !cleanEmail.includes('@')) {
      throw new Error('请输入有效的用户昵称与邮箱地址。');
    }
    const existing = await this.db
      .prepare('SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1')
      .bind(cleanEmail)
      .first();
    if (existing) {
      throw new Error('该邮箱已存在用户记录。');
    }
    const subsCount = await this.db
      .prepare('SELECT COUNT(*) as cnt FROM subscriptions')
      .first<{ cnt: number }>();
    const newUser: ManagedUser = {
      id: `usr-${Date.now()}`,
      displayName: cleanName,
      email: cleanEmail,
      role: ['admin', 'editor', 'reader'].includes(input.role) ? input.role : 'reader',
      status: 'active',
      subscriptionsCount: Number(subsCount?.cnt ?? 0),
      eventsCount: 0,
      lastActiveAt: new Date().toISOString(),
      preferredTopics: [],
    };
    await this.db
      .prepare(
        `INSERT INTO users (id, display_name, email, role, status, subscriptions_count, events_count, last_active_at, preferred_topics_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        newUser.id,
        newUser.displayName,
        newUser.email,
        newUser.role,
        newUser.status,
        newUser.subscriptionsCount,
        0,
        newUser.lastActiveAt,
        '[]',
      )
      .run();
    await this.getUserProfile(newUser.id);
    return newUser;
  }

  async updateUser(
    id: string,
    patch: Partial<Pick<ManagedUser, 'displayName' | 'role' | 'status'>>,
  ): Promise<ManagedUser | null> {
    const row = await this.db
      .prepare('SELECT * FROM users WHERE id = ? LIMIT 1')
      .bind(id)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const current = this.mapUserRow(row);
    if (current.id === DEFAULT_ADMIN_USER_ID) {
      if (patch.role && patch.role !== 'admin') {
        throw new Error('默认系统管理员不可降级角色。');
      }
      if (patch.status && patch.status !== 'active') {
        throw new Error('默认系统管理员不可停用。');
      }
    }
    const nextRole =
      patch.role && ['admin', 'editor', 'reader'].includes(patch.role) ? patch.role : current.role;
    const nextStatus =
      patch.status && ['active', 'suspended'].includes(patch.status)
        ? patch.status
        : current.status;
    const nextName =
      typeof patch.displayName === 'string' && patch.displayName.trim()
        ? patch.displayName.trim().slice(0, 80)
        : current.displayName;
    await this.db
      .prepare('UPDATE users SET display_name = ?, role = ?, status = ? WHERE id = ?')
      .bind(nextName, nextRole, nextStatus, id)
      .run();
    return { ...current, displayName: nextName, role: nextRole, status: nextStatus };
  }

  async deleteUser(id: string): Promise<boolean> {
    if (id === DEFAULT_ADMIN_USER_ID) {
      throw new Error('默认系统管理员不可删除。');
    }
    const res = await this.db.batch([
      this.db.prepare('DELETE FROM user_profiles WHERE user_id = ?').bind(id),
      this.db.prepare('DELETE FROM users WHERE id = ?').bind(id),
    ]);
    return (res[1]?.meta?.changes ?? 0) > 0;
  }

  // ---------- User Profile & Recommendation ----------
  private async getUserProfile(userId: string): Promise<UserProfileState> {
    const row = await this.db
      .prepare('SELECT * FROM user_profiles WHERE user_id = ? LIMIT 1')
      .bind(userId)
      .first<Record<string, unknown>>();
    if (row) {
      return {
        recommenderParams: safeJsonParse<RecommenderParams>(row.recommender_params_json as string, {
          ...DEFAULT_RECOMMENDER_PARAMS,
          topicBoosts: { ...DEFAULT_RECOMMENDER_PARAMS.topicBoosts },
        }),
        readingEvents: safeJsonParse<ReadingEvent[]>(row.reading_events_json as string, []),
        articleStates: safeJsonParse<Record<string, UserArticleState>>(
          row.article_states_json as string,
          {},
        ),
        refreshSeed: Number(row.refresh_seed ?? 0),
      };
    }
    const fresh: UserProfileState = {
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
    await this.saveUserProfile(userId, fresh);
    return fresh;
  }

  private async saveUserProfile(userId: string, profile: UserProfileState): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO user_profiles (user_id, recommender_params_json, reading_events_json, article_states_json, refresh_seed, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           recommender_params_json = excluded.recommender_params_json,
           reading_events_json = excluded.reading_events_json,
           article_states_json = excluded.article_states_json,
           refresh_seed = excluded.refresh_seed,
           updated_at = excluded.updated_at`,
      )
      .bind(
        userId,
        JSON.stringify(profile.recommenderParams),
        JSON.stringify(profile.readingEvents.slice(0, 120)),
        JSON.stringify(profile.articleStates),
        profile.refreshSeed,
        new Date().toISOString(),
      )
      .run();
  }

  async getRecommenderParams(userId: string): Promise<RecommenderParams> {
    const profile = await this.getUserProfile(userId);
    return profile.recommenderParams;
  }

  async updateRecommenderParams(
    next: Partial<RecommenderParams>,
    userId: string,
  ): Promise<RecommenderParams> {
    const profile = await this.getUserProfile(userId);
    const p = profile.recommenderParams;
    if (typeof next.mmrLambda === 'number' && !Number.isNaN(next.mmrLambda)) {
      p.mmrLambda = Math.max(0.1, Math.min(0.99, next.mmrLambda));
    }
    if (typeof next.timeDecayRate === 'number' && !Number.isNaN(next.timeDecayRate)) {
      p.timeDecayRate = Math.max(0.01, Math.min(0.5, next.timeDecayRate));
    }
    if (typeof next.freshnessWeight === 'number' && !Number.isNaN(next.freshnessWeight)) {
      p.freshnessWeight = Math.max(0.1, Math.min(0.6, next.freshnessWeight));
    }
    if (typeof next.readPenalty === 'number' && !Number.isNaN(next.readPenalty)) {
      p.readPenalty = Math.max(0, Math.min(0.95, next.readPenalty));
    }
    if (typeof next.explorationAlpha === 'number' && !Number.isNaN(next.explorationAlpha)) {
      p.explorationAlpha = Math.max(0, Math.min(0.8, next.explorationAlpha));
    }
    if (next.topicBoosts && typeof next.topicBoosts === 'object') {
      const cleaned: Record<string, number> = { ...p.topicBoosts };
      for (const [k, v] of Object.entries(next.topicBoosts)) {
        if (typeof v === 'number' && !Number.isNaN(v)) {
          cleaned[k.slice(0, 40)] = Math.max(-1, Math.min(2, v));
        }
      }
      p.topicBoosts = cleaned;
    }
    await this.saveUserProfile(userId, profile);
    return p;
  }

  async resetUserRecommendationRefresh(userId: string): Promise<number> {
    const profile = await this.getUserProfile(userId);
    const nextSeed = (profile.refreshSeed + 1 + (Date.now() % 997)) >>> 0;
    profile.refreshSeed = nextSeed === profile.refreshSeed ? profile.refreshSeed + 1 : nextSeed;
    await this.saveUserProfile(userId, profile);
    return profile.refreshSeed;
  }

  async getReadingEvents(userId: string): Promise<ReadingEvent[]> {
    const profile = await this.getUserProfile(userId);
    return profile.readingEvents;
  }

  async clearReadingEvents(userId: string): Promise<void> {
    const profile = await this.getUserProfile(userId);
    profile.readingEvents = [];
    await this.saveUserProfile(userId, profile);
    await this.db.prepare('UPDATE users SET events_count = 0 WHERE id = ?').bind(userId).run();
  }

  async getRankedFeed(includeUnpublished: boolean, userId: string): Promise<RankedArticle[]> {
    const [profile, subs, arts] = await Promise.all([
      this.getUserProfile(userId),
      this.getSubscriptions(),
      this.getAllArticles(),
    ]);
    const enabledSourceIds = new Set(subs.filter((s) => s.enabled).map((s) => s.id));
    const pool = arts
      .filter((a) => {
        if (!includeUnpublished && a.published === false) return false;
        return a.sourceId === 'vision-archive' || enabledSourceIds.has(a.sourceId);
      })
      .map((a) => {
        const st = profile.articleStates[a.id];
        return {
          ...a,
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

  async recordReadingEvent(input: {
    userId: string;
    articleId: string;
    eventType: InteractionType;
  }): Promise<ReadingEvent | null> {
    const article = await this.getArticleById(input.articleId);
    if (!article) return null;
    const profile = await this.getUserProfile(input.userId);
    const st = profile.articleStates[article.id] ?? {};
    if (input.eventType === 'bookmark') st.bookmarked = !st.bookmarked;
    else if (input.eventType === 'like') st.liked = !st.liked;
    else if (input.eventType === 'dismiss') st.dismissed = true;
    else if (input.eventType === 'view') st.read = true;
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
    await this.saveUserProfile(input.userId, profile);

    const topTopics = computeInterestProfile(
      profile.readingEvents,
      profile.recommenderParams.topicBoosts,
    )
      .slice(0, 3)
      .map((t) => t.category);
    await this.db
      .prepare('UPDATE users SET events_count = ?, last_active_at = ?, preferred_topics_json = ? WHERE id = ?')
      .bind(profile.readingEvents.length, ev.timestamp, JSON.stringify(topTopics), input.userId)
      .run();
    return ev;
  }

  async setUserArticleRead(
    articleId: string,
    read: boolean,
    userId: string,
  ): Promise<Article | null> {
    const art = await this.getArticleById(articleId);
    if (!art) return null;
    const profile = await this.getUserProfile(userId);
    profile.articleStates[articleId] = {
      ...(profile.articleStates[articleId] ?? {}),
      read,
    };
    await this.saveUserProfile(userId, profile);
    return { ...art, ...profile.articleStates[articleId] };
  }

  async markAllRead(sourceId: string | undefined, userId: string): Promise<number> {
    const [profile, arts] = await Promise.all([this.getUserProfile(userId), this.getAllArticles()]);
    let count = 0;
    for (const art of arts) {
      if (!sourceId || sourceId === 'all' || art.sourceId === sourceId) {
        const st = profile.articleStates[art.id] ?? {};
        if (!st.read) {
          profile.articleStates[art.id] = { ...st, read: true };
          count++;
        }
      }
    }
    await this.saveUserProfile(userId, profile);
    return count;
  }

  async getRecommendedSources(userId: string): Promise<RecommendedSource[]> {
    const [profile, subs] = await Promise.all([
      this.getUserProfile(userId),
      this.getSubscriptions(),
    ]);
    const interestList = computeInterestProfile(
      profile.readingEvents,
      profile.recommenderParams.topicBoosts,
    );
    const topicScoreMap = new Map(interestList.map((t) => [t.category, t.score]));
    const subscribedUrls = new Set(
      subs.map((s) => s.url.trim().toLowerCase().replace(/\/+$/, '')),
    );
    return RECOMMENDED_SUBSCRIPTION_CATALOG.filter(
      (rec) => !subscribedUrls.has(rec.url.trim().toLowerCase().replace(/\/+$/, '')),
    )
      .map((rec) => {
        const baseTopicScore = topicScoreMap.get(rec.category) ?? 50;
        const modeBonus = rec.fetchMode === 'ai-dynamic' ? 4 : 0;
        const score = Math.min(99, Math.round(baseTopicScore + modeBonus));
        return {
          ...rec,
          matchScore: score,
          matchReason:
            rec.fetchMode === 'ai-dynamic'
              ? '支持无 RSS 网页 AI 动态增量抓取示例'
              : baseTopicScore >= 65
                ? `高度契合你的「${rec.category}」阅读偏好`
                : `拓展「${rec.category}」高质量信源`,
        };
      })
      .sort((a, b) => (b.matchScore ?? 0) - (a.matchScore ?? 0));
  }

  // ---------- Subscriptions ----------
  async getSubscriptions(): Promise<SubscriptionSource[]> {
    const res = await this.db.prepare('SELECT * FROM subscriptions ORDER BY rowid DESC').all();
    return (res.results ?? []).map((r) => this.mapSubRow(r as Record<string, unknown>));
  }

  async getSubscriptionById(id: string): Promise<SubscriptionSource | undefined> {
    const row = await this.db
      .prepare('SELECT * FROM subscriptions WHERE id = ? LIMIT 1')
      .bind(id)
      .first<Record<string, unknown>>();
    return row ? this.mapSubRow(row) : undefined;
  }

  async addSubscription(sub: SubscriptionSource, newArticles: Article[]): Promise<number> {
    const existing = await this.getAllArticles();
    const existingUrls = new Set(existing.map((a) => a.url));
    const uniqueNew = newArticles.filter((a) => !existingUrls.has(a.url));
    const seen = Array.from(new Set([...(sub.seenUrls ?? []), ...newArticles.map((a) => a.url)])).slice(0, 200);

    await this.db
      .prepare(
        `INSERT INTO subscriptions
         (id, name, url, source_type, category, description, enabled, fetch_mode, fetch_full_content, scraper_recipe_json, seen_urls_json, last_fetched_at, last_fetch_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        sub.id,
        sub.name,
        sub.url,
        sub.sourceType,
        sub.category,
        sub.description || '',
        sub.enabled ? 1 : 0,
        sub.fetchMode || 'rss',
        sub.fetchFullContent === false ? 0 : 1,
        sub.scraperRecipe ? JSON.stringify(sub.scraperRecipe) : null,
        JSON.stringify(seen),
        sub.lastFetchedAt || null,
        sub.lastFetchStatus || null,
      )
      .run();

    for (const art of uniqueNew) {
      await this.addArticle(art);
    }
    return uniqueNew.length;
  }

  async appendArticlesToSubscription(
    subId: string,
    newArticles: Article[],
    statusMessage: string,
    recipe?: DynamicScraperRecipe,
  ): Promise<{ addedCount: number; skippedCount: number }> {
    const sub = await this.getSubscriptionById(subId);
    const existing = await this.getAllArticles();
    const existingUrls = new Set([...existing.map((a) => a.url), ...(sub?.seenUrls ?? [])]);
    let addedCount = 0;
    let skippedCount = 0;
    for (const art of newArticles) {
      if (existingUrls.has(art.url)) {
        skippedCount++;
        continue;
      }
      existingUrls.add(art.url);
      await this.addArticle(art);
      addedCount++;
    }
    if (sub) {
      const nextSeen = Array.from(new Set([...(sub.seenUrls ?? []), ...newArticles.map((a) => a.url)])).slice(0, 200);
      await this.db
        .prepare(
          `UPDATE subscriptions SET last_fetched_at = ?, last_fetch_status = ?, seen_urls_json = ?, scraper_recipe_json = ? WHERE id = ?`,
        )
        .bind(
          new Date().toISOString(),
          statusMessage.slice(0, 200),
          JSON.stringify(nextSeen),
          recipe ? JSON.stringify(recipe) : sub.scraperRecipe ? JSON.stringify(sub.scraperRecipe) : null,
          subId,
        )
        .run();
    }
    return { addedCount, skippedCount };
  }

  async updateSubscription(
    id: string,
    patch: Partial<SubscriptionSource>,
  ): Promise<SubscriptionSource | null> {
    const current = await this.getSubscriptionById(id);
    if (!current) return null;
    const next: SubscriptionSource = {
      ...current,
      name: typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim().slice(0, 100) : current.name,
      category: typeof patch.category === 'string' && patch.category.trim() ? patch.category.trim().slice(0, 40) : current.category,
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
      fetchMode: patch.fetchMode && (['rss', 'html-auto', 'ai-dynamic'] as FetchMode[]).includes(patch.fetchMode)
        ? patch.fetchMode
        : current.fetchMode,
      fetchFullContent: typeof patch.fetchFullContent === 'boolean' ? patch.fetchFullContent : current.fetchFullContent,
      lastFetchedAt: typeof patch.lastFetchedAt === 'string' ? patch.lastFetchedAt : current.lastFetchedAt,
      lastFetchStatus: typeof patch.lastFetchStatus === 'string' ? patch.lastFetchStatus.slice(0, 200) : current.lastFetchStatus,
      scraperRecipe: patch.scraperRecipe ?? current.scraperRecipe,
    };
    await this.db
      .prepare(
        `UPDATE subscriptions SET name = ?, category = ?, enabled = ?, fetch_mode = ?, fetch_full_content = ?, last_fetched_at = ?, last_fetch_status = ?, scraper_recipe_json = ? WHERE id = ?`,
      )
      .bind(
        next.name,
        next.category,
        next.enabled ? 1 : 0,
        next.fetchMode || 'rss',
        next.fetchFullContent ? 1 : 0,
        next.lastFetchedAt || null,
        next.lastFetchStatus || null,
        next.scraperRecipe ? JSON.stringify(next.scraperRecipe) : null,
        id,
      )
      .run();
    return next;
  }

  async deleteSubscription(id: string): Promise<boolean> {
    const res = await this.db.prepare('DELETE FROM subscriptions WHERE id = ?').bind(id).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // ---------- Articles ----------
  async getAllArticles(lightweight = false): Promise<Article[]> {
    const res = await this.db
      .prepare('SELECT * FROM articles ORDER BY published_at DESC')
      .all();
    return (res.results ?? []).map((r) => this.mapArticleRow(r as Record<string, unknown>, lightweight));
  }

  async getArticleById(id: string): Promise<Article | undefined> {
    const row = await this.db
      .prepare('SELECT * FROM articles WHERE id = ? LIMIT 1')
      .bind(id)
      .first<Record<string, unknown>>();
    return row ? this.mapArticleRow(row, false) : undefined;
  }

  async getUserArticleById(id: string, userId: string): Promise<Article | undefined> {
    const [art, profile] = await Promise.all([
      this.getArticleById(id),
      this.getUserProfile(userId),
    ]);
    if (!art) return undefined;
    const st = profile.articleStates[id];
    return {
      ...art,
      read: st?.read ?? false,
      bookmarked: st?.bookmarked ?? false,
      liked: st?.liked ?? false,
      dismissed: st?.dismissed ?? false,
    };
  }

  async addArticle(article: Article): Promise<Article> {
    const content = (article.content || '').slice(0, 18000);
    const bytes = new TextEncoder().encode(content).byteLength;
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO articles
         (id, source_id, source_name, source_type, title, url, author, published_at, excerpt, content, raw_content_bytes, compressed_content_bytes, full_text_fetched, category, tags_json, read_minutes, cover_image, video_meta_json, social_meta_json, ai_summary_json, translation_json, published, featured)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        article.id,
        article.sourceId,
        article.sourceName,
        article.sourceType,
        article.title.slice(0, 240),
        article.url,
        article.author || '',
        article.publishedAt,
        (article.excerpt || '').slice(0, 400),
        content,
        bytes,
        Math.round(bytes * 0.45),
        article.fullTextFetched ? 1 : 0,
        article.category || '行业观察',
        JSON.stringify((article.tags || []).slice(0, 8)),
        article.readMinutes || 3,
        article.coverImage || null,
        article.videoMeta ? JSON.stringify(article.videoMeta) : null,
        article.socialMeta ? JSON.stringify(article.socialMeta) : null,
        article.aiSummary ? JSON.stringify(article.aiSummary) : null,
        article.translation ? JSON.stringify(article.translation) : null,
        article.published === false ? 0 : 1,
        article.featured ? 1 : 0,
      )
      .run();
    return { ...article, content, published: article.published !== false };
  }

  async updateArticle(
    id: string,
    patch: Partial<Article>,
  ): Promise<Article | null> {
    const current = await this.getArticleById(id);
    if (!current) return null;
    const next: Article = {
      ...current,
      title: typeof patch.title === 'string' && patch.title.trim() ? patch.title.trim().slice(0, 240) : current.title,
      category: typeof patch.category === 'string' && patch.category.trim() ? patch.category.trim().slice(0, 40) : current.category,
      published: typeof patch.published === 'boolean' ? patch.published : current.published,
      featured: typeof patch.featured === 'boolean' ? patch.featured : current.featured,
      content: typeof patch.content === 'string' && patch.content.trim() ? patch.content.slice(0, 18000) : current.content,
      excerpt: typeof patch.excerpt === 'string' && patch.excerpt.trim() ? patch.excerpt.slice(0, 400) : current.excerpt,
      coverImage: typeof patch.coverImage === 'string' && /^https?:\/\//i.test(patch.coverImage) ? patch.coverImage : current.coverImage,
      fullTextFetched: typeof patch.fullTextFetched === 'boolean' ? patch.fullTextFetched : current.fullTextFetched,
      readMinutes: typeof patch.readMinutes === 'number' ? Math.max(1, Math.min(45, Math.round(patch.readMinutes))) : current.readMinutes,
      tags: Array.isArray(patch.tags) && patch.tags.length > 0 ? patch.tags.slice(0, 8) : current.tags,
      aiSummary: patch.aiSummary ?? current.aiSummary,
      translation: patch.translation ?? current.translation,
    };
    const bytes = new TextEncoder().encode(next.content || '').byteLength;
    await this.db
      .prepare(
        `UPDATE articles SET title = ?, category = ?, published = ?, featured = ?, content = ?, excerpt = ?, cover_image = ?, full_text_fetched = ?, read_minutes = ?, tags_json = ?, ai_summary_json = ?, translation_json = ?, raw_content_bytes = ?, compressed_content_bytes = ? WHERE id = ?`,
      )
      .bind(
        next.title,
        next.category,
        next.published === false ? 0 : 1,
        next.featured ? 1 : 0,
        next.content || '',
        next.excerpt || '',
        next.coverImage || null,
        next.fullTextFetched ? 1 : 0,
        next.readMinutes || 3,
        JSON.stringify(next.tags || []),
        next.aiSummary ? JSON.stringify(next.aiSummary) : null,
        next.translation ? JSON.stringify(next.translation) : null,
        bytes,
        Math.round(bytes * 0.45),
        id,
      )
      .run();
    return next;
  }

  async deleteArticle(id: string): Promise<boolean> {
    const res = await this.db.prepare('DELETE FROM articles WHERE id = ?').bind(id).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async getArticleCountsSummary() {
    const arts = await this.getAllArticles(true);
    let published = 0;
    let fullTextCount = 0;
    let videoCount = 0;
    let protectedCount = 0;
    for (const a of arts) {
      if (a.published !== false) published++;
      if (a.fullTextFetched) fullTextCount++;
      if (a.sourceType === 'video' || a.videoMeta?.metadataOnly) videoCount++;
      if (a.featured) protectedCount++;
    }
    return { total: arts.length, published, fullTextCount, videoCount, protectedCount };
  }

  async getPaginatedArticles(options: {
    page?: number;
    pageSize?: number;
    search?: string;
    filter?: string;
  }): Promise<PaginatedResult<Article>> {
    const arts = await this.getAllArticles(true);
    const q = (options.search ?? '').trim().toLowerCase();
    const filter = (options.filter ?? 'all').trim();
    const filtered = arts.filter((a) => {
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
    return paginateList(filtered, options.page, options.pageSize);
  }

  // ---------- Configs & Stats ----------
  async getSchedulerConfig(): Promise<SchedulerConfig> {
    const cfg = await this.getState<SchedulerConfig>('scheduler_config', {
      ...DEFAULT_SCHEDULER_CONFIG,
    });
    if (cfg.enabled && !cfg.nextRunAt) {
      const lastRunMs = cfg.lastRunAt ? Date.parse(cfg.lastRunAt) : Number.NaN;
      const baseMs = Number.isFinite(lastRunMs) ? lastRunMs : Date.now();
      cfg.nextRunAt = computeNextRunAt(cfg.intervalMinutes, baseMs);
    }
    return cfg;
  }

  async acquireSchedulerLock(owner: string, leaseMs = 240_000): Promise<boolean> {
    const now = Date.now();
    const existing = await this.getState<{
      owner?: string;
      acquiredAt?: number;
      expiresAt?: number;
    } | null>('scheduler_lock', null);
    if (
      existing &&
      typeof existing.expiresAt === 'number' &&
      existing.expiresAt > now &&
      existing.owner !== owner
    ) {
      return false;
    }
    await this.setState('scheduler_lock', {
      owner,
      acquiredAt: now,
      expiresAt: now + Math.max(10_000, leaseMs),
    });
    return true;
  }

  async releaseSchedulerLock(owner: string): Promise<void> {
    const existing = await this.getState<{ owner?: string } | null>('scheduler_lock', null);
    if (existing && existing.owner === owner) {
      await this.setState('scheduler_lock', null);
    }
  }

  async updateSchedulerConfig(patch: Partial<SchedulerConfig>): Promise<SchedulerConfig> {
    const curr = await this.getSchedulerConfig();
    const next: SchedulerConfig = {
      ...curr,
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : curr.enabled,
      intervalMinutes:
        typeof patch.intervalMinutes === 'number' && !Number.isNaN(patch.intervalMinutes)
          ? Math.max(5, Math.min(1440, Math.round(patch.intervalMinutes)))
          : curr.intervalMinutes,
      fetchFullContent:
        typeof patch.fetchFullContent === 'boolean' ? patch.fetchFullContent : curr.fetchFullContent,
      autoSummarizeNew:
        typeof patch.autoSummarizeNew === 'boolean' ? patch.autoSummarizeNew : curr.autoSummarizeNew,
    };
    next.nextRunAt = next.enabled
      ? new Date(Date.now() + next.intervalMinutes * 60_000).toISOString()
      : undefined;
    await this.setState('scheduler_config', next);
    return next;
  }

  async recordFetchRunLog(log: FetchRunLog): Promise<SchedulerConfig> {
    const curr = await this.getSchedulerConfig();
    curr.lastRunAt = log.timestamp;
    curr.nextRunAt = curr.enabled
      ? new Date(Date.now() + curr.intervalMinutes * 60_000).toISOString()
      : undefined;
    curr.lastRunSummary = `检查 ${log.sourcesChecked} 源 · 新增 ${log.newArticlesAdded} 篇 · 跳过重复 ${log.skippedDuplicates} 篇 · 全文补全 ${log.fullTextFetched} 篇`;
    curr.logs = [log, ...curr.logs].slice(0, 20);
    await this.setState('scheduler_config', curr);
    return curr;
  }

  async getLifecycleConfig(): Promise<ArticleLifecycleConfig> {
    return this.getState<ArticleLifecycleConfig>('lifecycle_config', { ...DEFAULT_LIFECYCLE_CONFIG });
  }

  async updateLifecycleConfig(patch: Partial<ArticleLifecycleConfig>): Promise<ArticleLifecycleConfig> {
    const curr = await this.getLifecycleConfig();
    const next: ArticleLifecycleConfig = {
      ...curr,
      retentionDays:
        typeof patch.retentionDays === 'number'
          ? Math.max(1, Math.min(3650, Math.round(patch.retentionDays)))
          : curr.retentionDays,
      compressAfterDays:
        typeof patch.compressAfterDays === 'number'
          ? Math.max(0, Math.min(365, Math.round(patch.compressAfterDays)))
          : curr.compressAfterDays,
      compressionEnabled:
        typeof patch.compressionEnabled === 'boolean'
          ? patch.compressionEnabled
          : curr.compressionEnabled,
      maxArticles:
        typeof patch.maxArticles === 'number'
          ? Math.max(10, Math.min(50000, Math.round(patch.maxArticles)))
          : curr.maxArticles,
      protectBookmarkedAndFeatured:
        typeof patch.protectBookmarkedAndFeatured === 'boolean'
          ? patch.protectBookmarkedAndFeatured
          : curr.protectBookmarkedAndFeatured,
      autoCleanupEnabled:
        typeof patch.autoCleanupEnabled === 'boolean'
          ? patch.autoCleanupEnabled
          : curr.autoCleanupEnabled,
    };
    await this.setState('lifecycle_config', next);
    return next;
  }

  async getStorageStats(): Promise<StorageCompressionStats> {
    const [arts, cfg] = await Promise.all([this.getAllArticles(true), this.getLifecycleConfig()]);
    let rawBytes = 0;
    let compressedBytes = 0;
    let expiringSoonCount = 0;
    const now = Date.now();
    const warnMs = Math.max(1, cfg.retentionDays - 7) * 86_400_000;
    for (const a of arts) {
      const rb = a.rawContentBytes ?? 0;
      const cb = a.compressedContentBytes ?? rb;
      rawBytes += rb;
      compressedBytes += cfg.compressionEnabled ? cb : rb;
      if (now - new Date(a.publishedAt).getTime() > warnMs && !a.featured) {
        expiringSoonCount++;
      }
    }
    const savedBytes = Math.max(0, rawBytes - compressedBytes);
    return {
      totalArticles: arts.length,
      compressedArticles: cfg.compressionEnabled ? arts.length : 0,
      rawBytes,
      compressedBytes,
      savedBytes,
      compressionRatioPct: rawBytes > 0 ? Math.round((savedBytes / rawBytes) * 100) : 0,
      expiringSoonCount,
    };
  }

  async runLifecycleAndCompression() {
    const [arts, cfg] = await Promise.all([this.getAllArticles(true), this.getLifecycleConfig()]);
    const now = Date.now();
    const cutoff = now - cfg.retentionDays * 86_400_000;
    let purgedCount = 0;
    for (const art of arts) {
      if (cfg.protectBookmarkedAndFeatured && art.featured) continue;
      if (new Date(art.publishedAt).getTime() < cutoff) {
        await this.deleteArticle(art.id);
        purgedCount++;
      }
    }
    const stats = await this.getStorageStats();
    cfg.lastCleanupAt = new Date().toISOString();
    cfg.lastCleanupSummary = `清理过期 ${purgedCount} 篇 · 累计节省压缩 ${stats.compressionRatioPct}%`;
    await this.setState('lifecycle_config', cfg);
    return { purgedCount, compressedCount: stats.compressedArticles, stats, config: cfg };
  }

  async getCloudAIConfig(geminiApiKey?: string): Promise<CloudAIConfig> {
    const policy = await this.getState<CloudPolicyState>('cloud_policy', { ...DEFAULT_CLOUD_POLICY });
    const rawKey = (geminiApiKey || '').trim();
    const configured = rawKey.length > 0 && rawKey !== 'MY_GEMINI_API_KEY';
    const fingerprint = configured
      ? `sha256:${await sha256HexPrefix(rawKey, 12)}`
      : '未检测到有效密钥';
    return {
      ...policy,
      apiKeyConfigured: configured,
      keySource: configured
        ? 'Cloudflare Worker Secret GEMINI_API_KEY（严格仅服务端可读）'
        : '未注入（可通过 cf workers secrets update GEMINI_API_KEY 配置）',
      keyFingerprint: fingerprint,
    };
  }

  async updateCloudAIConfig(
    patch: Partial<CloudPolicyState>,
    geminiApiKey?: string,
  ): Promise<CloudAIConfig> {
    const policy = await this.getState<CloudPolicyState>('cloud_policy', { ...DEFAULT_CLOUD_POLICY });
    if (
      patch.defaultSummaryModel &&
      (['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-3.5-flash-lite'] as GeminiSummaryModel[]).includes(
        patch.defaultSummaryModel,
      )
    ) {
      policy.defaultSummaryModel = patch.defaultSummaryModel;
    }
    if (
      patch.defaultChatModel &&
      ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-3.5-flash-lite'].includes(
        patch.defaultChatModel,
      )
    ) {
      policy.defaultChatModel = patch.defaultChatModel;
    }
    if (typeof patch.dailyCloudQuotaPerUser === 'number' && !Number.isNaN(patch.dailyCloudQuotaPerUser)) {
      policy.dailyCloudQuotaPerUser = Math.max(10, Math.min(5000, Math.round(patch.dailyCloudQuotaPerUser)));
    }
    if (typeof patch.enableCloudFallback === 'boolean') {
      policy.enableCloudFallback = patch.enableCloudFallback;
    }
    await this.setState('cloud_policy', policy);
    return this.getCloudAIConfig(geminiApiKey);
  }

  async getTrafficOverview(): Promise<TrafficOverview> {
    return this.getState<TrafficOverview>('traffic_overview', createEmptyTraffic());
  }

  async resetTraffic(): Promise<TrafficOverview> {
    const fresh = createEmptyTraffic();
    await this.setState('traffic_overview', fresh);
    return fresh;
  }

  async recordTraffic(entry: {
    direction: 'inbound' | 'outbound';
    category: TrafficCategory;
    bytes: number;
    userId?: string;
    label: string;
  }): Promise<void> {
    if (entry.bytes <= 0) return;
    const overview = await this.getTrafficOverview();
    overview.totalRequests += 1;
    if (entry.direction === 'inbound') {
      overview.totalInboundBytes += entry.bytes;
      overview.inboundByCategory[entry.category] =
        (overview.inboundByCategory[entry.category] ?? 0) + entry.bytes;
    } else {
      overview.totalOutboundBytes += entry.bytes;
      overview.outboundByCategory[entry.category] =
        (overview.outboundByCategory[entry.category] ?? 0) + entry.bytes;
    }
    if (entry.userId && entry.userId !== 'admin-console') {
      let userRow = overview.userOutbound.find((u) => u.userId === entry.userId);
      if (!userRow) {
        const users = await this.getUsers();
        const found = users.find((u) => u.id === entry.userId);
        userRow = {
          userId: entry.userId,
          displayName: found?.displayName || entry.userId,
          email: found?.email || '',
          outboundBytes: 0,
          inboundBytes: 0,
          requestsCount: 0,
          sharePct: 0,
          breakdown: { feedSyncBytes: 0, fulltextBytes: 0, aiCloudBytes: 0, otherBytes: 0 },
          lastActiveAt: new Date().toISOString(),
        };
        overview.userOutbound.push(userRow);
      }
      userRow.requestsCount += 1;
      userRow.lastActiveAt = new Date().toISOString();
      if (entry.direction === 'outbound') {
        userRow.outboundBytes += entry.bytes;
        if (entry.category === 'feed-sync') userRow.breakdown.feedSyncBytes += entry.bytes;
        else if (entry.category === 'fulltext-delivery') userRow.breakdown.fulltextBytes += entry.bytes;
        else if (entry.category === 'ai-cloud') userRow.breakdown.aiCloudBytes += entry.bytes;
        else userRow.breakdown.otherBytes += entry.bytes;
      } else {
        userRow.inboundBytes += entry.bytes;
      }
      const totalOut = Math.max(1, overview.totalOutboundBytes);
      for (const u of overview.userOutbound) {
        u.sharePct = Math.round((u.outboundBytes / totalOut) * 100);
      }
    }
    const logItem: TrafficLogItem = {
      id: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      timestamp: new Date().toISOString(),
      direction: entry.direction,
      category: entry.category,
      bytes: entry.bytes,
      userId: entry.userId,
      label: entry.label.slice(0, 120),
    };
    overview.recentLogs = [logItem, ...overview.recentLogs].slice(0, 100);
    await this.setState('traffic_overview', overview);
  }
}
