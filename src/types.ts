export type SourceType = 'rss' | 'blog' | 'social';

export type AIEngine = 'gemini' | 'gemma';

export type GeminiChatModel =
  | 'gemini-4-hydrogen'
  | 'gemini-4-neon'
  | 'gemini-4-carbon'
  | 'gemini-3.5-flash-lite';

export interface SubscriptionSource {
  id: string;
  name: string;
  url: string;
  sourceType: SourceType;
  category: string;
  description: string;
  enabled: boolean;
  lastFetchedAt?: string;
}

export interface AISummaryResult {
  summary: string;
  keyPoints: string[];
  category: string;
  tags: string[];
  qualityScore: number; // 0-100 editorial depth assessment
  sentiment: '客观深度' | '前瞻洞察' | '实战工程' | '行业评论';
  engineUsed: AIEngine;
  modelName: string;
  generatedAt: string;
}

export interface Article {
  id: string;
  sourceId: string;
  sourceName: string;
  sourceType: SourceType;
  title: string;
  url: string;
  author: string;
  publishedAt: string; // ISO string
  excerpt: string;
  content: string;
  category: string;
  tags: string[];
  readMinutes: number;
  coverImage?: string;
  aiSummary?: AISummaryResult;
  bookmarked?: boolean;
  liked?: boolean;
  dismissed?: boolean;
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
  mmrLambda: number;       // 0.3 - 0.95 (relevance vs diversity)
  timeDecayRate: number;   // 0.01 - 0.15 (exponential decay per day)
  explorationAlpha: number; // 0.0 - 0.5 (LinUCB exploration bonus)
  topicBoosts: Record<string, number>; // User explicit topic preference (-1 to +2)
}

export interface RankedArticle {
  article: Article;
  finalScore: number;
  breakdown: {
    contentRelevance: number;  // TF-IDF cosine + tag/category NRMS-style attention
    freshness: number;         // Exponential time decay e^(-lambda * dt)
    explorationBonus: number;  // LinUCB / UCB1 uncertainty bonus
    qualityPrior: number;      // Editorial depth prior
    mmrPenalty: number;        // Redundancy penalty applied during MMR re-ranking
  };
  reason: string;
}

export interface GemmaConfig {
  endpoint: string; // e.g., http://localhost:11434
  model: string;    // e.g., gemma3:4b
  apiFormat: 'ollama' | 'openai';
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
