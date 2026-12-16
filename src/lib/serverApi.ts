import type {
  AISummaryResult,
  Article,
  ArticleLifecycleConfig,
  ArticleTranslation,
  ClientRefreshResult,
  CloudAIConfig,
  FetchMode,
  GeminiSummaryModel,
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
  FetchRunLog,
} from '../types';

export interface ClientFeedResponse {
  userId: string;
  rankedArticles: RankedArticle[];
  subscriptions: SubscriptionSource[];
  cloudPolicy: {
    enableCloudFallback: boolean;
    defaultSummaryModel: GeminiSummaryModel;
    defaultChatModel: string;
    apiKeyConfigured: boolean;
  };
}

export interface AdminAuthStatus {
  configured: boolean;
  needsSetup: boolean;
  source: 'env' | 'first-run-claim' | 'unset';
  authenticated: boolean;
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

function authHeaders(token: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

function userHeaders(userId?: string): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (userId) h['X-User-Id'] = userId;
  return h;
}

async function parseJsonOrThrow<T>(res: Response, fallbackMsg: string): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || fallbackMsg);
  }
  return data as T;
}

// =========================================================================
// Client APIs (Per-User Android Folo Client -> Server)
// =========================================================================

export async function syncClientUserToServer(input: {
  id: string;
  displayName: string;
  email: string;
}): Promise<{ user: ManagedUser }> {
  const res = await fetch('/api/client/user/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, '同步用户档案失败');
}

export async function fetchClientFeed(userId: string): Promise<ClientFeedResponse> {
  const res = await fetch(`/api/client/feed?userId=${encodeURIComponent(userId)}`, {
    headers: userId ? { 'X-User-Id': userId } : undefined,
  });
  return parseJsonOrThrow<ClientFeedResponse>(res, '无法从服务端加载推荐阅读流');
}

export async function refreshClientSubscriptions(
  userId: string,
  options?: { force?: boolean; sourceId?: string },
): Promise<ClientRefreshResult> {
  const res = await fetch('/api/client/refresh', {
    method: 'POST',
    headers: userHeaders(userId),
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
    `/api/client/recommended-sources?userId=${encodeURIComponent(userId)}`,
    { headers: userId ? { 'X-User-Id': userId } : undefined },
  );
  return parseJsonOrThrow(res, '无法加载推荐订阅源');
}

export async function postClientEvent(
  articleId: string,
  eventType: InteractionType,
  userId: string,
): Promise<{ event: ReadingEvent; rankedArticles: RankedArticle[] }> {
  const res = await fetch('/api/client/events', {
    method: 'POST',
    headers: userHeaders(userId),
    body: JSON.stringify({ articleId, eventType, userId }),
  });
  return parseJsonOrThrow(res, '上报阅读行为失败');
}

export async function markClientArticleRead(
  articleId: string,
  read: boolean,
  userId: string,
): Promise<{ article: Article }> {
  const res = await fetch(`/api/client/articles/${encodeURIComponent(articleId)}/read`, {
    method: 'POST',
    headers: userHeaders(userId),
    body: JSON.stringify({ read, userId }),
  });
  return parseJsonOrThrow(res, '更新已读状态失败');
}

export async function markAllClientArticlesRead(
  userId: string,
  sourceId?: string,
): Promise<{ markedCount: number; rankedArticles: RankedArticle[] }> {
  const res = await fetch('/api/client/articles/mark-all-read', {
    method: 'POST',
    headers: userHeaders(userId),
    body: JSON.stringify({ sourceId, userId }),
  });
  return parseJsonOrThrow(res, '批量标记已读失败');
}

export async function fetchArticleFullText(
  articleId: string,
  userId?: string,
): Promise<{ article: Article; paragraphsCount: number }> {
  const res = await fetch(`/api/client/articles/${encodeURIComponent(articleId)}/fetch-fulltext`, {
    method: 'POST',
    headers: userHeaders(userId),
    body: JSON.stringify({ userId }),
  });
  return parseJsonOrThrow(res, '抓取原文正文失败');
}

export async function saveClientArticleSummary(
  articleId: string,
  aiSummary: AISummaryResult,
  userId: string,
): Promise<{ article: Article }> {
  const res = await fetch(`/api/client/articles/${encodeURIComponent(articleId)}/summary`, {
    method: 'POST',
    headers: userHeaders(userId),
    body: JSON.stringify({ aiSummary, userId }),
  });
  return parseJsonOrThrow(res, '同步摘要失败');
}

export async function summarizeViaCloudGemini(
  article: Article,
  options?: { deepMode?: boolean; model?: GeminiSummaryModel; userId?: string },
): Promise<AISummaryResult> {
  const res = await fetch('/api/gemini/summarize', {
    method: 'POST',
    headers: userHeaders(options?.userId),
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
  options: { targetLang: TranslationTargetLang; model?: GeminiSummaryModel; userId?: string },
): Promise<ArticleTranslation> {
  const paragraphs = (article.content || article.excerpt)
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const res = await fetch('/api/gemini/translate', {
    method: 'POST',
    headers: userHeaders(options.userId),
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
  const res = await fetch(`/api/client/articles/${encodeURIComponent(articleId)}/translation`, {
    method: 'POST',
    headers: userHeaders(userId),
    body: JSON.stringify({ translation, userId }),
  });
  return parseJsonOrThrow(res, '同步译文失败');
}

export async function archiveVisionArticleToServer(
  article: Article,
  userId: string,
): Promise<{ article: Article; rankedArticles: RankedArticle[] }> {
  const res = await fetch('/api/client/articles/vision-archive', {
    method: 'POST',
    headers: userHeaders(userId),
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
  const res = await fetch('/api/feeds/fetch', {
    method: 'POST',
    headers: userHeaders(params.userId),
    body: JSON.stringify({ ...params, saveToServer: true }),
  });
  return parseJsonOrThrow(res, '抓取并保存订阅源失败');
}

// =========================================================================
// Server Web Admin Console APIs (Bearer Token in React Memory)
// =========================================================================

export async function fetchAdminAuthStatus(token?: string): Promise<AdminAuthStatus> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch('/api/admin/auth/status', { headers });
  return parseJsonOrThrow<AdminAuthStatus>(res, '无法检查管理员认证状态');
}

export async function setupAdminPasscode(
  passcode: string,
): Promise<{ token: string; expiresAt: string }> {
  const res = await fetch('/api/admin/auth/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  });
  return parseJsonOrThrow(res, '初始化管理员口令失败');
}

export async function loginAdminPasscode(
  passcode: string,
): Promise<{ token: string; expiresAt: string }> {
  const res = await fetch('/api/admin/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  });
  return parseJsonOrThrow(res, '管理员登录失败');
}

export async function logoutAdminSession(token: string): Promise<void> {
  await fetch('/api/admin/auth/logout', {
    method: 'POST',
    headers: authHeaders(token),
  }).catch(() => undefined);
}

export async function fetchAdminOverview(
  token: string,
  targetUserId?: string,
): Promise<AdminOverviewResponse> {
  const qs = targetUserId ? `?userId=${encodeURIComponent(targetUserId)}` : '';
  const res = await fetch(`/api/admin/overview${qs}`, {
    headers: authHeaders(token),
  });
  return parseJsonOrThrow<AdminOverviewResponse>(res, '加载服务端管理数据失败');
}

export async function updateServerRecommenderConfig(
  token: string,
  params: Partial<RecommenderParams>,
  userId: string,
): Promise<{
  targetUserId: string;
  recommenderParams: RecommenderParams;
  rankedArticles: RankedArticle[];
}> {
  const res = await fetch('/api/admin/recommender/config', {
    method: 'PUT',
    headers: authHeaders(token),
    body: JSON.stringify({ userId, params }),
  });
  return parseJsonOrThrow(res, '更新推荐算法参数失败');
}

export async function clearServerReadingEvents(
  token: string,
  userId: string,
): Promise<{
  targetUserId: string;
  readingEvents: ReadingEvent[];
  rankedArticles: RankedArticle[];
}> {
  const res = await fetch(
    `/api/admin/recommender/events?userId=${encodeURIComponent(userId)}`,
    {
      method: 'DELETE',
      headers: authHeaders(token),
    },
  );
  return parseJsonOrThrow(res, '清空阅读行为历史失败');
}

export async function adminUpdateSchedulerConfig(
  token: string,
  patch: Partial<
    Pick<SchedulerConfig, 'enabled' | 'intervalMinutes' | 'fetchFullContent' | 'autoSummarizeNew'>
  >,
): Promise<{ schedulerConfig: SchedulerConfig }> {
  const res = await fetch('/api/admin/scheduler/config', {
    method: 'PUT',
    headers: authHeaders(token),
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow(res, '更新定时拉取配置失败');
}

export async function adminRunSchedulerNow(
  token: string,
): Promise<{
  schedulerConfig: SchedulerConfig;
  articles: Article[];
  subscriptions: SubscriptionSource[];
}> {
  const res = await fetch('/api/admin/scheduler/run-now', {
    method: 'POST',
    headers: authHeaders(token),
  });
  return parseJsonOrThrow(res, '执行立即增量拉取失败');
}

export async function adminRefreshSubscription(
  token: string,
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
    `/api/admin/content/subscriptions/${encodeURIComponent(subId)}/refresh`,
    {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ regenerateRecipe }),
    },
  );
  return parseJsonOrThrow(res, '增量刷新订阅源失败');
}

export async function adminPatchArticle(
  token: string,
  articleId: string,
  patch: Partial<Article>,
): Promise<{ article: Article; rankedArticles: RankedArticle[] }> {
  const res = await fetch(`/api/admin/content/articles/${encodeURIComponent(articleId)}`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow(res, '更新文章状态失败');
}

export async function adminDeleteArticle(
  token: string,
  articleId: string,
): Promise<{ ok: boolean; articles: Article[] }> {
  const res = await fetch(`/api/admin/content/articles/${encodeURIComponent(articleId)}`, {
    method: 'DELETE',
    headers: authHeaders(token),
  });
  return parseJsonOrThrow(res, '删除文章失败');
}

export async function adminPatchSubscription(
  token: string,
  subId: string,
  patch: Partial<SubscriptionSource>,
): Promise<{ subscription: SubscriptionSource }> {
  const res = await fetch(`/api/admin/content/subscriptions/${encodeURIComponent(subId)}`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow(res, '更新订阅源失败');
}

export async function adminDeleteSubscription(
  token: string,
  subId: string,
): Promise<{ ok: boolean; subscriptions: SubscriptionSource[] }> {
  const res = await fetch(`/api/admin/content/subscriptions/${encodeURIComponent(subId)}`, {
    method: 'DELETE',
    headers: authHeaders(token),
  });
  return parseJsonOrThrow(res, '删除订阅源失败');
}

export async function adminCreateUser(
  token: string,
  input: { displayName: string; email: string; role: 'admin' | 'editor' | 'reader' },
): Promise<{ user: ManagedUser; users: ManagedUser[] }> {
  const res = await fetch('/api/admin/users', {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, '创建用户失败');
}

export async function adminPatchUser(
  token: string,
  userId: string,
  patch: Partial<Pick<ManagedUser, 'displayName' | 'role' | 'status'>>,
): Promise<{ user: ManagedUser; users: ManagedUser[] }> {
  const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow(res, '更新用户失败');
}

export async function adminDeleteUser(
  token: string,
  userId: string,
): Promise<{ ok: boolean; users: ManagedUser[] }> {
  const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
    headers: authHeaders(token),
  });
  return parseJsonOrThrow(res, '删除用户失败');
}

export async function adminUpdateCloudConfig(
  token: string,
  patch: Partial<
    Pick<
      CloudAIConfig,
      'defaultSummaryModel' | 'defaultChatModel' | 'dailyCloudQuotaPerUser' | 'enableCloudFallback'
    >
  >,
): Promise<{ cloudConfig: CloudAIConfig }> {
  const res = await fetch('/api/admin/cloud-config', {
    method: 'PUT',
    headers: authHeaders(token),
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow(res, '更新云端模型路由配置失败');
}

export async function adminUpdateLifecycleConfig(
  token: string,
  patch: Partial<ArticleLifecycleConfig>,
): Promise<{ lifecycleConfig: ArticleLifecycleConfig; storageStats: StorageCompressionStats }> {
  const res = await fetch('/api/admin/lifecycle/config', {
    method: 'PUT',
    headers: authHeaders(token),
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow(res, '更新生命周期与压缩配置失败');
}

export async function adminRunLifecycleNow(token: string): Promise<{
  purgedCount: number;
  compressedCount: number;
  stats: StorageCompressionStats;
  config: ArticleLifecycleConfig;
  articles: Article[];
}> {
  const res = await fetch('/api/admin/lifecycle/run', {
    method: 'POST',
    headers: authHeaders(token),
  });
  return parseJsonOrThrow(res, '执行压缩与生命周期清理失败');
}

export async function adminFetchTraffic(
  token: string,
): Promise<{ trafficOverview: TrafficOverview }> {
  const res = await fetch('/api/admin/traffic', {
    headers: authHeaders(token),
  });
  return parseJsonOrThrow(res, '加载流量统计失败');
}

export async function adminResetTraffic(
  token: string,
): Promise<{ trafficOverview: TrafficOverview }> {
  const res = await fetch('/api/admin/traffic/reset', {
    method: 'POST',
    headers: authHeaders(token),
  });
  return parseJsonOrThrow(res, '重置流量统计失败');
}

// =========================================================================
// Paginated & Lazy-Loaded Admin List APIs
// =========================================================================

export async function fetchAdminArticlesPage(
  token: string,
  params: { page: number; pageSize: number; search?: string; filter?: string },
): Promise<PaginatedResult<Article>> {
  const qs = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
    ...(params.search ? { search: params.search } : {}),
    ...(params.filter && params.filter !== 'all' ? { filter: params.filter } : {}),
  });
  const res = await fetch(`/api/admin/articles?${qs.toString()}`, {
    headers: authHeaders(token),
  });
  return parseJsonOrThrow(res, '加载分页文章列表失败');
}

export async function fetchAdminRankedPage(
  token: string,
  params: { userId: string; page: number; pageSize: number },
): Promise<PaginatedResult<RankedArticle>> {
  const qs = new URLSearchParams({
    userId: params.userId,
    page: String(params.page),
    pageSize: String(params.pageSize),
  });
  const res = await fetch(`/api/admin/recommender/ranked?${qs.toString()}`, {
    headers: authHeaders(token),
  });
  return parseJsonOrThrow(res, '加载分页推荐排序失败');
}

export async function fetchAdminSubscriptionsPage(
  token: string,
  params: { page: number; pageSize: number },
): Promise<PaginatedResult<SubscriptionSource>> {
  const qs = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
  });
  const res = await fetch(`/api/admin/subscriptions?${qs.toString()}`, {
    headers: authHeaders(token),
  });
  return parseJsonOrThrow(res, '加载分页订阅源列表失败');
}

export async function fetchAdminUsersPage(
  token: string,
  params: { page: number; pageSize: number },
): Promise<PaginatedResult<ManagedUser>> {
  const qs = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
  });
  const res = await fetch(`/api/admin/users?${qs.toString()}`, {
    headers: authHeaders(token),
  });
  return parseJsonOrThrow(res, '加载分页用户列表失败');
}

export async function fetchAdminSchedulerLogsPage(
  token: string,
  params: { page: number; pageSize: number },
): Promise<PaginatedResult<FetchRunLog>> {
  const qs = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
  });
  const res = await fetch(`/api/admin/scheduler/logs?${qs.toString()}`, {
    headers: authHeaders(token),
  });
  return parseJsonOrThrow(res, '加载分页抓取日志失败');
}

export async function fetchAdminTrafficLogsPage(
  token: string,
  params: { page: number; pageSize: number },
): Promise<PaginatedResult<TrafficLogItem>> {
  const qs = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
  });
  const res = await fetch(`/api/admin/traffic/logs?${qs.toString()}`, {
    headers: authHeaders(token),
  });
  return parseJsonOrThrow(res, '加载分页流量日志失败');
}
