import { and, lt, or, sql } from 'drizzle-orm';
import type { Database } from '../db/client';
import {
  emailOtpCodes,
  emailVerificationTokens,
  mfaPendingTokens,
  passwordResetThrottle,
  passwordResetTokens,
  sessions,
  stripeWebhookEvents,
} from '../db/schema/index';
import { DAY } from '../lib/durations';
import type { SettingsService } from './settings.service';

export interface RetentionResult {
  sessions: number;
  mfaPending: number;
  emailOtp: number;
  verificationTokens: number;
  resetTokens: number;
  resetThrottle: number;
  webhookEvents: number;
}

export interface RetentionDeps {
  db: Database;
  settings: SettingsService;
}

/**
 * Daily housekeeping. Every table that only exists for an active session or an
 * unused token grows forever without this, and the webhook event table stores a
 * full Stripe payload per event.
 *
 * Windows are admin-tunable settings; `audit_log` is deliberately never pruned.
 */
export function createRetentionService({ db, settings }: RetentionDeps) {
  return {
    async run(now: Date = new Date()): Promise<RetentionResult> {
      const [sessionDays, tokenDays, webhookDays] = await Promise.all([
        settings.get('session_retention_days'),
        settings.get('token_retention_days'),
        settings.get('webhook_retention_days'),
      ]);
      const sessionCut = new Date(now.getTime() - sessionDays * DAY);
      const tokenCut = new Date(now.getTime() - tokenDays * DAY);
      const webhookCut = new Date(now.getTime() - webhookDays * DAY);

      const deletedSessions = await db
        .delete(sessions)
        .where(or(lt(sessions.expiresAt, sessionCut), lt(sessions.revokedAt, sessionCut)))
        .returning({ id: sessions.id });

      // Pending MFA challenges are single-use; keep a small tail past expiry for
      // debugging, then drop them.
      const deletedPending = await db
        .delete(mfaPendingTokens)
        .where(
          or(
            lt(mfaPendingTokens.expiresAt, tokenCut),
            and(sql`${mfaPendingTokens.consumedAt} is not null`, lt(mfaPendingTokens.consumedAt, tokenCut)),
          ),
        )
        .returning({ id: mfaPendingTokens.id });

      const deletedOtp = await db
        .delete(emailOtpCodes)
        .where(lt(emailOtpCodes.expiresAt, tokenCut))
        .returning({ id: emailOtpCodes.id });

      const deletedVerification = await db
        .delete(emailVerificationTokens)
        .where(lt(emailVerificationTokens.expiresAt, tokenCut))
        .returning({ id: emailVerificationTokens.id });

      const deletedResets = await db
        .delete(passwordResetTokens)
        .where(lt(passwordResetTokens.expiresAt, tokenCut))
        .returning({ id: passwordResetTokens.id });

      const deletedThrottle = await db
        .delete(passwordResetThrottle)
        .where(lt(passwordResetThrottle.windowStart, new Date(now.getTime() - DAY)))
        .returning({ id: passwordResetThrottle.id });

      const deletedWebhooks = await db
        .delete(stripeWebhookEvents)
        .where(lt(stripeWebhookEvents.createdAt, webhookCut))
        .returning({ id: stripeWebhookEvents.id });

      return {
        sessions: deletedSessions.length,
        mfaPending: deletedPending.length,
        emailOtp: deletedOtp.length,
        verificationTokens: deletedVerification.length,
        resetTokens: deletedResets.length,
        resetThrottle: deletedThrottle.length,
        webhookEvents: deletedWebhooks.length,
      };
    },
  };
}

export type RetentionService = ReturnType<typeof createRetentionService>;
