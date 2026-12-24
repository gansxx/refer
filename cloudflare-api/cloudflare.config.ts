import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'foliostream-api',
    entrypoint,
    compatibilityDate: '2026-12-01',
    env: {
      DB: bindings.d1({
        id: '3954f03d-f5de-407c-91ec-5283c027f85e',
        name: 'foliostream-db',
      }),
      FIREBASE_PROJECT_ID: bindings.text('online-tree-m6rpq'),
      FIREBASE_WEB_API_KEY: bindings.text('AIzaSyCONzls8xXITqIgZB7_jfRVMAUxC9WlAb0'),
      ADMIN_OWNER_EMAIL: bindings.text('gansxxzhgo@gmail.com'),
      ALLOW_LOCAL_TEST_KEY: bindings.text('false'),
      ALLOWED_ORIGINS: bindings.text(
        'https://foliostream-admin.tesssuunmao.workers.dev,https://appassets.androidplatform.net,http://localhost:3000,http://127.0.0.1:3000,http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174',
      ),
    },
  },
});
