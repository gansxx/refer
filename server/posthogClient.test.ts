import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FOLIOSTREAM_SURVEY,
  DEFAULT_SURVEY_APP_ID,
  DEFAULT_SURVEY_GITHUB_REPO,
  fetchActiveSurveysFromPostHog,
  normalizeSurveySubmission,
  submitSurveyResponseToPostHog,
} from './posthogClient.ts';

test('normalizeSurveySubmission validates required title, derives fields, and blocks prototype keys', () => {
  assert.equal(normalizeSurveySubmission({ responses: [] }), null);
  assert.equal(normalizeSurveySubmission({ title: '   ' }), null);

  const normalized = normalizeSurveySubmission(
    {
      responses: [
        { question_id: 'q_title', question: '标题', answer: '支持离线批量导出 Markdown' },
        { question_id: 'q_priority', question: '优先级', answer: 'HIGH' },
        { question_id: 'q_detail', question: '详情', answer: '希望在设置页一键导出收藏文章。' },
      ],
      tags: ['导出', '阅读体验', ''],
      distinct_id: 'anon_123',
      metadata: {
        current_tab: 'settings',
        __proto__: { polluted: true },
        constructor: 'bad',
      },
    },
    { authenticatedEmail: 'reader@example.com', serviceEnv: 'test' },
  );

  assert.ok(normalized);
  assert.equal(normalized.app_id, DEFAULT_SURVEY_APP_ID);
  assert.equal(normalized.github_repo, DEFAULT_SURVEY_GITHUB_REPO);
  assert.equal(normalized.title, '支持离线批量导出 Markdown');
  assert.equal(normalized.priority, 'high');
  assert.equal(normalized.distinct_id, 'reader@example.com');
  assert.deepEqual(normalized.tags, ['导出', '阅读体验']);
  assert.equal(normalized.metadata.service_env, 'test');
  assert.equal(normalized.metadata.auth_email, 'reader@example.com');
  assert.equal(Object.prototype.hasOwnProperty.call(normalized.metadata, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(normalized.metadata, 'constructor'), false);
});

test('fetchActiveSurveysFromPostHog supports remote hit, auto-provision, and graceful fallback', async () => {
  const env = {
    posthogUrl: 'https://posthog.example.test',
    posthogIngestApiKey: 'secret-ingest-key',
    serviceEnv: 'test',
  };

  // Remote hit
  const remoteRes = await fetchActiveSurveysFromPostHog(env, 'foliostream', async () =>
    new Response(JSON.stringify({ ok: true, surveys: [DEFAULT_FOLIOSTREAM_SURVEY] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  assert.equal(remoteRes.source, 'remote');
  assert.equal(remoteRes.surveys.length, 1);

  // Remote empty -> auto-provision via POST /api/surveys with X-API-Key
  const calls: Array<{ url: string; method: string; apiKey: string | null }> = [];
  const provRes = await fetchActiveSurveysFromPostHog(env, 'foliostream', async (input, init) => {
    const url = String(input);
    const method = init?.method || 'GET';
    const hdrs = new Headers(init?.headers);
    calls.push({ url, method, apiKey: hdrs.get('X-API-Key') });
    if (method === 'GET') {
      return new Response(JSON.stringify({ ok: true, surveys: [] }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, survey: DEFAULT_FOLIOSTREAM_SURVEY }), {
      status: 201,
    });
  });
  assert.equal(provRes.source, 'provisioned');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].apiKey, 'secret-ingest-key');

  // Network error -> graceful fallback
  const fallbackRes = await fetchActiveSurveysFromPostHog(env, 'foliostream', async () => {
    throw new Error('network down');
  });
  assert.equal(fallbackRes.source, 'fallback');
  assert.equal(fallbackRes.surveys[0].app_id, 'foliostream');
});

test('submitSurveyResponseToPostHog sends X-API-Key server-side and returns demand', async () => {
  const submission = normalizeSurveySubmission({
    title: '新增深色阅读字体切换',
    priority: 'medium',
  });
  assert.ok(submission);

  const missingKey = await submitSurveyResponseToPostHog(submission, {
    posthogUrl: 'https://posthog.example.test',
  });
  assert.equal(missingKey.ok, false);
  assert.equal(missingKey.status, 0);

  let seenApiKey: string | null = null;
  let seenProjectId: string | null = null;
  const okRes = await submitSurveyResponseToPostHog(
    submission,
    {
      posthogUrl: 'https://posthog.example.test',
      posthogIngestApiKey: 'server-only-key',
    },
    async (_input, init) => {
      const hdrs = new Headers(init?.headers);
      seenApiKey = hdrs.get('X-API-Key');
      seenProjectId = hdrs.get('X-Project-Id');
      return new Response(
        JSON.stringify({
          ok: true,
          demand: { id: 'dem_abc123', github_repo: 'gansxx/refer', status: 'pending' },
          survey: DEFAULT_FOLIOSTREAM_SURVEY,
        }),
        { status: 201 },
      );
    },
    '1',
  );
  assert.equal(okRes.ok, true);
  assert.equal(seenApiKey, 'server-only-key');
  assert.equal(seenProjectId, '1');
  assert.equal(okRes.demand?.id, 'dem_abc123');
});
