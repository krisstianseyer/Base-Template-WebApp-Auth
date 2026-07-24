import { and, eq, gt, ne, sql } from 'drizzle-orm';
import type Stripe from 'stripe';
import type { Database } from '../db/client';
import type { AppConfig } from '../config';
import {
  users,
  subscriptions,
  payments,
  plans,
  stripeCustomers,
  mfaEnrollments,
  webauthnCredentials,
  recoveryCodes,
  emailOtpCodes,
  usernameHistory,
  type PlanCode,
} from '../db/schema/index';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { DAY } from '../lib/durations';
import { enqueue, QUEUES } from '../jobs/queue';
import type { AuditService } from './audit.service';
import type { SessionService } from './session.service';
import type { BillingService } from './billing.service';
import type { ReferralService } from './referral.service';
import type { CreditService } from './credit.service';
import type { SettingsService } from './settings.service';

export interface AdminDeps {
  db: Database;
  config: AppConfig;
  stripe: Stripe;
  audit: AuditService;
  session: SessionService;
  billing: BillingService;
  referral: ReferralService;
  credit: CreditService;
  settings: SettingsService;
}

/**
 * All admin-only state mutations. Every method takes `actorUserId` (the admin
 * performing the action) as its first argument and writes an audit row. This is
 * the single surface shared by the admin HTTP routes AND the CLI, so the two can
 * never diverge (enforced by test/integration/admin-parity.test.ts).
 */
export function createAdminService(deps: AdminDeps) {
  const { db, config, stripe, audit, session, billing, referral, credit, settings } = deps;

  async function requireUser(userId: string) {
    const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!u || u.status === 'deleted') throw notFound('User not found');
    return u;
  }

  async function log(
    actorUserId: string,
    action: string,
    targetType: string,
    targetId: string | null,
    metadata?: Record<string, unknown>
  ) {
    await audit.record({ actorUserId, actorType: 'admin', action, targetType, targetId, metadata });
  }

  async function subscriptionFor(userId: string) {
    const [row] = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.userId, userId))
      .limit(1);
    return row ?? null;
  }

  const service = {
    /** Validates that a username belongs to an existing enabled admin; used by the CLI `--as`. */
    async resolveActor(username: string): Promise<{ userId: string; username: string }> {
      const [u] = await db
        .select({ id: users.id, username: users.username, role: users.role, status: users.status })
        .from(users)
        .where(eq(users.username, username))
        .limit(1);
      if (!u || u.role !== 'admin' || u.status !== 'active') {
        throw forbidden('Actor must be an existing, enabled admin');
      }
      return { userId: u.id, username: u.username };
    },

    async disableUser(actorUserId: string, userId: string): Promise<void> {
      await requireUser(userId);
      await db.update(users).set({ status: 'disabled' }).where(eq(users.id, userId));
      await session.revokeAll(userId);
      await log(actorUserId, 'admin.user_disabled', 'user', userId);
    },

    async enableUser(actorUserId: string, userId: string): Promise<void> {
      await requireUser(userId);
      await db.update(users).set({ status: 'active', failedLoginCount: 0, lockedUntil: null }).where(eq(users.id, userId));
      await log(actorUserId, 'admin.user_enabled', 'user', userId);
    },

    async forcePasswordReset(actorUserId: string, userId: string): Promise<void> {
      await requireUser(userId);
      await db.update(users).set({ mustChangePassword: true }).where(eq(users.id, userId));
      await session.revokeAll(userId);
      await log(actorUserId, 'admin.force_password_reset', 'user', userId);
    },

    async resetMfa(actorUserId: string, userId: string): Promise<void> {
      await requireUser(userId);
      await db.delete(mfaEnrollments).where(eq(mfaEnrollments.userId, userId));
      await db.delete(webauthnCredentials).where(eq(webauthnCredentials.userId, userId));
      await db.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
      await db.delete(emailOtpCodes).where(eq(emailOtpCodes.userId, userId));
      await session.revokeAll(userId);
      await log(actorUserId, 'admin.mfa_reset', 'user', userId);
    },

    async editUser(
      actorUserId: string,
      userId: string,
      changes: { username?: string }
    ): Promise<void> {
      const user = await requireUser(userId);
      const username = changes.username?.trim();
      if (!username || username === user.username) return;

      // The unique index alone doesn't cover names still inside another user's
      // release reservation, and skipping the history row would let the old name
      // be reclaimed immediately. Rename through the same rules the self-serve
      // path uses, minus the per-user cooldown (an admin override is the point).
      const [reserved] = await db
        .select({ id: usernameHistory.id })
        .from(usernameHistory)
        .where(
          and(
            eq(usernameHistory.oldUsername, username),
            ne(usernameHistory.userId, userId),
            gt(usernameHistory.reservedUntil, new Date())
          )
        )
        .limit(1);
      if (reserved) throw badRequest('username_taken', 'That username is already in use');

      const reservationDays = await settings.get('username_reservation_days');
      const now = new Date();
      try {
        await db.transaction(async (tx) => {
          await tx.insert(usernameHistory).values({
            userId,
            oldUsername: user.username,
            newUsername: username,
            reservedUntil: new Date(now.getTime() + reservationDays * DAY),
          });
          await tx
            .update(users)
            .set({ username, usernameChangedAt: now })
            .where(eq(users.id, userId));
        });
      } catch {
        throw badRequest('username_taken', 'That username is already in use');
      }
      await log(actorUserId, 'admin.user_edited', 'user', userId, changes);
    },

    async forceLogout(actorUserId: string, userId: string): Promise<number> {
      await requireUser(userId);
      const n = await session.revokeAll(userId);
      await log(actorUserId, 'admin.force_logout', 'user', userId, { revoked: n });
      return n;
    },

    async promoteAdmin(actorUserId: string, userId: string): Promise<void> {
      await requireUser(userId);
      await db.update(users).set({ role: 'admin' }).where(eq(users.id, userId));
      await log(actorUserId, 'admin.promoted', 'user', userId);
    },

    async demoteAdmin(actorUserId: string, userId: string): Promise<void> {
      await requireUser(userId);
      const [{ n } = { n: 0 }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(users)
        .where(and(eq(users.role, 'admin'), eq(users.status, 'active'), ne(users.id, userId)));
      if (n === 0) throw badRequest('last_admin', 'Cannot demote the last remaining admin');
      await db.update(users).set({ role: 'user' }).where(eq(users.id, userId));
      await session.revokeAll(userId, { kind: 'admin' });
      await log(actorUserId, 'admin.demoted', 'user', userId);
    },

    // --- Billing -------------------------------------------------------------
    async retryPayment(actorUserId: string, paymentId: string): Promise<void> {
      const [p] = await db.select().from(payments).where(eq(payments.id, paymentId)).limit(1);
      if (!p) throw notFound('Payment not found');
      await stripe.invoices.pay(p.stripeInvoiceId);
      await log(actorUserId, 'admin.payment_retried', 'payment', paymentId);
    },

    async refundPayment(actorUserId: string, paymentId: string, reason?: string): Promise<void> {
      const [p] = await db.select().from(payments).where(eq(payments.id, paymentId)).limit(1);
      if (!p) throw notFound('Payment not found');
      const invoice = await stripe.invoices.retrieve(p.stripeInvoiceId);
      const paymentIntent = (invoice as unknown as { payment_intent?: string }).payment_intent;
      if (!paymentIntent) throw badRequest('no_payment_intent', 'Invoice has no payment intent to refund');
      await stripe.refunds.create({ payment_intent: paymentIntent });
      await db.update(payments).set({ status: 'refunded' }).where(eq(payments.id, paymentId));
      await log(actorUserId, 'admin.payment_refunded', 'payment', paymentId, { reason: reason ?? null });
    },

    async changeSubscriptionTier(actorUserId: string, userId: string, planCode: PlanCode): Promise<void> {
      const sub = await subscriptionFor(userId);
      if (!sub?.stripeSubscriptionId) throw badRequest('no_subscription', 'User has no active subscription');
      const plan = await billing.planByCode(planCode);
      if (!plan?.stripePriceId) throw badRequest('invalid_plan', 'Target plan is not billable');
      const stripeSub = await stripe.subscriptions.retrieve(sub.stripeSubscriptionId);
      const itemId = stripeSub.items.data[0]?.id;
      await stripe.subscriptions.update(sub.stripeSubscriptionId, {
        items: itemId ? [{ id: itemId, price: plan.stripePriceId }] : [{ price: plan.stripePriceId }],
        proration_behavior: 'create_prorations',
        metadata: { adminInitiated: 'true' },
      });
      await log(actorUserId, 'admin.subscription_tier_changed', 'user', userId, { planCode });
    },

    async pauseSubscription(actorUserId: string, userId: string): Promise<void> {
      const sub = await subscriptionFor(userId);
      if (!sub?.stripeSubscriptionId) throw badRequest('no_subscription', 'User has no active subscription');
      await stripe.subscriptions.update(sub.stripeSubscriptionId, {
        pause_collection: { behavior: 'void' },
      });
      await log(actorUserId, 'admin.subscription_paused', 'user', userId);
    },

    async cancelSubscription(actorUserId: string, userId: string): Promise<void> {
      const sub = await subscriptionFor(userId);
      if (!sub?.stripeSubscriptionId) throw badRequest('no_subscription', 'User has no active subscription');
      await stripe.subscriptions.update(sub.stripeSubscriptionId, { cancel_at_period_end: true });
      await db.update(subscriptions).set({ cancelAtPeriodEnd: true }).where(eq(subscriptions.id, sub.id));
      await log(actorUserId, 'admin.subscription_cancelled', 'user', userId);
    },

    async reactivateSubscription(actorUserId: string, userId: string): Promise<void> {
      const sub = await subscriptionFor(userId);
      if (!sub?.stripeSubscriptionId) throw badRequest('no_subscription', 'User has no subscription');
      await stripe.subscriptions.update(sub.stripeSubscriptionId, {
        cancel_at_period_end: false,
        pause_collection: '' as unknown as null,
      });
      await db.update(subscriptions).set({ cancelAtPeriodEnd: false }).where(eq(subscriptions.id, sub.id));
      await log(actorUserId, 'admin.subscription_reactivated', 'user', userId);
    },

    /** Comp free paid-tier access without Stripe, until a given date. */
    async compSubscription(actorUserId: string, userId: string, until: Date, planCode: PlanCode = 'pro'): Promise<void> {
      await requireUser(userId);
      const plan = await billing.planByCode(planCode);
      if (!plan) throw badRequest('invalid_plan', 'Unknown plan');
      const existing = await subscriptionFor(userId);
      if (existing) {
        await db.update(subscriptions).set({ compedUntil: until, planId: plan.id }).where(eq(subscriptions.id, existing.id));
      } else {
        // Ensure a local customer row exists for later reconciliation, no Stripe object.
        await db.insert(stripeCustomers).values({ userId, stripeCustomerId: `comp_${userId}` }).onConflictDoNothing();
        await db.insert(subscriptions).values({
          userId,
          planId: plan.id,
          stripeSubscriptionId: `comp_${userId}`,
          status: 'active',
          compedUntil: until,
        });
      }
      await log(actorUserId, 'admin.subscription_comped', 'user', userId, { until: until.toISOString(), planCode });
    },

    // --- Referrals / credits (delegate to the canonical services) -----------
    async voidAttribution(actorUserId: string, attributionId: string, reason: string): Promise<void> {
      await referral.voidAttribution(actorUserId, attributionId, reason);
    },

    async regenerateReferralCode(actorUserId: string, userId: string): Promise<string> {
      const code = await referral.regenerateCode(userId);
      await log(actorUserId, 'admin.referral_code_regenerated', 'user', userId);
      return code;
    },

    async grantCredit(actorUserId: string, userId: string, amountCents: number, reason: string): Promise<void> {
      await credit.grant(actorUserId, userId, amountCents, reason);
    },

    async revokeCredit(actorUserId: string, userId: string, amountCents: number, reason: string): Promise<void> {
      await credit.revoke(actorUserId, userId, amountCents, reason);
    },

    /**
     * Grant an internal comp balance that funds paid-plan access (no Stripe, no card).
     * planCode omitted -> user's current paid plan, else the first paid tier.
     */
    async compCreditGrant(actorUserId: string, userId: string, amountCents: number, planCode: PlanCode | undefined, reason: string): Promise<void> {
      await credit.grantComp(actorUserId, userId, amountCents, planCode, reason);
    },

    async compCreditRevoke(actorUserId: string, userId: string, amountCents: number, reason: string): Promise<void> {
      await credit.revokeComp(actorUserId, userId, amountCents, reason);
    },

    async setProgramConfig(
      actorUserId: string,
      changes: Parameters<ReferralService['setProgramConfig']>[1]
    ): Promise<void> {
      await referral.setProgramConfig(actorUserId, changes);
    },

    /**
     * Maintenance mode: blocks public login + authenticated routes (enforced
     * by `plugins/maintenance-gate.ts`), force-logs-out every public session,
     * and pauses scheduled jobs that check the flag (see mature-credits job).
     * Admin namespace is a separate `kind` and is never affected.
     */
    async setMaintenanceMode(actorUserId: string, enabled: boolean): Promise<void> {
      await settings.set('maintenance_mode', enabled);
      if (enabled) await session.revokeAllInNamespace('public');
      await log(actorUserId, enabled ? 'admin.maintenance_enabled' : 'admin.maintenance_disabled', 'system', null);
    },

    /**
     * Enqueues one broadcast job; the `broadcast` worker fans it out to every
     * active user's verified primary email (see jobs/broadcast.job.ts). Audit
     * log records the trigger, not each recipient, to keep the log readable.
     */
    async broadcastEmail(actorUserId: string, subject: string, bodyText: string): Promise<void> {
      if (!subject.trim() || !bodyText.trim()) throw badRequest('invalid_broadcast', 'Subject and body are required');
      await enqueue(QUEUES.broadcast, { subject, bodyText });
      await log(actorUserId, 'admin.broadcast_sent', 'system', null, { subject });
    },
  };

  void config;
  return service;
}

export type AdminService = ReturnType<typeof createAdminService>;
