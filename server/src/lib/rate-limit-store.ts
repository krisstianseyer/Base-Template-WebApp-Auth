import Redis from 'ioredis';
import type { FastifyBaseLogger } from 'fastify';

/**
 * One Redis connection for every rate-limit store in the process.
 *
 * Each `register(rateLimitPlugin)` used to construct its own client and never
 * close it, so a normal boot leaked several connections and shutdown left them
 * open. Redis is optional: without REDIS_URL the limiters keep their in-memory
 * stores (correct for a single instance).
 */
let client: Redis | null = null;

export function getRateLimitRedis(
  url: string | undefined,
  log: FastifyBaseLogger,
): Redis | undefined {
  if (!url) return undefined;
  if (client) return client;
  client = new Redis(url, {
    // Fail fast instead of queueing commands forever: with an offline queue the
    // first Redis hiccup stalls every request waiting on a limiter.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    enableReadyCheck: false,
  });
  client.on('error', (err: Error) => log.error({ err }, 'rate-limit redis error'));
  return client;
}

export async function closeRateLimitRedis(): Promise<void> {
  if (!client) return;
  const current = client;
  client = null;
  try {
    await current.quit();
  } catch {
    current.disconnect();
  }
}
