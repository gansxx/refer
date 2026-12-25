import type {
  AISummaryResult,
  Article,
  ArticleLifecycleConfig,
  ArticleTranslation,
  ClientRefreshResult,
  CloudAIConfig,
  FetchMode,
  FetchRunLog,
  InteractionType,
  ManagedUser,
  PaginatedResult,
  RankedArticle,
  ReadingEvent,
  RecommendedSource,
  RecommenderParams,
  SchedulerConfig,
  SourceType,
  StorageCompressionStats,
  SubscriptionSource,
  TrafficLogItem,
  TrafficOverview,
  TranslationTargetLang,
} from '../types';
import { buildApiUrl, buildAuthHeaders } from './apiConfig';

export interface ClientFeedResponse {
  userId: string;
  rankedArticles: RankedArticle[];
  subscriptions: SubscriptionSource[];
  cloudPolicy: {
    enableCloudFallback: boolean;
    defaultSummaryModel: string;
    defaultChatModel: string;
    apiKeyConfigured: boolean;
  };
}

export interface AuthenticatedAdminUser {
  id: string;
  email: string;
  displayName: string;
  role: 'admin' | 'editor' | 'reader';
  authMethod: 'cf-auth' | 'local-test-key';
}

export interface AdminAuthStatus {
  authMode?: 'cf-d1-auth-allowlist';
  cfAuthUrl?: string;
  posthogConfigured?: boolean;
  localTestKeyEnabled?: boolean;
  configured: boolean;
  needsSetup: boolean;
  source: string;
  authenticated: boolean;
  user?: AuthenticatedAdminUser;
}

export interface AdminOverviewResponse {
  targetUserId: string;
  recommenderParams: RecommenderParams;
  rankedArticles: RankedArticle[];
  rankedTotal?: number;
  articles: Article[];
  articleCounts?: {
    total: number;
    published: number;
    fullTextCount: number;
    videoCount: number;
    protectedCount: number;
  };
  subscriptions: SubscriptionSource[];
  subscriptionsTotal?: number;
  recommendedSources: RecommendedSource[];
  readingEvents: ReadingEvent[];
  users: ManagedUser[];
  usersTotal?: number;
  cloudConfig: CloudAIConfig;
  schedulerConfig: SchedulerConfig;
  lifecycleConfig: ArticleLifecycleConfig;
  storageStats: StorageCompressionStats;
  trafficOverview: TrafficOverview;
}

async function parseJsonOrThrow<T>(res: Response, fallbackMsg: string): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((data as { error?: string }).error || fallbackMsg) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

// =========================================================================
// Client APIs (Per-User Android / Web Client -> Decoupled Backend API)
// =========================================================================

export async function checkBackendHealth(): Promise<{
  ok: boolean;
  authMode?: string;
  cfAuthUrl?: string;
  posthogConfigured?: boolean;
  localTestKeyEnabled?: boolean;
  geminiConfigured?: boolean;
}> {
  const res = await fetch(buildApiUrl('/api/health'));
  return parseJsonOrThrow(res, '无法连接到后端服务');
}

export async function syncClientUserToServer(input: {
  id: string;
  displayName: string;
  email: string;
}): Promise<{ user: ManagedUser }> {
  const res = await fetch(buildApiUrl('/api/client/user/sync'), {
    method: 'POST',
    headers: await buildAuthHeaders(),
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, '同步用户档案失败');
}

export async function fetchClientFeed(userId: string): Promise<ClientFeedResponse> {
  const res = await fetch(buildApiUrl(`/api/client/feed?userId=${encodeURIComponent(userId)}`), {
    headers: await buildAuthHeaders({ userId, includeJsonContentType: false }),
  });
  return parseJsonOrThrow<ClientFeedResponse>(res, '无法从服务端加载推荐阅读流');
}

export async function refreshClientSubscriptions(
  userId: string,
  options?: { force?: boolean; sourceId?: string },
): Promise<ClientRefreshResult> {
  const res = await fetch(buildApiUrl('/api/client/refresh'), {
    method: 'POST',
    headers: await buildAuthHeaders({ userId }),
    body: JSON.stringify({
      userId,
      force: Boolean(options?.force),
      sourceId: options?.sourceId,
    }),
  });
  return parseJsonOrThrow<ClientRefreshResult>(res, '检查订阅源更新失败');
}

export async function fetchRecommendedSources(
  userId: string,
): Promise<{ userId: string; recommendedSources: RecommendedSource[] }> {
  const res = await fetch(
    buildApiUrl(`/api/client/recommended-sources?userId=${encodeURIComponent(userId)}`),
    { headers: await buildAuthHeaders({ userId, includeJsonContentType: false }) },
  );
  return parseJsonOrThrow(res, '无法加载推荐订阅源');
}

export async function postClientEvent(
  articleId: string,
  eventType: InteractionType,
  userId: string,
): Promise<{ event: ReadingEvent; rankedArticles: RankedArticle[] }> {
  const res = await fetch(buildApiUrl('/api/client/events'), {
    method: 'POST',
    headers: await buildAuthHeaders({ userId }),
    body: JSON.stringify({ articleId, eventType, userId }),
  });
  return parseJsonOrThrow(res, '上报阅读行为失败');
}

export async function markClientArticleRead(
  articleId: string,
  read: boolean,
  userId: string,
): Promise<{ article: Article }> {
  const res = await fetch(buildApiUrl(`/api/client/articles/${encodeURIComponent(articleId)}/read`), {
    method: 'POST',
    headers: await buildAuthHeaders({ userId }),
    body: JSON.stringify({ read, userId }),
  });
  return parseJsonOrThrow(res, '更新已读状态失败');
}

export async function markAllClientArticlesRead(
  userId: string,
  sourceId?: string,
): Promise<{ markedCount: number; rankedArticles: RankedArticle[] }> {
  const res = await fetch(buildApiUrl('/api/client/articles/mark-all-read'), {
    method: 'POST',
    headers: await buildAuthHeaders({ userId }),
    body: JSON.stringify({ sourceId, userId }),
  });
  return parseJsonOrThrow(res, '批量标记已读失败');
}

export async function fetchArticleFullText(
  articleId: string,
  userId?: string,
): Promise<{ article: Article; paragraphsCount: number }> {
  const res = await fetch(
    buildApiUrl(`/api/client/articles/${encodeURIComponent(articleId)}/fetch-fulltext`),
    {
      method: 'POST',
      headers: await buildAuthHeaders({ userId }),
      body: JSON.stringify({ userId }),
    },
  );
  return parseJsonOrThrow(res, '抓取原文正文失败');
}

export async function saveClientArticleSummary(
  articleId: string,
  aiSummary: AISummaryResult,
  userId: string,
): Promise<{ article: Article }> {
  const res = await fetch(
    buildApiUrl(`/api/client/articles/${encodeURIComponent(articleId)}/summary`),
    {
      method: 'POST',
      headers: await buildAuthHeaders({ userId }),
      body: JSON.stringify({ aiSummary, userId }),
    },
  );
  return parseJsonOrThrow(res, '同步摘要失败');
}

export async function summarizeViaCloudGemini(
  article: Article,
  options?: { deepMode?: boolean; model?: string; userId?: string },
): Promise<AISummaryResult> {
  const res = await fetch(buildApiUrl('/api/gemini/summarize'), {
    method: 'POST',
    headers: await buildAuthHeaders({ userId: options?.userId }),
    body: JSON.stringify({
      articleId: article.id,
      title: article.title,
      content: article.content || article.excerpt,
      sourceName: article.sourceName,
      sourceType: article.sourceType,
      deepMode: Boolean(options?.deepMode),
      model: options?.model,
      userId: options?.userId,
    }),
  });
  return parseJsonOrThrow<AISummaryResult>(res, '云端 Gemini 总结失败');
}

export async function translateArticleViaCloudGemini(
  article: Article,
  options: { targetLang: TranslationTargetLang; model?: string; userId?: string },
): Promise<ArticleTranslation> {
  const paragraphs = (article.content || article.excerpt)
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const res = await fetch(buildApiUrl('/api/gemini/translate'), {
    method: 'POST',
    headers: await buildAuthHeaders({ userId: options.userId }),
    body: JSON.stringify({
      articleId: article.id,
      title: article.title,
      paragraphs,
      targetLang: options.targetLang,
      model: options.model,
      userId: options.userId,
    }),
  });
  return parseJsonOrThrow<ArticleTranslation>(res, '云端 Gemini 翻译失败');
}

export async function saveClientArticleTranslation(
  articleId: string,
  translation: ArticleTranslation,
  userId: string,
): Promise<{ article: Article }> {
  const res = await fetch(
    buildApiUrl(`/api/client/articles/${encodeURIComponent(articleId)}/translation`),
    {
      method: 'POST',
      headers: await buildAuthHeaders({ userId }),
      body: JSON.stringify({ translation, userId }),
    },
  );
  return parseJsonOrThrow(res, '同步译文失败');
}

export async function archiveVisionArticleToServer(
  article: Article,
  userId: string,
): Promise<{ article: Article; rankedArticles: RankedArticle[] }> {
  const res = await fetch(buildApiUrl('/api/client/articles/vision-archive'), {
    method: 'POST',
    headers: await buildAuthHeaders({ userId }),
    body: JSON.stringify({ article, userId }),
  });
  return parseJsonOrThrow(res, '归档图文解析失败');
}

export async function addFeedSubscriptionOnServer(params: {
  url: string;
  name?: string;
  sourceType?: SourceType;
  category?: string;
  fetchMode?: FetchMode;
  fetchFullContent?: boolean;
  userId?: string;
}): Promise<{
  subscription: SubscriptionSource;
  addedArticlesCount: number;
  fullTextFetchedCount?: number;
  effectiveMode?: FetchMode;
  statusMessage?: string;
  rankedArticles: RankedArticle[];
  subscriptions: SubscriptionSource[];
  recommendedSources?: RecommendedSource[];
}> {
  const res = await fetch(buildApiUrl('/api/feeds/fetch'), {
    method: 'POST',
    headers: await buildAuthHeaders({ userId: params.userId }),
    body: JSON.stringify({ ...params, saveToServer: true }),
  });
  return parseJsonOrThrow(res, '抓取并保存订阅源失败');
}

// =========================================================================
// Server Web Admin Console APIs (CF D1 Auth Allowlist / Local Test Key)
// =========================================================================

export async function fetchAdminAuthStatus(options?: {
  accessToken?: string;
  localTestKey?: string;
}): Promise<AdminAuthStatus> {
  const res = await fetch(buildApiUrl('/api/admin/auth/status'), {
    headers: await buildAuthHeaders({
      includeJsonContentType: false,
      accessToken: options?.accessToken,
      localTestKey: options?.localTestKey,
    }),
  });
  return parseJsonOrThrow<AdminAuthStatus>(res, '无法检查服务端认证状态');
}

export async function verifyAdminAuth(params: {
  accessToken?: string;
  localTestKey?: string;
}): Promise<{ authenticated: boolean; user: AuthenticatedAdminUser }> {
  const res = await fetch(buildApiUrl('/api/admin/auth/verify'), {
    method: 'POST',
    headers: await buildAuthHeaders({
      accessToken: params.accessToken,
      localTestKey: params.localTestKey,
    }),
    body: JSON.stringify({
      ...(params.accessToken ? { accessToken: params.accessToken } : {}),
      ...(params.localTestKey ? { localTestKey: params.localTestKey } : {}),
    }),
  });
  return parseJsonOrThrow(res, '服务端身份验证失败');
}

export async function logoutAdminSession(): Promise<void> {
  await fetch(buildApiUrl('/api/admin/auth/logout'), {
    method: 'POST',
    headers: await buildAuthHeaders(),
  }).catch(() => undefined);
}

export async function fetchAdminOverview(targetUserId?: string): Promise<AdminOverviewResponse> {
  const qs = targetUserId ? `?userId=${encodeURIComponent(targetUserId)}` : '';
  const res = await fetch(buildApiUrl(`/api/admin/overview${qs}`), {
    headers: await buildAuthHeaders({ includeJsonContentType: false }),
  });
  return parseJsonOrThrow<AdminOverviewResponse>(res, '加载服务端管理数据失败');
}

export async function updateServerRecommenderConfig(
  params: Partial<RecommenderParams>,
  userId: string,
): Promise<{
  targetUserId: string;
  recommenderParams: RecommenderParams;
  rankedArticles: RankedArticle[];
}> {
  const res = await fetch(buildApiUrl('/api/admin/recommender/config'), {
    method: 'PUT',
    headers: await buildAuthHeaders(),
    body: JSON.stringify({ userId, params }),
  });
  return parseJsonOrThrow(res, '更新推荐算法参数失败');
}

export async function clearServerReadingEvents(userId: string): Promise<{
  targetUserId: string;
  readingEvents: ReadingEvent[];
  rankedArticles: RankedArticle[];
}> {
  const res = await fetch(
    buildApiUrl(`/api/admin/recommender/events?userId=${encodeURIComponent(userId)}`),
    {
      method: 'DELETE',
      headers: await buildAuthHeaders({ includeJsonContentType: false }),
    },
  );
  return parseJsonOrThrow(res, '清空阅读行为历史失败');
}

export async function adminUpdateSchedulerConfig(
  patch: Partial<
    Pick<SchedulerConfig, 'enabled' | 'intervalMinutes' | 'fetchFullContent' | 'autoSummarizeNew'>
  >,
): Promise<{ schedulerConfig: SchedulerConfig }> {
  const res = await fetch(buildApiUrl('/api/admin/scheduler/config'), {
    method: 'PUT',
    headers: await buildAuthHeaders(),
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow(res, '更新定时拉取配置失败');
}

export async function adminRunSchedulerNow(): Promise<{
  schedulerConfig: SchedulerConfig;
  articles: Article[];
  subscriptions: SubscriptionSource[];
}> {
  const res = await fetch(buildApiUrl('/api/admin/scheduler/run-now'), {
    method: 'POST',
    headers: await buildAuthHeaders(),
  });
  return parseJsonOrThrow(res, '执行立即增量拉取失败');
}

export async function adminRefreshSubscription(
  subId: string,
  regenerateRecipe = false,
): Promise<{
  subscription: SubscriptionSource;
  addedArticlesCount: number;
  skippedDuplicates: number;
  fullTextFetchedCount: number;
  statusMessage: string;
  articles: Article[];
}> {
  const res = await fetch(
    buildApiUrl(`/api/admin/content/subscriptions/${encodeURIComponent(subId)}/refresh`),
    {
      method: 'POST',
      headers: await buildAuthHeaders(),
      body: JSON.stringify({ regenerateRecipe }),
    },
  );
  return parseJsonOrThrow(res, '增量刷新订阅源失败');
}

export async function adminPatchArticle(
  articleId: string,
  patch: Partial<Article>,
): Promise<{ article: Article; rankedArticles: RankedArticle[] }> {
  const res = await fetch(
    buildApiUrl(`/api/admin/content/articles/${encodeURIComponent(articleId)}`),
    {
      method: 'PATCH',
      headers: await buildAuthHeaders(),
      body: JSON.stringify(patch),
    },
  );
  return parseJsonOrThrow(res, '更新文章状态失败');
}

export async function adminDeleteArticle(
  articleId: string,
): Promise<{ ok: boolean; articles: Article[] }> {
  const res = await fetch(
    buildApiUrl(`/api/admin/content/articles/${encodeURIComponent(articleId)}`),
    {
      method: 'DELETE',
      headers: await buildAuthHeaders({ includeJsonContentType: false }),
    },
  );
  return parseJsonOrThrow(res, '删除文章失败');
}

export async function adminPatchSubscription(
  subId: string,
  patch: Partial<SubscriptionSource>,
): Promise<{ subscription: SubscriptionSource }> {
  const res = await fetch(
    buildApiUrl(`/api/admin/content/subscriptions/${encodeURIComponent(subId)}`),
    {
      method: 'PATCH',
      headers: await buildAuthHeaders(),
      body: JSON.stringify(patch),
    },
  );
  return parseJsonOrThrow(res, '更新订阅源失败');
}

export async function adminDeleteSubscription(
  subId: string,
): Promise<{ ok: boolean; subscriptions: SubscriptionSource[] }> {
  const res = await fetch(
    buildApiUrl(`/api/admin/content/subscriptions/${encodeURIComponent(subId)}`),
    {
      method: 'DELETE',
      headers: await buildAuthHeaders({ includeJsonContentType: false }),
    },
  );
  return parseJsonOrThrow(res, '删除订阅源失败');
}

export async function adminCreateUser(input: {
  displayName: string;
  email: string;
  role: 'admin' | 'editor' | 'reader';
}): Promise<{ user: ManagedUser; users: ManagedUser[] }> {
  const res = await fetch(buildApiUrl('/api/admin/users'), {
    method: 'POST',
    headers: await buildAuthHeaders(),
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, '新增可访问成员失败');
}

export async function adminPatchUser(
  userId: string,
  patch: Partial<Pick<ManagedUser, 'displayName' | 'role' | 'status'>>,
): Promise<{ user: ManagedUser; users: ManagedUser[] }> {
  const res = await fetch(buildApiUrl(`/api/admin/users/${encodeURIComponent(userId)}`), {
    method: 'PATCH',
    headers: await buildAuthHeaders(),
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow(res, '更新成员权限失败');
}

export async function adminDeleteUser(
  userId: string,
): Promise<{ ok: boolean; users: ManagedUser[] }> {
  const res = await fetch(buildApiUrl(`/api/admin/users/${encodeURIComponent(userId)}`), {
    method: 'DELETE',
    headers: await buildAuthHeaders({ includeJsonContentType: false }),
  });
  return parseJsonOrThrow(res, '移除成员失败');
}

export async function adminUpdateCloudConfig(
  patch: Partial<
    Pick<
      CloudAIConfig,
      'defaultSummaryModel' | 'defaultChatModel' | 'dailyCloudQuotaPerUser' | 'enableCloudFallback'
    >
  >,
): Promise<{ cloudConfig: CloudAIConfig }> {
  const res = await fetch(buildApiUrl('/api/admin/cloud-config'), {
    method: 'PUT',
    headers: await buildAuthHeaders(),
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow(res, '更新云端模型路由配置失败');
}

export async function adminUpdateLifecycleConfig(
  patch: Partial<ArticleLifecycleConfig>,
): Promise<{ lifecycleConfig: ArticleLifecycleConfig; storageStats: StorageCompressionStats }> {
  const res = await fetch(buildApiUrl('/api/admin/lifecycle/config'), {
    method: 'PUT',
    headers: await buildAuthHeaders(),
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow(res, '更新生命周期与压缩配置失败');
}

export async function adminRunLifecycleNow(): Promise<{
  purgedCount: number;
  compressedCount: number;
  stats: StorageCompressionStats;
  config: ArticleLifecycleConfig;
  articles: Article[];
}> {
  const res = await fetch(buildApiUrl('/api/admin/lifecycle/run'), {
    method: 'POST',
    headers: await buildAuthHeaders(),
  });
  return parseJsonOrThrow(res, '执行压缩与生命周期清理失败');
}

export async function adminFetchTraffic(): Promise<{ trafficOverview: TrafficOverview }> {
  const res = await fetch(buildApiUrl('/api/admin/traffic'), {
    headers: await buildAuthHeaders({ includeJsonContentType: false }),
  });
  return parseJsonOrThrow(res, '加载流量统计失败');
}

export async function adminResetTraffic(): Promise<{ trafficOverview: TrafficOverview }> {
  const res = await fetch(buildApiUrl('/api/admin/traffic/reset'), {
    method: 'POST',
    headers: await buildAuthHeaders(),
  });
  return parseJsonOrThrow(res, '重置流量统计失败');
}

export async function fetchAdminArticlesPage(params: {
  page: number;
  pageSize: number;
  search?: string;
  filter?: string;
}): Promise<PaginatedResult<Article>> {
  const qs = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
    ...(params.search ? { search: params.search } : {}),
    ...(params.filter && params.filter !== 'all' ? { filter: params.filter } : {}),
  });
  const res = await fetch(buildApiUrl(`/api/admin/articles?${qs.toString()}`), {
    headers: await buildAuthHeaders({ includeJsonContentType: false }),
  });
  return parseJsonOrThrow(res, '加载分页文章列表失败');
}

export async function fetchAdminRankedPage(params: {
  userId: string;
  page: number;
  pageSize: number;
}): Promise<PaginatedResult<RankedArticle>> {
  const qs = new URLSearchParams({
    userId: params.userId,
    page: String(params.page),
    pageSize: String(params.pageSize),
  });
  const res = await fetch(buildApiUrl(`/api/admin/recommender/ranked?${qs.toString()}`), {
    headers: await buildAuthHeaders({ includeJsonContentType: false }),
  });
  return parseJsonOrThrow(res, '加载分页推荐排序失败');
}

export async function fetchAdminSubscriptionsPage(params: {
  page: number;
  pageSize: number;
}): Promise<PaginatedResult<SubscriptionSource>> {
  const qs = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
  });
  const res = await fetch(buildApiUrl(`/api/admin/subscriptions?${qs.toString()}`), {
    headers: await buildAuthHeaders({ includeJsonContentType: false }),
  });
  return parseJsonOrThrow(res, '加载分页订阅源列表失败');
}

export async function fetchAdminUsersPage(params: {
  page: number;
  pageSize: number;
}): Promise<PaginatedResult<ManagedUser>> {
  const qs = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
  });
  const res = await fetch(buildApiUrl(`/api/admin/users?${qs.toString()}`), {
    headers: await buildAuthHeaders({ includeJsonContentType: false }),
  });
  return parseJsonOrThrow(res, '加载分页成员列表失败');
}

export async function fetchAdminSchedulerLogsPage(params: {
  page: number;
  pageSize: number;
}): Promise<PaginatedResult<FetchRunLog>> {
  const qs = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
  });
  const res = await fetch(buildApiUrl(`/api/admin/scheduler/logs?${qs.toString()}`), {
    headers: await buildAuthHeaders({ includeJsonContentType: false }),
  });
  return parseJsonOrThrow(res, '加载分页抓取日志失败');
}

export async function fetchAdminTrafficLogsPage(params: {
  page: number;
  pageSize: number;
}): Promise<PaginatedResult<TrafficLogItem>> {
  const qs = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
  });
  const res = await fetch(buildApiUrl(`/api/admin/traffic/logs?${qs.toString()}`), {
    headers: await buildAuthHeaders({ includeJsonContentType: false }),
  });
  return parseJsonOrThrow(res, '加载分页流量日志失败');
}
