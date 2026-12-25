/**
 * CF D1 Auth (GoTrue-compatible) token verification + optional local dev bypass.
 * Uses strictly standard Web Crypto APIs so identical code runs on Node 22 and Cloudflare Workers.
 */

export interface CfAuthEnv {
  cfAuthUrl: string;
  cfAuthJwtIssuer: string;
  cfAuthJwtSecret?: string;
  adminOwnerEmail: string;
  allowLocalTestKey: boolean;
  localDevTestKey?: string;
  fetcher?: (input: string, init?: RequestInit) => Promise<Response>;
}

export interface VerifiedIdentity {
  uid: string;
  email: string;
  displayName?: string;
  emailVerified: boolean;
  authMethod: 'cf-auth' | 'local-test-key';
  sessionId?: string;
}

export interface CfAuthJwtPayload {
  sub?: string;
  email?: string;
  role?: string;
  aud?: string;
  iss?: string;
  session_id?: string;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
  iat?: number;
  exp?: number;
}

function base64UrlDecode(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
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

export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function isLocalTestKeyEnabled(env: CfAuthEnv): boolean {
  return (
    env.allowLocalTestKey === true &&
    typeof env.localDevTestKey === 'string' &&
    env.localDevTestKey.trim().length >= 16
  );
}

export function verifyLocalTestKey(
  candidate: string | undefined,
  env: CfAuthEnv,
): VerifiedIdentity | null {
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

/**
 * Pure Web Crypto HS256 JWT verification compatible with Cloudflare Workers & Node 22.
 */
export async function verifyCfAuthJwtLocal(
  token: string,
  secret: string,
  issuer: string,
  clockToleranceSec = 5,
): Promise<CfAuthJwtPayload> {
  if (!secret || secret.length < 16) {
    throw new Error('服务端 CF_AUTH_JWT_SECRET 未正确配置。');
  }

  const parts = token.trim().split('.');
  if (parts.length !== 3) {
    throw new Error('无效的访问令牌格式。');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) {
    throw new Error('无效的访问令牌结构。');
  }

  let header: { alg?: string; typ?: string };
  let payload: CfAuthJwtPayload;
  try {
    header = parseJsonBase64Url<{ alg?: string; typ?: string }>(headerB64);
    payload = parseJsonBase64Url<CfAuthJwtPayload>(payloadB64);
  } catch {
    throw new Error('无法解析访问令牌。');
  }

  if (header.alg !== 'HS256') {
    throw new Error('不支持的 JWT 签名算法。');
  }

  const enc = new TextEncoder();
  const secretRaw = enc.encode(secret);
  const secretBuf = new ArrayBuffer(secretRaw.byteLength);
  new Uint8Array(secretBuf).set(secretRaw);

  const key = await crypto.subtle.importKey(
    'raw',
    secretBuf,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  const signingRaw = enc.encode(`${headerB64}.${payloadB64}`);
  const signingBuf = new ArrayBuffer(signingRaw.byteLength);
  new Uint8Array(signingBuf).set(signingRaw);

  const expectedSig = new Uint8Array(await crypto.subtle.sign('HMAC', key, signingBuf));
  const providedSig = base64UrlDecode(sigB64);
  if (!constantTimeEqualBytes(expectedSig, providedSig)) {
    throw new Error('CF Auth 访问令牌签名校验失败。');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp + clockToleranceSec < nowSec) {
    throw new Error('登录会话已过期，请重新登录。');
  }
  if (issuer && payload.iss !== issuer) {
    throw new Error('访问令牌签发方（iss）不匹配。');
  }
  if (typeof payload.sub !== 'string' || !payload.sub) {
    throw new Error('访问令牌缺少用户标识（sub）。');
  }
  if (typeof payload.session_id !== 'string' || !payload.session_id) {
    throw new Error('访问令牌缺少会话标识（session_id）。');
  }
  if (typeof payload.email !== 'string' || !payload.email.includes('@')) {
    throw new Error('访问令牌缺少有效邮箱地址。');
  }

  return payload;
}

/**
 * Full verification against local HS256 secret (if configured) AND live CF D1 Auth `/auth/v1/user`
 * so revoked/logged-out sessions and banned users are rejected immediately.
 */
export async function verifyCfAuthAccessToken(
  token: string,
  env: CfAuthEnv,
): Promise<VerifiedIdentity> {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new Error('缺少访问令牌。');
  }

  let localPayload: CfAuthJwtPayload | null = null;
  if (env.cfAuthJwtSecret && env.cfAuthJwtSecret.trim().length >= 16) {
    localPayload = await verifyCfAuthJwtLocal(
      trimmed,
      env.cfAuthJwtSecret.trim(),
      env.cfAuthJwtIssuer || 'cf-d1-auth',
    );
  }

  const baseUrl = env.cfAuthUrl.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('服务端未配置 CF_AUTH_URL。');
  }

  const httpFetch = env.fetcher ?? fetch;
  const res = await httpFetch(`${baseUrl}/auth/v1/user`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${trimmed}`,
      Accept: 'application/json',
    },
  });

  const body = (await res.json().catch(() => null)) as {
    user?: {
      id?: string;
      email?: string;
      email_confirmed_at?: string | null;
      banned_until?: string | null;
      user_metadata?: Record<string, unknown>;
    };
    message?: string;
  } | null;

  if (!res.ok || !body?.user?.id || !body.user.email) {
    throw new Error(body?.message || 'CF Auth 会话已失效或已被吊销，请重新登录。');
  }

  if (body.user.banned_until && Date.parse(body.user.banned_until) > Date.now()) {
    throw new Error('该账号已被暂停访问。');
  }

  if (localPayload && localPayload.sub !== body.user.id) {
    throw new Error('令牌身份与 Auth 服务记录不一致。');
  }

  const meta = body.user.user_metadata || {};
  const displayName =
    typeof meta.full_name === 'string' && meta.full_name.trim()
      ? meta.full_name.trim()
      : typeof meta.name === 'string' && meta.name.trim()
        ? meta.name.trim()
        : undefined;

  return {
    uid: body.user.id,
    email: body.user.email.trim().toLowerCase(),
    displayName,
    emailVerified: Boolean(body.user.email_confirmed_at),
    authMethod: 'cf-auth',
    sessionId: localPayload?.session_id,
  };
}

export async function authenticateRequest(
  headers: { authorization?: string; localTestKey?: string },
  env: CfAuthEnv,
): Promise<VerifiedIdentity | null> {
  // 1. Check temporary local test key first (strictly gated by ALLOW_LOCAL_TEST_KEY=true)
  if (headers.localTestKey) {
    const localIdentity = verifyLocalTestKey(headers.localTestKey, env);
    if (localIdentity) return localIdentity;
  }

  // 2. Verify CF D1 Auth Bearer access token
  const authHeader = headers.authorization;
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) {
      return await verifyCfAuthAccessToken(token, env);
    }
  }

  return null;
}

export function getCfAuthEnvFromProcess(): CfAuthEnv {
  return {
    cfAuthUrl: (process.env.CF_AUTH_URL || 'https://cf-d1-auth.tesssuunmao.workers.dev').trim(),
    cfAuthJwtIssuer: (process.env.CF_AUTH_JWT_ISSUER || 'cf-d1-auth').trim(),
    cfAuthJwtSecret: process.env.CF_AUTH_JWT_SECRET?.trim() || undefined,
    adminOwnerEmail: (process.env.ADMIN_OWNER_EMAIL || 'gansxxzhgo@gmail.com').trim().toLowerCase(),
    allowLocalTestKey: String(process.env.ALLOW_LOCAL_TEST_KEY || '').toLowerCase() === 'true',
    localDevTestKey: process.env.LOCAL_DEV_TEST_KEY || '',
  };
}
