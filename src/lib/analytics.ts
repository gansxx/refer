/**
 * Zero-dependency PostHog-compatible analytics collector.
 * Batches events and posts to backend proxy `/api/analytics/capture`, which forwards
 * securely to the deployed `analyze_posthog` Cloud Run service using its server-side INGEST_API_KEY.
 */
import { buildApiUrl } from './apiConfig';
import { getFreshCfAccessToken } from './cfAuthClient';

const DISTINCT_ID_KEY = 'foliostream_analytics_distinct_id_v1';
const SESSION_KEY = 'foliostream_analytics_session_v1';
const SESSION_IDLE_MS = 30 * 60 * 1000;
const FLUSH_INTERVAL_MS = 4000;
const MAX_QUEUE_SIZE = 10;

interface QueuedEvent {
  event: string;
  distinct_id: string;
  timestamp: string;
  properties: Record<string, unknown>;
}

let currentSurface: 'client-web' | 'client-android' | 'admin-panel' = 'client-web';
let identifiedId: string | null = null;
let initialized = false;
let queue: QueuedEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function getAnonymousDistinctId(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(DISTINCT_ID_KEY);
      if (saved) return saved;
      const fresh = `anon_${generateUuid()}`;
      localStorage.setItem(DISTINCT_ID_KEY, fresh);
      return fresh;
    }
  } catch {
    // ignore storage errors
  }
  return `anon_${generateUuid()}`;
}

function getActiveSessionId(): string {
  const now = Date.now();
  try {
    if (typeof sessionStorage !== 'undefined') {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { id?: string; lastSeen?: number };
        if (parsed.id && typeof parsed.lastSeen === 'number' && now - parsed.lastSeen < SESSION_IDLE_MS) {
          sessionStorage.setItem(SESSION_KEY, JSON.stringify({ id: parsed.id, lastSeen: now }));
          return parsed.id;
        }
      }
      const id = generateUuid();
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ id, lastSeen: now }));
      return id;
    }
  } catch {
    // ignore
  }
  return generateUuid();
}

function detectEnvironmentProps(): Record<string, unknown> {
  if (typeof window === 'undefined') return {};
  const ua = navigator.userAgent || '';
  const deviceType = /Mobile|Android|iPhone/i.test(ua) ? 'Mobile' : 'Desktop';
  let browser = 'Other';
  if (/Edg\//i.test(ua)) browser = 'Microsoft Edge';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  let os = 'Other';
  if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iOS/i.test(ua)) os = 'iOS';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return {
    $current_url: window.location.href,
    $referrer: document.referrer || '$direct',
    $viewport_width: window.innerWidth,
    $viewport_height: window.innerHeight,
    $device_type: deviceType,
    $browser: browser,
    $os: os,
    app_surface: currentSurface,
  };
}

function scheduleFlush(): void {
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushAnalytics(false);
  }, FLUSH_INTERVAL_MS);
}

export async function flushAnalytics(keepalive = false): Promise<void> {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (queue.length === 0) return;

  const batch = queue.splice(0, 30);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (!keepalive) {
      const token = await getFreshCfAccessToken();
      if (token) headers.Authorization = `Bearer ${token}`;
    }
    await fetch(buildApiUrl('/api/analytics/capture'), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sent_at: new Date().toISOString(),
        batch,
      }),
      keepalive,
    });
  } catch {
    // Non-fatal: never interrupt user flows for telemetry failures
  }
}

export function trackEvent(eventName: string, properties: Record<string, unknown> = {}): void {
  if (typeof window === 'undefined') return;
  const distinctId = identifiedId || getAnonymousDistinctId();
  queue.push({
    event: eventName,
    distinct_id: distinctId,
    timestamp: new Date().toISOString(),
    properties: {
      ...detectEnvironmentProps(),
      $session_id: getActiveSessionId(),
      ...properties,
    },
  });
  if (queue.length >= MAX_QUEUE_SIZE) {
    void flushAnalytics(false);
  } else {
    scheduleFlush();
  }
}

export function trackPageview(pathname?: string, extraProps: Record<string, unknown> = {}): void {
  trackEvent('$pageview', {
    $pathname: pathname || (typeof window !== 'undefined' ? window.location.pathname : '/'),
    ...extraProps,
  });
}

export function identifyUser(distinctId: string, userProps: Record<string, unknown> = {}): void {
  const clean = distinctId.trim().toLowerCase();
  if (!clean) return;
  const prev = identifiedId;
  identifiedId = clean;
  if (prev !== clean) {
    trackEvent('$identify', {
      $anon_distinct_id: getAnonymousDistinctId(),
      $set: { email: clean, ...userProps },
    });
  }
}

export function resetAnalyticsIdentity(): void {
  identifiedId = null;
}

export function initAnalytics(surface: 'client-web' | 'client-android' | 'admin-panel'): void {
  currentSurface = surface;
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  trackPageview(window.location.pathname, { app_surface: surface });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      void flushAnalytics(true);
    }
  });
  window.addEventListener('pagehide', () => {
    void flushAnalytics(true);
  });
}
