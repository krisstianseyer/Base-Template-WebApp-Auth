import { expect, test } from '@playwright/test';

/**
 * Topology smoke: the deployed shape routes the API under the same host as the
 * SPA. If this fails while `git` tests pass, the reverse proxy/ingress is wrong,
 * not the API.
 *
 * Start the stack with:
 *   docker compose up -d && docker compose --profile edge up -d
 *   pnpm dev:client & pnpm dev:admin & pnpm dev
 */
test('API health is reachable through the app edge', async ({ request }) => {
  let reachable = true;
  try {
    await request.get('/health', { timeout: 2000 });
  } catch {
    reachable = false;
  }
  test.skip(!reachable, 'edge profile not running (docker compose --profile edge up -d)');

  const res = await request.get('/health');
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ status: 'ok', db: 'up' });
});

test('unknown /api routes still return JSON, not the SPA shell', async ({ request }) => {
  let reachable = true;
  try {
    await request.get('/health', { timeout: 2000 });
  } catch {
    reachable = false;
  }
  test.skip(!reachable, 'edge profile not running (docker compose --profile edge up -d)');

  const res = await request.get('/api/definitely-not-a-route');
  expect(res.status()).toBe(404);
  expect(res.headers()['content-type']).toContain('application/json');
});
