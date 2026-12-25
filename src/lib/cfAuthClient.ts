/**
 * Lightweight browser & WebView client for the deployed Cloudflare D1 Auth service (cf-d1-auth).
 * GoTrue-compatible endpoints: /auth/v1/signup, /auth/v1/token, /auth/v1/user, /auth/v1/logout.
 */

export interface CfAuthUser {
  id: string;
  aud: string;
  role: string;
  email: string;
  email_confirmed_at: string | null;
  last_sign_in_at: string | null;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
}

export interface CfAuthSession {
  access_token: string;
  refresh_token: string;
  token_type: 'bearer';
  expires_in: number;
  expires_at: number;
  session_id: string;
  user: CfAuthUser;
}

const CF_AUTH_URL_STORAGE_KEY = 'foliostream_cf_auth_url_v1';
const CF_AUTH_SESSION_STORAGE_KEY = 'foliostream_cf_auth_session_v1';

export const DEFAULT_CF_AUTH_URL = (
  import.meta.env.VITE_CF_AUTH_URL || 'https://cf-d1-auth.tesssuunmao.workers.dev'
).replace(/\/+$/, '');

type AuthListener = (user: CfAuthUser | null, session: CfAuthSession | null) => void;

const listeners = new Set<AuthListener>();
let memorySession: CfAuthSession | null = null;
let inflightRefresh: Promise<CfAuthSession | null> | null = null;

function normalizeUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin + (parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, ''));
  } catch {
    return null;
  }
}

export function getCfAuthUrl(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(CF_AUTH_URL_STORAGE_KEY);
      if (saved) {
        const normalized = normalizeUrl(saved);
        if (normalized) return normalized;
      }
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_CF_AUTH_URL;
}

export function setCfAuthUrl(raw: string): string {
  const normalized = normalizeUrl(raw);
  if (!normalized) {
    throw new Error('请输入有效的 http:// 或 https:// CF Auth 服务地址。');
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CF_AUTH_URL_STORAGE_KEY, normalized);
    }
  } catch {
    // ignore
  }
  return normalized;
}

export function resetCfAuthUrl(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(CF_AUTH_URL_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
  return DEFAULT_CF_AUTH_URL;
}

function readStoredSession(): CfAuthSession | null {
  if (memorySession) return memorySession;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(CF_AUTH_SESSION_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as CfAuthSession;
        if (parsed && typeof parsed.access_token === 'string' && typeof parsed.refresh_token === 'string') {
          memorySession = parsed;
          return parsed;
        }
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function persistSession(session: CfAuthSession | null): void {
  memorySession = session;
  try {
    if (typeof localStorage !== 'undefined') {
      if (session) {
        localStorage.setItem(CF_AUTH_SESSION_STORAGE_KEY, JSON.stringify(session));
      } else {
        localStorage.removeItem(CF_AUTH_SESSION_STORAGE_KEY);
      }
    }
  } catch {
    // ignore
  }
  const user = session?.user ?? null;
  for (const listener of listeners) {
    try {
      listener(user, session);
    } catch {
      // keep notifying other listeners
    }
  }
}

export function getCfSession(): CfAuthSession | null {
  return readStoredSession();
}

export function getCfCurrentUser(): CfAuthUser | null {
  return readStoredSession()?.user ?? null;
}

export function onCfAuthStateChange(listener: AuthListener): () => void {
  listeners.add(listener);
  queueMicrotask(() => {
    if (listeners.has(listener)) {
      const s = readStoredSession();
      listener(s?.user ?? null, s);
    }
  });
  return () => {
    listeners.delete(listener);
  };
}

async function parseAuthJson<T>(res: Response, fallbackMsg: string): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
  if (!res.ok) {
    throw new Error(data.message || data.error || fallbackMsg);
  }
  return data as T;
}

export async function signUpWithCfAuth(
  email: string,
  password: string,
  displayName?: string,
): Promise<{ user: CfAuthUser; session: CfAuthSession | null; confirmationRequired: boolean }> {
  const res = await fetch(`${getCfAuthUrl()}/auth/v1/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: email.trim(),
      password,
      ...(displayName?.trim() ? { data: { full_name: displayName.trim() } } : {}),
    }),
  });
  const data = await parseAuthJson<{
    user: CfAuthUser;
    session: CfAuthSession | null;
    confirmation_required?: boolean;
  }>(res, '注册失败，请检查邮箱与密码强度（至少 8 位且包含大小写字母与数字/符号）。');

  if (data.session) {
    persistSession(data.session);
  }
  return {
    user: data.user,
    session: data.session,
    confirmationRequired: Boolean(data.confirmation_required),
  };
}

export async function signInWithCfPassword(
  email: string,
  password: string,
): Promise<CfAuthSession> {
  const res = await fetch(`${getCfAuthUrl()}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: email.trim(),
      password,
    }),
  });
  const session = await parseAuthJson<CfAuthSession>(res, '登录失败，请检查邮箱和密码。');
  persistSession(session);
  return session;
}

export async function refreshCfSession(): Promise<CfAuthSession | null> {
  const current = readStoredSession();
  if (!current?.refresh_token) return null;
  if (inflightRefresh) return inflightRefresh;

  inflightRefresh = (async () => {
    try {
      const res = await fetch(`${getCfAuthUrl()}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: current.refresh_token }),
      });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          persistSession(null);
        }
        return null;
      }
      const next = (await res.json()) as CfAuthSession;
      persistSession(next);
      return next;
    } catch {
      return null;
    } finally {
      inflightRefresh = null;
    }
  })();

  return inflightRefresh;
}

export async function getFreshCfAccessToken(): Promise<string | null> {
  const session = readStoredSession();
  if (!session) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (session.expires_at - nowSec <= 60) {
    const refreshed = await refreshCfSession();
    return refreshed?.access_token ?? null;
  }
  return session.access_token;
}

export async function signOutFromCfAuth(): Promise<void> {
  const session = readStoredSession();
  if (session?.access_token) {
    await fetch(`${getCfAuthUrl()}/auth/v1/logout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ scope: 'local' }),
    }).catch(() => undefined);
  }
  persistSession(null);
}
