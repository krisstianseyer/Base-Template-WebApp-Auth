import fp from 'fastify-plugin';
import rateLimit from '@fastify/rate-limit';
import Redis from 'ioredis';
import type { FastifyInstance } from 'fastify';

export interface RateLimitOptions {
  /** Stricter defaults for the admin namespace. */
  max?: number;
  timeWindow?: number;
}

/**
 * Global rate limit for a namespace. Auth-sensitive routes add their own tighter
 * per-route config via `config.rateLimit`.
 */
export const rateLimitPlugin = fp<RateLimitOptions>(async function rateLimitPlugin(
  app: FastifyInstance,
  opts
) {
  // In-memory store only works correctly on a single instance; set REDIS_URL to
  // share limit state across instances (see docs/deployment.md).
  const redis = app.config.REDIS_URL
    ? new Redis(app.config.REDIS_URL, { maxRetriesPerRequest: null, enableReadyCheck: false })
    : undefined;
  await app.register(rateLimit, {
    global: true,
    max: opts.max ?? 300,
    timeWindow: opts.timeWindow ?? 60_000,
    keyGenerator: (req) => req.ip,
    redis,
  });
});
