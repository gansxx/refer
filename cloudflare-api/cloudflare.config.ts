import { bindings, defineConfig, triggers } from 'cf/config';
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'foliostream-api',
    entrypoint,
    compatibilityDate: '2026-12-01',
    workersDev: true,
    triggers: [triggers.scheduled({ schedule: '*/15 * * * *' })],
    env: {
      DB: bindings.d1({
        id: '3954f03d-f5de-407c-91ec-5283c027f85e',
        name: 'foliostream-db',
      }),
      CF_AUTH_SERVICE: bindings.worker({
        worker: 'cf-d1-auth',
      }),
      CF_AUTH_URL: bindings.text('https://cf-d1-auth.tesssuunmao.workers.dev'),
      CF_AUTH_JWT_ISSUER: bindings.text('cf-d1-auth'),
      POSTHOG_URL: bindings.text('https://posthog-web-analytics-154630058653.us-central1.run.app'),
      ADMIN_OWNER_EMAIL: bindings.text('gansxxzhgo@gmail.com'),
      ALLOW_LOCAL_TEST_KEY: bindings.text('false'),
      ALLOWED_ORIGINS: bindings.text(
        'https://foliostream-admin.tesssuunmao.workers.dev,https://appassets.androidplatform.net,http://localhost:3000,http://127.0.0.1:3000,http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174',
      ),
    },
  },
});
