import type { FastifyInstance } from 'fastify';
import { DAY } from '../lib/durations';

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
    return reply.redirect(`${app.config.APP_URL}/register`);
  });
}
