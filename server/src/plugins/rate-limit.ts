import fp from 'fastify-plugin';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import { getRateLimitRedis } from '../lib/rate-limit-store';

export interface RateLimitOptions {
  /** Stricter defaults for the admin namespace. */
  max?: number;
  timeWindow?: number;
  /** Redis key prefix; one per namespace so counters don't cross-contaminate. */
  nameSpace?: string;
}

/**
 * Global rate limit for a namespace. Auth-sensitive routes add their own tighter
 * per-route config via `config.rateLimit`.
 */
export const rateLimitPlugin = fp<RateLimitOptions>(async function rateLimitPlugin(
  app: FastifyInstance,
  opts
) {
  const redis = getRateLimitRedis(app.config.REDIS_URL, app.log);
  await app.register(rateLimit, {
    global: true,
    max: opts.max ?? 300,
    timeWindow: opts.timeWindow ?? 60_000,
    keyGenerator: (req) => req.ip,
    // One Redis store is shared by every namespace; without a per-namespace
    // prefix the same IP's public traffic would consume its admin budget.
    nameSpace: opts.nameSpace ?? 'rl',
    redis,
    // Redis down must not take the API down with it; log and allow.
    skipOnError: true,
  });
});
