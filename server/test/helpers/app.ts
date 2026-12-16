/**
 * Integration test harness. Builds a real Fastify app against the local
 * Postgres (docker compose). Suites use:
 *
 *   const dbUp = await isPostgresReachable();
 *   describe.skipIf(!dbUp)('suite (needs Postgres: docker compose up -d)', ...)
 */
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { sql } from 'drizzle-orm';
import { setTestEnv } from './env';
import { loadConfig, resetConfigCache } from '../../src/config';
import { getDb, closeDb, type Database } from '../../src/db/client';
import { buildApp } from '../../src/app';
import { buildServices } from '../../src/services/index';
import type { Stripe } from '../../src/lib/stripe';

export { isPostgresReachable } from './env';

let migrated = false;

export interface TestApp {
  app: FastifyInstance;
  db: Database;
}

export interface CreateTestAppOptions {
  stripe?: Stripe;
  /** Skip migrations (for tests that never touch the DB). */
  skipMigrate?: boolean;
}

export async function createTestApp(opts: CreateTestAppOptions = {}): Promise<TestApp> {
  setTestEnv();
  resetConfigCache();
  const config = loadConfig();
  const db = getDb(config.DATABASE_URL);
  if (!migrated && !opts.skipMigrate) {
    await db.execute(sql`CREATE EXTENSION IF NOT EXISTS citext`);
    await db.execute(sql`CREATE EXTENSION IF NOT EXISTS pgcrypto`);
    const migrationsFolder = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../src/db/migrations'
    );
    await migrate(db, { migrationsFolder });
    migrated = true;
  }
  const noopLog = {
    error() {}, warn() {}, info() {}, debug() {}, fatal() {}, trace() {}, child() { return noopLog; },
  } as unknown as Parameters<typeof buildServices>[0]['log'];
  const services = opts.stripe
    ? buildServices({ db, config, log: noopLog, stripe: opts.stripe })
    : undefined;
  const app = await buildApp({ config, db, services });
  await app.ready();
  return { app, db };
}

/** Truncate all app tables between suites for isolation. */
export async function resetDatabase(db: Database): Promise<void> {
  await db.execute(sql`
    TRUNCATE TABLE
      broadcasts,
      audit_log, credit_ledger, referral_attributions, referral_codes,
      referral_program_config, payments, stripe_webhook_events, subscriptions,
      stripe_customers, plans, recovery_codes, email_otp_codes,
      webauthn_credentials, mfa_enrollments, mfa_pending_tokens, sessions,
      password_reset_throttle, password_reset_tokens, email_verification_tokens,
      user_emails, username_history, users, app_settings
    RESTART IDENTITY CASCADE
  `);
}

export async function closeTestApp(t: TestApp): Promise<void> {
  await t.app.close();
  await closeDb();
}

/** Extract a named cookie value from an inject() response. */
export function cookieFrom(
  res: { cookies: { name: string; value: string }[] },
  name: string
): string | undefined {
  return res.cookies.find((c) => c.name === name)?.value;
}
