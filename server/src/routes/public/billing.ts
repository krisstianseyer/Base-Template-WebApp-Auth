import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { plans, subscriptions } from '../../db/schema/index';
import type { PlanSummary, SubscriptionSummary } from '@auth-template/shared';
import { parse } from '../../lib/validate';

const checkoutSchema = z.object({ plan: z.enum(['pro', 'business']) });

/** Authenticated billing routes: plan catalogue, checkout, portal, status. */
export async function registerBillingRoutes(app: FastifyInstance): Promise<void> {
  app.get('/billing/plans', async (_req, reply) => {
    const rows = await app.db.select().from(plans).where(eq(plans.active, true));
    const summaries: PlanSummary[] = rows.map((p) => ({
      code: p.code,
      name: p.name,
      priceId: p.stripePriceId,
      priceCents: p.priceCents,
      features: p.features as Record<string, unknown>,
    }));
    return reply.send({ plans: summaries });
  });

  app.get('/billing/subscription', async (req, reply) => {
    const auth = app.authenticate(req);
    const code = await app.services.billing.currentPlanCode(auth.user.id);
    const rows = await app.db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.userId, auth.user.id));
    // Prefer the Stripe row so the summary never reports an internal comp as the plan.
    const row = rows.find((r) => r.source === 'stripe') ?? rows[0] ?? null;
    const summary: SubscriptionSummary = {
      planCode: code,
      status: row?.status ?? 'none',
      currentPeriodEnd: row?.currentPeriodEnd?.toISOString() ?? null,
      cancelAtPeriodEnd: row?.cancelAtPeriodEnd ?? false,
      compedUntil: row?.compedUntil?.toISOString() ?? null,
    };
    return reply.send({ subscription: summary });
  });

  // Verified-email enforcement for checkout lives in billing.service (400
  // email_unverified), alongside the customer lookup that needs the address.
  app.post('/billing/checkout', { config: { rateLimit: { max: 20, timeWindow: 60_000 } } }, async (req, reply) => {
    const auth = app.authenticate(req);
    const body = parse(checkoutSchema, req.body);
    const { url } = await app.services.billing.createCheckoutSession(auth.user.id, body.plan);
    return reply.send({ url });
  });

  app.post('/billing/portal', async (req, reply) => {
    const auth = app.authenticate(req);
    const { url } = await app.services.billing.createPortalSession(auth.user.id);
    return reply.send({ url });
  });

  /**
   * Read-only card summaries for an in-app "payment methods" view. Adding,
   * removing, or changing the default card is delegated to the Stripe Billing
   * Portal (`/billing/portal`) so raw card data never reaches our server.
   */
  app.get('/billing/payment-methods', async (req, reply) => {
    const auth = app.authenticate(req);
    const methods = await app.services.billing.listPaymentMethods(auth.user.id);
    return reply.send({ paymentMethods: methods });
  });
}
