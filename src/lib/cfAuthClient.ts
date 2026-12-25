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
const CF_AUTH_PKCE_STORAGE_KEY = 'foliostream_cf_auth_pkce_v1';

export interface CfAuthSettings {
  googleEnabled: boolean;
  emailEnabled: boolean;
  googleRedirectUri: string;
}

export const DEFAULT_CF_AUTH_URL = (
  import.meta.env.VITE_CF_AUTH_URL || 'https://cf-d1-auth.tesssuunmao.workers.dev'
).replace(/\/+$/, '');

type AuthListener = (user: CfAuthUser | null, session: CfAuthSession | null) => void;

const listeners = new Set<AuthListener>();
let memorySession: CfAuthSession | null = null;
let inflightRefresh: Promise<CfAuthSession | null> | null = null;
const inflightCallbacks = new Map<string, Promise<{ handled: boolean; session: CfAuthSession | null; error: string | null }>>();

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function generatePkceVerifier(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export async function computePkceChallengeS256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64UrlEncode(new Uint8Array(digest));
}

function savePkceVerifier(verifier: string): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(CF_AUTH_PKCE_STORAGE_KEY, verifier);
    }
  } catch {
    // ignore
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CF_AUTH_PKCE_STORAGE_KEY, verifier);
    }
  } catch {
    // ignore
  }
}

function readPkceVerifier(): string | undefined {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const val = sessionStorage.getItem(CF_AUTH_PKCE_STORAGE_KEY);
      if (val) return val;
    }
  } catch {
    // ignore
  }
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(CF_AUTH_PKCE_STORAGE_KEY) || undefined;
    }
  } catch {
    // ignore
  }
  return undefined;
}

function clearPkceVerifier(): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(CF_AUTH_PKCE_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(CF_AUTH_PKCE_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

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

export async function fetchCfAuthSettings(fetcher: typeof fetch = fetch): Promise<CfAuthSettings> {
  const baseUrl = getCfAuthUrl();
  try {
    const res = await fetcher(`${baseUrl}/auth/v1/settings`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      external?: { google?: boolean; email?: boolean };
      google_oauth_redirect_uri?: string;
    };
    return {
      googleEnabled: Boolean(data.external?.google),
      emailEnabled: data.external?.email !== false,
      googleRedirectUri: data.google_oauth_redirect_uri || `${baseUrl}/auth/v1/callback`,
    };
  } catch {
    return {
      googleEnabled: false,
      emailEnabled: true,
      googleRedirectUri: `${baseUrl}/auth/v1/callback`,
    };
  }
}

export async function signInWithCfGoogle(options?: {
  redirectTo?: string;
  skipBrowserRedirect?: boolean;
}): Promise<{ url: string }> {
  const verifier = generatePkceVerifier(32);
  const challenge = await computePkceChallengeS256(verifier);
  savePkceVerifier(verifier);

  const isAndroid =
    typeof window !== 'undefined' &&
    Boolean((window as Window & { AndroidUpdater?: unknown }).AndroidUpdater);
  const defaultRedirect = isAndroid
    ? 'foliostream://auth/callback'
    : typeof window !== 'undefined' && window.location
      ? `${window.location.origin}${window.location.pathname}`
      : 'https://foliostream-admin.tesssuunmao.workers.dev/';

  const authorizeUrl = new URL(`${getCfAuthUrl()}/auth/v1/authorize`);
  authorizeUrl.searchParams.set('provider', 'google');
  authorizeUrl.searchParams.set('code_challenge', challenge);
  authorizeUrl.searchParams.set('code_challenge_method', 'S256');
  authorizeUrl.searchParams.set('redirect_to', options?.redirectTo || defaultRedirect);

  const finalUrl = authorizeUrl.toString();
  if (!options?.skipBrowserRedirect && typeof window !== 'undefined' && window.location) {
    window.location.assign(finalUrl);
  }
  return { url: finalUrl };
}

export async function handleCfOAuthCallback(
  currentUrl?: string,
  fetcher: typeof fetch = fetch,
): Promise<{ handled: boolean; session: CfAuthSession | null; error: string | null }> {
  const rawUrl =
    currentUrl ??
    (typeof window !== 'undefined' && window.location ? window.location.href : '');
  if (!rawUrl) {
    return { handled: false, session: null, error: null };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { handled: false, session: null, error: null };
  }

  const errParam = parsed.searchParams.get('error');
  const errDesc = parsed.searchParams.get('error_description');
  const code = parsed.searchParams.get('code');
  if (!errParam && !code) {
    return { handled: false, session: null, error: null };
  }

  if (typeof window !== 'undefined' && window.history?.replaceState && !currentUrl) {
    const cleaned = new URL(window.location.href);
    cleaned.searchParams.delete('code');
    cleaned.searchParams.delete('error');
    cleaned.searchParams.delete('error_description');
    window.history.replaceState({}, document.title, cleaned.toString());
  }

  if (errParam) {
    clearPkceVerifier();
    return {
      handled: true,
      session: null,
      error: errDesc || `Google 登录失败：${errParam}`,
    };
  }

  const key = code!;
  const existing = inflightCallbacks.get(key);
  if (existing) return existing;

  const task = (async () => {
    try {
      const verifier = readPkceVerifier();
      clearPkceVerifier();
      const res = await fetcher(`${getCfAuthUrl()}/auth/v1/token?grant_type=pkce`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          auth_code: key,
          ...(verifier ? { code_verifier: verifier } : {}),
        }),
      });
      const session = await parseAuthJson<CfAuthSession>(res, 'Google OAuth 授权码交换失败，请重试。');
      persistSession(session);
      return { handled: true, session, error: null };
    } catch (err) {
      return {
        handled: true,
        session: null,
        error: err instanceof Error ? err.message : 'Google OAuth 登录失败，请重试。',
      };
    }
  })();

  inflightCallbacks.set(key, task);
  try {
    return await task;
  } finally {
    setTimeout(() => inflightCallbacks.delete(key), 2000);
  }
}
