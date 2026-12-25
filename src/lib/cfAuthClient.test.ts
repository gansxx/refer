import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computePkceChallengeS256,
  generatePkceVerifier,
  handleCfOAuthCallback,
  signInWithCfGoogle,
} from './cfAuthClient.ts';

test('PKCE verifier and S256 challenge generate URL-safe values', async () => {
  const verifier = generatePkceVerifier(32);
  assert.ok(verifier.length >= 40);
  assert.match(verifier, /^[A-Za-z0-9\-_]+$/);

  const challenge = await computePkceChallengeS256(verifier);
  assert.ok(challenge.length >= 40);
  assert.match(challenge, /^[A-Za-z0-9\-_]+$/);
  assert.notEqual(challenge, verifier);
});

test('signInWithCfGoogle builds authorize URL with PKCE S256 and redirect_to', async () => {
  const { url } = await signInWithCfGoogle({
    redirectTo: 'foliostream://auth/callback',
    skipBrowserRedirect: true,
  });
  const parsed = new URL(url);
  assert.equal(parsed.pathname, '/auth/v1/authorize');
  assert.equal(parsed.searchParams.get('provider'), 'google');
  assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(parsed.searchParams.get('code_challenge'));
  assert.equal(parsed.searchParams.get('redirect_to'), 'foliostream://auth/callback');
});

test('handleCfOAuthCallback exchanges code single-flight and handles errors', async () => {
  let calls = 0;
  const mockFetch = async (_url: string | URL | Request, _init?: RequestInit) => {
    calls += 1;
    return new Response(
      JSON.stringify({
        access_token: 'tok-abc',
        refresh_token: 'ref-abc',
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        session_id: 'sess-1',
        user: {
          id: 'usr-1',
          aud: 'authenticated',
          role: 'authenticated',
          email: 'user@example.com',
          email_confirmed_at: '2026-12-25T00:00:00Z',
          last_sign_in_at: '2026-12-25T00:00:00Z',
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const cbUrl = 'https://foliostream-admin.tesssuunmao.workers.dev/?code=one-time-code-xyz';
  const [r1, r2] = await Promise.all([
    handleCfOAuthCallback(cbUrl, mockFetch as typeof fetch),
    handleCfOAuthCallback(cbUrl, mockFetch as typeof fetch),
  ]);
  assert.equal(calls, 1);
  assert.equal(r1.handled, true);
  assert.equal(r1.error, null);
  assert.equal(r1.session?.user.email, 'user@example.com');
  assert.equal(r2.session?.access_token, 'tok-abc');

  const errRes = await handleCfOAuthCallback(
    'https://foliostream-admin.tesssuunmao.workers.dev/?error=access_denied&error_description=Cancelled',
    mockFetch as typeof fetch,
  );
  assert.equal(errRes.handled, true);
  assert.equal(errRes.session, null);
  assert.equal(errRes.error, 'Cancelled');
});
