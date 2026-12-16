import test from 'node:test';
import assert from 'node:assert/strict';
import type { Article } from '../types';
import { buildTagCloudItems, matchesArticleTagFilter } from './tagCloud';

function makeArticle(id: string, category: string, tags: string[]): Article {
  return {
    id,
    sourceId: 'sub-1',
    sourceName: 'Test Source',
    sourceType: 'rss',
    title: `Title ${id}`,
    url: `https://example.com/${id}`,
    author: 'Author',
    publishedAt: new Date().toISOString(),
    excerpt: 'Excerpt',
    content: 'Content',
    category,
    tags,
    readMinutes: 3,
  };
}

test('buildTagCloudItems aggregates categories and tags with counts, deduplication, and weight tiers', () => {
  const articles = [
    makeArticle('1', 'AI 前沿', ['Gemma', '端侧推理', 'AI 前沿']),
    makeArticle('2', 'AI 前沿', ['Gemma', 'LiteRT-LM']),
    makeArticle('3', '系统工程', ['Gemma', 'SQLite']),
  ];

  const { categories, tags, combined } = buildTagCloudItems(articles);
  assert.equal(categories.length, 2);
  assert.equal(categories[0].label, 'AI 前沿');
  assert.equal(categories[0].count, 2);
  assert.equal(categories[0].tier, 3);

  // Category string 'AI 前沿' must not be duplicated in tags
  assert.equal(tags.some((t) => t.label === 'AI 前沿'), false);
  assert.equal(tags[0].label, 'Gemma');
  assert.equal(tags[0].count, 3);
  assert.equal(tags[0].tier, 3);
  assert.equal(combined.length, categories.length + tags.length);
});

test('matchesArticleTagFilter filters accurately by category or tag (case-insensitive)', () => {
  const art = makeArticle('1', '产品设计', ['排版', 'Mobile Debugging']);

  assert.equal(matchesArticleTagFilter(art, null), true);
  assert.equal(matchesArticleTagFilter(art, { kind: 'category', label: '产品设计' }), true);
  assert.equal(matchesArticleTagFilter(art, { kind: 'category', label: 'AI 前沿' }), false);
  assert.equal(matchesArticleTagFilter(art, { kind: 'tag', label: 'mobile debugging' }), true);
  assert.equal(matchesArticleTagFilter(art, { kind: 'tag', label: 'SQLite' }), false);
});
