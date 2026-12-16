import test from 'node:test';
import assert from 'node:assert/strict';
import type { ManagedUser } from '../src/types.ts';
import { classifyApiTrafficCategory, ServerTrafficTracker } from './trafficTracker.ts';

test('ServerTrafficTracker aggregates inbound/outbound bytes and attributes outbound traffic per user', () => {
  const tracker = new ServerTrafficTracker();
  const users: ManagedUser[] = [
    {
      id: 'usr-admin-1',
      displayName: '站点所有者',
      email: 'owner@example.com',
      role: 'admin',
      status: 'active',
      subscriptionsCount: 6,
      eventsCount: 3,
      lastActiveAt: new Date().toISOString(),
      preferredTopics: ['AI 前沿'],
    },
    {
      id: 'usr-bob',
      displayName: 'Bob Reader',
      email: 'bob@example.com',
      role: 'reader',
      status: 'active',
      subscriptionsCount: 4,
      eventsCount: 2,
      lastActiveAt: new Date().toISOString(),
      preferredTopics: ['系统工程'],
    },
  ];

  tracker.recordInbound({
    bytes: 45_000,
    category: 'feed-crawl',
    label: 'RSS 抓取: Hacker News',
  });
  tracker.recordOutbound({
    bytes: 30_000,
    category: 'feed-sync',
    label: 'GET /api/client/feed',
    userId: 'usr-admin-1',
  });
  tracker.recordOutbound({
    bytes: 10_000,
    category: 'ai-cloud',
    label: 'POST /api/gemini/translate',
    userId: 'usr-bob',
  });

  const overview = tracker.getOverview(users);
  assert.equal(overview.totalInboundBytes, 45_000);
  assert.equal(overview.totalOutboundBytes, 40_000);
  assert.equal(overview.inboundByCategory['feed-crawl'], 45_000);
  assert.equal(overview.userOutbound.length, 2);
  assert.equal(overview.userOutbound[0].userId, 'usr-admin-1');
  assert.equal(overview.userOutbound[0].displayName, '站点所有者');
  assert.equal(overview.userOutbound[0].sharePct, 75);
  assert.equal(overview.userOutbound[0].breakdown.feedSyncBytes, 30_000);
  assert.equal(overview.userOutbound[1].userId, 'usr-bob');
  assert.equal(overview.userOutbound[1].sharePct, 25);
  assert.equal(overview.userOutbound[1].breakdown.aiCloudBytes, 10_000);

  tracker.reset();
  const afterReset = tracker.getOverview(users);
  assert.equal(afterReset.totalInboundBytes, 0);
  assert.equal(afterReset.totalOutboundBytes, 0);
  assert.equal(afterReset.userOutbound.length, 0);
});

test('classifyApiTrafficCategory maps API routes to expected traffic buckets', () => {
  assert.equal(classifyApiTrafficCategory('/api/client/feed'), 'feed-sync');
  assert.equal(classifyApiTrafficCategory('/api/client/refresh'), 'feed-sync');
  assert.equal(classifyApiTrafficCategory('/api/client/articles/a1/fetch-fulltext'), 'fulltext-delivery');
  assert.equal(classifyApiTrafficCategory('/api/gemini/summarize'), 'ai-cloud');
  assert.equal(classifyApiTrafficCategory('/api/admin/overview'), 'admin-api');
});
