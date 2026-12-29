export type SourceType = 'rss' | 'blog' | 'social' | 'video';

export type AIEngine = 'gemini' | 'gemma';

export type ClientThemeMode = 'dark' | 'light';

export type FetchMode = 'rss' | 'html-auto' | 'ai-dynamic';

export type GeminiChatModel =
  | 'gemini-4-hydrogen'
  | 'gemini-4-neon'
  | 'gemini-4-carbon'
  | 'gemini-3.5-flash-lite';

export type GeminiSummaryModel =
  | 'gemini-4-hydrogen'
  | 'gemini-4-neon'
  | 'gemini-3.5-flash-lite';

export type LiteRTBackend = 'GPU' | 'CPU' | 'NPU';

export interface LiteRTLMConfig {
  preferredEngine: AIEngine;          // User choice: 'gemma' (Local LiteRT-LM) or 'gemini' (Server-managed Cloud)
  cloudModel?: GeminiSummaryModel;    // Deprecated on client; routed exclusively by server admin config
  modelBundle: string;                // e.g., gemma-4-E2B-it.litertlm
  backend: LiteRTBackend;             // GPU (Vulkan/OpenCL), CPU (XNNPack), NPU
  runtimeMode: 'android-bridge' | 'local-daemon';
  daemonEndpoint: string;             // e.g., http://127.0.0.1:8088
  maxTokens: number;
  autoSummarize: boolean;             // Retained ON by default in Android client
  autoFetchFullText?: boolean;        // Auto-fetch full original article text when opening short RSS excerpts
  allowCloudFallback: boolean;
  autoCheckOnLaunch?: boolean;        // Auto check subscriptions for new articles on client entry
}

export interface PaginatedResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface ArticleLifecycleConfig {
  retentionDays: number;              // Auto-expire articles older than N days (e.g. 30/60/90)
  compressAfterDays: number;          // Compress article body after N days (0 = compress immediately)
  compressionEnabled: boolean;        // Gzip compress stored article bodies to save storage cost
  maxArticles: number;                // Soft cap on stored articles
  protectBookmarkedAndFeatured: boolean;
  autoCleanupEnabled: boolean;
  lastCleanupAt?: string;
  lastCleanupSummary?: string;
}

export interface StorageCompressionStats {
  totalArticles: number;
  compressedArticles: number;
  rawBytes: number;
  compressedBytes: number;
  savedBytes: number;
  compressionRatioPct: number;
  expiringSoonCount: number;
}

export type TrafficCategory =
  | 'feed-crawl'
  | 'fulltext-crawl'
  | 'client-upload'
  | 'feed-sync'
  | 'fulltext-delivery'
  | 'ai-cloud'
  | 'admin-api'
  | 'other';

export interface UserTrafficSummary {
  userId: string;
  displayName: string;
  email: string;
  outboundBytes: number;
  inboundBytes: number;
  requestsCount: number;
  sharePct: number;
  breakdown: {
    feedSyncBytes: number;
    fulltextBytes: number;
    aiCloudBytes: number;
    otherBytes: number;
  };
  lastActiveAt: string;
}

export interface TrafficLogItem {
  id: string;
  timestamp: string;
  direction: 'inbound' | 'outbound';
  category: TrafficCategory;
  bytes: number;
  userId?: string;
  label: string;
}

export interface TrafficOverview {
  startedAt: string;
  totalInboundBytes: number;
  totalOutboundBytes: number;
  totalRequests: number;
  inboundByCategory: Record<string, number>;
  outboundByCategory: Record<string, number>;
  userOutbound: UserTrafficSummary[];
  recentLogs: TrafficLogItem[];
}

export interface ClientRefreshResult {
  checkedSources: number;
  newArticlesCount: number;
  newArticleIds: string[];
  checkedAt: string;
  throttled?: boolean;
  recommendationsReset?: boolean;
  refreshSeed?: number;
  message: string;
  rankedArticles: RankedArticle[];
  subscriptions: SubscriptionSource[];
}

export interface DynamicScraperRecipe {
  strategy: string;
  listItemHint: string;
  titleRule: string;
  linkPattern: string;
  contentSelectorHint: string;
  dedupeKey: 'url' | 'title';
  generatedScriptPreview: string;
  generatedAt: string;
}

export interface SubscriptionSource {
  id: string;
  name: string;
  url: string;
  sourceType: SourceType;
  category: string;
  description: string;
  enabled: boolean;
  fetchMode?: FetchMode;
  fetchFullContent?: boolean;
  scraperRecipe?: DynamicScraperRecipe;
  seenUrls?: string[];
  lastFetchedAt?: string;
  lastFetchStatus?: string;
}

export interface RecommendedSource {
  id: string;
  name: string;
  url: string;
  sourceType: SourceType;
  fetchMode: FetchMode;
  category: string;
  description: string;
  tags: string[];
  matchReason?: string;
  matchScore?: number;
}

export interface FetchRunLog {
  id: string;
  timestamp: string;
  trigger: 'scheduled' | 'manual';
  sourcesChecked: number;
  newArticlesAdded: number;
  skippedDuplicates: number;
  fullTextFetched: number;
  errors: string[];
}

export interface SchedulerConfig {
  enabled: boolean;
  intervalMinutes: number;
  fetchFullContent: boolean;
  autoSummarizeNew: boolean;
  lastRunAt?: string;
  nextRunAt?: string;
  lastRunSummary?: string;
  logs: FetchRunLog[];
}

export interface AISummaryResult {
  summary: string;
  keyPoints: string[];
  category: string;
  tags: string[];
  qualityScore: number;
  sentiment: '客观深度' | '前瞻洞察' | '实战工程' | '行业评论';
  engineUsed: AIEngine;
  modelName: string;
  runtimeLabel?: string; // e.g., "LiteRT-LM (GPU)" or "Cloud Gemini"
  generatedAt: string;
}

export type TranslationTargetLang = 'zh-CN' | 'en' | 'ja';

export interface ArticleTranslation {
  targetLang: TranslationTargetLang;
  translatedTitle: string;
  translatedParagraphs: string[];
  engineUsed: AIEngine;
  modelName: string;
  runtimeLabel?: string;
  translatedAt: string;
}

export interface VideoMetadata {
  videoUrl: string;
  embedUrl?: string;
  platform: 'youtube' | 'bilibili' | 'vimeo' | 'direct';
  durationSeconds?: number;
  channelName?: string;
  thumbnailUrl?: string;
  metadataOnly: true;
}

export interface SocialMetadata {
  platform: 'x' | 'mastodon' | 'bluesky' | 'reddit' | 'other';
  handle?: string;
}

export interface Article {
  id: string;
  sourceId: string;
  sourceName: string;
  sourceType: SourceType;
  title: string;
  url: string;
  author: string;
  publishedAt: string;
  excerpt: string;
  content: string;
  contentLength?: number;
  fullTextFetched?: boolean;
  category: string;
  tags: string[];
  readMinutes: number;
  coverImage?: string;
  videoMeta?: VideoMetadata;
  socialMeta?: SocialMetadata;
  aiSummary?: AISummaryResult;
  translation?: ArticleTranslation;
  bookmarked?: boolean;
  liked?: boolean;
  dismissed?: boolean;
  read?: boolean;
  published?: boolean;
  featured?: boolean;
  compressedStored?: boolean;
  rawContentBytes?: number;
  compressedContentBytes?: number;
}

export interface OfflineCachedArticle {
  articleId: string;
  article: Article;
  cachedAt: string;
  hasLocalSummary: boolean;
  summaryEngine?: AIEngine;
  byteSize: number;
}

export type InteractionType = 'view' | 'summarize' | 'bookmark' | 'like' | 'dismiss';

export interface ReadingEvent {
  id: string;
  articleId: string;
  articleTitle: string;
  category: string;
  tags: string[];
  eventType: InteractionType;
  weight: number;
  timestamp: string;
}

export interface RecommenderParams {
  mmrLambda: number;
  timeDecayRate: number;
  freshnessWeight?: number;           // Explicit recency weight (0.10 - 0.60, default 0.32)
  readPenalty?: number;               // High penalty coefficient for already-read articles (0.00 - 0.95, default 0.75)
  explorationAlpha: number;
  topicBoosts: Record<string, number>;
}

export interface RankedArticle {
  article: Article;
  finalScore: number;
  breakdown: {
    contentRelevance: number;
    freshness: number;
    explorationBonus: number;
    qualityPrior: number;
    readPenalty: number;
    mmrPenalty: number;
  };
  reason: string;
}

export interface GemmaConfig {
  endpoint: string;
  model: string;
  apiFormat: 'ollama' | 'openai';
}

export interface ManagedUser {
  id: string;
  displayName: string;
  email: string;
  role: 'admin' | 'editor' | 'reader';
  status: 'active' | 'suspended';
  subscriptionsCount: number;
  eventsCount: number;
  lastActiveAt: string;
  preferredTopics: string[];
}

export interface CloudAIConfig {
  defaultSummaryModel: GeminiSummaryModel;
  defaultChatModel: GeminiChatModel;
  visionModel: 'gemini-4-neon';
  dailyCloudQuotaPerUser: number;
  enableCloudFallback: boolean;
  apiKeyConfigured: boolean;
  keySource: string;
  keyFingerprint: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  content: string;
  modelUsed?: GeminiChatModel;
  timestamp: string;
}

export interface ImageAnalysisRecord {
  id: string;
  fileName: string;
  previewUrl: string;
  prompt: string;
  title: string;
  category: string;
  tags: string[];
  summary: string;
  keyInsights: string[];
  detailedAnalysis: string;
  createdAt: string;
}
