import type { FastifyInstance } from 'fastify';

/**
 * Authenticated referral routes: the signed-in user's code/share URL, referral
 * history, credit balance, and code regeneration. All credit amounts are derived
 * server-side from program config — never accepted from the client.
 */
export async function registerReferralRoutes(app: FastifyInstance): Promise<void> {
  // Public: the landing page renders reward copy from the live programme config
  // so an admin change to the amount or hold is reflected everywhere.
  app.get('/referrals/program', async (_req, reply) => {
    const cfg = await app.services.referral.getConfig();
    return reply.send({
      program: {
        creditAmountCents: cfg?.creditAmountCents ?? 0,
        holdDays: cfg?.holdDays ?? 0,
        creditExpiryDays: cfg?.creditExpiryDays ?? null,
        perUserCap: cfg?.perUserCap ?? null,
        globalCap: cfg?.globalCap ?? null,
        stackingAllowed: cfg?.stackingAllowed ?? false,
        refereeRewardCents: cfg?.refereeRewardCents ?? 0,
        perkDaysPerCredit: cfg?.perkDaysPerCredit ?? 0,
        perkPlanCode: cfg?.perkPlanCode ?? 'pro',
        currency: app.config.currency,
      },
    });
  });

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

  app.get('/referrals/ledger', async (req, reply) => {
    const auth = app.authenticate(req);
    const entries = await app.services.credit.ledger(auth.user.id);
    return reply.send({ entries });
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
