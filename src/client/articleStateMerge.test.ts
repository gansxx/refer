import test from 'node:test';
import assert from 'node:assert/strict';
import type { Article, RankedArticle } from '../types';
import {
  mergeArticlePreservingFullText,
  mergeRankedArticlesSafely,
  patchArticleInRankedList,
} from './articleStateMerge';

function makeArticle(overrides: Partial<Article> = {}): Article {
  return {
    id: 'art-test-1',
    sourceId: 'sub-1',
    sourceName: 'Test Feed',
    sourceType: 'rss',
    title: 'Debugging Mobile Applications On Real Devices',
    url: 'https://example.com/debug-mobile',
    author: 'Author',
    publishedAt: new Date().toISOString(),
    excerpt: 'Short 120 char excerpt only.',
    content: 'Short 120 char excerpt only.',
    category: '系统工程',
    tags: ['Android'],
    readMinutes: 2,
    read: false,
    fullTextFetched: false,
    ...overrides,
  };
}

function makeRanked(article: Article, finalScore = 0.85): RankedArticle {
  return {
    article,
    finalScore,
    breakdown: {
      contentRelevance: 0.7,
      freshness: 0.9,
      explorationBonus: 0.05,
      qualityPrior: 0.8,
      readPenalty: 0,
      mmrPenalty: 0,
    },
    reason: '测试排序',
  };
}

test('Bug #7 regression: stale reportEvent(view) response never overwrites freshly fetched full text', () => {
  const fullBody = 'Paragraph 1 '.repeat(60) + '\n\n' + 'Paragraph 2 '.repeat(60);
  const fetchedArticle = makeArticle({
    content: fullBody,
    fullTextFetched: true,
    read: true,
    readMinutes: 6,
  });

  // Simulate earlier in-flight POST /api/client/events ('view') returning BEFORE server saw fullTextFetched
  const staleServerExcerpt = makeArticle({
    content: 'Short 120 char excerpt only.',
    fullTextFetched: false,
    read: true,
  });

  const mergedList = mergeRankedArticlesSafely(
    [makeRanked(fetchedArticle)],
    [makeRanked(staleServerExcerpt, 0.88)],
  );

  assert.equal(mergedList.length, 1);
  assert.equal(mergedList[0].article.fullTextFetched, true);
  assert.equal(mergedList[0].article.content, fullBody);
  assert.equal(mergedList[0].article.read, true);
});

test('Bug #7 regression: stale autoSummarize closure patched via patchArticleInRankedList preserves full text', () => {
  const fullBody = 'Full engineering deep dive text '.repeat(50);
  const currentInState = makeArticle({
    content: fullBody,
    fullTextFetched: true,
    read: true,
  });

  const next = patchArticleInRankedList([makeRanked(currentInState)], currentInState.id, (curr) => ({
    ...curr,
    aiSummary: {
      summary: 'AI 生成的摘要',
      keyPoints: ['要点一'],
      category: '系统工程',
      tags: ['Android', '调试'],
      qualityScore: 91,
      sentiment: '实战工程',
      engineUsed: 'gemini',
      modelName: 'gemini-4-hydrogen',
      generatedAt: new Date().toISOString(),
    },
  }));

  assert.equal(next[0].article.fullTextFetched, true);
  assert.equal(next[0].article.content, fullBody);
  assert.equal(next[0].article.aiSummary?.summary, 'AI 生成的摘要');
});

test('mergeArticlePreservingFullText upgrades to longer incoming full text and keeps existing summary/translation', () => {
  const existing = makeArticle({
    content: 'Short excerpt',
    fullTextFetched: false,
    aiSummary: {
      summary: '已有摘要',
      keyPoints: [],
      category: '系统工程',
      tags: ['Android'],
      qualityScore: 85,
      sentiment: '客观深度',
      engineUsed: 'gemini',
      modelName: 'gemini-4-hydrogen',
      generatedAt: new Date().toISOString(),
    },
  });
  const incoming = makeArticle({
    content: 'Complete extracted body '.repeat(60),
    fullTextFetched: true,
    read: true,
  });

  const merged = mergeArticlePreservingFullText(existing, incoming);
  assert.equal(merged.fullTextFetched, true);
  assert.equal(merged.content, incoming.content);
  assert.equal(merged.aiSummary?.summary, '已有摘要');
});
