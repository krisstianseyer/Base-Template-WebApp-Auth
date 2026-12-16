import { defineConfig } from '@playwright/test';

/**
 * Browser smoke tests. The `public` and `admin` projects run against the local
 * dev stack (Vite 16000 / 16500 + API 16010 + Mailpit 16040); the `edge`
 * project runs against the production-shaped reverse proxy and self-skips when
 * the edge profile is not up.
 *
 * Prerequisites: `docker compose up -d`, `pnpm dev`, `pnpm dev:client`,
 * `pnpm dev:admin`, and `pnpm seed:e2e` (creates e2e-admin / e2e-member).
 */
const publicUrl = process.env.E2E_PUBLIC_URL ?? 'http://localhost:16000';
const adminUrl = process.env.E2E_ADMIN_URL ?? 'http://localhost:16500';
const edgeUrl = process.env.E2E_BASE_URL ?? 'http://localhost:16050';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  projects: [
    {
      name: 'public',
      testMatch: /public\.spec\.ts/,
      use: { baseURL: publicUrl, trace: 'retain-on-failure' },
    },
    {
      name: 'admin',
      testMatch: /admin\.spec\.ts/,
      use: { baseURL: adminUrl, trace: 'retain-on-failure' },
    },
    {
      name: 'edge',
      testMatch: /topology\.spec\.ts/,
      use: { baseURL: edgeUrl, trace: 'retain-on-failure' },
    },
  ],
});
