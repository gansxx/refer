import type { Article, OfflineCachedArticle } from '../types.ts';

export const OFFLINE_CACHE_STORAGE_KEY = 'foliostream_offline_articles_v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

export function estimateByteSize(value: unknown): number {
  try {
    const json = JSON.stringify(value);
    return new TextEncoder().encode(json).length;
  } catch {
    return 0;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function loadOfflineCache(
  storage: StorageLike | null = getDefaultStorage(),
): Record<string, OfflineCachedArticle> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(OFFLINE_CACHE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, OfflineCachedArticle>;
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed;
  } catch {
    return {};
  }
}

function persistCache(
  cache: Record<string, OfflineCachedArticle>,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(OFFLINE_CACHE_STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Handle storage quota gracefully
  }
}

export function cacheArticleOffline(
  article: Article,
  current: Record<string, OfflineCachedArticle>,
  storage: StorageLike | null = getDefaultStorage(),
): Record<string, OfflineCachedArticle> {
  const entry: OfflineCachedArticle = {
    articleId: article.id,
    article: { ...article },
    cachedAt: new Date().toISOString(),
    hasLocalSummary: Boolean(article.aiSummary),
    summaryEngine: article.aiSummary?.engineUsed,
    byteSize: estimateByteSize(article),
  };
  const next = { ...current, [article.id]: entry };
  persistCache(next, storage);
  return next;
}

export function cacheArticlesBatch(
  articles: Article[],
  current: Record<string, OfflineCachedArticle>,
  storage: StorageLike | null = getDefaultStorage(),
): Record<string, OfflineCachedArticle> {
  const next: Record<string, OfflineCachedArticle> = { ...current };
  const now = new Date().toISOString();
  for (const art of articles) {
    next[art.id] = {
      articleId: art.id,
      article: { ...art },
      cachedAt: now,
      hasLocalSummary: Boolean(art.aiSummary),
      summaryEngine: art.aiSummary?.engineUsed,
      byteSize: estimateByteSize(art),
    };
  }
  persistCache(next, storage);
  return next;
}

export function removeCachedArticle(
  articleId: string,
  current: Record<string, OfflineCachedArticle>,
  storage: StorageLike | null = getDefaultStorage(),
): Record<string, OfflineCachedArticle> {
  const next = { ...current };
  delete next[articleId];
  persistCache(next, storage);
  return next;
}

export function clearOfflineCache(
  storage: StorageLike | null = getDefaultStorage(),
): Record<string, OfflineCachedArticle> {
  if (storage) {
    storage.removeItem(OFFLINE_CACHE_STORAGE_KEY);
  }
  return {};
}

export function getOfflineCacheStats(cache: Record<string, OfflineCachedArticle>): {
  totalArticles: number;
  withSummaryCount: number;
  localGemmaSummaryCount: number;
  totalBytes: number;
} {
  const entries = Object.values(cache);
  return {
    totalArticles: entries.length,
    withSummaryCount: entries.filter((e) => e.hasLocalSummary).length,
    localGemmaSummaryCount: entries.filter((e) => e.summaryEngine === 'gemma').length,
    totalBytes: entries.reduce((sum, e) => sum + e.byteSize, 0),
  };
}
