import test from 'node:test';
import assert from 'node:assert/strict';
import type { Article } from '../types';
import {
  cacheArticleOffline,
  cacheArticlesBatch,
  clearOfflineCache,
  formatBytes,
  getOfflineCacheStats,
  loadOfflineCache,
  removeCachedArticle,
  type StorageLike,
} from './offlineCacheStore';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, val) => {
      map.set(key, val);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makeSampleArticle(id: string, withLocalGemma = false): Article {
  return {
    id,
    title: `测试离线文章 ${id}`,
    url: `https://example.com/articles/${id}`,
    author: 'Tester',
    readMinutes: 4,
    sourceId: 'sub-1',
    sourceName: 'Test Source',
    sourceType: 'rss',
    publishedAt: new Date().toISOString(),
    excerpt: '测试摘要内容。',
    content: '这是用于测试离线文章缓存系统的完整正文内容。',
    category: 'AI 前沿',
    tags: ['AI', '离线缓存'],
    aiSummary: withLocalGemma
      ? {
          summary: '本地 LiteRT-LM Gemma 生成的摘要。',
          keyPoints: ['要点 1', '要点 2'],
          category: 'AI 前沿',
          tags: ['Gemma'],
          qualityScore: 88,
          sentiment: '实战工程',
          engineUsed: 'gemma',
          modelName: 'gemma-4-E2B-it.litertlm',
          generatedAt: new Date().toISOString(),
        }
      : undefined,
  };
}

test('offlineCacheStore caches, reloads, counts stats, removes, and clears offline articles', () => {
  const storage = createMemoryStorage();
  let cache = loadOfflineCache(storage);
  assert.deepEqual(cache, {});

  const art1 = makeSampleArticle('a1', true);
  const art2 = makeSampleArticle('a2', false);

  cache = cacheArticleOffline(art1, cache, storage);
  assert.equal(Object.keys(cache).length, 1);
  assert.equal(cache['a1'].hasLocalSummary, true);
  assert.equal(cache['a1'].summaryEngine, 'gemma');

  cache = cacheArticlesBatch([art1, art2], cache, storage);
  const reloaded = loadOfflineCache(storage);
  assert.equal(Object.keys(reloaded).length, 2);

  const stats = getOfflineCacheStats(reloaded);
  assert.equal(stats.totalArticles, 2);
  assert.equal(stats.withSummaryCount, 1);
  assert.equal(stats.localGemmaSummaryCount, 1);
  assert.ok(stats.totalBytes > 0);
  assert.ok(formatBytes(stats.totalBytes).length > 0);

  cache = removeCachedArticle('a1', reloaded, storage);
  assert.equal(Object.keys(loadOfflineCache(storage)).length, 1);
  assert.equal(loadOfflineCache(storage)['a1'], undefined);

  cache = clearOfflineCache(storage);
  assert.deepEqual(loadOfflineCache(storage), {});
});
