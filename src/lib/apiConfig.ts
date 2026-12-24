/**
 * Runtime API Base URL, Admin Panel URL, and Authentication Header Management
 * Decouples the client app and standalone admin panel from any single origin.
 */
import { auth } from './firebase';

const API_BASE_STORAGE_KEY = 'foliostream_api_base_url_v1';
const LOCAL_TEST_KEY_SESSION_KEY = 'foliostream_local_test_key_v1';

export const DEFAULT_API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || 'https://foliostream-api.tesssuunmao.workers.dev'
).replace(/\/+$/, '');

export const DEFAULT_ADMIN_PANEL_URL = (
  import.meta.env.VITE_ADMIN_PANEL_URL || 'https://foliostream-admin.tesssuunmao.workers.dev'
).replace(/\/+$/, '');

let inMemoryLocalTestKey = '';

function normalizeBaseUrl(raw: string): string | null {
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

export function getApiBaseUrl(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(API_BASE_STORAGE_KEY);
      if (saved) {
        const normalized = normalizeBaseUrl(saved);
        if (normalized) return normalized;
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return DEFAULT_API_BASE_URL;
}

export function setApiBaseUrl(raw: string): string {
  const normalized = normalizeBaseUrl(raw);
  if (!normalized) {
    throw new Error('请输入有效的 http:// 或 https:// 服务端地址。');
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(API_BASE_STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage errors
  }
  return normalized;
}

export function resetApiBaseUrl(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(API_BASE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_API_BASE_URL;
}

export function getAdminPanelUrl(): string {
  return DEFAULT_ADMIN_PANEL_URL;
}

export function buildApiUrl(apiPath: string): string {
  const cleanPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  return `${getApiBaseUrl()}${cleanPath}`;
}

export function getLocalTestKey(): string {
  if (inMemoryLocalTestKey) return inMemoryLocalTestKey;
  try {
    if (typeof sessionStorage !== 'undefined') {
      const saved = sessionStorage.getItem(LOCAL_TEST_KEY_SESSION_KEY) || '';
      inMemoryLocalTestKey = saved;
      return saved;
    }
  } catch {
    // Ignore storage errors
  }
  return '';
}

export function setLocalTestKey(key: string): void {
  const trimmed = key.trim();
  inMemoryLocalTestKey = trimmed;
  try {
    if (typeof sessionStorage !== 'undefined') {
      if (trimmed) {
        sessionStorage.setItem(LOCAL_TEST_KEY_SESSION_KEY, trimmed);
      } else {
        sessionStorage.removeItem(LOCAL_TEST_KEY_SESSION_KEY);
      }
    }
  } catch {
    // Ignore storage errors
  }
}

export function clearLocalTestKey(): void {
  setLocalTestKey('');
}

export function isLocalBackendUrl(url = getApiBaseUrl()): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '10.0.2.2' || host.endsWith('.local');
  } catch {
    return false;
  }
}

export async function getFreshFirebaseIdToken(): Promise<string | null> {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken();
  } catch {
    return null;
  }
}

export async function buildAuthHeaders(options?: {
  userId?: string;
  idToken?: string;
  localTestKey?: string;
  includeJsonContentType?: boolean;
  accept?: string;
}): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (options?.includeJsonContentType !== false) {
    headers['Content-Type'] = 'application/json';
  }
  if (options?.accept) {
    headers.Accept = options.accept;
  }
  if (options?.userId) {
    headers['X-User-Id'] = options.userId;
  }

  const testKey = (options?.localTestKey ?? getLocalTestKey()).trim();
  if (testKey) {
    headers['X-Local-Test-Key'] = testKey;
  }

  const token = options?.idToken ?? (await getFreshFirebaseIdToken());
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  return headers;
}
