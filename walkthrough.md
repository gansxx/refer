# Security Summary

## 1. Repository Secret-Leak & Credential Hygiene Audit

A full-repository scan was executed across all tracked and untracked files (excluding `node_modules/` and `dist/`), covering environment files, server routes, client bundles, and dependency advisories:

- **No `.env` or leaked private keys found**:
  - Zero `.env`, `.env.local`, or `.env.production` files exist in the repository.
  - `.gitignore` explicitly blocks `.env*` while keeping `!.env.example`.
  - `.env.example` contains placeholder values only (`GEMINI_API_KEY="MY_GEMINI_API_KEY"`, `APP_URL="MY_APP_URL"`, `ADMIN_PASSCODE=""`).
  - Pattern scanning across the codebase confirmed zero hardcoded private API keys, OAuth client secrets, or PEM private key material.
- **Cloud `GEMINI_API_KEY` strictly isolated on the server**:
  - `server.ts` reads `process.env.GEMINI_API_KEY` exclusively on the Node.js backend (`getGeminiClient()`).
  - The decoupled Server Web Admin Console (`/admin`) never exposes the raw key and never renders a browser form input for entering raw secrets; `/api/admin/overview` returns only `apiKeyConfigured` (`boolean`), `keySource` (`process.env.GEMINI_API_KEY`), and a truncated irreversible SHA-256 fingerprint (`sha256:xxxx…xxxx`).
- **Firebase Web Config scoped & protected**:
  - `firebase-applet-config.json` contains only the standard public Firebase Web SDK configuration (`apiKey`, `projectId`, `appId`, `firestoreDatabaseId`) required by client-side Firebase Auth/Firestore.
  - All Firestore collections under `users/{userId}` are locked down by deployed `firestore.rules` enforcing authentication, strict ownership (`ownerId == request.auth.uid`), field whitelisting, and immutable ownership checks.
- **Dependency Audit**:
  - `bun audit` checked all 441 installed packages and reported **0 known vulnerabilities**.

## 2. Client/Server Decoupling & Access Control Hardening

- **Admin Panel Authentication (`/api/admin/*`)**:
  - All privileged server management endpoints (recommendation algorithm tuning, content publishing/deletion, user role management, and cloud model routing configuration) are guarded by `requireAdminAuth` middleware.
  - Admin passcodes are salted and hashed with Node's `crypto.scryptSync` and verified via constant-time `crypto.timingSafeEqual`.
  - Sessions issue cryptographically random 256-bit Bearer tokens (`crypto.randomBytes(32)`) stored strictly in React memory on the client (never persisted to `localStorage`).
  - When `ADMIN_PASSCODE` is not pre-set in the server environment, the server enforces a one-time first-run passcode claim flow (`POST /api/admin/auth/setup`) requiring at least 8 characters.
- **External Feed Fetch SSRF Protection (`/api/feeds/fetch`)**:
  - Rejects non-HTTP(S) schemes, embedded credentials, localhost/loopback hostnames, and private/link-local IP ranges both syntactically and after `dns.lookup(..., { all: true })` resolution across up to 3 manual redirect hops.
  - Enforces a 10-second timeout and 2.5 MB response body cap.

---

## PoC Verification

### Verification 1: Unauthenticated Admin Endpoint Rejection
- **Test**: Call `GET /api/admin/overview` and `PUT /api/admin/recommender/config` without a valid `Authorization: Bearer <token>` header.
- **Expected & Verified Result**: Returns HTTP `401 Unauthorized` (`{"error":"管理员未登录或会话已过期，请重新验证身份。"}`). Verified via automated server tests (`server/adminStore.test.ts`) and live HTTP check against `http://localhost:3000`.

### Verification 2: Zero Raw Secret Leakage on Cloud Config API
- **Test**: Set `process.env.GEMINI_API_KEY` to a test sentinel value, authenticate as admin, and inspect `GET /api/admin/overview` JSON payload.
- **Expected & Verified Result**: Response contains `cloudConfig.apiKeyConfigured: true` and `cloudConfig.keyFingerprint: "sha256:..."`, while the raw key string never appears anywhere in the serialized payload (`!JSON.stringify(payload).includes(rawKey)`). Verified in `server/adminStore.test.ts`.

### Verification 3: SSRF Private Network Blocking on Feed Fetch
- **Test**: Submit `http://127.0.0.1:3000/api/health` and `http://169.254.169.254/latest/meta-data/` to `POST /api/feeds/fetch`.
- **Expected & Verified Result**: Rejected with HTTP `400 Bad Request` before any outbound connection is established. Verified in `src/lib/feedParser.test.ts` and live HTTP verification.
