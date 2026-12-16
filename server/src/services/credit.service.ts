import { and, desc, eq, inArray, sql } from 'drizzle-orm';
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
import { isAccessActive, isStripeRow, STRIPE_GOOD_STATUS } from '../lib/subscription';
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

const GOOD_STANDING = STRIPE_GOOD_STATUS;
const PLAN_RANK: Record<string, number> = { free: 0, pro: 1, business: 2 };
const RANK_TO_CODE: PlanCode[] = ['free', 'pro', 'business'];
const DAY_MS = 24 * 60 * 60 * 1000;
// ponytail: 30-day month; switch to calendar-month arithmetic if precision matters
const COMP_PERIOD_MS = 30 * DAY_MS;
const COMP_TYPES = ['comp_grant', 'comp_burn', 'comp_revoke'] as const;

export function createCreditService(deps: CreditDeps) {
  const { db, config, stripe, email, audit, billing } = deps;

  async function sumByStatus(userId: string, status: CreditStatus, unexpiredOnly = false): Promise<number> {
    const conds = [eq(creditLedger.userId, userId), eq(creditLedger.status, status)];
    if (unexpiredOnly) {
      conds.push(
        sql`(${creditLedger.expiresAt} is null or ${creditLedger.expiresAt} > now())`,
      );
    }
    const [{ total } = { total: 0 }] = await db
      .select({ total: sql<number>`coalesce(sum(${creditLedger.amountCents}), 0)::int` })
      .from(creditLedger)
      .where(and(...conds));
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
      .select({
        code: plans.code,
        source: subscriptions.source,
        status: subscriptions.status,
        sid: subscriptions.stripeSubscriptionId,
      })
      .from(subscriptions)
      .innerJoin(plans, eq(subscriptions.planId, plans.id))
      .where(eq(subscriptions.userId, userId));
    return rows.some(
      (r) =>
        isStripeRow(r) &&
        r.sid != null &&
        GOOD_STANDING.has(r.status) &&
        (PLAN_RANK[r.code] ?? 0) >= minRank,
    );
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
        source: subscriptions.source,
        status: subscriptions.status,
        compedUntil: subscriptions.compedUntil,
      })
      .from(subscriptions)
      .innerJoin(plans, eq(subscriptions.planId, plans.id))
      .where(eq(subscriptions.userId, userId));
    let best = 0;
    for (const r of rows) {
      if (isAccessActive(r, now)) best = Math.max(best, PLAN_RANK[r.code] ?? 0);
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

  /**
   * Moves a *signed* amount onto the customer's Stripe balance: positive
   * credits the customer (applied to the next invoice), negative debits them.
   * Stripe takes the opposite sign, so the transaction amount is negated.
   * `idempotencyKey` is derived from the ledger row, so a retried call can
   * never move money twice.
   */
  async function applyToStripeBalance(userId: string, creditCents: number, idempotencyKey: string): Promise<void> {
    if (creditCents === 0) return;
    const customerId = await billing.getOrCreateCustomer(userId);
    await stripe.customers.createBalanceTransaction(
      customerId,
      {
        amount: -creditCents,
        currency: config.currency,
        description: creditCents > 0 ? 'Account credit' : 'Credit revoked',
      },
      { idempotencyKey },
    );
  }

  return {
    async balance(userId: string) {
      return {
        pendingCents: await sumByStatus(userId, 'pending'),
        payableCents: await sumByStatus(userId, 'payable', true),
        paidCents: await sumByStatus(userId, 'paid'),
        currency: config.currency,
      };
    },

    /** Newest-first ledger rows for the signed-in user's credit history page. */
    async ledger(userId: string, limit = 50) {
      const rows = await db
        .select()
        .from(creditLedger)
        .where(eq(creditLedger.userId, userId))
        .orderBy(desc(creditLedger.createdAt))
        .limit(limit);
      return rows.map((row) => ({
        id: row.id,
        amountCents: row.amountCents,
        currency: row.currency,
        type: row.type,
        status: row.status,
        holdUntil: row.holdUntil?.toISOString() ?? null,
        expiresAt: row.expiresAt?.toISOString() ?? null,
        reason: row.reason,
        createdAt: row.createdAt.toISOString(),
      }));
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
      try {
        await applyToStripeBalance(userId, amountCents, `credit-grant-${row!.id}`);
      } catch (err) {
        // Never leave a usable-looking credit behind when Stripe refused it.
        await db
          .update(creditLedger)
          .set({ status: 'voided', statusChangedAt: new Date() })
          .where(eq(creditLedger.id, row!.id));
        throw err;
      }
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
      // Inserted `voided` so a failed Stripe debit is invisible in balances;
      // flipped to `paid` only after the balance transaction succeeds.
      const [row] = await db
        .insert(creditLedger)
        .values({
          userId,
          amountCents: -amountCents,
          currency: config.currency,
          type: 'admin_revoke',
          status: 'voided',
          reason,
          actorUserId,
        })
        .returning({ id: creditLedger.id });
      await applyToStripeBalance(userId, -amountCents, `credit-revoke-${row!.id}`);
      await db
        .update(creditLedger)
        .set({ status: 'paid', statusChangedAt: new Date() })
        .where(eq(creditLedger.id, row!.id));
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

      // A per-user row lock serializes comp grants: select-then-insert on
      // `source = 'credit_comp'` otherwise creates duplicate rows under load.
      await db.transaction(async (tx) => {
        await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
        await tx.insert(creditLedger).values({
          userId,
          amountCents,
          currency: config.currency,
          type: 'comp_grant',
          status: 'paid',
          reason,
          actorUserId,
        });

        // Point the credit-funded comp row at the chosen plan. A Stripe row and an
        // admin-comp row are separate; only `credit_comp` rows are burnable.
        const [existing] = await tx
          .select()
          .from(subscriptions)
          .where(and(eq(subscriptions.userId, userId), eq(subscriptions.source, 'credit_comp')))
          .limit(1);
        if (existing) {
          await tx
            .update(subscriptions)
            .set({ planId: plan.id, status: 'comped' })
            .where(eq(subscriptions.id, existing.id));
        } else {
          await tx
            .insert(subscriptions)
            .values({ userId, planId: plan.id, source: 'credit_comp', status: 'comped' });
        }
      });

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
            eq(subscriptions.source, 'credit_comp'),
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

        // The daily job and the post-grant burn can run at once. Lock the row and
        // re-check every precondition inside the transaction so one period is
        // never charged twice.
        const outcome = await db.transaction(async (tx) => {
          const [locked] = await tx
            .select({ sub: subscriptions, plan: plans })
            .from(subscriptions)
            .innerJoin(plans, eq(subscriptions.planId, plans.id))
            .where(eq(subscriptions.id, sub.id))
            .limit(1)
            .for('update');
          const current = locked?.sub;
          if (!current || current.status !== 'comped') return null;
          if (current.compedUntil && current.compedUntil.getTime() > now.getTime() + DAY_MS) return null;

          const [{ total } = { total: 0 }] = await tx
            .select({ total: sql<number>`coalesce(sum(${creditLedger.amountCents}), 0)::int` })
            .from(creditLedger)
            .where(and(eq(creditLedger.userId, current.userId), inArray(creditLedger.type, [...COMP_TYPES])));
          const balance = total;

          if (balance < price) {
            // Exhausted. Once the covered period has passed, close the comp out:
            // flipping the row off 'comped' both ends it and dedupes this email
            // (the burn loop only scans 'comped' rows). A later grant re-activates.
            if (current.compedUntil && current.compedUntil.getTime() <= now.getTime()) {
              await tx.update(subscriptions).set({ status: 'canceled' }).where(eq(subscriptions.id, current.id));
              return { kind: 'ended' as const, userId: current.userId, planName: locked.plan.name };
            }
            return null;
          }

          const base = current.compedUntil && current.compedUntil.getTime() > now.getTime() ? current.compedUntil : now;
          const until = new Date(base.getTime() + COMP_PERIOD_MS);
          await tx.insert(creditLedger).values({
            userId: current.userId,
            amountCents: -price,
            currency: config.currency,
            type: 'comp_burn',
            status: 'paid',
            reason: 'monthly_comp_burn',
          });
          await tx
            .update(subscriptions)
            .set({ status: 'comped', compedUntil: until })
            .where(eq(subscriptions.id, current.id));
          return { kind: 'burned' as const, userId: current.userId, planName: locked.plan.name, balance, until };
        });

        if (!outcome) continue;
        if (outcome.kind === 'ended') {
          const primary = await primaryRecipient(outcome.userId);
          if (primary) {
            await email.send(primary.email, 'comp-ended', {
              username: primary.username,
              planName: outcome.planName,
              upgradeUrl: `${config.APP_URL}/#pricing`,
            });
          }
          continue;
        }

        burned += 1;
        // ponytail: warn at the start of the final covered period instead of exactly -7d — no new column, no dedupe
        if (outcome.balance - price < price) {
          const primary = await primaryRecipient(outcome.userId);
          if (primary) {
            await email.send(primary.email, 'comp-ending', {
              username: primary.username,
              planName: outcome.planName,
              endsOn: outcome.until.toISOString().slice(0, 10),
              upgradeUrl: `${config.APP_URL}/#pricing`,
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
      // Expired payable credits are unclaimable; retire them before the pass so
      // balance, redemption and Stripe application all agree.
      const expired = await db
        .update(creditLedger)
        .set({ status: 'voided', reason: 'expired', statusChangedAt: new Date() })
        .where(
          and(
            eq(creditLedger.type, 'referral'),
            eq(creditLedger.status, 'payable'),
            sql`${creditLedger.expiresAt} is not null and ${creditLedger.expiresAt} <= ${now}`,
          ),
        )
        .returning({ id: creditLedger.id });
      const due = await db
        .select()
        .from(creditLedger)
        .where(
          and(
            eq(creditLedger.type, 'referral'),
            eq(creditLedger.status, 'pending'),
            sql`${creditLedger.holdUntil} is not null and ${creditLedger.holdUntil} <= ${now}`,
          )
        );
      let applied = 0;
      let voided = expired.length;
      for (const credit of due) {
        if (credit.expiresAt && credit.expiresAt.getTime() <= now.getTime()) {
          await db
            .update(creditLedger)
            .set({ status: 'voided', reason: 'expired', statusChangedAt: new Date() })
            .where(eq(creditLedger.id, credit.id));
          voided += 1;
          continue;
        }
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
          await applyToStripeBalance(credit.userId, credit.amountCents, `credit-apply-${credit.id}`);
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
        .where(and(eq(creditLedger.userId, userId), eq(creditLedger.type, 'referral'), eq(creditLedger.status, 'payable'), sql`(${creditLedger.expiresAt} is null or ${creditLedger.expiresAt} > now())`));
      for (const row of rows) {
        try {
          await applyToStripeBalance(userId, row.amountCents, `credit-apply-${row.id}`);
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

      // Read the payable set under row locks and claim it in the same
      // transaction: two concurrent redemptions used to read the same rows and
      // each extend the comp, granting double days.
      const result = await db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(creditLedger)
          .where(and(eq(creditLedger.userId, userId), eq(creditLedger.type, 'referral'), eq(creditLedger.status, 'payable'), sql`(${creditLedger.expiresAt} is null or ${creditLedger.expiresAt} > now())`))
          .for('update');
        if (!rows.length) throw badRequest('nothing_to_redeem', 'No banked credits to redeem');

        const [plan] = await tx.select().from(plans).where(eq(plans.code, cfg.perkPlanCode)).limit(1);
        if (!plan) throw badRequest('perk_plan_missing', 'Perk plan is not configured');

        const claimed = await tx
          .update(creditLedger)
          .set({ status: 'paid', reason: 'perk_redemption', statusChangedAt: new Date() })
          .where(and(inArray(creditLedger.id, rows.map((r) => r.id)), eq(creditLedger.status, 'payable')))
          .returning({ id: creditLedger.id });
        if (claimed.length !== rows.length) {
          throw badRequest('redemption_conflict', 'These credits changed while redeeming; try again');
        }

        const days = rows.length * cfg.perkDaysPerCredit;
        const [existing] = await tx
          .select()
          .from(subscriptions)
          .where(and(eq(subscriptions.userId, userId), eq(subscriptions.source, 'perk')))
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
            source: 'perk',
            status: 'comped',
            compedUntil: until,
          });
        }
        return { days, until, planCode: plan.code, ids: rows.map((r) => r.id) };
      });

      await audit.record({
        actorUserId: userId,
        actorType: 'user',
        action: 'referral.perk_redeemed',
        targetType: 'user',
        targetId: userId,
        metadata: { days: result.days, creditIds: result.ids },
      });

      return { days: result.days, compedUntil: result.until, planCode: result.planCode };
    },
  };

  async function hasPayingSubscription(userId: string): Promise<boolean> {
    const subs = await db
      .select({
        status: subscriptions.status,
        source: subscriptions.source,
        stripeSubscriptionId: subscriptions.stripeSubscriptionId,
      })
      .from(subscriptions)
      .where(eq(subscriptions.userId, userId));
    return subs.some(
      (s) =>
        isStripeRow(s) &&
        s.stripeSubscriptionId != null &&
        STRIPE_GOOD_STATUS.has(s.status),
    );
  }

  async function referredInGoodStanding(attributionId: string): Promise<boolean> {
    const [attr] = await db
      .select({ referredUserId: referralAttributions.referredUserId })
      .from(referralAttributions)
      .where(eq(referralAttributions.id, attributionId))
      .limit(1);
    if (!attr) return false;
    const subs = await db
      .select({ status: subscriptions.status, source: subscriptions.source })
      .from(subscriptions)
      .where(eq(subscriptions.userId, attr.referredUserId));
    // Only revenue counts: a comped account did not produce the payment the
    // referral reward is meant to share.
    return subs.some((s) => isStripeRow(s) && STRIPE_GOOD_STATUS.has(s.status));
  }
}

export type CreditService = ReturnType<typeof createCreditService>;
