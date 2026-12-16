import zlib from 'node:zlib';
import type {
  Article,
  ArticleLifecycleConfig,
  StorageCompressionStats,
} from '../src/types.ts';

export interface CompressedArticleRecord {
  articleId: string;
  gzipContent: Buffer;
  rawBytes: number;
  compressedBytes: number;
  compressedAt: string;
}

export const DEFAULT_LIFECYCLE_CONFIG: ArticleLifecycleConfig = {
  retentionDays: 90,
  compressAfterDays: 0,
  compressionEnabled: true,
  maxArticles: 500,
  protectBookmarkedAndFeatured: true,
  autoCleanupEnabled: true,
};

/**
 * Compresses UTF-8 article body text with real gzip (level 6 balanced speed/ratio).
 */
export function compressArticleBody(text: string): {
  gzipContent: Buffer;
  rawBytes: number;
  compressedBytes: number;
} {
  const rawBuf = Buffer.from(text || '', 'utf8');
  const gzipContent = zlib.gzipSync(rawBuf, { level: 6 });
  return {
    gzipContent,
    rawBytes: rawBuf.byteLength,
    compressedBytes: gzipContent.byteLength,
  };
}

/**
 * Decompresses gzip-compressed article body back to UTF-8 string.
 */
export function decompressArticleBody(gzipContent: Buffer): string {
  return zlib.gunzipSync(gzipContent).toString('utf8');
}

/**
 * Computes age of an article in whole fractional days relative to `nowMs`.
 */
export function getArticleAgeDays(publishedAt: string, nowMs = Date.now()): number {
  const parsed = Date.parse(publishedAt);
  if (Number.isNaN(parsed)) return 0;
  return Math.max(0, (nowMs - parsed) / (1000 * 60 * 60 * 24));
}

export interface LifecycleEvaluationResult {
  survivingIds: Set<string>;
  purgedIds: string[];
  compressCandidateIds: string[];
}

/**
 * Pure lifecycle policy evaluator:
 * 1) Expires articles older than `retentionDays` (unless protected & bookmarked/featured).
 * 2) Enforces `maxArticles` cap by evicting oldest unprotected articles first.
 * 3) Marks surviving articles older than `compressAfterDays` for gzip storage compression.
 */
export function evaluateArticleLifecycle(
  articles: Article[],
  config: ArticleLifecycleConfig,
  protectedIds: Set<string>,
  nowMs = Date.now(),
): LifecycleEvaluationResult {
  const retentionDays = Math.max(1, Math.min(3650, Math.round(config.retentionDays || 90)));
  const maxArticles = Math.max(10, Math.min(50000, Math.round(config.maxArticles || 500)));
  const compressAfterDays = Math.max(0, Math.min(365, Math.round(config.compressAfterDays ?? 0)));

  const isProtected = (a: Article): boolean => {
    if (!config.protectBookmarkedAndFeatured) return false;
    return Boolean(a.featured || a.bookmarked || protectedIds.has(a.id));
  };

  const purgedIds: string[] = [];
  const survivors: Article[] = [];

  for (const art of articles) {
    const ageDays = getArticleAgeDays(art.publishedAt, nowMs);
    if (ageDays > retentionDays && !isProtected(art)) {
      purgedIds.push(art.id);
    } else {
      survivors.push(art);
    }
  }

  // Enforce maxArticles soft cap by evicting oldest unprotected articles first
  if (survivors.length > maxArticles) {
    const excess = survivors.length - maxArticles;
    const evictable = survivors
      .filter((a) => !isProtected(a))
      .sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));

    const toEvict = new Set(evictable.slice(0, excess).map((a) => a.id));
    for (const id of toEvict) purgedIds.push(id);
    const remaining = survivors.filter((a) => !toEvict.has(a.id));
    survivors.length = 0;
    survivors.push(...remaining);
  }

  const survivingIds = new Set(survivors.map((a) => a.id));
  const compressCandidateIds: string[] = [];

  if (config.compressionEnabled) {
    for (const art of survivors) {
      const ageDays = getArticleAgeDays(art.publishedAt, nowMs);
      if (ageDays >= compressAfterDays) {
        compressCandidateIds.push(art.id);
      }
    }
  }

  return {
    survivingIds,
    purgedIds,
    compressCandidateIds,
  };
}

/**
 * Computes real storage compression statistics across the article pool.
 */
export function computeStorageCompressionStats(
  articles: Article[],
  compressedMap: Map<string, CompressedArticleRecord>,
  config: ArticleLifecycleConfig,
  protectedIds: Set<string>,
  nowMs = Date.now(),
): StorageCompressionStats {
  let rawBytes = 0;
  let compressedBytes = 0;
  let compressedArticles = 0;
  let expiringSoonCount = 0;

  const retentionDays = Math.max(1, config.retentionDays || 90);
  const warningWindow = Math.max(1, Math.min(7, retentionDays * 0.2));

  for (const art of articles) {
    const rec = compressedMap.get(art.id);
    if (rec) {
      rawBytes += rec.rawBytes;
      compressedBytes += rec.compressedBytes;
      compressedArticles++;
    } else {
      const plainBytes = Buffer.byteLength(art.content || '', 'utf8');
      rawBytes += plainBytes;
      compressedBytes += plainBytes;
    }

    const ageDays = getArticleAgeDays(art.publishedAt, nowMs);
    const isProtected =
      config.protectBookmarkedAndFeatured &&
      Boolean(art.featured || art.bookmarked || protectedIds.has(art.id));
    if (!isProtected && retentionDays - ageDays <= warningWindow) {
      expiringSoonCount++;
    }
  }

  const savedBytes = Math.max(0, rawBytes - compressedBytes);
  const compressionRatioPct =
    rawBytes > 0 ? Number(((savedBytes / rawBytes) * 100).toFixed(1)) : 0;

  return {
    totalArticles: articles.length,
    compressedArticles,
    rawBytes,
    compressedBytes,
    savedBytes,
    compressionRatioPct,
    expiringSoonCount,
  };
}
