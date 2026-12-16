import type {
  ManagedUser,
  TrafficCategory,
  TrafficLogItem,
  TrafficOverview,
  UserTrafficSummary,
} from '../src/types.ts';

interface InternalUserBucket {
  userId: string;
  outboundBytes: number;
  inboundBytes: number;
  requestsCount: number;
  feedSyncBytes: number;
  fulltextBytes: number;
  aiCloudBytes: number;
  otherBytes: number;
  lastActiveAt: string;
}

export class ServerTrafficTracker {
  private startedAt: string = new Date().toISOString();
  private totalInboundBytes = 0;
  private totalOutboundBytes = 0;
  private totalRequests = 0;
  private inboundByCategory: Record<string, number> = {};
  private outboundByCategory: Record<string, number> = {};
  private userBuckets: Map<string, InternalUserBucket> = new Map();
  private recentLogs: TrafficLogItem[] = [];

  recordInbound(input: {
    bytes: number;
    category: TrafficCategory;
    label: string;
    userId?: string;
    countRequest?: boolean;
  }): void {
    const safeBytes = Math.max(0, Math.round(input.bytes || 0));
    if (safeBytes === 0 && !input.countRequest) return;

    this.totalInboundBytes += safeBytes;
    if (input.countRequest) this.totalRequests += 1;
    this.inboundByCategory[input.category] =
      (this.inboundByCategory[input.category] ?? 0) + safeBytes;

    if (input.userId) {
      const bucket = this.ensureUserBucket(input.userId);
      bucket.inboundBytes += safeBytes;
      bucket.lastActiveAt = new Date().toISOString();
    }

    this.pushLog({
      id: `tr-in-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      direction: 'inbound',
      category: input.category,
      bytes: safeBytes,
      userId: input.userId,
      label: input.label.slice(0, 120),
    });
  }

  recordOutbound(input: {
    bytes: number;
    category: TrafficCategory;
    label: string;
    userId: string;
    countRequest?: boolean;
  }): void {
    const safeBytes = Math.max(0, Math.round(input.bytes || 0));
    const userId = (input.userId || 'anonymous').trim();

    this.totalOutboundBytes += safeBytes;
    if (input.countRequest !== false) this.totalRequests += 1;
    this.outboundByCategory[input.category] =
      (this.outboundByCategory[input.category] ?? 0) + safeBytes;

    const bucket = this.ensureUserBucket(userId);
    bucket.outboundBytes += safeBytes;
    if (input.countRequest !== false) bucket.requestsCount += 1;
    bucket.lastActiveAt = new Date().toISOString();

    if (input.category === 'feed-sync') {
      bucket.feedSyncBytes += safeBytes;
    } else if (input.category === 'fulltext-delivery') {
      bucket.fulltextBytes += safeBytes;
    } else if (input.category === 'ai-cloud') {
      bucket.aiCloudBytes += safeBytes;
    } else {
      bucket.otherBytes += safeBytes;
    }

    this.pushLog({
      id: `tr-out-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      direction: 'outbound',
      category: input.category,
      bytes: safeBytes,
      userId,
      label: input.label.slice(0, 120),
    });
  }

  getOverview(knownUsers: ManagedUser[] = []): TrafficOverview {
    const userMap = new Map(knownUsers.map((u) => [u.id, u]));
    const totalOut = Math.max(1, this.totalOutboundBytes);

    const userOutbound: UserTrafficSummary[] = Array.from(this.userBuckets.values())
      .map((b) => {
        const profile = userMap.get(b.userId);
        return {
          userId: b.userId,
          displayName:
            profile?.displayName ??
            (b.userId === 'admin-console' ? '服务端管理台' : `客户端用户 (${b.userId.slice(0, 12)})`),
          email: profile?.email ?? (b.userId === 'admin-console' ? 'admin@internal' : '未绑定邮箱'),
          outboundBytes: b.outboundBytes,
          inboundBytes: b.inboundBytes,
          requestsCount: b.requestsCount,
          sharePct:
            this.totalOutboundBytes > 0
              ? Number(((b.outboundBytes / totalOut) * 100).toFixed(1))
              : 0,
          breakdown: {
            feedSyncBytes: b.feedSyncBytes,
            fulltextBytes: b.fulltextBytes,
            aiCloudBytes: b.aiCloudBytes,
            otherBytes: b.otherBytes,
          },
          lastActiveAt: b.lastActiveAt,
        };
      })
      .sort((a, b) => b.outboundBytes - a.outboundBytes);

    return {
      startedAt: this.startedAt,
      totalInboundBytes: this.totalInboundBytes,
      totalOutboundBytes: this.totalOutboundBytes,
      totalRequests: this.totalRequests,
      inboundByCategory: { ...this.inboundByCategory },
      outboundByCategory: { ...this.outboundByCategory },
      userOutbound,
      recentLogs: this.recentLogs.slice(0, 25),
    };
  }

  reset(): void {
    this.startedAt = new Date().toISOString();
    this.totalInboundBytes = 0;
    this.totalOutboundBytes = 0;
    this.totalRequests = 0;
    this.inboundByCategory = {};
    this.outboundByCategory = {};
    this.userBuckets.clear();
    this.recentLogs = [];
  }

  private ensureUserBucket(userId: string): InternalUserBucket {
    let bucket = this.userBuckets.get(userId);
    if (!bucket) {
      bucket = {
        userId,
        outboundBytes: 0,
        inboundBytes: 0,
        requestsCount: 0,
        feedSyncBytes: 0,
        fulltextBytes: 0,
        aiCloudBytes: 0,
        otherBytes: 0,
        lastActiveAt: new Date().toISOString(),
      };
      this.userBuckets.set(userId, bucket);
    }
    return bucket;
  }

  private pushLog(item: TrafficLogItem): void {
    this.recentLogs = [item, ...this.recentLogs].slice(0, 60);
  }
}

export function classifyApiTrafficCategory(pathname: string): TrafficCategory {
  if (pathname.startsWith('/api/admin/')) return 'admin-api';
  if (pathname.startsWith('/api/gemini/')) return 'ai-cloud';
  if (pathname.includes('/fetch-fulltext')) return 'fulltext-delivery';
  if (
    pathname.startsWith('/api/client/feed') ||
    pathname.startsWith('/api/client/refresh') ||
    pathname.startsWith('/api/client/recommended-sources')
  ) {
    return 'feed-sync';
  }
  return 'other';
}
