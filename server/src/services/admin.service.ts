import { and, desc, eq, gt, ne, sql } from 'drizzle-orm';
import type Stripe from 'stripe';
import type { AdminBroadcast } from '@auth-template/shared';
import type { Database } from '../db/client';
import type { AppConfig } from '../config';
import {
  users,
  userEmails,
  subscriptions,
  payments,
  broadcasts,
  mfaEnrollments,
  webauthnCredentials,
  recoveryCodes,
  emailOtpCodes,
  usernameHistory,
  type PlanCode,
} from '../db/schema/index';
import { badRequest, conflict, forbidden, isUniqueViolation, notFound } from '../lib/errors';
import { DAY } from '../lib/durations';
import { enqueue, getBoss, QUEUES } from '../jobs/queue';
import { broadcastRecipientWhere } from '../jobs/broadcast.job';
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
const BROADCAST_MIN_LEAD_MS = 5 * 60_000;
const BROADCAST_CLOCK_SKEW_MS = 60_000;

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

  /** The row billing actions must operate on: a real Stripe subscription. */
  async function stripeSubscriptionFor(userId: string) {
    const [row] = await db
      .select()
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.userId, userId),
          eq(subscriptions.source, 'stripe'),
          sql`${subscriptions.stripeSubscriptionId} is not null`,
        ),
      )
      .limit(1);
    if (!row?.stripeSubscriptionId) {
      throw badRequest('no_subscription', 'User has no Stripe subscription');
    }
    return { ...row, stripeSubscriptionId: row.stripeSubscriptionId };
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
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw badRequest('username_taken', 'That username is already in use');
        }
        throw err;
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

    async refundPayment(
      actorUserId: string,
      paymentId: string,
      reason?: string,
      amountCents?: number,
    ): Promise<void> {
      // Lock the row for the whole Stripe round-trip so two admins (or a double
      // submit) cannot both validate against the same refunded total.
      const result = await db.transaction(async (tx) => {
        const [p] = await tx.select().from(payments).where(eq(payments.id, paymentId)).limit(1).for('update');
        if (!p) throw notFound('Payment not found');
        if (p.refundedCents >= p.amountCents) {
          throw conflict('already_refunded', 'This payment has already been fully refunded');
        }
        const remaining = p.amountCents - p.refundedCents;
        const refundCents = amountCents ?? remaining;
        if (refundCents <= 0) throw badRequest('invalid_amount', 'Refund amount must be positive');
        if (refundCents > remaining) {
          throw badRequest('invalid_amount', `Refund cannot exceed the remaining captured amount (${remaining} cents)`);
        }
        const invoice = await stripe.invoices.retrieve(p.stripeInvoiceId);
        const paymentIntent = (invoice as unknown as { payment_intent?: string }).payment_intent;
        if (!paymentIntent) throw badRequest('no_payment_intent', 'Invoice has no payment intent to refund');
        const nextRefunded = p.refundedCents + refundCents;
        // The cumulative total is the idempotency key: a retried or double-sent
        // request reaches Stripe as the same refund instead of a second one.
        await stripe.refunds.create(
          {
            payment_intent: paymentIntent,
            amount: refundCents,
            reason: 'requested_by_customer',
            metadata: {
              adminUserId: actorUserId,
              ...(reason ? { note: reason.slice(0, 500) } : {}),
            },
          },
          { idempotencyKey: `refund-${p.id}-${nextRefunded}` },
        );
        const full = nextRefunded >= p.amountCents;
        await tx
          .update(payments)
          .set({
            refundedCents: nextRefunded,
            status: full ? 'refunded' : 'partially_refunded',
          })
          .where(eq(payments.id, paymentId));
        return { refundCents, nextRefunded, full, reason: reason ?? null };
      });
      await log(actorUserId, 'admin.payment_refunded', 'payment', paymentId, {
        reason: result.reason,
        amountCents: result.refundCents,
        refundedCents: result.nextRefunded,
        partial: !result.full,
      });
    },

    async changeSubscriptionTier(actorUserId: string, userId: string, planCode: PlanCode): Promise<void> {
      const sub = await stripeSubscriptionFor(userId);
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
      const sub = await stripeSubscriptionFor(userId);
      await stripe.subscriptions.update(sub.stripeSubscriptionId, {
        pause_collection: { behavior: 'void' },
      });
      await log(actorUserId, 'admin.subscription_paused', 'user', userId);
    },

    async cancelSubscription(actorUserId: string, userId: string, reason?: string): Promise<void> {
      const sub = await stripeSubscriptionFor(userId);
      await stripe.subscriptions.update(sub.stripeSubscriptionId, { cancel_at_period_end: true });
      await db.update(subscriptions).set({ cancelAtPeriodEnd: true }).where(eq(subscriptions.id, sub.id));
      await log(actorUserId, 'admin.subscription_cancelled', 'user', userId, reason ? { reason } : undefined);
    },

    async reactivateSubscription(actorUserId: string, userId: string): Promise<void> {
      const sub = await stripeSubscriptionFor(userId);
      await stripe.subscriptions.update(sub.stripeSubscriptionId, {
        cancel_at_period_end: false,
        pause_collection: '' as unknown as null,
      });
      await db.update(subscriptions).set({ cancelAtPeriodEnd: false }).where(eq(subscriptions.id, sub.id));
      await log(actorUserId, 'admin.subscription_reactivated', 'user', userId);
    },

    /** Comp free paid-tier access without Stripe, until a given date. */
    async compSubscription(actorUserId: string, userId: string, until: Date, planCode: PlanCode = 'pro', reason?: string): Promise<void> {
      await requireUser(userId);
      const plan = await billing.planByCode(planCode);
      if (!plan) throw badRequest('invalid_plan', 'Unknown plan');
      // An admin comp is an internal grant: no Stripe id, never burnable, and it
      // overrides any credit-funded comp row the user already has.
      const [existing] = await db
        .select()
        .from(subscriptions)
        .where(and(eq(subscriptions.userId, userId), ne(subscriptions.source, 'stripe')))
        .limit(1);
      if (existing) {
        await db
          .update(subscriptions)
          .set({
            source: 'admin_comp',
            planId: plan.id,
            status: 'comped',
            compedUntil: until,
            stripeSubscriptionId: null,
          })
          .where(eq(subscriptions.id, existing.id));
      } else {
        await db.insert(subscriptions).values({
          userId,
          planId: plan.id,
          source: 'admin_comp',
          status: 'comped',
          compedUntil: until,
        });
      }
      await log(actorUserId, 'admin.subscription_comped', 'user', userId, {
        until: until.toISOString(),
        planCode,
        ...(reason ? { reason } : {}),
      });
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
    async setMaintenanceMode(actorUserId: string, enabled: boolean, message?: string): Promise<void> {
      await settings.set('maintenance_mode', enabled);
      if (message?.trim()) await settings.set('maintenance_message', message.trim());
      if (enabled) await session.revokeAllInNamespace('public');
      await log(actorUserId, enabled ? 'admin.maintenance_enabled' : 'admin.maintenance_disabled', 'system', null);
    },

    async setRetentionPolicy(
      actorUserId: string,
      changes: {
        sessionRetentionDays?: number;
        tokenRetentionDays?: number;
        webhookRetentionDays?: number;
      },
    ): Promise<void> {
      const applied: Record<string, number> = {};
      if (changes.sessionRetentionDays != null) {
        await settings.set('session_retention_days', changes.sessionRetentionDays);
        applied.sessionRetentionDays = changes.sessionRetentionDays;
      }
      if (changes.tokenRetentionDays != null) {
        await settings.set('token_retention_days', changes.tokenRetentionDays);
        applied.tokenRetentionDays = changes.tokenRetentionDays;
      }
      if (changes.webhookRetentionDays != null) {
        await settings.set('webhook_retention_days', changes.webhookRetentionDays);
        applied.webhookRetentionDays = changes.webhookRetentionDays;
      }
      await log(actorUserId, 'admin.retention_updated', 'system', null, applied);
    },

    /**
     * Schedules one broadcast. The row is the durable source of truth and the
     * pg-boss job carries only `broadcastId`, delayed with `startAfter`. The
     * worker loads the row at send time (see jobs/broadcast.job.ts), so a
     * cancelled or already-sent broadcast is never re-fanned-out by a stale
     * queue payload. Audit log records the scheduling, not each recipient.
     */
    async scheduleBroadcast(
      actorUserId: string,
      input: { subject: string; bodyText: string; sendAt: string | Date },
    ): Promise<{ id: string; sendAt: string }> {
      const subject = input.subject.trim();
      const bodyText = input.bodyText;
      if (!subject || !bodyText.trim()) {
        throw badRequest('invalid_broadcast', 'Subject and body are required');
      }
      const sendAt = input.sendAt instanceof Date ? input.sendAt : new Date(input.sendAt);
      if (Number.isNaN(sendAt.getTime())) {
        throw badRequest('invalid_send_at', 'sendAt must be a valid ISO date');
      }
      // Tolerate up to 60s of client clock skew: a sendAt that is slightly less
      // than 5 minutes out is still a deliberate schedule, not a "send now".
      const earliest = Date.now() + BROADCAST_MIN_LEAD_MS - BROADCAST_CLOCK_SKEW_MS;
      if (sendAt.getTime() < earliest) {
        throw badRequest('invalid_send_at', 'sendAt must be at least 5 minutes in the future');
      }

      const [row] = await db
        .insert(broadcasts)
        .values({ subject, bodyText, sendAt, createdBy: actorUserId })
        .returning({ id: broadcasts.id });
      const id = row!.id;
      const jobId = await enqueue(QUEUES.broadcast, { broadcastId: id }, { startAfter: sendAt });
      if (jobId) {
        await db.update(broadcasts).set({ jobId }).where(eq(broadcasts.id, id));
      }
      await log(actorUserId, 'admin.broadcast_scheduled', 'system', id, {
        subject,
        sendAt: sendAt.toISOString(),
      });
      return { id, sendAt: sendAt.toISOString() };
    },

    /** Newest broadcasts first, with the creator's username for the admin UI. */
    async listBroadcasts(limit = 50): Promise<AdminBroadcast[]> {
      const take = Math.min(Math.max(Math.trunc(limit) || 50, 1), 200);
      const rows = await db
        .select({
          id: broadcasts.id,
          subject: broadcasts.subject,
          status: broadcasts.status,
          sendAt: broadcasts.sendAt,
          createdAt: broadcasts.createdAt,
          sentAt: broadcasts.sentAt,
          cancelledAt: broadcasts.cancelledAt,
          recipientCount: broadcasts.recipientCount,
          createdByUsername: users.username,
        })
        .from(broadcasts)
        .leftJoin(users, eq(users.id, broadcasts.createdBy))
        .orderBy(desc(broadcasts.createdAt), desc(broadcasts.id))
        .limit(take);
      return rows.map((r) => ({
        id: r.id,
        subject: r.subject,
        status: r.status,
        sendAt: r.sendAt.toISOString(),
        createdAt: r.createdAt.toISOString(),
        sentAt: r.sentAt?.toISOString() ?? null,
        cancelledAt: r.cancelledAt?.toISOString() ?? null,
        recipientCount: r.recipientCount,
        createdByUsername: r.createdByUsername,
      }));
    },

    /**
     * Only a still-scheduled broadcast with a future send time is cancellable;
     * anything else either already ran or cannot be recalled. The pg-boss cancel
     * is best-effort: a missing/finished job (or an app without the queue
     * started) must not block the state change.
     */
    async cancelBroadcast(actorUserId: string, id: string): Promise<void> {
      const [row] = await db.select().from(broadcasts).where(eq(broadcasts.id, id)).limit(1);
      if (!row) throw notFound('Broadcast not found');
      const cancellable =
        row.status === 'failed' ||
        row.status === 'sending' ||
        (row.status === 'scheduled' && row.sendAt.getTime() > Date.now());
      if (!cancellable) {
        throw conflict(
          'broadcast_not_cancellable',
          'Only a scheduled broadcast with a future send time, or one already failed/sending, can be cancelled',
        );
      }
      await db
        .update(broadcasts)
        .set({ status: 'cancelled', cancelledAt: new Date() })
        .where(eq(broadcasts.id, id));
      if (row.jobId) {
        try {
          await getBoss()?.cancel(QUEUES.broadcast, row.jobId);
        } catch {
          // Job already gone (worker finished) or pg-boss unavailable.
        }
      }
      await log(actorUserId, 'admin.broadcast_cancelled', 'system', id);
    },

    /** Recipient count for the compose screen; same predicate as the worker. */
    async broadcastAudienceCount(): Promise<number> {
      const [row] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(userEmails)
        .innerJoin(users, eq(userEmails.userId, users.id))
        .where(broadcastRecipientWhere());
      return row?.n ?? 0;
    },
  };

  void config;
  return service;
}

export type AdminService = ReturnType<typeof createAdminService>;
