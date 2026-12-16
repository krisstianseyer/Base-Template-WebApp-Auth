import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../../src/config';
import { buildApp } from '../../src/app';
import { getDb, closeDb, type Database } from '../../src/db/client';
import { isPostgresReachable } from '../helpers/app';

/**
 * Production posture: the two namespaces are separated by the Host header, and
 * the API carries the helmet header set. The smoke script in scripts/smoke.mjs
 * asserts exactly these properties against a deployed environment, so a
 * regression here means the live smoke run would go red — better to catch it in
 * CI.
 *
 * The app is built with `isProduction: true` while `NODE_ENV` stays `test`, which
 * keeps the logger disabled without changing the code paths under test
 * (host-guard branches on `config.isProduction`, not on NODE_ENV).
 */
const dbUp = await isPostgresReachable();

const PROD_ENV = {
  NODE_ENV: 'production',
  PORT: '16010',
  APP_URL: 'https://app.auth-template.test',
  ADMIN_URL: 'https://admin.auth-template.test',
  DATABASE_URL: process.env.DATABASE_URL ?? 'postgres://auth:auth@localhost:16020/auth_template',
  SESSION_SECRET_PUBLIC: 'test-public-session-secret-000000000000',
  SESSION_SECRET_ADMIN: 'test-admin-session-secret-0000000000000',
  TOTP_ENC_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  SMTP_HOST: 'localhost',
  SMTP_PORT: '16030',
  EMAIL_FROM: 'no-reply@auth-template.test',
  STRIPE_SECRET_KEY: 'sk_test_dummy',
  STRIPE_WEBHOOK_SECRET: 'whsec_dummy',
  STRIPE_PUBLISHABLE_KEY: 'pk_test_dummy',
  TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
  TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
  TURNSTILE_DEV_BYPASS: 'false',
  CF_ACCESS_ENABLED: 'false',
  TRUST_PROXY: 'false',
};

describe.skipIf(!dbUp)('production host separation (needs Postgres)', () => {
  let app: FastifyInstance;
  let db: Database;

  beforeAll(async () => {
    const parsed = loadConfig(PROD_ENV);
    const config = { ...parsed, NODE_ENV: 'test' as const, isProduction: true };
    db = getDb(config.DATABASE_URL);
    app = await buildApp({ config, db });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await closeDb();
  });

  it('serves the public API namespace on the app host', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/status',
      headers: { host: 'app.auth-template.test' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ maintenance: expect.any(Boolean), message: expect.any(String) });
  });

  it('rejects the public API namespace on the admin host', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/status',
      headers: { host: 'admin.auth-template.test' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('rejects the admin API namespace on the app host', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/admin/api/health',
      headers: { host: 'app.auth-template.test' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('serves the admin health probe on the admin host', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/admin/api/health',
      headers: { host: 'admin.auth-template.test' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', scope: 'admin' });
  });

  it('sends the full helmet header set', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/status',
      headers: { host: 'app.auth-template.test' },
    });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(String(res.headers['content-security-policy'])).toContain("default-src 'none'");
    expect(String(res.headers['permissions-policy'])).toContain('camera=()');
    expect(String(res.headers['strict-transport-security'])).toContain('max-age=');
  });
});
