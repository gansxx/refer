import test from 'node:test';
import assert from 'node:assert/strict';
import { ServerAdminStore } from './adminStore';

test('adminStore initializes without hardcoded demo test users and protects default admin', () => {
  const store = new ServerAdminStore();
  const users = store.getUsers();
  assert.equal(users.length, 1);
  assert.equal(users[0].id, 'usr-admin-1');
  assert.equal(users[0].email, 'gansxxzhgo@gmail.com');
  assert.equal(users.some((u) => u.displayName.includes('林书瑶') || u.displayName.includes('陈知行')), false);

  // Syncing a real client user registers them automatically
  const synced = store.syncClientUser({
    id: 'uid-real-reader',
    displayName: '真实读者',
    email: 'real.reader@example.com',
  });
  assert.equal(synced.id, 'uid-real-reader');
  assert.equal(store.getUsers().length, 2);

  // Default admin cannot be deleted
  assert.throws(() => store.deleteUser('usr-admin-1'), /不可删除/);
});

test('adminStore first-run passcode claim locks after first setup and validates login', () => {
  const originalEnv = process.env.ADMIN_PASSCODE;
  delete process.env.ADMIN_PASSCODE;

  try {
    const store = new ServerAdminStore();
    assert.equal(store.getAuthStatus().needsSetup, true);

    assert.throws(() => store.claimFirstRunPasscode('123'), /6/);

    const { token } = store.claimFirstRunPasscode('StrongAdmin#2026');
    assert.equal(store.verifySessionToken(token), true);
    assert.equal(store.verifySessionToken('invalid-token'), false);
    assert.equal(store.getAuthStatus().needsSetup, false);

    // Second claim must be rejected
    assert.throws(() => store.claimFirstRunPasscode('AnotherPass#999'), /已初始化/);

    // Wrong password rejected, right password succeeds
    assert.throws(() => store.loginAdmin('WrongPass'), /不正确/);
    const loginRes = store.loginAdmin('StrongAdmin#2026');
    assert.equal(store.verifySessionToken(loginRes.token), true);
  } finally {
    if (originalEnv !== undefined) process.env.ADMIN_PASSCODE = originalEnv;
  }
});

test('per-user recommendation engine strictly isolates user profiles, events, and read states', () => {
  const store = new ServerAdminStore();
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

  // Mark all read ONLY for User A
  const markedA = store.markAllRead(undefined, userA);
  assert.ok(markedA > 0);

  const feedA = store.getRankedFeed(false, userA);
  const feedB = store.getRankedFeed(false, userB);

  const energyA = feedA.find((r) => r.article.category === '能源科学');
  const energyAfterB = feedB.find((r) => r.article.category === '能源科学');
  assert.ok(energyA && energyAfterB);

  // User A's Energy Science score rose & all articles are read
  assert.ok(energyA.finalScore > energyAfterB.finalScore);
  assert.equal(feedA.every((r) => r.article.read === true), true);

  // User B's Energy Science score & read states remain completely untouched
  assert.equal(energyAfterB.finalScore, energyBeforeB.finalScore);
  assert.equal(feedB.some((r) => r.article.read === false), true);
});

test('personalized recommended subscription sources adapt to user reading history and exclude already subscribed URLs', () => {
  const store = new ServerAdminStore();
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
  const store = new ServerAdminStore();
  const initial = store.getSchedulerConfig();
  assert.equal(initial.enabled, false);

  const updated = store.updateSchedulerConfig({
    enabled: true,
    intervalMinutes: 30,
    fetchFullContent: true,
    autoSummarizeNew: true,
  });
  assert.equal(updated.enabled, true);
  assert.equal(updated.intervalMinutes, 30);
  assert.ok(updated.nextRunAt);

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
  const store = new ServerAdminStore();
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
  const store = new ServerAdminStore();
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

