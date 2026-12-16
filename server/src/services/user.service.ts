import { and, eq, gt, ne, sql } from 'drizzle-orm';
import type { Stripe } from 'stripe';
import type { Database } from '../db/client';
import type { AppConfig } from '../config';
import {
  users,
  userEmails,
  usernameHistory,
  mfaEnrollments,
  webauthnCredentials,
  recoveryCodes,
  emailOtpCodes,
  emailVerificationTokens,
  subscriptions,
  stripeCustomers,
  mfaPendingTokens,
  sessions,
} from '../db/schema/index';
import { hashPassword, verifyPassword } from '../lib/password';
import { STRIPE_GOOD_STATUS } from '../lib/subscription';
import { isPasswordBreached } from '../lib/password-breach';
import { generateToken, hashToken } from '../lib/crypto';
import { badRequest, conflict, isUniqueViolation, notFound } from '../lib/errors';
import { DAY, LIFETIMES } from '../lib/durations';
import type { EmailService } from './email.service';
import type { AuditService } from './audit.service';
import type { SessionService } from './session.service';
import type { SettingsService } from './settings.service';
import type { AuthService } from './auth.service';
import type { FastifyBaseLogger } from 'fastify';

export interface UserDeps {
  db: Database;
  config: AppConfig;
  stripe: Stripe;
  email: EmailService;
  audit: AuditService;
  session: SessionService;
  settings: SettingsService;
  auth: AuthService;
  log: FastifyBaseLogger;
}

// ponytail: flat cap, not a plan-tier setting — nobody legitimately needs more.
const MAX_EMAILS_PER_USER = 5;

export function createUserService(deps: UserDeps) {
  const { db, config, stripe, email, audit, session, settings, auth, log } = deps;

  async function listEmails(userId: string) {
    return db
      .select()
      .from(userEmails)
      .where(eq(userEmails.userId, userId))
      .orderBy(userEmails.createdAt);
  }

  return {
    listEmails,

    /** Add a secondary email (unverified) and send a verification link. */
    async addEmail(userId: string, username: string, rawEmail: string): Promise<{ id: string }> {
      const emailNorm = rawEmail.toLowerCase();
      // Generic failure whether taken by this user or verified elsewhere.
      const genericFail = () => conflict('email_unavailable', 'That email cannot be added');

      // Each add sends mail to an address the account holder chose, so an
      // uncapped list turns the account into a free relay for spamming third
      // parties. The cap bounds it; the per-route rate limit bounds the speed.
      const [{ count: emailCount } = { count: 0 }] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(userEmails)
        .where(eq(userEmails.userId, userId));
      if (emailCount >= MAX_EMAILS_PER_USER) {
        throw badRequest('email_limit', `At most ${MAX_EMAILS_PER_USER} emails per account`);
      }

      const mine = await db
        .select({ id: userEmails.id, isVerified: userEmails.isVerified })
        .from(userEmails)
        .where(and(eq(userEmails.userId, userId), eq(userEmails.email, emailNorm)))
        .limit(1);
      if (mine.length) throw genericFail();

      const verifiedElsewhere = await db
        .select({ id: userEmails.id })
        .from(userEmails)
        .where(and(eq(userEmails.email, emailNorm), eq(userEmails.isVerified, true)))
        .limit(1);
      if (verifiedElsewhere.length) throw genericFail();

      void username;
      let created: { id: string };
      try {
        const [ue] = await db
          .insert(userEmails)
          .values({ userId, email: emailNorm, isPrimary: false, isVerified: false })
          .returning({ id: userEmails.id });
        created = { id: ue!.id };
      } catch (err) {
        if (isUniqueViolation(err)) throw genericFail();
        throw err;
      }
      const token = generateToken(32);
      await db.insert(emailVerificationTokens).values({
        userEmailId: created.id,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + LIFETIMES.emailVerification),
      });
      await email.send(emailNorm, 'new-email-added', {
        email: emailNorm,
        url: `${deps.config.APP_URL}/verify-email?token=${token}`,
      });
      // Also tell the existing primary. Notifying only the new address means the
      // account owner never learns an attacker-controlled address was attached —
      // and that address is a password-reset destination.
      const [primary] = await db
        .select({ email: userEmails.email })
        .from(userEmails)
        .where(and(eq(userEmails.userId, userId), eq(userEmails.isPrimary, true)))
        .limit(1);
      if (primary && primary.email !== emailNorm) {
        await email.send(primary.email, 'new-email-added', { email: emailNorm });
      }
      await audit.record({
        actorUserId: userId,
        actorType: 'user',
        action: 'email.added',
        targetType: 'user_email',
        targetId: created.id,
      });
      return created;
    },

    /** Remove a secondary email. Never the primary or the last verified one. */
    async removeEmail(userId: string, emailId: string): Promise<void> {
      const [target] = await db
        .select()
        .from(userEmails)
        .where(and(eq(userEmails.id, emailId), eq(userEmails.userId, userId)))
        .limit(1);
      if (!target) throw notFound('Email not found');
      if (target.isPrimary) throw badRequest('cannot_remove_primary', 'Cannot remove the primary email');
      if (target.isVerified) {
        const verified = await db
          .select({ id: userEmails.id })
          .from(userEmails)
          .where(and(eq(userEmails.userId, userId), eq(userEmails.isVerified, true)));
        if (verified.length <= 1) {
          throw badRequest('cannot_remove_last_verified', 'Cannot remove the last verified email');
        }
      }
      await db.delete(userEmails).where(eq(userEmails.id, emailId));
      await audit.record({
        actorUserId: userId,
        actorType: 'user',
        action: 'email.removed',
        targetType: 'user_email',
        targetId: emailId,
      });
    },

    /** Promote a verified email to primary. Requires step-up at the route. */
    async setPrimaryEmail(userId: string, emailId: string): Promise<void> {
      const [target] = await db
        .select()
        .from(userEmails)
        .where(and(eq(userEmails.id, emailId), eq(userEmails.userId, userId)))
        .limit(1);
      if (!target) throw notFound('Email not found');
      if (!target.isVerified) throw badRequest('email_not_verified', 'Only a verified email can be primary');
      if (target.isPrimary) return;
      await db.transaction(async (tx) => {
        await tx
          .update(userEmails)
          .set({ isPrimary: false })
          .where(and(eq(userEmails.userId, userId), eq(userEmails.isPrimary, true)));
        await tx.update(userEmails).set({ isPrimary: true }).where(eq(userEmails.id, emailId));
      });
      const [u] = await db.select({ username: users.username }).from(users).where(eq(users.id, userId)).limit(1);
      if (u) await email.send(target.email, 'primary-email-changed', { username: u.username, newEmail: target.email });
      await audit.record({
        actorUserId: userId,
        actorType: 'user',
        action: 'email.primary_changed',
        targetType: 'user_email',
        targetId: emailId,
      });
    },

    /** Change username with a 90-day cooldown; reserves the old name. */
    async changeUsername(userId: string, newUsername: string): Promise<void> {
      const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      if (!user) throw notFound('User not found');

      const cooldownDays = await settings.get('username_cooldown_days');
      if (
        user.usernameChangedAt &&
        user.usernameChangedAt.getTime() + cooldownDays * DAY > Date.now()
      ) {
        const nextAt = new Date(user.usernameChangedAt.getTime() + cooldownDays * DAY);
        throw badRequest('username_cooldown', `Username can be changed again after ${nextAt.toISOString()}`);
      }

      if (newUsername.toLowerCase() === user.username.toLowerCase()) {
        throw badRequest('username_unchanged', 'That is already your username');
      }
      if (await auth.isUsernameUnavailable(newUsername)) {
        throw conflict('username_unavailable', 'That username is not available');
      }

      const reservationDays = await settings.get('username_reservation_days');
      const now = new Date();
      try {
        await db.transaction(async (tx) => {
          await tx.insert(usernameHistory).values({
            userId,
            oldUsername: user.username,
            newUsername,
            reservedUntil: new Date(now.getTime() + reservationDays * DAY),
          });
          await tx
            .update(users)
            .set({ username: newUsername, usernameChangedAt: now })
            .where(eq(users.id, userId));
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw conflict('username_unavailable', 'That username is not available');
        }
        throw err;
      }

      const [primary] = await db
        .select({ email: userEmails.email })
        .from(userEmails)
        .where(and(eq(userEmails.userId, userId), eq(userEmails.isPrimary, true)))
        .limit(1);
      if (primary) {
        await email.send(primary.email, 'username-changed', {
          oldUsername: user.username,
          newUsername,
        });
      }
      await audit.record({
        actorUserId: userId,
        actorType: 'user',
        action: 'user.username_changed',
        targetType: 'user',
        targetId: userId,
        metadata: { from: user.username, to: newUsername },
      });
    },

    /** Change password given the current one. Revokes ALL sessions, including the current one. */
    async changePassword(
      userId: string,
      currentPassword: string,
      newPassword: string
    ): Promise<void> {
      const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      if (!user || !user.passwordHash) throw notFound('User not found');
      const ok = await verifyPassword(user.passwordHash, currentPassword);
      if (!ok) throw badRequest('invalid_password', 'Current password is incorrect');
      if (config.HIBP_CHECK_ENABLED) {
        const breach = await isPasswordBreached(newPassword, log);
        if (breach.breached) throw badRequest('password_breached', 'This password has appeared in a data breach', { count: breach.count });
      }
      const passwordHash = await hashPassword(newPassword);
      await db.update(users).set({ passwordHash, mustChangePassword: false }).where(eq(users.id, userId));
      await session.revokeAll(userId);
      const [primary] = await db
        .select({ email: userEmails.email })
        .from(userEmails)
        .where(and(eq(userEmails.userId, userId), eq(userEmails.isPrimary, true)))
        .limit(1);
      if (primary) await email.send(primary.email, 'password-changed', { username: user.username });
      await audit.record({
        actorUserId: userId,
        actorType: 'user',
        action: 'user.password_changed',
        targetType: 'user',
        targetId: userId,
      });
    },

    /**
     * Self-deletion with PII anonymization. Password + step-up enforced at the
     * route. Audit / referral / credit rows are retained (they carry no PII once
     * the user id is anonymized).
     */
    async deleteAccount(userId: string): Promise<void> {
      const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      if (!user) throw notFound('User not found');

      const [primary] = await db
        .select({ email: userEmails.email })
        .from(userEmails)
        .where(and(eq(userEmails.userId, userId), eq(userEmails.isPrimary, true)))
        .limit(1);
      if (primary) await email.send(primary.email, 'account-deleted', { username: user.username });

      await db.transaction(async (tx) => {
        // Scrub identity + credentials. The row itself is kept (anonymized) so
        // audit, referral and credit history keep a non-PII reference.
        await tx
          .update(users)
          .set({
            username: `deleted_${userId}`,
            passwordHash: null,
            status: 'deleted',
            deletedAt: new Date(),
            failedLoginCount: 0,
            lockedUntil: null,
            stepUpFailedCount: 0,
            stepUpLockedUntil: null,
          })
          .where(eq(users.id, userId));
        await tx.delete(userEmails).where(eq(userEmails.userId, userId));
        await tx.delete(mfaEnrollments).where(eq(mfaEnrollments.userId, userId));
        await tx.delete(webauthnCredentials).where(eq(webauthnCredentials.userId, userId));
        await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
        await tx.delete(emailOtpCodes).where(eq(emailOtpCodes.userId, userId));
        await tx.delete(mfaPendingTokens).where(eq(mfaPendingTokens.userId, userId));
      });

      // Revoke all sessions (defense in depth; resolve() already rejects non-active).
      await session.revokeAll(userId);

      // Stop future charges at the source. Deleting the account must not keep a
      // live Stripe subscription renewing against a customer we can no longer
      // identify; cancel at period end so paid time is still honoured, and clear
      // the PII Stripe holds (we keep the customer id for accounting).
      const stripeSubs = await db
        .select()
        .from(subscriptions)
        .where(and(eq(subscriptions.userId, userId), eq(subscriptions.source, 'stripe')));
      for (const sub of stripeSubs) {
        if (!sub.stripeSubscriptionId) continue;
        if (STRIPE_GOOD_STATUS.has(sub.status) && !sub.cancelAtPeriodEnd) {
          try {
            await stripe.subscriptions.update(sub.stripeSubscriptionId, {
              cancel_at_period_end: true,
              metadata: { deletedAccount: userId },
            });
          } catch (err) {
            log.error({ err, userId }, 'could not cancel Stripe subscription during account deletion');
          }
        }
      }
      await db
        .update(subscriptions)
        .set({ cancelAtPeriodEnd: true })
        .where(
          and(
            eq(subscriptions.userId, userId),
            eq(subscriptions.source, 'stripe'),
            ne(subscriptions.status, 'canceled'),
          ),
        );

      const [customer] = await db
        .select()
        .from(stripeCustomers)
        .where(eq(stripeCustomers.userId, userId))
        .limit(1);
      // `comp_` ids were the old fake comp sentinel; they have no Stripe object.
      if (customer?.stripeCustomerId && !customer.stripeCustomerId.startsWith('comp_')) {
        try {
          await stripe.customers.update(customer.stripeCustomerId, { email: '', name: '' });
        } catch (err) {
          log.error({ err, userId }, 'could not scrub Stripe customer during account deletion');
        }
      }

      await audit.record({
        actorUserId: userId,
        actorType: 'user',
        action: 'user.deleted',
        targetType: 'user',
        targetId: userId,
      });
    },

    /** Count of active users seen within the "active user" window. */
    async activeUserCount(): Promise<number> {
      const days = await settings.get('active_user_days');
      const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      const [row] = await db
        .select({ n: sql<number>`count(distinct ${sessions.userId})::int` })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(users.status, 'active'), gt(sessions.lastSeenAt, cutoff)));
      return row?.n ?? 0;
    },
  };
}

export type UserService = ReturnType<typeof createUserService>;
