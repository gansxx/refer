/**
 * Server-side forwarding client for the deployed PostHog Stateless Web Analytics
 * service (G:\projects\web_project\analyze_posthog on Cloud Run).
 * Keeps INGEST_API_KEY strictly on the server — never exposed to browser/APK bundles.
 */

export interface PostHogEnv {
  posthogUrl: string;
  posthogIngestApiKey?: string;
  serviceEnv?: string;
}

export const DEFAULT_SURVEY_APP_ID = 'foliostream';
export const DEFAULT_SURVEY_GITHUB_REPO = 'gansxx/refer';
export const DEFAULT_SURVEY_BRANCH = 'main';

export type SurveyPriority = 'low' | 'medium' | 'high' | 'critical';

const ALLOWED_SURVEY_PRIORITIES = new Set<SurveyPriority>(['low', 'medium', 'high', 'critical']);

export interface PostHogSurveyQuestion {
  id: string;
  type: 'open' | 'rating' | 'single_choice' | 'multiple_choice' | 'link';
  question: string;
  description?: string;
  required?: boolean;
  choices?: string[];
  scale?: number;
}

export interface PostHogSurvey {
  id: string;
  app_id: string;
  github_repo: string;
  default_branch: string;
  name: string;
  description: string;
  type: 'popover' | 'widget' | 'api';
  status: 'active' | 'draft' | 'archived';
  questions: PostHogSurveyQuestion[];
  targeting?: {
    urlMatch?: string;
    eventTrigger?: string;
  };
}

export interface NormalizedSurveyAnswer {
  question_id: string;
  question?: string;
  answer: string | string[] | number;
}

export interface NormalizedSurveySubmission {
  app_id: string;
  survey_id?: string;
  github_repo: string;
  default_branch: string;
  title: string;
  summary: string;
  priority: SurveyPriority;
  tags: string[];
  distinct_id: string;
  current_url?: string;
  responses: NormalizedSurveyAnswer[];
  metadata: Record<string, unknown>;
}

export interface SurveySubmitForwardResult {
  ok: boolean;
  status: number;
  demand?: Record<string, unknown> | null;
  survey?: Record<string, unknown> | null;
  error?: string;
}

export const DEFAULT_FOLIOSTREAM_SURVEY: PostHogSurvey = {
  id: 'surv_foliostream_default',
  app_id: DEFAULT_SURVEY_APP_ID,
  github_repo: DEFAULT_SURVEY_GITHUB_REPO,
  default_branch: DEFAULT_SURVEY_BRANCH,
  name: '功能需求与反馈收集',
  description: '提交您希望在「墨流 FolioStream」新增或改进的功能，自动进入需求仓库供后续跟进与迭代。',
  type: 'popover',
  status: 'active',
  questions: [
    {
      id: 'q_title',
      type: 'open',
      question: '您希望新增或改进的功能是什么？（简要标题）',
      required: true,
    },
    {
      id: 'q_priority',
      type: 'single_choice',
      question: '该需求的优先级如何？',
      choices: ['low', 'medium', 'high', 'critical'],
      required: false,
    },
    {
      id: 'q_detail',
      type: 'open',
      question: '请描述使用场景、预期效果或验收标准',
      required: false,
    },
  ],
  targeting: {
    urlMatch: '*',
    eventTrigger: '$pageview',
  },
};

export interface NormalizedAnalyticsEvent {
  event: string;
  distinct_id: string;
  timestamp: string;
  properties: Record<string, unknown>;
}

const MAX_BATCH_SIZE = 50;

function sanitizeEventName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, 80);
  if (!trimmed || !/^[a-zA-Z0-9_$:.\-]+$/.test(trimmed)) return null;
  return trimmed;
}

function sanitizeProperties(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  const entries = Object.entries(raw as Record<string, unknown>).slice(0, 40);
  for (const [k, v] of entries) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const key = k.slice(0, 64);
    if (typeof v === 'string') {
      out[key] = v.slice(0, 500);
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[key] = v;
    } else if (typeof v === 'boolean' || v === null) {
      out[key] = v;
    }
  }
  return out;
}

export function normalizeAnalyticsBatch(
  rawInput: unknown,
  defaults: {
    distinctIdFallback?: string;
    authenticatedEmail?: string;
    serviceEnv?: string;
    clientIp?: string;
    origin?: string;
  } = {},
): NormalizedAnalyticsEvent[] {
  const obj = rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : {};
  const rawList = Array.isArray(obj.batch)
    ? obj.batch
    : Array.isArray(rawInput)
      ? rawInput
      : [obj];

  const nowIso = new Date().toISOString();
  const normalized: NormalizedAnalyticsEvent[] = [];

  for (const item of rawList.slice(0, MAX_BATCH_SIZE)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const event = sanitizeEventName(rec.event);
    if (!event) continue;

    const rawDistinctId =
      typeof rec.distinct_id === 'string' && rec.distinct_id.trim()
        ? rec.distinct_id.trim().slice(0, 128)
        : '';
    const distinctId =
      defaults.authenticatedEmail || rawDistinctId || defaults.distinctIdFallback || 'anon';

    const timestamp =
      typeof rec.timestamp === 'string' && !Number.isNaN(Date.parse(rec.timestamp))
        ? new Date(rec.timestamp).toISOString()
        : nowIso;

    const props = sanitizeProperties(rec.properties);
    props.$lib = 'foliostream';
    props.$lib_version = '1.0.0';
    if (defaults.serviceEnv && !props.service_env) {
      props.service_env = defaults.serviceEnv;
    }
    if (defaults.authenticatedEmail) {
      props.auth_email = defaults.authenticatedEmail;
    }
    if (defaults.origin && !props.$current_url) {
      props.$current_url = defaults.origin;
    }

    normalized.push({
      event,
      distinct_id: distinctId,
      timestamp,
      properties: props,
    });
  }

  return normalized;
}

export async function forwardEventsToPostHog(
  events: NormalizedAnalyticsEvent[],
  env: PostHogEnv,
): Promise<{ ok: boolean; forwarded: number; status: number; error?: string }> {
  const baseUrl = (env.posthogUrl || '').trim().replace(/\/+$/, '');
  const apiKey = (env.posthogIngestApiKey || '').trim();
  if (!baseUrl || !apiKey) {
    return {
      ok: false,
      forwarded: 0,
      status: 0,
      error: 'PostHog collector URL or INGEST_API_KEY not configured on server',
    };
  }
  if (events.length === 0) {
    return { ok: true, forwarded: 0, status: 200 };
  }

  try {
    const res = await fetch(`${baseUrl}/api/capture`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': apiKey,
      },
      body: JSON.stringify({
        sent_at: new Date().toISOString(),
        batch: events,
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return {
        ok: false,
        forwarded: 0,
        status: res.status,
        error: txt.slice(0, 200) || `PostHog returned HTTP ${res.status}`,
      };
    }
    return { ok: true, forwarded: events.length, status: res.status };
  } catch (err) {
    return {
      ok: false,
      forwarded: 0,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error forwarding to PostHog',
    };
  }
}

export async function captureBackendEvent(
  env: PostHogEnv,
  input: {
    event: string;
    distinctId: string;
    properties?: Record<string, unknown>;
  },
): Promise<void> {
  const events = normalizeAnalyticsBatch(
    {
      event: input.event,
      distinct_id: input.distinctId,
      timestamp: new Date().toISOString(),
      properties: {
        source: 'backend',
        ...input.properties,
      },
    },
    { serviceEnv: env.serviceEnv || 'production' },
  );
  await forwardEventsToPostHog(events, env);
}

export function normalizeSurveySubmission(
  rawInput: unknown,
  defaults: {
    authenticatedEmail?: string;
    serviceEnv?: string;
    origin?: string;
    defaultAppId?: string;
    defaultGithubRepo?: string;
  } = {},
): NormalizedSurveySubmission | null {
  const obj = rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : {};
  const appId =
    (typeof obj.app_id === 'string' && obj.app_id.trim() ? obj.app_id.trim() : '') ||
    defaults.defaultAppId ||
    DEFAULT_SURVEY_APP_ID;
  const surveyId =
    typeof obj.survey_id === 'string' && obj.survey_id.trim()
      ? obj.survey_id.trim().slice(0, 100)
      : undefined;
  const rawRepo =
    typeof obj.github_repo === 'string' && obj.github_repo.trim()
      ? obj.github_repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '')
      : '';
  const githubRepo = rawRepo && rawRepo.includes('/')
    ? rawRepo.slice(0, 120)
    : defaults.defaultGithubRepo || DEFAULT_SURVEY_GITHUB_REPO;
  const defaultBranch =
    typeof obj.default_branch === 'string' && obj.default_branch.trim()
      ? obj.default_branch.trim().slice(0, 80)
      : DEFAULT_SURVEY_BRANCH;

  const responses: NormalizedSurveyAnswer[] = [];
  if (Array.isArray(obj.responses)) {
    for (const item of obj.responses.slice(0, 20)) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const qid =
        typeof rec.question_id === 'string' && rec.question_id.trim()
          ? rec.question_id.trim().slice(0, 64)
          : `q_${responses.length + 1}`;
      const question =
        typeof rec.question === 'string' && rec.question.trim()
          ? rec.question.trim().slice(0, 240)
          : undefined;
      let answer: string | string[] | number | null = null;
      if (typeof rec.answer === 'string') {
        answer = rec.answer.trim().slice(0, 1500);
      } else if (typeof rec.answer === 'number' && Number.isFinite(rec.answer)) {
        answer = rec.answer;
      } else if (Array.isArray(rec.answer)) {
        answer = rec.answer
          .map((v) => (typeof v === 'string' ? v.trim().slice(0, 120) : ''))
          .filter(Boolean)
          .slice(0, 10);
      }
      if (answer === null) continue;
      responses.push({
        question_id: qid,
        ...(question ? { question } : {}),
        answer,
      });
    }
  }

  let title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 120) : '';
  if (!title) {
    const titleResp =
      responses.find((r) => r.question_id === 'q_title' && typeof r.answer === 'string' && r.answer.trim()) ||
      responses.find((r) => typeof r.answer === 'string' && r.answer.trim());
    if (titleResp && typeof titleResp.answer === 'string') {
      title = titleResp.answer.trim().slice(0, 120);
    }
  }
  if (!title) {
    return null;
  }

  let summary = typeof obj.summary === 'string' ? obj.summary.trim().slice(0, 2000) : '';
  if (!summary && responses.length > 0) {
    summary = responses
      .map((r) => {
        const val = Array.isArray(r.answer) ? r.answer.join(', ') : String(r.answer);
        return `${r.question || r.question_id}: ${val}`;
      })
      .join('\n')
      .slice(0, 2000);
  }

  let priority: SurveyPriority = 'medium';
  const rawPri = typeof obj.priority === 'string' ? obj.priority.trim().toLowerCase() : '';
  if (ALLOWED_SURVEY_PRIORITIES.has(rawPri as SurveyPriority)) {
    priority = rawPri as SurveyPriority;
  } else {
    const priResp = responses.find((r) => r.question_id.includes('priority'));
    const cand = typeof priResp?.answer === 'string' ? priResp.answer.trim().toLowerCase() : '';
    if (ALLOWED_SURVEY_PRIORITIES.has(cand as SurveyPriority)) {
      priority = cand as SurveyPriority;
    }
  }

  const tags = Array.isArray(obj.tags)
    ? obj.tags
        .map((t) => (typeof t === 'string' ? t.trim().slice(0, 32) : ''))
        .filter(Boolean)
        .slice(0, 8)
    : [];

  const rawDistinctId =
    typeof obj.distinct_id === 'string' && obj.distinct_id.trim()
      ? obj.distinct_id.trim().slice(0, 128)
      : '';
  const distinctId = defaults.authenticatedEmail || rawDistinctId || 'anonymous';

  const currentUrl =
    typeof obj.current_url === 'string' && obj.current_url.trim()
      ? obj.current_url.trim().slice(0, 500)
      : defaults.origin;

  const metadata = sanitizeProperties(obj.metadata);
  metadata.$lib = 'foliostream';
  if (defaults.serviceEnv && !metadata.service_env) {
    metadata.service_env = defaults.serviceEnv;
  }
  if (defaults.authenticatedEmail) {
    metadata.auth_email = defaults.authenticatedEmail;
  }

  return {
    app_id: appId.slice(0, 64),
    ...(surveyId ? { survey_id: surveyId } : {}),
    github_repo: githubRepo,
    default_branch: defaultBranch,
    title,
    summary,
    priority,
    tags,
    distinct_id: distinctId,
    ...(currentUrl ? { current_url: currentUrl } : {}),
    responses,
    metadata,
  };
}

export async function fetchActiveSurveysFromPostHog(
  env: PostHogEnv,
  appId: string = DEFAULT_SURVEY_APP_ID,
  fetchImpl: typeof fetch = (input, init) => globalThis.fetch(input, init),
): Promise<{ ok: true; surveys: PostHogSurvey[]; source: 'remote' | 'provisioned' | 'fallback' }> {
  const baseUrl = (env.posthogUrl || '').trim().replace(/\/+$/, '');
  const apiKey = (env.posthogIngestApiKey || '').trim();
  const cleanAppId = (appId || DEFAULT_SURVEY_APP_ID).trim() || DEFAULT_SURVEY_APP_ID;
  const fallbackSurvey: PostHogSurvey = {
    ...DEFAULT_FOLIOSTREAM_SURVEY,
    app_id: cleanAppId,
  };

  if (!baseUrl) {
    return { ok: true, surveys: [fallbackSurvey], source: 'fallback' };
  }

  try {
    const res = await fetchImpl(
      `${baseUrl}/api/surveys/active?app_id=${encodeURIComponent(cleanAppId)}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          ...(apiKey ? { 'X-API-Key': apiKey } : {}),
        },
      },
    );
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as { surveys?: unknown } | null;
      if (data && Array.isArray(data.surveys) && data.surveys.length > 0) {
        return {
          ok: true,
          surveys: data.surveys as PostHogSurvey[],
          source: 'remote',
        };
      }
      // Auto-provision the default FolioStream survey once when upstream has none yet
      if (apiKey && cleanAppId === DEFAULT_SURVEY_APP_ID) {
        try {
          const provisionRes = await fetchImpl(`${baseUrl}/api/surveys`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-API-Key': apiKey,
            },
            body: JSON.stringify({
              id: DEFAULT_FOLIOSTREAM_SURVEY.id,
              app_id: DEFAULT_FOLIOSTREAM_SURVEY.app_id,
              github_repo: DEFAULT_FOLIOSTREAM_SURVEY.github_repo,
              default_branch: DEFAULT_FOLIOSTREAM_SURVEY.default_branch,
              name: DEFAULT_FOLIOSTREAM_SURVEY.name,
              description: DEFAULT_FOLIOSTREAM_SURVEY.description,
              type: DEFAULT_FOLIOSTREAM_SURVEY.type,
              status: DEFAULT_FOLIOSTREAM_SURVEY.status,
              questions: DEFAULT_FOLIOSTREAM_SURVEY.questions,
              targeting: DEFAULT_FOLIOSTREAM_SURVEY.targeting,
            }),
          });
          if (provisionRes.ok) {
            const created = (await provisionRes.json().catch(() => null)) as {
              survey?: PostHogSurvey;
            } | null;
            if (created?.survey) {
              return { ok: true, surveys: [created.survey], source: 'provisioned' };
            }
          }
        } catch {
          // Fall through to local fallback definition
        }
      }
    }
  } catch {
    // Non-fatal: return local fallback survey definition
  }

  return { ok: true, surveys: [fallbackSurvey], source: 'fallback' };
}

export async function submitSurveyResponseToPostHog(
  submission: NormalizedSurveySubmission,
  env: PostHogEnv,
  fetchImpl: typeof fetch = (input, init) => globalThis.fetch(input, init),
  projectId?: string,
): Promise<SurveySubmitForwardResult> {
  const baseUrl = (env.posthogUrl || '').trim().replace(/\/+$/, '');
  const apiKey = (env.posthogIngestApiKey || '').trim();
  if (!baseUrl || !apiKey) {
    return {
      ok: false,
      status: 0,
      error: 'PostHog collector URL or INGEST_API_KEY not configured on server',
    };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-API-Key': apiKey,
  };
  if (projectId && projectId.trim()) {
    headers['X-Project-Id'] = projectId.trim();
  }

  try {
    const res = await fetchImpl(`${baseUrl}/api/surveys/responses`, {
      method: 'POST',
      headers,
      body: JSON.stringify(submission),
    });
    const text = await res.text().catch(() => '');
    let parsed: Record<string, unknown> | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }
    if (!res.ok) {
      const msg =
        (parsed && typeof parsed.error === 'string' && parsed.error) ||
        text.slice(0, 200) ||
        `PostHog returned HTTP ${res.status}`;
      return { ok: false, status: res.status, error: msg };
    }
    return {
      ok: true,
      status: res.status,
      demand: (parsed?.demand as Record<string, unknown> | null) ?? null,
      survey: (parsed?.survey as Record<string, unknown> | null) ?? null,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error submitting survey to PostHog',
    };
  }
}

export function getPostHogEnvFromProcess(): PostHogEnv {
  return {
    posthogUrl: (
      process.env.POSTHOG_URL || 'https://posthog-web-analytics-154630058653.us-central1.run.app'
    ).trim(),
    posthogIngestApiKey: process.env.POSTHOG_INGEST_API_KEY?.trim() || undefined,
    serviceEnv: process.env.NODE_ENV === 'production' ? 'production' : 'local',
  };
}
