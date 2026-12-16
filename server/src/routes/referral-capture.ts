import type { FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { DAY } from '../lib/durations';
import { getRateLimitRedis } from '../lib/rate-limit-store';

/**
 * Public referral capture: `/r/<code>` sets a 30-day attribution cookie and
 * redirects the browser to the register page. Registered at the app root (not
 * under `/api`) because it is a top-level browser navigation, not a JSON API.
 *
 * The cookie is set unconditionally so the response is byte-for-byte identical
 * for valid and invalid codes — resolving the code here (and setting Set-Cookie
 * only on a hit) would leak code validity via the response and invite a
 * DB-backed brute force. The code is validated at signup instead
 * (`referral.attributeSignup` no-ops on an unknown code). SameSite=Lax so the
 * cookie survives the cross-navigation.
 */
export async function registerReferralCapture(app: FastifyInstance): Promise<void> {
  // This unauthenticated endpoint lives at the app root, outside the public
  // scope's global limiter, so give it its own per-IP floor. Encapsulated to
  // this plugin — does not touch the /api or /admin limiters.
  await app.register(rateLimit, {
    global: true,
    max: 60,
    timeWindow: 60_000,
    keyGenerator: (req) => req.ip,
    // Same store as the rest: this unauthenticated route was previously the one
    // limiter that stayed instance-local even when REDIS_URL was set.
    nameSpace: 'rl-referral',
    redis: getRateLimitRedis(app.config.REDIS_URL, app.log),
    skipOnError: true,
  });

  app.get<{ Params: { code: string } }>('/r/:code', async (req, reply) => {
    // Cap length: value comes straight from the URL, cookie serialization handles
    // escaping, but there's no reason to persist an oversized attacker string.
    const code = req.params.code.slice(0, 64);
    reply.setCookie('ref', code, {
      httpOnly: true,
      secure: app.config.isProduction,
      sameSite: 'lax',
      path: '/',
      maxAge: Math.floor((30 * DAY) / 1000),
    });
    return reply.redirect(`${app.config.APP_URL}/signup`);
  });
}
