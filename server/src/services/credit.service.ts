import { and, eq, sql } from 'drizzle-orm';
import type Stripe from 'stripe';
import type { Database } from '../db/client';
import type { AppConfig } from '../config';
import {
  creditLedger,
  referralAttributions,
  subscriptions,
  userEmails,
  users,
  type CreditStatus,
} from '../db/schema/index';
import { badRequest } from '../lib/errors';
import type { EmailService } from './email.service';
import type { AuditService } from './audit.service';
import type { BillingService } from './billing.service';

export interface CreditDeps {
  db: Database;
  config: AppConfig;
  stripe: Stripe;
  email: EmailService;
  audit: AuditService;
  billing: BillingService;
}

const GOOD_STANDING = new Set(['active', 'trialing', 'past_due']);

export function createCreditService(deps: CreditDeps) {
  const { db, config, stripe, email, audit, billing } = deps;

  async function sumByStatus(userId: string, status: CreditStatus): Promise<number> {
    const [{ total } = { total: 0 }] = await db
      .select({ total: sql<number>`coalesce(sum(${creditLedger.amountCents}), 0)::int` })
      .from(creditLedger)
      .where(and(eq(creditLedger.userId, userId), eq(creditLedger.status, status)));
    return total;
  }

  async function applyToStripeBalance(userId: string, amountCents: number): Promise<void> {
    const customerId = await billing.getOrCreateCustomer(userId);
    // Negative balance transaction => credit applied to the next invoice.
    await stripe.customers.createBalanceTransaction(customerId, {
      amount: -Math.abs(amountCents),
      currency: config.currency,
      description: 'Referral credit',
    });
  }

  return {
    async balance(userId: string) {
      return {
        pendingCents: await sumByStatus(userId, 'pending'),
        payableCents: await sumByStatus(userId, 'payable'),
        paidCents: await sumByStatus(userId, 'paid'),
        currency: config.currency,
      };
    },

    /** Admin: grant a fixed credit (reason required). Applied to Stripe balance. */
    async grant(actorUserId: string, userId: string, amountCents: number, reason: string): Promise<void> {
      if (amountCents <= 0) throw badRequest('invalid_amount', 'Amount must be positive');
      if (!reason.trim()) throw badRequest('reason_required', 'A reason is required');
      const [row] = await db
        .insert(creditLedger)
        .values({
          userId,
          amountCents,
          currency: config.currency,
          type: 'admin_grant',
          status: 'payable',
          reason,
          actorUserId,
        })
        .returning({ id: creditLedger.id });
      await applyToStripeBalance(userId, amountCents);
      await db
        .update(creditLedger)
        .set({ status: 'paid', statusChangedAt: new Date() })
        .where(eq(creditLedger.id, row!.id));
      await audit.record({
        actorUserId,
        actorType: 'admin',
        action: 'credit.granted',
        targetType: 'user',
        targetId: userId,
        metadata: { amountCents, reason },
      });
    },

    /** Admin: revoke/negative-adjust (reason required). */
    async revoke(actorUserId: string, userId: string, amountCents: number, reason: string): Promise<void> {
      if (amountCents <= 0) throw badRequest('invalid_amount', 'Amount must be positive');
      if (!reason.trim()) throw badRequest('reason_required', 'A reason is required');
      await db.insert(creditLedger).values({
        userId,
        amountCents: -amountCents,
        currency: config.currency,
        type: 'admin_revoke',
        status: 'paid',
        reason,
        actorUserId,
      });
      await applyToStripeBalance(userId, -amountCents); // positive balance txn = debit
      await audit.record({
        actorUserId,
        actorType: 'admin',
        action: 'credit.revoked',
        targetType: 'user',
        targetId: userId,
        metadata: { amountCents, reason },
      });
    },

    /**
     * Maturation job body (daily). Pending referral credits past their hold
     * window: if the referred subscription is still in good standing, promote to
     * payable, apply to Stripe balance, mark paid. Otherwise void.
     */
    async matureCredits(now: Date = new Date()): Promise<{ applied: number; voided: number }> {
      const due = await db
        .select()
        .from(creditLedger)
        .where(
          and(
            eq(creditLedger.type, 'referral'),
            eq(creditLedger.status, 'pending'),
            sql`${creditLedger.holdUntil} is not null and ${creditLedger.holdUntil} <= ${now}`
          )
        );
      let applied = 0;
      let voided = 0;
      for (const credit of due) {
        const referredOk = credit.referralAttributionId
          ? await referredInGoodStanding(credit.referralAttributionId)
          : false;
        if (!referredOk) {
          await db
            .update(creditLedger)
            .set({ status: 'voided', reason: 'referred_not_in_good_standing', statusChangedAt: new Date() })
            .where(eq(creditLedger.id, credit.id));
          voided += 1;
          continue;
        }
        await db
          .update(creditLedger)
          .set({ status: 'payable', statusChangedAt: new Date() })
          .where(eq(creditLedger.id, credit.id));
        try {
          await applyToStripeBalance(credit.userId, credit.amountCents);
        } catch {
          // Leave as payable for the next run; do not lose the credit.
          continue;
        }
        await db
          .update(creditLedger)
          .set({ status: 'paid', statusChangedAt: new Date() })
          .where(eq(creditLedger.id, credit.id));
        applied += 1;
        const [primary] = await db
          .select({ email: userEmails.email, username: users.username })
          .from(userEmails)
          .innerJoin(users, eq(users.id, userEmails.userId))
          .where(and(eq(userEmails.userId, credit.userId), eq(userEmails.isPrimary, true)))
          .limit(1);
        if (primary) {
          await email.send(primary.email, 'credit-applied', {
            username: primary.username,
            amount: `$${(credit.amountCents / 100).toFixed(2)}`,
          });
        }
      }
      return { applied, voided };
    },
  };

  async function referredInGoodStanding(attributionId: string): Promise<boolean> {
    const [attr] = await db
      .select({ referredUserId: referralAttributions.referredUserId })
      .from(referralAttributions)
      .where(eq(referralAttributions.id, attributionId))
      .limit(1);
    if (!attr) return false;
    const subs = await db
      .select({ status: subscriptions.status })
      .from(subscriptions)
      .where(eq(subscriptions.userId, attr.referredUserId));
    return subs.some((s) => GOOD_STANDING.has(s.status));
  }
}

export type CreditService = ReturnType<typeof createCreditService>;
