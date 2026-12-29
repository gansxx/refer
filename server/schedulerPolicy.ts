import type { SchedulerConfig, SubscriptionSource } from '../src/types.ts';

export const DEFAULT_SCHEDULER_INTERVAL_MINUTES = 60;
export const MIN_SCHEDULER_INTERVAL_MINUTES = 5;

export function normalizeSchedulerIntervalMinutes(intervalMinutes?: number): number {
  if (typeof intervalMinutes !== 'number' || Number.isNaN(intervalMinutes)) {
    return DEFAULT_SCHEDULER_INTERVAL_MINUTES;
  }
  return Math.max(
    MIN_SCHEDULER_INTERVAL_MINUTES,
    Math.min(1440, Math.round(intervalMinutes)),
  );
}

export function computeNextRunAt(intervalMinutes: number, nowMs: number = Date.now()): string {
  const safeMinutes = normalizeSchedulerIntervalMinutes(intervalMinutes);
  return new Date(nowMs + safeMinutes * 60_000).toISOString();
}

export function isScheduledRunDue(
  cfg: Pick<SchedulerConfig, 'enabled' | 'intervalMinutes' | 'lastRunAt' | 'nextRunAt'>,
  nowMs: number = Date.now(),
  jitterToleranceMs: number = 60_000,
): boolean {
  if (!cfg.enabled) return false;
  const intervalMs = normalizeSchedulerIntervalMinutes(cfg.intervalMinutes) * 60_000;
  const lastRunMs = cfg.lastRunAt ? Date.parse(cfg.lastRunAt) : Number.NaN;
  const nextRunMs = cfg.nextRunAt ? Date.parse(cfg.nextRunAt) : Number.NaN;

  const hasValidLast = Number.isFinite(lastRunMs);
  const hasValidNext = Number.isFinite(nextRunMs);

  if (!hasValidLast && !hasValidNext) {
    return true;
  }
  if (hasValidLast) {
    return nowMs - lastRunMs + jitterToleranceMs >= intervalMs;
  }
  return nowMs + jitterToleranceMs >= nextRunMs;
}

export function computeDelayUntilNextRunMs(
  cfg: Pick<SchedulerConfig, 'enabled' | 'intervalMinutes' | 'lastRunAt' | 'nextRunAt'>,
  nowMs: number = Date.now(),
  minCatchUpDelayMs: number = 3_000,
): number | null {
  if (!cfg.enabled) return null;
  const intervalMs = normalizeSchedulerIntervalMinutes(cfg.intervalMinutes) * 60_000;
  const nextRunMs = cfg.nextRunAt ? Date.parse(cfg.nextRunAt) : Number.NaN;
  const lastRunMs = cfg.lastRunAt ? Date.parse(cfg.lastRunAt) : Number.NaN;

  let targetMs: number;
  if (Number.isFinite(nextRunMs)) {
    targetMs = nextRunMs;
  } else if (Number.isFinite(lastRunMs)) {
    targetMs = lastRunMs + intervalMs;
  } else {
    targetMs = nowMs + intervalMs;
  }

  const remaining = targetMs - nowMs;
  if (remaining <= 0) {
    return Math.max(0, minCatchUpDelayMs);
  }
  return remaining;
}

export function selectDueSubscriptionsBatch(
  subs: SubscriptionSource[],
  maxBatchSize: number,
): SubscriptionSource[] {
  const limit = Math.max(0, Math.floor(maxBatchSize));
  if (limit === 0) return [];
  return subs
    .filter((s) => s.enabled)
    .slice()
    .sort((a, b) => {
      const aMs = a.lastFetchedAt ? Date.parse(a.lastFetchedAt) : Number.NaN;
      const bMs = b.lastFetchedAt ? Date.parse(b.lastFetchedAt) : Number.NaN;
      const aValid = Number.isFinite(aMs);
      const bValid = Number.isFinite(bMs);
      if (!aValid && !bValid) return 0;
      if (!aValid) return -1;
      if (!bValid) return 1;
      return aMs - bMs;
    })
    .slice(0, limit);
}
