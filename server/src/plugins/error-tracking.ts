import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import { getConfig } from '../config';
import { AppError } from '../lib/errors';

/**
 * Error tracking hook. No-op unless SENTRY_DSN is configured. Kept intentionally
 * provider-thin so swapping Sentry for another backend is a one-file change.
 */
export const errorTracking = fp(async function errorTracking(app: FastifyInstance) {
  const { SENTRY_DSN } = getConfig();

  const enabled = Boolean(SENTRY_DSN);
  app.decorate('captureException', (err: unknown, context?: Record<string, unknown>) => {
    if (!enabled) return;
    // Real Sentry init intentionally omitted from the template to avoid a hard
    // dependency; wire `@sentry/node` here when SENTRY_DSN is set.
    app.log.error({ err, context }, 'captured exception (tracking enabled)');
  });

  app.addHook('onError', async (_req, _reply, error) => {
    // Expected 4xx are not incidents; logging every 401/404 drowned the signal.
    if (error instanceof AppError && error.statusCode < 500) return;
    app.captureException(error);
  });

  if (enabled) app.log.info('error tracking enabled');
});

declare module 'fastify' {
  interface FastifyInstance {
    captureException(err: unknown, context?: Record<string, unknown>): void;
  }
}
