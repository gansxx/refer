/**
 * Firebase ID Token verification (Web Crypto RS256 + Identity Toolkit cross-check)
 * and optional temporary local test key authentication.
 * Uses strictly standard Web APIs so identical logic runs on Node 22 and Cloudflare Workers.
 */

export interface FirebaseAuthEnv {
  firebaseProjectId: string;
  firebaseWebApiKey: string;
  adminOwnerEmail: string;
  allowLocalTestKey: boolean;
  localDevTestKey?: string;
}

export interface VerifiedIdentity {
  uid: string;
  email: string;
  displayName?: string;
  emailVerified: boolean;
  authMethod: 'firebase' | 'local-test-key';
}

interface JwkKey {
  kty: string;
  alg?: string;
  use?: string;
  kid?: string;
  n?: string;
  e?: string;
}

interface JwkCache {
  keys: Map<string, JwkKey>;
  expiresAtMs: number;
}

const GOOGLE_JWK_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let cachedJwks: JwkCache | null = null;

function base64UrlDecode(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const base64 = padded + '='.repeat(padLen);
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function parseJsonBase64Url<T>(segment: string): T {
  const bytes = base64UrlDecode(segment);
  const text = new TextDecoder('utf-8').decode(bytes);
  return JSON.parse(text) as T;
}

export function constantTimeEqualString(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

export function isLocalTestKeyEnabled(env: FirebaseAuthEnv): boolean {
  return env.allowLocalTestKey === true && typeof env.localDevTestKey === 'string' && env.localDevTestKey.trim().length >= 16;
}

export function verifyLocalTestKey(candidate: string | undefined, env: FirebaseAuthEnv): VerifiedIdentity | null {
  if (!candidate || !isLocalTestKeyEnabled(env)) return null;
  const expected = env.localDevTestKey!.trim();
  const provided = candidate.trim();
  if (!provided || !constantTimeEqualString(provided, expected)) return null;
  const ownerEmail = env.adminOwnerEmail.trim().toLowerCase() || 'gansxxzhgo@gmail.com';
  return {
    uid: 'usr-admin-1',
    email: ownerEmail,
    displayName: '系统管理员（本地测试密钥）',
    emailVerified: true,
    authMethod: 'local-test-key',
  };
}

async function fetchGoogleJwks(forceRefresh = false): Promise<Map<string, JwkKey>> {
  const now = Date.now();
  if (!forceRefresh && cachedJwks && cachedJwks.expiresAtMs > now) {
    return cachedJwks.keys;
  }

  const res = await fetch(GOOGLE_JWK_URL);
  if (!res.ok) {
    throw new Error(`无法获取 Firebase 公钥 (HTTP ${res.status})`);
  }
  const body = (await res.json()) as { keys?: JwkKey[] };
  const map = new Map<string, JwkKey>();
  for (const key of body.keys ?? []) {
    if (key.kid && key.kty === 'RSA') {
      map.set(key.kid, key);
    }
  }
  if (map.size === 0) {
    throw new Error('Firebase 公钥集合为空。');
  }

  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.min(21600, Math.max(300, Number(maxAgeMatch[1]))) : 3600;
  cachedJwks = { keys: map, expiresAtMs: now + maxAgeSec * 1000 };
  return map;
}

interface JwtHeader {
  alg?: string;
  kid?: string;
  typ?: string;
}

interface FirebaseJwtPayload {
  aud?: string;
  iss?: string;
  sub?: string;
  exp?: number;
  iat?: number;
  auth_time?: number;
  email?: string;
  email_verified?: boolean;
  name?: string;
}

export async function verifyRs256Signature(
  signingInput: string,
  signatureB64: string,
  jwk: JsonWebKey,
): Promise<boolean> {
  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );

  const enc = new TextEncoder();
  const rawInput = enc.encode(signingInput);
  const dataBuffer = new ArrayBuffer(rawInput.byteLength);
  const dataBytes = new Uint8Array(dataBuffer);
  dataBytes.set(rawInput);

  const sigBytes = base64UrlDecode(signatureB64);
  return await crypto.subtle.verify(
    { name: 'RSASSA-PKCS1-v1_5' },
    cryptoKey,
    sigBytes,
    dataBytes,
  );
}

export async function verifyFirebaseIdToken(
  idToken: string,
  env: FirebaseAuthEnv,
): Promise<VerifiedIdentity> {
  const trimmed = idToken.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3) {
    throw new Error('无效的 Firebase ID Token 格式。');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  let header: JwtHeader;
  let payload: FirebaseJwtPayload;
  try {
    header = parseJsonBase64Url<JwtHeader>(headerB64);
    payload = parseJsonBase64Url<FirebaseJwtPayload>(payloadB64);
  } catch {
    throw new Error('无法解析 Firebase ID Token。');
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('不支持的令牌签名算法或缺少 kid。');
  }

  const projectId = env.firebaseProjectId.trim();
  if (!projectId) {
    throw new Error('服务端未配置 FIREBASE_PROJECT_ID。');
  }

  let jwks = await fetchGoogleJwks(false);
  let jwk = jwks.get(header.kid);
  if (!jwk) {
    jwks = await fetchGoogleJwks(true);
    jwk = jwks.get(header.kid);
  }
  if (!jwk) {
    throw new Error('未找到匹配的 Firebase 签名公钥。');
  }

  const valid = await verifyRs256Signature(
    `${headerB64}.${payloadB64}`,
    signatureB64,
    jwk as JsonWebKey,
  );
  if (!valid) {
    throw new Error('Firebase ID Token 签名校验失败。');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) {
    throw new Error('Firebase ID Token 受众（aud）与项目不匹配。');
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Firebase ID Token 签发方（iss）无效。');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase 登录凭证已过期，请重新登录。');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 60) {
    throw new Error('Firebase ID Token 签发时间无效。');
  }
  if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 60) {
    throw new Error('Firebase ID Token 认证时间无效。');
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
    throw new Error('Firebase ID Token 缺少有效的用户 UID。');
  }
  if (typeof payload.email !== 'string' || !payload.email.includes('@')) {
    throw new Error('Firebase 账号缺少有效邮箱地址。');
  }
  if (payload.email_verified !== true) {
    throw new Error('请先验证您的 Firebase 账号邮箱后再登录。');
  }

  // Live cross-check against Firebase Auth Identity Toolkit to confirm user exists and is not disabled
  const apiKey = env.firebaseWebApiKey.trim();
  if (apiKey) {
    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: trimmed }),
      },
    );
    if (!lookupRes.ok) {
      throw new Error('Firebase 账号状态校验未通过，请重新登录。');
    }
    const lookupJson = (await lookupRes.json()) as {
      users?: Array<{
        localId?: string;
        email?: string;
        emailVerified?: boolean;
        displayName?: string;
        disabled?: boolean;
      }>;
    };
    const userRecord = lookupJson.users?.[0];
    if (!userRecord || userRecord.localId !== payload.sub) {
      throw new Error('未在 Firebase 项目中找到匹配的账号记录。');
    }
    if (userRecord.disabled === true) {
      throw new Error('该 Firebase 账号已被禁用。');
    }
    if (userRecord.emailVerified !== true) {
      throw new Error('Firebase 账号邮箱尚未完成验证。');
    }
    return {
      uid: userRecord.localId,
      email: (userRecord.email || payload.email).trim().toLowerCase(),
      displayName: userRecord.displayName || payload.name,
      emailVerified: true,
      authMethod: 'firebase',
    };
  }

  return {
    uid: payload.sub,
    email: payload.email.trim().toLowerCase(),
    displayName: payload.name,
    emailVerified: true,
    authMethod: 'firebase',
  };
}

export async function authenticateRequest(
  headers: { authorization?: string; localTestKey?: string },
  env: FirebaseAuthEnv,
): Promise<VerifiedIdentity | null> {
  // 1. Check temporary local test key first (strictly gated by ALLOW_LOCAL_TEST_KEY=true)
  if (headers.localTestKey) {
    const localIdentity = verifyLocalTestKey(headers.localTestKey, env);
    if (localIdentity) return localIdentity;
  }

  // 2. Check Firebase ID Token in Authorization: Bearer <idToken>
  const authHeader = headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) {
      return await verifyFirebaseIdToken(token, env);
    }
  }

  return null;
}

export function getFirebaseAuthEnvFromProcess(): FirebaseAuthEnv {
  return {
    firebaseProjectId: (process.env.FIREBASE_PROJECT_ID || 'online-tree-m6rpq').trim(),
    firebaseWebApiKey: (process.env.FIREBASE_WEB_API_KEY || '').trim(),
    adminOwnerEmail: (process.env.ADMIN_OWNER_EMAIL || 'gansxxzhgo@gmail.com').trim().toLowerCase(),
    allowLocalTestKey: String(process.env.ALLOW_LOCAL_TEST_KEY || '').toLowerCase() === 'true',
    localDevTestKey: process.env.LOCAL_DEV_TEST_KEY || '',
  };
}
