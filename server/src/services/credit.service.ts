import { and, eq, inArray, sql } from 'drizzle-orm';
import type Stripe from 'stripe';
import type { Database } from '../db/client';
import type { AppConfig } from '../config';
import {
  creditLedger,
  referralAttributions,
  referralProgramConfig,
  subscriptions,
  plans,
  userEmails,
  users,
  type CreditStatus,
  type PlanCode,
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
const PLAN_RANK: Record<string, number> = { free: 0, pro: 1, business: 2 };
const RANK_TO_CODE: PlanCode[] = ['free', 'pro', 'business'];
const DAY_MS = 24 * 60 * 60 * 1000;
// ponytail: 30-day month; switch to calendar-month arithmetic if precision matters
const COMP_PERIOD_MS = 30 * DAY_MS;
const COMP_TYPES = ['comp_grant', 'comp_burn', 'comp_revoke'] as const;

export function createCreditService(deps: CreditDeps) {
  const { db, config, stripe, email, audit, billing } = deps;

  async function sumByStatus(userId: string, status: CreditStatus): Promise<number> {
    const [{ total } = { total: 0 }] = await db
      .select({ total: sql<number>`coalesce(sum(${creditLedger.amountCents}), 0)::int` })
      .from(creditLedger)
      .where(and(eq(creditLedger.userId, userId), eq(creditLedger.status, status)));
    return total;
  }

  /** Net internal comp balance: grants minus burns/revokes. */
  async function compBalance(userId: string): Promise<number> {
    const [{ total } = { total: 0 }] = await db
      .select({ total: sql<number>`coalesce(sum(${creditLedger.amountCents}), 0)::int` })
      .from(creditLedger)
      .where(and(eq(creditLedger.userId, userId), inArray(creditLedger.type, [...COMP_TYPES])));
    return total;
  }

  /** True when a real (Stripe-paid) subscription already covers at least this plan rank. */
  async function payingCoversRank(userId: string, minRank: number): Promise<boolean> {
    const rows = await db
      .select({ code: plans.code, status: subscriptions.status, sid: subscriptions.stripeSubscriptionId })
      .from(subscriptions)
      .innerJoin(plans, eq(subscriptions.planId, plans.id))
      .where(eq(subscriptions.userId, userId));
    return rows.some((r) => r.sid != null && GOOD_STANDING.has(r.status) && (PLAN_RANK[r.code] ?? 0) >= minRank);
  }

  /**
   * Default plan for a comp grant when the admin didn't pick one: the user's
   * current effective paid plan (Stripe or active comp), else the first paid
   * tier — a grant stretches furthest there and top-ups never switch tiers.
   */
  async function deriveCompPlan(userId: string): Promise<PlanCode> {
    const now = new Date();
    const rows = await db
      .select({
        code: plans.code,
        status: subscriptions.status,
        sid: subscriptions.stripeSubscriptionId,
        compedUntil: subscriptions.compedUntil,
      })
      .from(subscriptions)
      .innerJoin(plans, eq(subscriptions.planId, plans.id))
      .where(eq(subscriptions.userId, userId));
    let best = 0;
    for (const r of rows) {
      const active =
        r.sid != null
          ? GOOD_STANDING.has(r.status)
          : r.status === 'comped' && r.compedUntil != null && r.compedUntil > now;
      if (active) best = Math.max(best, PLAN_RANK[r.code] ?? 0);
    }
    return best > 0 ? RANK_TO_CODE[best]! : 'pro';
  }

  async function primaryRecipient(userId: string): Promise<{ email: string; username: string } | undefined> {
    const [row] = await db
      .select({ email: userEmails.email, username: users.username })
      .from(userEmails)
      .innerJoin(users, eq(users.id, userEmails.userId))
      .where(and(eq(userEmails.userId, userId), eq(userEmails.isPrimary, true)))
      .limit(1);
    return row;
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

    compBalance,

    /**
     * Admin: grant an internal comp balance that funds full access to a paid
     * plan. No Stripe involvement — a monthly burn deducts the plan price and
     * extends the comped subscription while the balance covers it.
     */
    async grantComp(actorUserId: string, userId: string, amountCents: number, planCode: PlanCode | undefined, reason: string): Promise<void> {
      if (amountCents <= 0) throw badRequest('invalid_amount', 'Amount must be positive');
      if (!reason.trim()) throw badRequest('reason_required', 'A reason is required');
      if (planCode === 'free') throw badRequest('invalid_plan', 'Comp credits require a paid plan');
      const code = planCode ?? (await deriveCompPlan(userId));
      const [plan] = await db.select().from(plans).where(eq(plans.code, code)).limit(1);
      if (!plan || plan.priceCents == null || plan.priceCents <= 0)
        throw badRequest('invalid_plan', 'Plan has no price configured');

      await db.insert(creditLedger).values({
        userId,
        amountCents,
        currency: config.currency,
        type: 'comp_grant',
        status: 'paid',
        reason,
        actorUserId,
      });

      // Point the internal (non-Stripe) subscription row at the chosen plan.
      const [existing] = await db
        .select()
        .from(subscriptions)
        .where(and(eq(subscriptions.userId, userId), sql`${subscriptions.stripeSubscriptionId} is null`))
        .limit(1);
      if (existing) {
        await db
          .update(subscriptions)
          .set({ planId: plan.id, status: 'comped' })
          .where(eq(subscriptions.id, existing.id));
      } else {
        await db.insert(subscriptions).values({ userId, planId: plan.id, status: 'comped' });
      }

      await this.burnComp(new Date(), userId);
      await audit.record({
        actorUserId,
        actorType: 'admin',
        action: 'credit.comp_granted',
        targetType: 'user',
        targetId: userId,
        metadata: { amountCents, planCode: code, reason },
      });
    },

    /** Admin: reduce a comp balance (reason required). Already-burned periods are not clawed back. */
    async revokeComp(actorUserId: string, userId: string, amountCents: number, reason: string): Promise<void> {
      if (amountCents <= 0) throw badRequest('invalid_amount', 'Amount must be positive');
      if (!reason.trim()) throw badRequest('reason_required', 'A reason is required');
      await db.insert(creditLedger).values({
        userId,
        amountCents: -amountCents,
        currency: config.currency,
        type: 'comp_revoke',
        status: 'paid',
        reason,
        actorUserId,
      });
      await audit.record({
        actorUserId,
        actorType: 'admin',
        action: 'credit.comp_revoked',
        targetType: 'user',
        targetId: userId,
        metadata: { amountCents, reason },
      });
    },

    /**
     * Comp-burn job body (daily; also run for one user right after a grant).
     * For each comped subscription whose covered period is ending: deduct one
     * plan price from the comp balance and extend `compedUntil` 30 days. When
     * the remaining balance no longer covers another period, warn by email;
     * once `compedUntil` passes, mark the row canceled and email that access
     * ended (`currentPlanCode` already treats it as free at that point).
     */
    async burnComp(now: Date = new Date(), onlyUserId?: string): Promise<{ burned: number }> {
      const rows = await db
        .select({ sub: subscriptions, plan: plans })
        .from(subscriptions)
        .innerJoin(plans, eq(subscriptions.planId, plans.id))
        .where(
          and(
            sql`${subscriptions.stripeSubscriptionId} is null`,
            eq(subscriptions.status, 'comped'),
            ...(onlyUserId ? [eq(subscriptions.userId, onlyUserId)] : [])
          )
        );
      let burned = 0;
      for (const { sub, plan } of rows) {
        const price = plan.priceCents ?? 0;
        if (price <= 0) continue;
        // Current period still covered (with a day of slack for the daily job).
        if (sub.compedUntil && sub.compedUntil.getTime() > now.getTime() + DAY_MS) continue;
        // A real paid subscription of equal/higher rank covers access; bank the balance.
        if (await payingCoversRank(sub.userId, PLAN_RANK[plan.code] ?? 0)) continue;
        const balance = await compBalance(sub.userId);
        if (balance < price) {
          // Exhausted. Once the covered period has passed, close the comp out:
          // flipping the row off 'comped' both ends it and dedupes this email
          // (the burn loop only scans 'comped' rows). A later grant re-activates.
          if (sub.compedUntil && sub.compedUntil.getTime() <= now.getTime()) {
            await db.update(subscriptions).set({ status: 'canceled' }).where(eq(subscriptions.id, sub.id));
            const primary = await primaryRecipient(sub.userId);
            if (primary) {
              await email.send(primary.email, 'comp-ended', {
                username: primary.username,
                planName: plan.name,
                upgradeUrl: `${config.APP_URL}/pricing`,
              });
            }
          }
          continue;
        }

        const base = sub.compedUntil && sub.compedUntil.getTime() > now.getTime() ? sub.compedUntil : now;
        const until = new Date(base.getTime() + COMP_PERIOD_MS);
        await db.transaction(async (tx) => {
          await tx.insert(creditLedger).values({
            userId: sub.userId,
            amountCents: -price,
            currency: config.currency,
            type: 'comp_burn',
            status: 'paid',
            reason: 'monthly_comp_burn',
          });
          await tx
            .update(subscriptions)
            .set({ status: 'comped', compedUntil: until })
            .where(eq(subscriptions.id, sub.id));
        });
        burned += 1;

        // ponytail: warn at the start of the final covered period instead of exactly -7d — no new column, no dedupe
        if (balance - price < price) {
          const primary = await primaryRecipient(sub.userId);
          if (primary) {
            await email.send(primary.email, 'comp-ending', {
              username: primary.username,
              planName: plan.name,
              endsOn: until.toISOString().slice(0, 10),
              upgradeUrl: `${config.APP_URL}/pricing`,
            });
          }
        }
      }
      return { burned };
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

        const [primary] = await db
          .select({ email: userEmails.email, username: users.username })
          .from(userEmails)
          .innerJoin(users, eq(users.id, userEmails.userId))
          .where(and(eq(userEmails.userId, credit.userId), eq(userEmails.isPrimary, true)))
          .limit(1);

        // Free-tier / comped-only referrers: bank the credit instead of pushing
        // it onto an invisible Stripe balance they may never use.
        if (!(await hasPayingSubscription(credit.userId))) {
          if (primary) {
            await email.send(primary.email, 'credit-available', {
              username: primary.username,
              amount: `$${(credit.amountCents / 100).toFixed(2)}`,
            });
          }
          continue;
        }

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
        if (primary) {
          await email.send(primary.email, 'credit-applied', {
            username: primary.username,
            amount: `$${(credit.amountCents / 100).toFixed(2)}`,
          });
        }
      }
      return { applied, voided };
    },

    /** Pushes any banked (payable) referral credits to Stripe balance; called when a user starts checkout. */
    async applyPayable(userId: string): Promise<void> {
      const rows = await db
        .select()
        .from(creditLedger)
        .where(and(eq(creditLedger.userId, userId), eq(creditLedger.type, 'referral'), eq(creditLedger.status, 'payable')));
      for (const row of rows) {
        try {
          await applyToStripeBalance(userId, row.amountCents);
        } catch {
          continue; // leave payable; do not lose the credit
        }
        await db
          .update(creditLedger)
          .set({ status: 'paid', statusChangedAt: new Date() })
          .where(eq(creditLedger.id, row.id));
      }
    },

    /** Redeems all banked referral credits as comped days of the configured perk plan. */
    async redeemPerk(userId: string): Promise<{ days: number; compedUntil: Date; planCode: string }> {
      const [cfg] = await db.select().from(referralProgramConfig).limit(1);
      if (!cfg || cfg.perkDaysPerCredit <= 0) throw badRequest('perk_disabled', 'Perk redemption is not enabled');

      const rows = await db
        .select()
        .from(creditLedger)
        .where(and(eq(creditLedger.userId, userId), eq(creditLedger.type, 'referral'), eq(creditLedger.status, 'payable')));
      if (!rows.length) throw badRequest('nothing_to_redeem', 'No banked credits to redeem');

      const [plan] = await db.select().from(plans).where(eq(plans.code, cfg.perkPlanCode)).limit(1);
      if (!plan) throw badRequest('perk_plan_missing', 'Perk plan is not configured');

      const days = rows.length * cfg.perkDaysPerCredit;
      const compedUntil = await db.transaction(async (tx) => {
        await tx
          .update(creditLedger)
          .set({ status: 'paid', reason: 'perk_redemption', statusChangedAt: new Date() })
          .where(inArray(creditLedger.id, rows.map((r) => r.id)));

        const [existing] = await tx
          .select()
          .from(subscriptions)
          .where(and(eq(subscriptions.userId, userId), sql`${subscriptions.stripeSubscriptionId} is null`))
          .limit(1);
        const base = existing?.compedUntil && existing.compedUntil.getTime() > Date.now() ? existing.compedUntil : new Date();
        const until = new Date(base.getTime() + days * 24 * 60 * 60 * 1000);

        if (existing) {
          await tx
            .update(subscriptions)
            .set({ status: 'comped', compedUntil: until, planId: plan.id })
            .where(eq(subscriptions.id, existing.id));
        } else {
          await tx.insert(subscriptions).values({
            userId,
            planId: plan.id,
            status: 'comped',
            compedUntil: until,
          });
        }
        return until;
      });

      await audit.record({
        actorUserId: userId,
        actorType: 'user',
        action: 'referral.perk_redeemed',
        targetType: 'user',
        targetId: userId,
        metadata: { days, creditIds: rows.map((r) => r.id) },
      });

      return { days, compedUntil, planCode: plan.code };
    },
  };

  async function hasPayingSubscription(userId: string): Promise<boolean> {
    const subs = await db
      .select({ status: subscriptions.status, stripeSubscriptionId: subscriptions.stripeSubscriptionId })
      .from(subscriptions)
      .where(eq(subscriptions.userId, userId));
    return subs.some((s) => s.stripeSubscriptionId != null && GOOD_STANDING.has(s.status));
  }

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
