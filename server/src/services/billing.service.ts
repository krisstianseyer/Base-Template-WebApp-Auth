import { and, eq, sql } from 'drizzle-orm';
import type Stripe from 'stripe';
import type { Database } from '../db/client';
import type { AppConfig } from '../config';
import {
  plans,
  stripeCustomers,
  subscriptions,
  stripeWebhookEvents,
  payments,
  userEmails,
  users,
  referralAttributions,
  referralProgramConfig,
  type PlanCode,
} from '../db/schema/index';
import { badRequest, notFound } from '../lib/errors';
import type { EmailService } from './email.service';
import type { AuditService } from './audit.service';

export interface BillingDeps {
  db: Database;
  config: AppConfig;
  stripe: Stripe;
  email: EmailService;
  audit: AuditService;
}

/** Precedence used by plan-gating checks. */
const PLAN_RANK: Record<PlanCode, number> = { free: 0, pro: 1, business: 2 };

export function createBillingService(deps: BillingDeps) {
  const { db, config, stripe, email, audit } = deps;

  async function primaryEmail(userId: string): Promise<string | null> {
    const [row] = await db
      .select({ email: userEmails.email, verified: userEmails.isVerified })
      .from(userEmails)
      .where(and(eq(userEmails.userId, userId), eq(userEmails.isPrimary, true)))
      .limit(1);
    return row?.verified ? row.email : null;
  }

  async function planByCode(code: PlanCode) {
    const [p] = await db.select().from(plans).where(eq(plans.code, code)).limit(1);
    return p ?? null;
  }

  /** Free tier is modeled without a Stripe object; created lazily at first checkout. */
  async function getOrCreateCustomer(userId: string): Promise<string> {
    const [existing] = await db
      .select()
      .from(stripeCustomers)
      .where(eq(stripeCustomers.userId, userId))
      .limit(1);
    if (existing) return existing.stripeCustomerId;

    const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!u) throw notFound('User not found');
    const emailAddr = await primaryEmail(userId);
    const customer = await stripe.customers.create({
      metadata: { userId },
      email: emailAddr ?? undefined,
    });
    await db
      .insert(stripeCustomers)
      .values({ userId, stripeCustomerId: customer.id })
      .onConflictDoNothing();
    return customer.id;
  }

  return {
    getOrCreateCustomer,
    planByCode,

    /** Current effective plan; free unless an active/comped paid subscription exists. */
    async currentPlanCode(userId: string): Promise<PlanCode> {
      const rows = await db
        .select({ code: plans.code, status: subscriptions.status, compedUntil: subscriptions.compedUntil })
        .from(subscriptions)
        .innerJoin(plans, eq(subscriptions.planId, plans.id))
        .where(eq(subscriptions.userId, userId));
      let best: PlanCode = 'free';
      for (const r of rows) {
        const active = r.status === 'active' || r.status === 'trialing' || r.status === 'past_due';
        const comped = r.compedUntil && r.compedUntil.getTime() > Date.now();
        if ((active || comped) && PLAN_RANK[r.code] > PLAN_RANK[best]) best = r.code;
      }
      return best;
    },

    async hasPlanAtLeast(userId: string, min: PlanCode): Promise<boolean> {
      const current = await this.currentPlanCode(userId);
      return PLAN_RANK[current] >= PLAN_RANK[min];
    },

    /** Requires a verified primary email (subscribing is gated until verified). */
    async createCheckoutSession(userId: string, code: PlanCode): Promise<{ url: string }> {
      if (code === 'free') throw badRequest('invalid_plan', 'Free tier does not require checkout');
      const emailAddr = await primaryEmail(userId);
      if (!emailAddr) throw badRequest('email_unverified', 'Verify your primary email before subscribing');
      const plan = await planByCode(code);
      if (!plan?.stripePriceId) throw badRequest('invalid_plan', 'Unknown or unpriced plan');

      await this.onCheckoutStarted(userId);

      const customerId = await getOrCreateCustomer(userId);
      const discounts = await this.refereeDiscount(userId);
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: customerId,
        line_items: [{ price: plan.stripePriceId, quantity: 1 }],
        success_url: `${config.APP_URL}/dashboard?checkout=success`,
        cancel_url: `${config.APP_URL}/pricing?checkout=cancel`,
        client_reference_id: userId,
        metadata: { userId, planCode: code },
        ...(discounts ? { discounts } : {}),
      });
      if (!session.url) throw badRequest('checkout_failed', 'Could not start checkout');
      return { url: session.url };
    },

    /**
     * Reads card summaries (brand/last4/expiry) straight from Stripe — the raw
     * PAN never touches our DB. Adding/removing a card is handled entirely by
     * the Billing Portal (see `createPortalSession`), which keeps us out of
     * PCI scope; this is a read-only convenience for an in-app summary view.
     */
    async listPaymentMethods(userId: string): Promise<
      Array<{ id: string; brand: string; last4: string; expMonth: number; expYear: number; isDefault: boolean }>
    > {
      const [existing] = await db
        .select()
        .from(stripeCustomers)
        .where(eq(stripeCustomers.userId, userId))
        .limit(1);
      if (!existing) return [];

      const [customer, methods] = await Promise.all([
        stripe.customers.retrieve(existing.stripeCustomerId),
        stripe.paymentMethods.list({ customer: existing.stripeCustomerId, type: 'card' }),
      ]);
      const defaultId =
        !customer.deleted && typeof customer.invoice_settings?.default_payment_method === 'string'
          ? customer.invoice_settings.default_payment_method
          : null;

      return methods.data
        .filter((m) => m.card)
        .map((m) => ({
          id: m.id,
          brand: m.card!.brand,
          last4: m.card!.last4,
          expMonth: m.card!.exp_month,
          expYear: m.card!.exp_year,
          isDefault: m.id === defaultId,
        }));
    },

    async createPortalSession(userId: string): Promise<{ url: string }> {
      const [existing] = await db
        .select()
        .from(stripeCustomers)
        .where(eq(stripeCustomers.userId, userId))
        .limit(1);
      if (!existing) throw badRequest('no_customer', 'No billing account yet');
      const session = await stripe.billingPortal.sessions.create({
        customer: existing.stripeCustomerId,
        return_url: `${config.APP_URL}/settings/plan`,
      });
      return { url: session.url };
    },

    /**
     * Hooks into the referral system (wired in services/index after the referral
     * service is built). Kept as swappable properties to avoid a construction cycle.
     */
    async onQualifyingInvoice(_userId: string, _planId: string): Promise<void> {},
    async onVoidTrigger(_userId: string, _reason: string): Promise<void> {},
    /** Converts any banked (payable) referral credits to Stripe balance before checkout. */
    async onCheckoutStarted(_userId: string): Promise<void> {},

    /**
     * Double-sided reward: if the user was referred and hasn't yet triggered a
     * qualifying invoice (attribution still `pending`), apply a one-time,
     * config-driven discount to their first invoice. Never combined with promo
     * codes — Stripe forbids `discounts` + `allow_promotion_codes` together,
     * which checkout never sets, so `stackingAllowed=false` holds by construction.
     */
    async refereeDiscount(userId: string): Promise<Stripe.Checkout.SessionCreateParams.Discount[] | null> {
      const [cfg] = await db.select().from(referralProgramConfig).limit(1);
      if (!cfg || cfg.refereeRewardCents <= 0) return null;
      const [attr] = await db
        .select({ id: referralAttributions.id })
        .from(referralAttributions)
        .where(and(eq(referralAttributions.referredUserId, userId), eq(referralAttributions.status, 'pending')))
        .limit(1);
      if (!attr) return null;

      const couponId = `referral-referee-${cfg.refereeRewardCents}-${config.currency}`;
      try {
        await stripe.coupons.retrieve(couponId);
      } catch (err) {
        if ((err as Stripe.errors.StripeError).code !== 'resource_missing') throw err;
        await stripe.coupons.create({
          id: couponId,
          amount_off: cfg.refereeRewardCents,
          currency: config.currency,
          duration: 'once',
        });
      }
      return [{ coupon: couponId }];
    },

    /**
     * Idempotent webhook processing. The event id is claimed first; a row that
     * already carries `processedAt` is a true duplicate and is skipped. A row
     * without it is an earlier attempt that threw partway through — Stripe's
     * retry is exactly the thing meant to finish it, so it's allowed through
     * rather than being swallowed as a duplicate. Signature must be verified by
     * the caller before invoking this.
     */
    async processEvent(event: Stripe.Event): Promise<{ processed: boolean }> {
      const [inserted] = await db
        .insert(stripeWebhookEvents)
        .values({ stripeEventId: event.id, type: event.type, payload: event as unknown as object })
        .onConflictDoUpdate({
          target: stripeWebhookEvents.stripeEventId,
          // No-op write purely to get the existing row back with its processedAt.
          set: { type: sql`excluded.type` },
        })
        .returning({ id: stripeWebhookEvents.id, processedAt: stripeWebhookEvents.processedAt });
      if (!inserted || inserted.processedAt) return { processed: false }; // duplicate

      await this.dispatch(event);

      await db
        .update(stripeWebhookEvents)
        .set({ processedAt: new Date() })
        .where(eq(stripeWebhookEvents.id, inserted.id));
      return { processed: true };
    },

    async dispatch(event: Stripe.Event): Promise<void> {
      switch (event.type) {
        case 'checkout.session.completed': {
          const s = event.data.object as Stripe.Checkout.Session;
          await this.linkCheckout(s);
          break;
        }
        case 'customer.subscription.created':
        case 'customer.subscription.updated': {
          await this.syncSubscription(event.data.object as Stripe.Subscription);
          break;
        }
        case 'customer.subscription.deleted': {
          await this.onSubscriptionDeleted(event.data.object as Stripe.Subscription);
          break;
        }
        case 'invoice.paid': {
          await this.onInvoicePaid(event.data.object as Stripe.Invoice);
          break;
        }
        case 'invoice.payment_failed': {
          await this.onInvoiceFailed(event.data.object as Stripe.Invoice);
          break;
        }
        case 'charge.refunded':
        case 'charge.dispute.created': {
          await this.onChargeReversal(event.data.object as Stripe.Charge | Stripe.Dispute, event.type);
          break;
        }
        default:
          break;
      }
    },

    async userIdForCustomer(customerId: string | null): Promise<string | null> {
      if (!customerId) return null;
      const [row] = await db
        .select({ userId: stripeCustomers.userId })
        .from(stripeCustomers)
        .where(eq(stripeCustomers.stripeCustomerId, customerId))
        .limit(1);
      return row?.userId ?? null;
    },

    async linkCheckout(s: Stripe.Checkout.Session): Promise<void> {
      const userId = (s.metadata?.userId as string | undefined) ?? s.client_reference_id ?? null;
      const customerId = typeof s.customer === 'string' ? s.customer : s.customer?.id ?? null;
      if (userId && customerId) {
        await db
          .insert(stripeCustomers)
          .values({ userId, stripeCustomerId: customerId })
          .onConflictDoNothing();
      }
      const resolvedUser = userId ?? (await this.userIdForCustomer(customerId));
      if (resolvedUser) {
        const [u] = await db.select({ username: users.username }).from(users).where(eq(users.id, resolvedUser)).limit(1);
        const addr = await primaryEmail(resolvedUser);
        const planCode = (s.metadata?.planCode as string | undefined) ?? 'your plan';
        if (u && addr) await email.send(addr, 'subscription-welcome', { username: u.username, planName: planCode });
      }
    },

    async syncSubscription(sub: Stripe.Subscription): Promise<void> {
      const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
      const userId = await this.userIdForCustomer(customerId);
      if (!userId) return;
      const priceId = sub.items.data[0]?.price.id ?? null;
      const [plan] = priceId
        ? await db.select().from(plans).where(eq(plans.stripePriceId, priceId)).limit(1)
        : [];
      const target = plan ?? (await planByCode('free'));
      if (!target) return;
      const periodEnd = sub.current_period_end ? new Date(sub.current_period_end * 1000) : null;
      const values = {
        userId,
        planId: target.id,
        stripeSubscriptionId: sub.id,
        status: sub.status,
        currentPeriodEnd: periodEnd,
        cancelAtPeriodEnd: sub.cancel_at_period_end ?? false,
      };
      await db
        .insert(subscriptions)
        .values(values)
        .onConflictDoUpdate({
          target: subscriptions.stripeSubscriptionId,
          set: {
            planId: values.planId,
            status: values.status,
            currentPeriodEnd: values.currentPeriodEnd,
            cancelAtPeriodEnd: values.cancelAtPeriodEnd,
          },
        });
      await audit.record({
        actorUserId: userId,
        actorType: 'system',
        action: 'billing.subscription_synced',
        targetType: 'user',
        targetId: userId,
        metadata: { status: sub.status, plan: target.code },
      });
    },

    async onSubscriptionDeleted(sub: Stripe.Subscription): Promise<void> {
      const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
      const userId = await this.userIdForCustomer(customerId);
      if (!userId) return;
      const free = await planByCode('free');
      await db
        .update(subscriptions)
        .set({ status: 'canceled', planId: free?.id, cancelAtPeriodEnd: false })
        .where(eq(subscriptions.stripeSubscriptionId, sub.id));
      const addr = await primaryEmail(userId);
      if (addr) await email.send(addr, 'subscription-cancelled', { planName: 'your plan' });
      await this.onVoidTrigger(userId, 'subscription_cancelled');
    },

    async onInvoicePaid(invoice: Stripe.Invoice): Promise<void> {
      const customerId = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id ?? null;
      const userId = await this.userIdForCustomer(customerId);
      if (!userId) return;
      await db
        .insert(payments)
        .values({
          userId,
          stripeInvoiceId: invoice.id,
          amountCents: invoice.amount_paid ?? 0,
          currency: invoice.currency ?? config.currency,
          status: 'paid',
          paidAt: new Date(),
        })
        .onConflictDoNothing({ target: payments.stripeInvoiceId });

      // Referral qualification: referred user's first paid invoice on a qualifying tier.
      const priceId = invoice.lines.data[0]?.price?.id ?? null;
      const [plan] = priceId
        ? await db.select().from(plans).where(eq(plans.stripePriceId, priceId)).limit(1)
        : [];
      const addr = await primaryEmail(userId);
      if (addr) {
        await email.send(addr, 'subscription-receipt', {
          planName: plan?.name ?? 'your plan',
          amountFormatted: `$${((invoice.amount_paid ?? 0) / 100).toFixed(2)}`,
        });
      }
      if (plan) await this.onQualifyingInvoice(userId, plan.id);
    },

    async onInvoiceFailed(invoice: Stripe.Invoice): Promise<void> {
      const customerId = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id ?? null;
      const userId = await this.userIdForCustomer(customerId);
      if (!userId) return;
      await db
        .update(subscriptions)
        .set({ status: 'past_due' })
        .where(eq(subscriptions.userId, userId));
      const addr = await primaryEmail(userId);
      if (addr) await email.send(addr, 'payment-failed', { planName: 'your plan', updateUrl: `${config.APP_URL}/settings/plan` });
      await this.onVoidTrigger(userId, 'payment_failed');
    },

    async onChargeReversal(obj: Stripe.Charge | Stripe.Dispute, type: string): Promise<void> {
      const customerId =
        'customer' in obj ? (typeof obj.customer === 'string' ? obj.customer : obj.customer?.id ?? null) : null;
      const userId = await this.userIdForCustomer(customerId);
      if (!userId) return;
      await audit.record({
        actorUserId: userId,
        actorType: 'system',
        action: `billing.${type.replace('.', '_')}`,
        targetType: 'user',
        targetId: userId,
      });
      await this.onVoidTrigger(userId, type);
    },
  };
}

export type BillingService = ReturnType<typeof createBillingService>;
