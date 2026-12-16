import './lib/env';
import type { FastifyBaseLogger } from 'fastify';
import { loadConfig, type AppConfig } from './config';
import { getDb, closeDb } from './db/client';
import { buildApp } from './app';
import { startQueue, stopQueue } from './jobs/queue';
import { closeRateLimitRedis } from './lib/rate-limit-store';

/**
 * Deployment postures that weaken a security control without being wrong in
 * themselves — a single-instance app needs no Redis, and not everyone fronts
 * admin with Cloudflare. Refusing to boot would break those, so warn loudly
 * instead. `config` already hard-fails the cases with no legitimate reading
 * (shared session secrets, shared public/admin host, non-https origins).
 */
function warnOnRiskyProductionConfig(config: AppConfig, log: FastifyBaseLogger): void {
  if (!config.isProduction) return;
  if (config.trustProxy === true) {
    log.warn(
      'TRUST_PROXY=true believes X-Forwarded-* from any peer: rate-limit keys and the admin host check can be spoofed by anyone reaching the origin. Set it to your proxy IPs/CIDRs instead.'
    );
  }
  if (!config.CF_ACCESS_ENABLED) {
    log.warn(
      'CF_ACCESS_ENABLED=false: the admin host has no network gate in front of it. RBAC and forced MFA are the only walls. See docs/admin-isolation.md.'
    );
  }
  if (!config.REDIS_URL) {
    log.warn(
      'REDIS_URL unset: rate limits are per-instance. With more than one instance behind a load balancer an attacker bypasses them by spreading requests. Harmless on a single instance.'
    );
  }
  if (config.SENTRY_DSN) {
    log.warn(
      'SENTRY_DSN is set but no Sentry SDK is installed: errors are written to this process log only, nothing is forwarded. Treat log-based alerts as the source of truth until error-tracking.ts is wired up.'
    );
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const db = getDb(config.DATABASE_URL);
  const app = await buildApp({ config, db });
  warnOnRiskyProductionConfig(config, app.log);

  // Background jobs (email send, credit maturation). Best-effort in dev.
  await startQueue(config, app.log, app.services).catch((err) => {
    app.log.error({ err }, 'queue failed to start; continuing without background jobs');
  });

  const close = async () => {
    app.log.info('shutting down');
    await app.close();
    await stopQueue().catch(() => undefined);
    await closeRateLimitRedis().catch(() => undefined);
    await closeDb().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', close);
  process.on('SIGTERM', close);

  await app.listen({ port: config.PORT, host: '0.0.0.0' });
  app.log.info(`server listening on :${config.PORT}`);
}

main().catch((err) => {
  console.error('fatal boot error:', err);
  process.exit(1);
});
