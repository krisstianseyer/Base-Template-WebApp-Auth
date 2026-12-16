import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';

// Dev proxies keep client + API same-origin so session cookies work without CORS.
// Prod serves this SPA and /api from the same host behind a reverse proxy
// (see docs/deployment.md).
export default defineConfig({
  plugins: [vue(), tailwindcss()],
  // Shared .env at the workspace root holds the public Turnstile site key.
  envDir: '..',
  server: {
    port: 16000,
    strictPort: true,
    // pnpm writes staging dirs inside the workspace while installing/building;
    // watching them crashed the watcher with EBUSY on Windows.
    watch: {
      ignored: ['**/dist/**', '**/node_modules/**', '**/.package.json.*.tmpdir/**', '**/.*.tmpdir/**'],
    },
    proxy: {
      '/api': 'http://localhost:16010',
      // Referral capture is a top-level navigation on the app host, not /api.
      '/r': 'http://localhost:16010',
    },
  },
});
