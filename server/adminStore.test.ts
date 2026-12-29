import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ServerAdminStore } from './adminStore';
import { isLocalTestKeyEnabled, verifyCfAuthJwtLocal, verifyLocalTestKey } from './cfAuth';
import { normalizeAnalyticsBatch } from './posthogClient';

test('adminStore initializes with owner allowlist only and protects gansxxzhgo@gmail.com', () => {
  const store = new ServerAdminStore({ persistMembersPath: null });
  const users = store.getUsers();
  assert.equal(users.length, 1);
  assert.equal(users[0].id, 'usr-admin-1');
  assert.equal(users[0].email, 'gansxxzhgo@gmail.com');
  assert.equal(store.canAccessAdmin('gansxxzhgo@gmail.com'), true);
  assert.equal(store.canAccessAdmin('GANSXXZHGO@GMAIL.COM'), true);
  assert.equal(store.findActiveMemberByEmail('stranger@example.com'), undefined);
  assert.equal(store.syncAuthenticatedFirebaseUser({
    uid: 'uid-stranger',
    displayName: '陌生人',
    email: 'stranger@example.com',
  }), null);

  // Adding a new allowlisted member enables access for that email
  const added = store.addUser({
    displayName: '协作编辑',
    email: 'editor.member@example.com',
    role: 'editor',
  });
  assert.equal(added.email, 'editor.member@example.com');
  assert.equal(store.canAccessAdmin('editor.member@example.com'), true);

  // Reader role can access client APIs but NOT admin console
  store.addUser({
    displayName: '普通读者',
    email: 'reader.member@example.com',
    role: 'reader',
  });
  assert.ok(store.findActiveMemberByEmail('reader.member@example.com'));
  assert.equal(store.canAccessAdmin('reader.member@example.com'), false);

  // Suspending a member revokes access immediately
  store.updateUser(added.id, { status: 'suspended' });
  assert.equal(store.findActiveMemberByEmail('editor.member@example.com'), undefined);
  assert.equal(store.canAccessAdmin('editor.member@example.com'), false);

  // Default owner cannot be deleted, downgraded, or suspended
  assert.throws(() => store.deleteUser('usr-admin-1'), /不可删除/);
  assert.throws(() => store.updateUser('usr-admin-1', { role: 'reader' }), /不可降级/);
  assert.throws(() => store.updateUser('usr-admin-1', { status: 'suspended' }), /不可停用/);
});

test('local test key bypass works only when explicitly enabled with strong secret', () => {
  const secret = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const disabledEnv = {
    cfAuthUrl: 'https://cf-d1-auth.tesssuunmao.workers.dev',
    cfAuthJwtIssuer: 'cf-d1-auth',
    adminOwnerEmail: 'gansxxzhgo@gmail.com',
    allowLocalTestKey: false,
    localDevTestKey: secret,
  };
  assert.equal(isLocalTestKeyEnabled(disabledEnv), false);
  assert.equal(verifyLocalTestKey(secret, disabledEnv), null);

  const shortSecretEnv = { ...disabledEnv, allowLocalTestKey: true, localDevTestKey: 'short' };
  assert.equal(isLocalTestKeyEnabled(shortSecretEnv), false);
  assert.equal(verifyLocalTestKey('short', shortSecretEnv), null);

  const enabledEnv = { ...disabledEnv, allowLocalTestKey: true, localDevTestKey: secret };
  assert.equal(isLocalTestKeyEnabled(enabledEnv), true);
  assert.equal(verifyLocalTestKey('wrong-key', enabledEnv), null);
  const okIdentity = verifyLocalTestKey(secret, enabledEnv);
  assert.ok(okIdentity);
  assert.equal(okIdentity.email, 'gansxxzhgo@gmail.com');
  assert.equal(okIdentity.authMethod, 'local-test-key');
});

test('verifyCfAuthJwtLocal validates HS256 token and rejects tampered, expired, or wrong-issuer JWTs', async () => {
  const secret = 'test-cf-auth-secret-at-least-32-chars-long!';
  const issuer = 'cf-d1-auth';
  const b64url = (data: Uint8Array | string) =>
    Buffer.from(typeof data === 'string' ? data : data)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

  async function signTestJwt(payload: Record<string, unknown>, keyStr = secret) {
    const h = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const p = b64url(JSON.stringify(payload));
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(keyStr),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${h}.${p}`));
    return `${h}.${p}.${b64url(new Uint8Array(sig))}`;
  }

  const now = Math.floor(Date.now() / 1000);
  const validJwt = await signTestJwt({
    sub: 'usr-123',
    email: 'gansxxzhgo@gmail.com',
    session_id: 'sess-abc',
    iss: issuer,
    iat: now,
    exp: now + 3600,
  });

  const verified = await verifyCfAuthJwtLocal(validJwt, secret, issuer);
  assert.equal(verified.sub, 'usr-123');
  assert.equal(verified.email, 'gansxxzhgo@gmail.com');

  await assert.rejects(() => verifyCfAuthJwtLocal(validJwt, 'wrong-secret-01234567890123456789', issuer), /签名校验失败/);
  await assert.rejects(() => verifyCfAuthJwtLocal(validJwt, secret, 'other-issuer'), /签发方/);

  const expiredJwt = await signTestJwt({
    sub: 'usr-123',
    email: 'gansxxzhgo@gmail.com',
    session_id: 'sess-abc',
    iss: issuer,
    iat: now - 7200,
    exp: now - 60,
  });
  await assert.rejects(() => verifyCfAuthJwtLocal(expiredJwt, secret, issuer), /过期/);
});

test('normalizeAnalyticsBatch sanitizes events, blocks prototype keys, and prefers authenticated email', () => {
  const batch = normalizeAnalyticsBatch(
    {
      batch: [
        {
          event: 'article_view',
          distinct_id: 'anon_1',
          properties: {
            category: 'AI 前沿',
            read_minutes: 5,
            __proto__: { polluted: true },
          },
        },
        {
          event: 'bad event with spaces!!',
          distinct_id: 'anon_1',
        },
      ],
    },
    { authenticatedEmail: 'gansxxzhgo@gmail.com', serviceEnv: 'test' },
  );
  assert.equal(batch.length, 1);
  assert.equal(batch[0].event, 'article_view');
  assert.equal(batch[0].distinct_id, 'gansxxzhgo@gmail.com');
  assert.equal(batch[0].properties.$lib, 'foliostream');
  assert.equal(batch[0].properties.service_env, 'test');
  assert.equal(Object.prototype.hasOwnProperty.call(batch[0].properties, '__proto__'), false);
});

test('per-user recommendation engine strictly isolates user profiles, events, and read states', () => {
  const store = new ServerAdminStore({ persistMembersPath: null });
  const userA = 'user-alice';
  const userB = 'user-bob';

  const beforeB = store.getRankedFeed(false, userB);
  const energyBeforeB = beforeB.find((r) => r.article.category === '能源科学');
  assert.ok(energyBeforeB);

  // Boost Energy Science ONLY for User A
  store.updateRecommenderParams(
    {
      topicBoosts: { '能源科学': 1.5, 'AI 前沿': -0.8, '系统工程': -0.8, '芯片硬件': -0.5, '产品设计': -0.5 },
    },
    userA,
  );

  // Before marking read, User A's Energy Science score rises relative to User B
  const feedABoosted = store.getRankedFeed(false, userA);
  const energyABoosted = feedABoosted.find((r) => r.article.category === '能源科学');
  assert.ok(energyABoosted);
  assert.ok(energyABoosted.finalScore > energyBeforeB.finalScore);

  // Mark all read ONLY for User A
  const markedA = store.markAllRead(undefined, userA);
  assert.ok(markedA > 0);

  const feedA = store.getRankedFeed(false, userA);
  const feedB = store.getRankedFeed(false, userB);

  const energyA = feedA.find((r) => r.article.category === '能源科学');
  const energyAfterB = feedB.find((r) => r.article.category === '能源科学');
  assert.ok(energyA && energyAfterB);

  // User A's boosted topic still has higher contentRelevance, all articles are read, and high readPenalty applies
  assert.ok(energyA.breakdown.contentRelevance > energyAfterB.breakdown.contentRelevance);
  assert.ok(energyA.breakdown.readPenalty > 0);
  assert.equal(energyAfterB.breakdown.readPenalty, 0);
  assert.equal(feedA.every((r) => r.article.read === true), true);

  // User B's Energy Science score & read states remain completely untouched
  assert.equal(energyAfterB.finalScore, energyBeforeB.finalScore);
  assert.equal(feedB.some((r) => r.article.read === false), true);
});

test('personalized recommended subscription sources adapt to user reading history and exclude already subscribed URLs', () => {
  const store = new ServerAdminStore({ persistMembersPath: null });
  const userA = 'user-design-lover';
  const designArticle = store.getAllArticles().find((a) => a.category === '产品设计');
  assert.ok(designArticle);

  const beforeRecs = store.getRecommendedSources(userA);
  const beforeDesign = beforeRecs.find((r) => r.category === '产品设计');
  assert.ok(beforeDesign);

  store.recordReadingEvent({
    userId: userA,
    articleId: designArticle.id,
    eventType: 'bookmark',
  });
  store.recordReadingEvent({
    userId: userA,
    articleId: designArticle.id,
    eventType: 'like',
  });

  const recs = store.getRecommendedSources(userA);
  assert.ok(recs.length > 0);
  // Already subscribed URLs must not appear in recommendations
  const existingUrls = new Set(store.getSubscriptions().map((s) => s.url.toLowerCase()));
  assert.equal(recs.some((r) => existingUrls.has(r.url.toLowerCase())), false);
  // Product design source should be boosted after bookmarking/liking design content
  const designRec = recs.find((r) => r.category === '产品设计');
  assert.ok(designRec);
  assert.ok((designRec.matchScore ?? 0) > (beforeDesign.matchScore ?? 0));
});

test('scheduler config updates and run log recording work properly', () => {
  const store = new ServerAdminStore({ persistMembersPath: null });
  const initial = store.getSchedulerConfig();
  assert.equal(initial.enabled, true);
  assert.ok(initial.nextRunAt);

  const updated = store.updateSchedulerConfig({
    enabled: false,
  });
  assert.equal(updated.enabled, false);
  assert.equal(updated.nextRunAt, undefined);

  const reEnabled = store.updateSchedulerConfig({
    enabled: true,
    intervalMinutes: 30,
    fetchFullContent: true,
    autoSummarizeNew: true,
  });
  assert.equal(reEnabled.enabled, true);
  assert.equal(reEnabled.intervalMinutes, 30);
  assert.ok(reEnabled.nextRunAt);

  store.recordFetchRunLog({
    id: 'run-1',
    timestamp: new Date().toISOString(),
    trigger: 'manual',
    sourcesChecked: 4,
    newArticlesAdded: 2,
    skippedDuplicates: 10,
    fullTextFetched: 2,
    errors: [],
  });

  const afterLog = store.getSchedulerConfig();
  assert.equal(afterLog.logs.length, 1);
  assert.equal(afterLog.logs[0].newArticlesAdded, 2);
});

test('scheduler state and subscription cursors persist across ServerAdminStore restarts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foliostream-sched-'));
  const statePath = path.join(tmpDir, 'scheduler-state.json');
  try {
    const store1 = new ServerAdminStore({
      persistMembersPath: null,
      persistStatePath: statePath,
    });
    const runAt = '2026-12-29T03:00:00.000Z';
    store1.updateSchedulerConfig({ enabled: true, intervalMinutes: 45, autoSummarizeNew: true });
    store1.recordFetchRunLog({
      id: 'run-persist-1',
      timestamp: runAt,
      trigger: 'scheduled',
      sourcesChecked: 3,
      newArticlesAdded: 5,
      skippedDuplicates: 7,
      fullTextFetched: 2,
      errors: [],
    });
    const firstSub = store1.getSubscriptions()[0];
    store1.appendArticlesToSubscription(firstSub.id, [], '测试游标持久化');
    const savedNextRun = store1.getSchedulerConfig().nextRunAt;

    const store2 = new ServerAdminStore({
      persistMembersPath: null,
      persistStatePath: statePath,
    });
    const restoredCfg = store2.getSchedulerConfig();
    assert.equal(restoredCfg.enabled, true);
    assert.equal(restoredCfg.intervalMinutes, 45);
    assert.equal(restoredCfg.autoSummarizeNew, true);
    assert.equal(restoredCfg.lastRunAt, runAt);
    assert.equal(restoredCfg.nextRunAt, savedNextRun);
    assert.equal(restoredCfg.logs.length, 1);
    assert.equal(restoredCfg.logs[0].id, 'run-persist-1');
    const restoredSub = store2.getSubscriptionById(firstSub.id);
    assert.equal(restoredSub?.lastFetchStatus, '测试游标持久化');
    assert.ok(restoredSub?.lastFetchedAt);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('getCloudAIConfig never exposes raw GEMINI_API_KEY', () => {
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'AIzaSyFakeSecretValueForUnitTestOnly12345';
  try {
    const store = new ServerAdminStore();
    const cfg = store.getCloudAIConfig();
    assert.equal(cfg.apiKeyConfigured, true);
    assert.ok(cfg.keyFingerprint.startsWith('sha256:'));
    assert.ok(!JSON.stringify(cfg).includes('AIzaSyFakeSecretValueForUnitTestOnly12345'));
  } finally {
    if (prevKey !== undefined) {
      process.env.GEMINI_API_KEY = prevKey;
    } else {
      delete process.env.GEMINI_API_KEY;
    }
  }
});

test('getPaginatedArticles returns lightweight metadata without full bodies and filters video/fulltext cleanly', () => {
  const store = new ServerAdminStore({ persistMembersPath: null });
  const page1 = store.getPaginatedArticles({ page: 1, pageSize: 3 });
  assert.equal(page1.items.length, 3);
  assert.ok(page1.total >= 6);
  assert.ok(page1.totalPages >= 2);
  assert.ok(page1.page < page1.totalPages);
  // Content body is stripped for lightweight listing while contentLength preserves original size
  assert.equal(page1.items.every((a) => a.content === ''), true);
  assert.equal(page1.items.every((a) => typeof a.contentLength === 'number'), true);

  const videos = store.getPaginatedArticles({ page: 1, pageSize: 10, filter: 'video' });
  assert.ok(videos.total >= 1);
  assert.equal(videos.items.every((a) => a.videoMeta?.metadataOnly === true), true);

  const fetched = store.getPaginatedArticles({ page: 1, pageSize: 10, filter: 'fulltext' });
  assert.ok(fetched.total >= 1);
  assert.equal(fetched.items.every((a) => a.fullTextFetched === true), true);
});

test('resetUserRecommendationRefresh advances refreshSeed and getUserArticleById preserves read + full text', () => {
  const store = new ServerAdminStore({ persistMembersPath: null });
  const seed1 = store.resetUserRecommendationRefresh('usr-admin-1');
  const seed2 = store.resetUserRecommendationRefresh('usr-admin-1');
  assert.notEqual(seed1, seed2);

  const first = store.getAllArticles()[0];
  store.setUserArticleRead(first.id, true, 'usr-admin-1');
  const fullBody = 'Long extracted paragraph '.repeat(60);
  store.updateArticle(first.id, { content: fullBody, fullTextFetched: true });

  const resolved = store.getUserArticleById(first.id, 'usr-admin-1');
  assert.ok(resolved);
  assert.equal(resolved.read, true);
  assert.equal(resolved.fullTextFetched, true);
  assert.equal(resolved.content, fullBody);
});

