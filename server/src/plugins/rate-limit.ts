import fp from 'fastify-plugin';
import rateLimit from '@fastify/rate-limit';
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
  await app.register(rateLimit, {
    global: true,
    max: opts.max ?? 300,
    timeWindow: opts.timeWindow ?? 60_000,
    keyGenerator: (req) => req.ip,
    // In-memory store is fine for a single instance; document Redis for scale-out.
  });
});
