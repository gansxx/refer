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

export function getPostHogEnvFromProcess(): PostHogEnv {
  return {
    posthogUrl: (
      process.env.POSTHOG_URL || 'https://posthog-web-analytics-154630058653.us-central1.run.app'
    ).trim(),
    posthogIngestApiKey: process.env.POSTHOG_INGEST_API_KEY?.trim() || undefined,
    serviceEnv: process.env.NODE_ENV === 'production' ? 'production' : 'local',
  };
}
