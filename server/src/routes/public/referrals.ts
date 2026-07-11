import type { FastifyInstance } from 'fastify';

/**
 * Authenticated referral routes: the signed-in user's code/share URL, referral
 * history, credit balance, and code regeneration. All credit amounts are derived
 * server-side from program config — never accepted from the client.
 */
export async function registerReferralRoutes(app: FastifyInstance): Promise<void> {
  app.get('/referrals/summary', async (req, reply) => {
    const auth = app.authenticate(req);
    const summary = await app.services.referral.summary(auth.user.id);
    return reply.send(summary);
  });

  app.get('/referrals/balance', async (req, reply) => {
    const auth = app.authenticate(req);
    const balance = await app.services.credit.balance(auth.user.id);
    return reply.send({ balance });
  });

  app.post(
    '/referrals/redeem-perk',
    { config: { rateLimit: { max: 10, timeWindow: 60_000 } } },
    async (req, reply) => {
      const auth = app.authenticate(req);
      const result = await app.services.credit.redeemPerk(auth.user.id);
      return reply.send(result);
    }
  );

  app.post(
    '/referrals/regenerate-code',
    { config: { rateLimit: { max: 10, timeWindow: 60_000 } } },
    async (req, reply) => {
      const auth = app.authenticate(req);
      const code = await app.services.referral.regenerateCode(auth.user.id);
      return reply.send({ code, shareUrl: `${app.config.APP_URL}/r/${code}` });
    }
  );
}
