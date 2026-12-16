import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';

// Separate port from client/ — mirrors prod's host-isolated admin plane (docs/admin-isolation.md).
export default defineConfig({
  plugins: [vue(), tailwindcss()],
  server: {
    port: 16500,
    strictPort: true,
    watch: {
      ignored: ['**/dist/**', '**/node_modules/**', '**/.package.json.*.tmpdir/**', '**/.*.tmpdir/**'],
    },
    proxy: {
      '/admin/api': 'http://localhost:16010',
    },
  },
});
