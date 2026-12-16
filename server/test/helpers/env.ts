/**
 * Test environment bootstrap. Provides sane defaults so config validation passes
 * without a real `.env`, and a helper to detect whether Postgres is reachable so
 * DB-dependent suites can skip gracefully when Docker/Postgres is unavailable.
 */
import pg from 'pg';

export function setTestEnv(): void {
  const d = (k: string, v: string) => {
    if (!process.env[k]) process.env[k] = v;
  };
  d('NODE_ENV', 'test');
  d('PORT', '3999');
  d('APP_URL', 'http://localhost:16000');
  d('ADMIN_URL', 'http://localhost:16500');
  d('DATABASE_URL', 'postgres://auth:auth@localhost:16020/auth_template');
  d('SESSION_SECRET_PUBLIC', 'test-public-session-secret-000000000000');
  d('SESSION_SECRET_ADMIN', 'test-admin-session-secret-0000000000000');
  d('TOTP_ENC_KEY', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
  d('ADMIN_EMAIL', 'admin@auth-template.test');
  d('SMTP_HOST', 'localhost');
  d('SMTP_PORT', '16030');
  d('EMAIL_FROM', 'no-reply@auth-template.test');
  d('STRIPE_SECRET_KEY', 'sk_test_dummy');
  d('STRIPE_WEBHOOK_SECRET', 'whsec_dummy');
  d('STRIPE_PUBLISHABLE_KEY', 'pk_test_dummy');
  d('TURNSTILE_SITE_KEY', '1x00000000000000000000AA');
  d('TURNSTILE_SECRET_KEY', '1x0000000000000000000000000000000AA');
  d('TURNSTILE_DEV_BYPASS', 'true');
}

let cachedReachable: boolean | null = null;

export async function isPostgresReachable(): Promise<boolean> {
  if (cachedReachable !== null) return cachedReachable;
  setTestEnv();
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  try {
    await client.connect();
    await client.query('select 1');
    cachedReachable = true;
  } catch {
    cachedReachable = false;
  } finally {
    await client.end().catch(() => undefined);
  }
  return cachedReachable;
}
