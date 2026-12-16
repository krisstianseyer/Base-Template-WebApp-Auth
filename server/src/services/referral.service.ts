import { and, eq, sql, desc } from 'drizzle-orm';
import type { Database } from '../db/client';
import type { AppConfig } from '../config';
import {
  referralCodes,
  referralAttributions,
  referralProgramConfig,
  creditLedger,
  userEmails,
  users,
} from '../db/schema/index';
import { generateBase58 } from '../lib/crypto';
import { DAY } from '../lib/durations';
import { badRequest, isUniqueViolation } from '../lib/errors';
import type { EmailService } from './email.service';
import type { AuditService } from './audit.service';

export interface ReferralDeps {
  db: Database;
  config: AppConfig;
  email: EmailService;
  audit: AuditService;
}

export function createReferralService(deps: ReferralDeps) {
  const { db, config, email, audit } = deps;

  async function getConfig() {
    const [row] = await db.select().from(referralProgramConfig).limit(1);
    return row ?? null;
  }

  /** The single active referral code for a user, created on demand. */
  async function getOrCreateCode(userId: string): Promise<string> {
    const [existing] = await db
      .select({ code: referralCodes.code })
      .from(referralCodes)
      .where(and(eq(referralCodes.userId, userId), eq(referralCodes.active, true)))
      .limit(1);
    if (existing) return existing.code;
    return regenerateCode(userId);
  }

  /** Deactivates any prior code and issues a fresh unguessable one. */
  async function regenerateCode(userId: string): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generateBase58(10);
      try {
        const created = await db.transaction(async (tx) => {
          await tx
            .update(referralCodes)
            .set({ active: false })
            .where(and(eq(referralCodes.userId, userId), eq(referralCodes.active, true)));
          const [row] = await tx
            .insert(referralCodes)
            .values({ userId, code, active: true })
            .returning({ code: referralCodes.code });
          return row!.code;
        });
        await audit.record({
          actorUserId: userId,
          actorType: 'user',
          action: 'referral.code_generated',
          targetType: 'user',
          targetId: userId,
        });
        return created;
      } catch {
        // Unlikely code collision; retry.
      }
    }
    throw badRequest('code_generation_failed', 'Could not generate a referral code');
  }

  /** Resolves a referral code to its owner, or null. Used for /r/<code> capture. */
  async function resolveCode(code: string): Promise<{ codeId: string; referrerUserId: string } | null> {
    const [row] = await db
      .select({ id: referralCodes.id, userId: referralCodes.userId })
      .from(referralCodes)
      .where(and(eq(referralCodes.code, code), eq(referralCodes.active, true)))
      .limit(1);
    return row ? { codeId: row.id, referrerUserId: row.userId } : null;
  }

  async function sharesVerifiedEmail(a: string, b: string): Promise<boolean> {
    const rows = await db
      .select({ email: userEmails.email, userId: userEmails.userId })
      .from(userEmails)
      .where(and(eq(userEmails.isVerified, true), sql`${userEmails.userId} in (${a}, ${b})`));
    const seen = new Map<string, string>();
    for (const r of rows) {
      const prev = seen.get(r.email.toLowerCase());
      if (prev && prev !== r.userId) return true;
      seen.set(r.email.toLowerCase(), r.userId);
    }
    return false;
  }

  return {
    getConfig,
    getOrCreateCode,
    regenerateCode,
    resolveCode,

    /**
     * Records an attribution at signup. Fraud guards: self-referral and shared
     * verified email are rejected; the DB UNIQUE on referred_user_id blocks a
     * second attribution for the same account.
     */
    async attributeSignup(referredUserId: string, code: string | undefined): Promise<void> {
      if (!code) return;
      const resolved = await resolveCode(code);
      if (!resolved) return;
      if (resolved.referrerUserId === referredUserId) return; // self-referral
      if (await sharesVerifiedEmail(resolved.referrerUserId, referredUserId)) return;
      try {
        await db.insert(referralAttributions).values({
          referrerUserId: resolved.referrerUserId,
          referredUserId,
          referralCodeId: resolved.codeId,
          signedUpAt: new Date(),
          status: 'pending',
        });
      } catch (err) {
        // A duplicate attribution (UNIQUE on referred_user_id) is expected and
        // ignorable; anything else is a real failure and must not be swallowed.
        if (isUniqueViolation(err)) return;
        throw err;
      }
      await audit.record({
        actorUserId: referredUserId,
        actorType: 'user',
        action: 'referral.attributed',
        targetType: 'user',
        targetId: resolved.referrerUserId,
      });
    },

    /**
     * Called on a referred user's first qualifying paid invoice. Creates a
     * `pending` credit for the referrer with a hold window. Idempotent via the
     * ledger UNIQUE on referral_attribution_id.
     */
    async onQualifyingInvoice(referredUserId: string, planId: string): Promise<void> {
      const cfg = await getConfig();
      if (!cfg) return;
      if (!cfg.qualifyingPlanIds.includes(planId)) return;

      const [attr] = await db
        .select()
        .from(referralAttributions)
        .where(and(eq(referralAttributions.referredUserId, referredUserId), eq(referralAttributions.status, 'pending')))
        .limit(1);
      if (!attr) return;

      // Fraud guard runs here, not at signup: at signup the referred account has
      // no verified address yet, so the shared-email check could only ever
      // answer "no". This is the first point where both sides are verifiable.
      if (await sharesVerifiedEmail(attr.referrerUserId, referredUserId)) {
        await db
          .update(referralAttributions)
          .set({ status: 'voided' })
          .where(eq(referralAttributions.id, attr.id));
        await audit.record({
          actorUserId: attr.referrerUserId,
          actorType: 'system',
          action: 'referral.void_shared_email',
          targetType: 'referral_attribution',
          targetId: attr.id,
        });
        return;
      }

      // Caps are enforced inside one transaction that locks the program config
      // row: a count-then-insert outside a lock let two concurrent invoice.paid
      // events both pass the last slot.
      type Outcome = 'credited' | 'global_cap' | 'per_user_cap' | 'skip';
      let outcome: Outcome;
      try {
        outcome = await db.transaction(async (tx): Promise<Outcome> => {
          await tx.select({ id: referralProgramConfig.id }).from(referralProgramConfig).limit(1).for('update');

          const [fresh] = await tx
            .select({ status: referralAttributions.status })
            .from(referralAttributions)
            .where(eq(referralAttributions.id, attr.id))
            .limit(1);
          if (fresh?.status !== 'pending') return 'skip';

          // Global cap: total non-voided referral credits across the program.
          if (cfg.globalCap != null) {
            const [{ n } = { n: 0 }] = await tx
              .select({ n: sql<number>`count(*)::int` })
              .from(creditLedger)
              .where(and(eq(creditLedger.type, 'referral'), sql`${creditLedger.status} <> 'voided'`));
            if (n >= cfg.globalCap) {
              await tx
                .update(referralAttributions)
                .set({ status: 'qualified' })
                .where(eq(referralAttributions.id, attr.id));
              return 'global_cap';
            }
          }

          // Per-user cap: number of non-voided referral credits already earned.
          if (cfg.perUserCap != null) {
            const [{ n } = { n: 0 }] = await tx
              .select({ n: sql<number>`count(*)::int` })
              .from(creditLedger)
              .where(
                and(
                  eq(creditLedger.userId, attr.referrerUserId),
                  eq(creditLedger.type, 'referral'),
                  sql`${creditLedger.status} <> 'voided'`,
                ),
              );
            if (n >= cfg.perUserCap) {
              await tx
                .update(referralAttributions)
                .set({ status: 'qualified' })
                .where(eq(referralAttributions.id, attr.id));
              return 'per_user_cap';
            }
          }

          const holdUntil = new Date(Date.now() + cfg.holdDays * DAY);
          // Expiry starts when the hold ends: a credit that never became payable
          // can't expire before it matured.
          const expiresAt =
            cfg.creditExpiryDays != null
              ? new Date(holdUntil.getTime() + cfg.creditExpiryDays * DAY)
              : null;
          await tx.insert(creditLedger).values({
            userId: attr.referrerUserId,
            amountCents: cfg.creditAmountCents,
            currency: config.currency,
            type: 'referral',
            status: 'pending',
            holdUntil,
            expiresAt,
            referralAttributionId: attr.id,
          });
          await tx
            .update(referralAttributions)
            .set({ status: 'qualified' })
            .where(eq(referralAttributions.id, attr.id));
          return 'credited';
        });
      } catch (err) {
        if (isUniqueViolation(err)) return; // credit already exists for this attribution
        throw err;
      }

      if (outcome === 'skip' || outcome === 'per_user_cap') return;
      if (outcome === 'global_cap') {
        await audit.record({
          actorUserId: attr.referrerUserId,
          actorType: 'system',
          action: 'referral.global_cap_reached',
          targetType: 'referral_attribution',
          targetId: attr.id,
        });
        return;
      }

      const [primary] = await db
        .select({ email: userEmails.email })
        .from(userEmails)
        .where(and(eq(userEmails.userId, attr.referrerUserId), eq(userEmails.isPrimary, true)))
        .limit(1);
      if (primary) {
        await email.send(primary.email, 'referral-earned', {
          amountFormatted: `$${(cfg.creditAmountCents / 100).toFixed(2)}`,
        });
      }
      await audit.record({
        actorUserId: attr.referrerUserId,
        actorType: 'system',
        action: 'referral.credit_pending',
        targetType: 'referral_attribution',
        targetId: attr.id,
      });
    },

    /** Voids still-held pending credits earned FROM this referred user (refund/cancel/fail). */
    async voidPendingForReferred(referredUserId: string, reason: string): Promise<void> {
      const attrs = await db
        .select()
        .from(referralAttributions)
        .where(eq(referralAttributions.referredUserId, referredUserId));
      for (const attr of attrs) {
        const res = await db
          .update(creditLedger)
          .set({ status: 'voided', reason, statusChangedAt: new Date() })
          .where(
            and(
              eq(creditLedger.referralAttributionId, attr.id),
              eq(creditLedger.status, 'pending')
            )
          )
          .returning({ id: creditLedger.id });
        if (res.length) {
          await db
            .update(referralAttributions)
            .set({ status: 'voided' })
            .where(eq(referralAttributions.id, attr.id));
          await audit.record({
            actorType: 'system',
            action: 'referral.credit_voided',
            targetType: 'referral_attribution',
            targetId: attr.id,
            metadata: { reason },
          });
        }
      }
    },

    async summary(userId: string) {
      const code = await getOrCreateCode(userId);
      const attrs = await db
        .select()
        .from(referralAttributions)
        .where(eq(referralAttributions.referrerUserId, userId))
        .orderBy(desc(referralAttributions.createdAt));
      const cfg = await getConfig();
      return {
        code,
        shareUrl: `${config.APP_URL}/r/${code}`,
        attributions: attrs,
        // Everything marketing copy needs, so the landing page renders the live
        // programme instead of hard-coded percentages and amounts.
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
          currency: config.currency,
        },
        perk: { daysPerCredit: cfg?.perkDaysPerCredit ?? 0, planCode: cfg?.perkPlanCode ?? 'pro' },
      };
    },

    /** Admin: void/adjust an attribution (with reason). */
    async voidAttribution(actorUserId: string, attributionId: string, reason: string): Promise<void> {
      await db.transaction(async (tx) => {
        await tx
          .update(referralAttributions)
          .set({ status: 'voided' })
          .where(eq(referralAttributions.id, attributionId));
        await tx
          .update(creditLedger)
          .set({ status: 'voided', reason, statusChangedAt: new Date() })
          .where(and(eq(creditLedger.referralAttributionId, attributionId), sql`${creditLedger.status} in ('pending','payable')`));
      });
      await audit.record({
        actorUserId,
        actorType: 'admin',
        action: 'referral.attribution_voided',
        targetType: 'referral_attribution',
        targetId: attributionId,
        metadata: { reason },
      });
    },

    /** Admin: edit program rules (audit-logged). */
    async setProgramConfig(
      actorUserId: string,
      changes: Partial<{
        qualifyingPlanIds: string[];
        creditAmountCents: number;
        holdDays: number;
        perUserCap: number | null;
        globalCap: number | null;
        creditExpiryDays: number | null;
        stackingAllowed: boolean;
        refereeRewardCents: number;
        perkDaysPerCredit: number;
        perkPlanCode: 'free' | 'pro' | 'business';
      }>
    ): Promise<void> {
      const existing = await getConfig();
      if (!existing) {
        await db.insert(referralProgramConfig).values({ ...changes, updatedAt: new Date() });
      } else {
        await db
          .update(referralProgramConfig)
          .set({ ...changes, updatedAt: new Date() })
          .where(eq(referralProgramConfig.id, existing.id));
      }
      void users;
      await audit.record({
        actorUserId,
        actorType: 'admin',
        action: 'referral.config_updated',
        targetType: 'referral_program_config',
        targetId: existing?.id ?? null,
        metadata: changes,
      });
    },
  };
}

export type ReferralService = ReturnType<typeof createReferralService>;
