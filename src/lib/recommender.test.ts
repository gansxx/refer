import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeExplorationBonus,
  computeFreshnessScore,
  cosineSimilarity,
  DEFAULT_RECOMMENDER_PARAMS,
  rankArticles,
  tokenizeText,
} from './recommender';
import type { Article, ReadingEvent } from '../types';

const NOW = Date.parse('2026-12-12T08:00:00Z');

function makeArticle(overrides: Partial<Article> & { id: string }): Article {
  return {
    sourceId: 'src-1',
    sourceName: 'Tech Daily',
    sourceType: 'rss',
    title: 'Default Title',
    url: 'https://example.com/a',
    author: 'Author',
    publishedAt: '2026-12-12T06:00:00Z',
    excerpt: 'Sample excerpt about systems.',
    content: 'Sample full content.',
    category: 'AI 前沿',
    tags: ['AI'],
    readMinutes: 6,
    dismissed: false,
    ...overrides,
  };
}

test('tokenizeText handles bilingual Chinese bigrams and English terms', () => {
  const tokens = tokenizeText('Transformer 模型与 Gemini 推理优化架构');
  assert.ok(tokens.includes('transformer'));
  assert.ok(tokens.includes('gemini'));
  assert.ok(tokens.includes('模型'));
  assert.ok(tokens.includes('推理'));
});

test('computeFreshnessScore decays monotonically with age', () => {
  const fresh = computeFreshnessScore('2026-12-12T07:00:00Z', NOW, 0.1);
  const weekOld = computeFreshnessScore('2026-12-05T07:00:00Z', NOW, 0.1);
  assert.ok(fresh > 0.95);
  assert.ok(weekOld < 0.6);
  assert.ok(fresh > weekOld);
});

test('computeExplorationBonus rewards under-explored categories', () => {
  const unseen = computeExplorationBonus(0, 20, 0.2);
  const heavilyRead = computeExplorationBonus(15, 20, 0.2);
  assert.ok(unseen > heavilyRead);
});

test('rankArticles adapts to reading history and filters dismissed articles', () => {
  const articles: Article[] = [
    makeArticle({
      id: 'a-chip',
      title: 'Next-Gen Silicon Packaging and Photonic Interconnects',
      category: '芯片硬件',
      tags: ['硅光子', '芯片', '封装'],
      sourceId: 'src-chip',
    }),
    makeArticle({
      id: 'a-design',
      title: 'Minimalist Typography in Editorial Reading Interfaces',
      category: '产品设计',
      tags: ['排版', '设计系统'],
      sourceId: 'src-design',
    }),
    makeArticle({
      id: 'a-dismissed',
      title: 'Dismissed Article',
      category: '芯片硬件',
      tags: ['芯片'],
      dismissed: true,
    }),
  ];

  const events: ReadingEvent[] = [
    {
      id: 'ev-1',
      articleId: 'a-chip',
      articleTitle: 'Silicon Packaging',
      category: '芯片硬件',
      tags: ['硅光子', '芯片'],
      eventType: 'bookmark',
      weight: 3.0,
      timestamp: '2026-12-12T07:30:00Z',
    },
  ];

  const ranked = rankArticles(
    articles,
    events,
    { ...DEFAULT_RECOMMENDER_PARAMS, topicBoosts: {}, explorationAlpha: 0.05 },
    NOW,
  );

  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].article.id, 'a-chip');
  assert.ok(ranked.every((r) => r.article.id !== 'a-dismissed'));
});

test('MMR diversity re-ranking demotes near-duplicate second article in favor of diverse topic', () => {
  const articles: Article[] = [
    makeArticle({
      id: 'ai-1',
      sourceId: 'src-ai',
      title: 'Deep Dive into Sparse Mixture of Experts Inference',
      excerpt: 'Optimizing sparse MoE routing kernels for low latency inference.',
      category: 'AI 前沿',
      tags: ['MoE', '推理优化', 'LLM'],
    }),
    makeArticle({
      id: 'ai-2',
      sourceId: 'src-ai',
      title: 'Sparse Mixture of Experts Inference Optimization Deep Dive',
      excerpt: 'Optimizing sparse MoE routing kernels for low latency LLM inference.',
      category: 'AI 前沿',
      tags: ['MoE', '推理优化', 'LLM'],
    }),
    makeArticle({
      id: 'energy-1',
      sourceId: 'src-energy',
      title: 'Grid-Scale Solid State Battery Storage Breakthroughs',
      excerpt: 'New solid electrolytes unlock 1000-cycle utility storage economics.',
      category: '能源科学',
      tags: ['固态电池', '电网储能'],
    }),
  ];

  // Strong diversity preference (lambda = 0.45)
  const rankedDiverse = rankArticles(
    articles,
    [],
    {
      mmrLambda: 0.45,
      timeDecayRate: 0.05,
      explorationAlpha: 0.1,
      topicBoosts: { 'AI 前沿': 0.8, '能源科学': 0.5 },
    },
    NOW,
  );

  assert.equal(rankedDiverse[0].article.category, 'AI 前沿');
  assert.equal(rankedDiverse[1].article.id, 'energy-1');
  assert.ok(rankedDiverse[2].breakdown.mmrPenalty > rankedDiverse[1].breakdown.mmrPenalty);
});

test('cosineSimilarity returns 1 for identical non-empty vectors and 0 for orthogonal vectors', () => {
  const v1 = new Map([['ai', 1], ['llm', 2]]);
  const v2 = new Map([['design', 3]]);
  assert.ok(Math.abs(cosineSimilarity(v1, v1) - 1) < 1e-6);
  assert.equal(cosineSimilarity(v1, v2), 0);
});

test('freshnessWeight prioritizes newer articles over older articles with identical relevance', () => {
  const freshArt = makeArticle({
    id: 'fresh-art',
    title: 'Distributed Storage Benchmark 2026',
    publishedAt: '2026-12-12T07:30:00Z',
    category: '系统工程',
    tags: ['存储'],
  });
  const oldArt = makeArticle({
    id: 'old-art',
    title: 'Distributed Storage Benchmark Archive',
    publishedAt: '2026-11-20T07:30:00Z',
    category: '系统工程',
    tags: ['存储'],
  });

  const ranked = rankArticles(
    [oldArt, freshArt],
    [],
    {
      ...DEFAULT_RECOMMENDER_PARAMS,
      freshnessWeight: 0.45,
      timeDecayRate: 0.12,
      explorationAlpha: 0,
      topicBoosts: {},
    },
    NOW,
  );

  assert.equal(ranked[0].article.id, 'fresh-art');
  assert.ok(ranked[0].breakdown.freshness > ranked[1].breakdown.freshness);
  assert.ok(ranked[0].finalScore > ranked[1].finalScore);
});

test('refreshSeed resets recommendation scores across client refreshes deterministically', () => {
  const items = [
    makeArticle({ id: 'r1', title: 'Article One', publishedAt: '2026-12-12T07:00:00Z', category: 'AI 前沿' }),
    makeArticle({ id: 'r2', title: 'Article Two', publishedAt: '2026-12-12T06:50:00Z', category: '系统工程' }),
    makeArticle({ id: 'r3', title: 'Article Three', publishedAt: '2026-12-12T06:40:00Z', category: '芯片硬件' }),
  ];

  const run1 = rankArticles(items, [], DEFAULT_RECOMMENDER_PARAMS, NOW, { refreshSeed: 101 });
  const run2 = rankArticles(items, [], DEFAULT_RECOMMENDER_PARAMS, NOW, { refreshSeed: 99999 });

  const scores1 = run1.map((r) => `${r.article.id}:${r.finalScore.toFixed(4)}`).join(',');
  const scores2 = run2.map((r) => `${r.article.id}:${r.finalScore.toFixed(4)}`).join(',');
  assert.notEqual(scores1, scores2);
});

test('default high readPenalty strictly demotes already-read articles below unread articles', () => {
  const readFav = makeArticle({
    id: 'read-fav',
    sourceId: 'src-fav',
    title: 'Deep Silicon Photonic Interconnect Architecture',
    category: '芯片硬件',
    tags: ['硅光子', '芯片'],
    publishedAt: '2026-12-12T07:55:00Z',
    read: true,
  });
  const readSecond = makeArticle({
    id: 'read-second',
    sourceId: 'src-old',
    title: 'Legacy Hardware Notes',
    category: '行业观察',
    tags: ['观察'],
    publishedAt: '2026-11-25T07:00:00Z',
    read: true,
  });
  const unreadOther = makeArticle({
    id: 'unread-other',
    sourceId: 'src-other',
    title: 'Editorial Typography Guide',
    category: '产品设计',
    tags: ['排版'],
    publishedAt: '2026-12-10T07:00:00Z',
    read: false,
  });

  const events: ReadingEvent[] = [
    {
      id: 'ev-r1',
      articleId: 'read-fav',
      articleTitle: readFav.title,
      category: '芯片硬件',
      tags: ['硅光子', '芯片'],
      eventType: 'bookmark',
      weight: 3.0,
      timestamp: '2026-12-12T07:56:00Z',
    },
    {
      id: 'ev-r2',
      articleId: 'read-fav',
      articleTitle: readFav.title,
      category: '芯片硬件',
      tags: ['硅光子', '芯片'],
      eventType: 'view',
      weight: 1.0,
      timestamp: '2026-12-12T07:57:00Z',
    },
  ];

  const ranked = rankArticles(
    [readFav, readSecond, unreadOther],
    events,
    DEFAULT_RECOMMENDER_PARAMS,
    NOW,
    { refreshSeed: 42 },
  );

  // Unread article must strictly outrank both already-read articles
  assert.equal(ranked[0].article.id, 'unread-other');
  assert.equal(ranked[0].breakdown.readPenalty, 0);

  // Relative order among read articles preserved
  assert.equal(ranked[1].article.id, 'read-fav');
  assert.equal(ranked[2].article.id, 'read-second');
  assert.ok(ranked[1].breakdown.readPenalty > 0.25);
  assert.ok(ranked[0].finalScore > ranked[1].finalScore);
  assert.ok(ranked[1].reason.includes('已读'));

  // Disabling readPenalty restores read high-relevance article to top
  const noPenalty = rankArticles(
    [readFav, readSecond, unreadOther],
    events,
    { ...DEFAULT_RECOMMENDER_PARAMS, readPenalty: 0 },
    NOW,
  );
  assert.equal(noPenalty[0].article.id, 'read-fav');
  assert.equal(noPenalty[0].breakdown.readPenalty, 0);

  // Marking unread removes the penalty immediately
  const unreadFav = { ...readFav, read: false };
  const restored = rankArticles(
    [unreadFav, readSecond, unreadOther],
    events,
    DEFAULT_RECOMMENDER_PARAMS,
    NOW,
  );
  assert.equal(restored[0].article.id, 'read-fav');
  assert.equal(restored[0].breakdown.readPenalty, 0);
});

