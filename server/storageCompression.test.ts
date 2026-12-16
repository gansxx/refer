import test from 'node:test';
import assert from 'node:assert/strict';
import type { Article } from '../src/types.ts';
import {
  compressArticleBody,
  computeStorageCompressionStats,
  decompressArticleBody,
  DEFAULT_LIFECYCLE_CONFIG,
  evaluateArticleLifecycle,
  type CompressedArticleRecord,
} from './storageCompression.ts';

function makeArticle(overrides: Partial<Article> = {}): Article {
  return {
    id: overrides.id ?? 'art-1',
    sourceId: 'sub-1',
    sourceName: 'Test Source',
    sourceType: 'rss',
    title: 'Sample Long Engineering Article',
    url: 'https://example.com/post',
    author: 'Tester',
    publishedAt: overrides.publishedAt ?? '2026-12-10T00:00:00Z',
    excerpt: 'Short excerpt',
    content:
      overrides.content ??
      'Distributed systems, storage compression, and lifecycle policies significantly lower cloud database expenses when repeated prose and structured paragraphs are gzip-compressed at rest. '.repeat(
        18,
      ),
    category: '系统工程',
    tags: ['存储', '压缩'],
    readMinutes: 5,
    featured: overrides.featured,
    bookmarked: overrides.bookmarked,
  };
}

test('compressArticleBody and decompressArticleBody round-trip losslessly with real byte savings', () => {
  const original =
    '现代服务端内容存储使用 gzip 压缩保存长篇文章正文，可在零信息损失的前提下大幅节省数据库与对象存储成本。\n\n'.repeat(
      25,
    );
  const { gzipContent, rawBytes, compressedBytes } = compressArticleBody(original);

  assert.ok(rawBytes > 1000);
  assert.ok(compressedBytes < rawBytes * 0.35, `Expected strong gzip savings, got ${compressedBytes}/${rawBytes}`);
  assert.equal(decompressArticleBody(gzipContent), original);
});

test('evaluateArticleLifecycle expires old articles while protecting featured and bookmarked ones', () => {
  const nowMs = Date.parse('2026-12-15T00:00:00Z');
  const fresh = makeArticle({ id: 'fresh', publishedAt: '2026-12-12T00:00:00Z' });
  const expired = makeArticle({ id: 'expired', publishedAt: '2026-08-01T00:00:00Z' });
  const oldFeatured = makeArticle({
    id: 'old-featured',
    publishedAt: '2026-07-01T00:00:00Z',
    featured: true,
  });
  const oldBookmarked = makeArticle({
    id: 'old-bookmarked',
    publishedAt: '2026-06-01T00:00:00Z',
  });

  const res = evaluateArticleLifecycle(
    [fresh, expired, oldFeatured, oldBookmarked],
    {
      ...DEFAULT_LIFECYCLE_CONFIG,
      retentionDays: 30,
      compressAfterDays: 2,
      protectBookmarkedAndFeatured: true,
    },
    new Set(['old-bookmarked']),
    nowMs,
  );

  assert.deepEqual(res.purgedIds, ['expired']);
  assert.equal(res.survivingIds.has('fresh'), true);
  assert.equal(res.survivingIds.has('old-featured'), true);
  assert.equal(res.survivingIds.has('old-bookmarked'), true);
  assert.ok(res.compressCandidateIds.includes('fresh'));
  assert.ok(res.compressCandidateIds.includes('old-featured'));
});

test('evaluateArticleLifecycle enforces maxArticles cap by evicting oldest unprotected entries', () => {
  const nowMs = Date.parse('2026-12-15T00:00:00Z');
  const list = Array.from({ length: 12 }, (_, i) =>
    makeArticle({
      id: `art-${i}`,
      publishedAt: new Date(nowMs - (12 - i) * 86400_000).toISOString(),
    }),
  );

  const res = evaluateArticleLifecycle(
    list,
    {
      ...DEFAULT_LIFECYCLE_CONFIG,
      retentionDays: 90,
      maxArticles: 10,
    },
    new Set(),
    nowMs,
  );

  assert.equal(res.survivingIds.size, 10);
  assert.deepEqual(res.purgedIds, ['art-0', 'art-1']);
});

test('computeStorageCompressionStats accurately reports raw, compressed, and saved bytes', () => {
  const a1 = makeArticle({ id: 'a1' });
  const a2 = makeArticle({ id: 'a2' });
  const comp = compressArticleBody(a1.content);
  const map = new Map<string, CompressedArticleRecord>([
    [
      'a1',
      {
        articleId: 'a1',
        gzipContent: comp.gzipContent,
        rawBytes: comp.rawBytes,
        compressedBytes: comp.compressedBytes,
        compressedAt: new Date().toISOString(),
      },
    ],
  ]);

  const stats = computeStorageCompressionStats(
    [a1, a2],
    map,
    DEFAULT_LIFECYCLE_CONFIG,
    new Set(),
    Date.parse('2026-12-15T00:00:00Z'),
  );

  assert.equal(stats.totalArticles, 2);
  assert.equal(stats.compressedArticles, 1);
  assert.ok(stats.savedBytes > 0);
  assert.ok(stats.compressionRatioPct > 0);
  assert.equal(stats.rawBytes - stats.compressedBytes, stats.savedBytes);
});
