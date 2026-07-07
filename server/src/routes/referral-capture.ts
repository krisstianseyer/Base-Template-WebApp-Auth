import type { FastifyInstance } from 'fastify';
import { DAY } from '../lib/durations';

/**
 * Public referral capture: `/r/<code>` sets a 30-day attribution cookie and
 * redirects the browser to the register page. Registered at the app root (not
 * under `/api`) because it is a top-level browser navigation, not a JSON API.
 *
 * To avoid enumeration the response is identical whether or not the code
 * resolves: we only set the cookie when the code is valid, and always redirect
 * to register. The cookie is SameSite=Lax so it survives the cross-navigation.
 */
export async function registerReferralCapture(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { code: string } }>('/r/:code', async (req, reply) => {
    const { code } = req.params;
    const resolved = await app.services.referral.resolveCode(code).catch(() => null);
    if (resolved) {
      reply.setCookie('ref', code, {
        httpOnly: true,
        secure: app.config.isProduction,
        sameSite: 'lax',
        path: '/',
        maxAge: Math.floor((30 * DAY) / 1000),
      });
    }
    return reply.redirect(`${app.config.APP_URL}/register`);
  });
}
