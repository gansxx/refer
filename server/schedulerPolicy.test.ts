import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDelayUntilNextRunMs,
  computeNextRunAt,
  isScheduledRunDue,
  selectDueSubscriptionsBatch,
} from './schedulerPolicy.ts';
import type { SubscriptionSource } from '../src/types.ts';

const BASE_NOW = Date.parse('2026-12-29T04:00:00.000Z');

function makeSub(id: string, overrides: Partial<SubscriptionSource> = {}): SubscriptionSource {
  return {
    id,
    name: `Sub ${id}`,
    url: `https://example.com/${id}.xml`,
    sourceType: 'rss',
    category: 'AI 前沿',
    description: '',
    enabled: true,
    ...overrides,
  };
}

test('computeNextRunAt clamps minimum interval to 5 minutes', () => {
  assert.equal(
    computeNextRunAt(1, BASE_NOW),
    new Date(BASE_NOW + 5 * 60_000).toISOString(),
  );
  assert.equal(
    computeNextRunAt(60, BASE_NOW),
    new Date(BASE_NOW + 60 * 60_000).toISOString(),
  );
});

test('isScheduledRunDue handles disabled, first run, jitter tolerance, and nextRunAt fallback', () => {
  assert.equal(
    isScheduledRunDue({ enabled: false, intervalMinutes: 60 }, BASE_NOW),
    false,
  );
  assert.equal(
    isScheduledRunDue({ enabled: true, intervalMinutes: 60 }, BASE_NOW),
    true,
  );

  // Last run was 59m15s ago -> within 60s jitter tolerance -> due
  assert.equal(
    isScheduledRunDue(
      {
        enabled: true,
        intervalMinutes: 60,
        lastRunAt: new Date(BASE_NOW - 59 * 60_000 - 15_000).toISOString(),
      },
      BASE_NOW,
    ),
    true,
  );

  // Last run was 50m ago -> not due
  assert.equal(
    isScheduledRunDue(
      {
        enabled: true,
        intervalMinutes: 60,
        lastRunAt: new Date(BASE_NOW - 50 * 60_000).toISOString(),
      },
      BASE_NOW,
    ),
    false,
  );

  // Only nextRunAt present
  assert.equal(
    isScheduledRunDue(
      {
        enabled: true,
        intervalMinutes: 60,
        nextRunAt: new Date(BASE_NOW + 30_000).toISOString(),
      },
      BASE_NOW,
    ),
    true,
  );
  assert.equal(
    isScheduledRunDue(
      {
        enabled: true,
        intervalMinutes: 60,
        nextRunAt: new Date(BASE_NOW + 120_000).toISOString(),
      },
      BASE_NOW,
    ),
    false,
  );
});

test('computeDelayUntilNextRunMs returns null when disabled, catch-up delay when overdue, and exact ms otherwise', () => {
  assert.equal(
    computeDelayUntilNextRunMs({ enabled: false, intervalMinutes: 60 }, BASE_NOW),
    null,
  );
  assert.equal(
    computeDelayUntilNextRunMs(
      {
        enabled: true,
        intervalMinutes: 60,
        nextRunAt: new Date(BASE_NOW - 5_000).toISOString(),
      },
      BASE_NOW,
      3_000,
    ),
    3_000,
  );
  assert.equal(
    computeDelayUntilNextRunMs(
      {
        enabled: true,
        intervalMinutes: 60,
        lastRunAt: new Date(BASE_NOW - 45 * 60_000).toISOString(),
      },
      BASE_NOW,
    ),
    15 * 60_000,
  );
});

test('selectDueSubscriptionsBatch filters enabled and prioritizes never-fetched then oldest-fetched', () => {
  const subs: SubscriptionSource[] = [
    makeSub('recent', { lastFetchedAt: '2026-12-29T03:50:00.000Z' }),
    makeSub('disabled', { enabled: false, lastFetchedAt: undefined }),
    makeSub('old', { lastFetchedAt: '2026-12-28T01:00:00.000Z' }),
    makeSub('never', { lastFetchedAt: undefined }),
    makeSub('mid', { lastFetchedAt: '2026-12-29T01:00:00.000Z' }),
  ];

  const batch = selectDueSubscriptionsBatch(subs, 3);
  assert.deepEqual(
    batch.map((s) => s.id),
    ['never', 'old', 'mid'],
  );
});
