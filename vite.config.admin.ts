import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'rename-admin-index',
      apply: 'build',
      closeBundle(error?: Error): void {
        if (error) return;
        const outDir = path.resolve(__dirname, 'cloudflare-admin/dist');
        const adminHtml = path.join(outDir, 'admin.html');
        const indexHtml = path.join(outDir, 'index.html');
        if (fs.existsSync(adminHtml)) {
          fs.renameSync(adminHtml, indexHtml);
        }
      },
    },
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
  publicDir: false,
  build: {
    outDir: 'cloudflare-admin/dist',
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(__dirname, 'admin.html'),
    },
  },
});
