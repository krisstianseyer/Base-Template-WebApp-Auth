import { and, desc, eq, gt, ne, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Database } from '../db/client';
import type { AppConfig } from '../config';
import {
  users,
  userEmails,
  usernameHistory,
  emailVerificationTokens,
  passwordResetTokens,
  passwordResetThrottle,
} from '../db/schema/index';
import { generateToken, hashToken } from '../lib/crypto';
import { hashPassword, verifyPassword, verifyDummy } from '../lib/password';
import { isPasswordBreached } from '../lib/password-breach';
import { LIFETIMES } from '../lib/durations';
import { AppError, GENERIC_AUTH_ERROR, badRequest, conflict, isUniqueViolation } from '../lib/errors';
import type { EmailService } from './email.service';
import type { AuditService } from './audit.service';
import type { SessionService } from './session.service';
import type { SettingsService } from './settings.service';

export interface AuthDeps {
  db: Database;
  config: AppConfig;
  email: EmailService;
  audit: AuditService;
  session: SessionService;
  settings: SettingsService;
  log: FastifyBaseLogger;
}

export type LoginResult =
  | { status: 'ok'; userId: string }
  | { status: 'mfa_required'; userId: string; methods: ('totp' | 'webauthn' | 'email_otp')[] };

export interface RegisterInput {
  username: string;
  email: string;
  password: string;
  ip?: string | null;
  referralCode?: string;
}

export function createAuthService(deps: AuthDeps) {
  const { db, config, email, audit, session, settings, log } = deps;

  /** True if the username is live or within an active reservation window. */
  async function isUsernameUnavailable(username: string): Promise<boolean> {
    const live = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.username, username), sql`${users.status} <> 'deleted'`))
      .limit(1);
    if (live.length) return true;
    const reserved = await db
      .select({ id: usernameHistory.id })
      .from(usernameHistory)
      .where(and(eq(usernameHistory.oldUsername, username), gt(usernameHistory.reservedUntil, new Date())))
      .limit(1);
    return reserved.length > 0;
  }

  async function issueEmailVerification(userEmailId: string, to: string, username: string) {
    const token = generateToken(32);
    await db.insert(emailVerificationTokens).values({
      userEmailId,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + LIFETIMES.emailVerification),
    });
    const url = `${config.APP_URL}/verify-email?token=${token}`;
    await email.send(to, 'verification', { username, url });
    return token;
  }

  return {
    isUsernameUnavailable,
    issueEmailVerification,

    async register(input: RegisterInput): Promise<{ userId: string }> {
      const emailNorm = input.email.toLowerCase();

      // Generic failure for both "username taken/reserved" and "email verified
      // elsewhere" to avoid account enumeration.
      const genericFail = () =>
        conflict('registration_failed', 'Could not complete registration with those details');

      // Password work happens before the availability checks on purpose. Bailing
      // out early on a taken username would return in a few milliseconds while a
      // free one paid for argon2 — a timing oracle that turns the deliberately
      // generic error message back into a username/email enumeration channel.
      if (config.HIBP_CHECK_ENABLED) {
        const breach = await isPasswordBreached(input.password, log);
        if (breach.breached) throw badRequest('password_breached', 'This password has appeared in a data breach', { count: breach.count });
      }

      const passwordHash = await hashPassword(input.password);

      if (await isUsernameUnavailable(input.username)) throw genericFail();

      const verifiedElsewhere = await db
        .select({ id: userEmails.id })
        .from(userEmails)
        .where(and(eq(userEmails.email, emailNorm), eq(userEmails.isVerified, true)))
        .limit(1);
      if (verifiedElsewhere.length) throw genericFail();

      let created: { uid: string; emailId: string };
      try {
        created = await db.transaction(async (tx) => {
          const [u] = await tx
            .insert(users)
            .values({ username: input.username, passwordHash, role: 'user', status: 'active' })
            .returning({ id: users.id });
          const [ue] = await tx
            .insert(userEmails)
            .values({ userId: u!.id, email: emailNorm, isPrimary: true, isVerified: false })
            .returning({ id: userEmails.id });
          return { uid: u!.id, emailId: ue!.id };
        });
      } catch (err) {
        // Unique violation on username (race) -> same generic failure. Anything
        // else (e.g. the database being unreachable) must not masquerade as
        // "those details are taken".
        if (isUniqueViolation(err)) throw genericFail();
        throw err;
      }

      await issueEmailVerification(created.emailId, emailNorm, input.username);
      await audit.record({
        actorUserId: created.uid,
        actorType: 'user',
        action: 'user.register',
        targetType: 'user',
        targetId: created.uid,
        ip: input.ip ?? null,
        metadata: { referralCode: input.referralCode ?? null },
      });
      // Referral attribution (bridged in services/index; no-op until wired).
      await this.onUserRegistered(created.uid, input.referralCode);
      return { userId: created.uid };
    },

    /** Bridge overridden in services/index to attribute referrals at signup. */
    async onUserRegistered(_userId: string, _referralCode?: string): Promise<void> {},

    async verifyEmail(token: string): Promise<{ userId: string }> {
      const row = await db
        .select()
        .from(emailVerificationTokens)
        .where(eq(emailVerificationTokens.tokenHash, hashToken(token)))
        .limit(1);
      const vt = row[0];
      if (!vt || vt.usedAt || vt.expiresAt.getTime() <= Date.now()) {
        throw badRequest('invalid_token', 'This verification link is invalid or has expired');
      }

      // Two accounts can hold the same *unverified* address (registration only
      // rejects addresses already verified elsewhere). The partial unique index
      // is the real guard; detect the collision up front so the second click gets
      // a clear 409 instead of a 500 from the database.
      const [owner] = await db
        .select()
        .from(userEmails)
        .where(eq(userEmails.id, vt.userEmailId))
        .limit(1);
      if (owner) {
        const [other] = await db
          .select({ id: userEmails.id })
          .from(userEmails)
          .where(
            and(
              eq(userEmails.email, owner.email),
              eq(userEmails.isVerified, true),
              ne(userEmails.id, owner.id),
            ),
          )
          .limit(1);
        if (other) {
          await db
            .update(emailVerificationTokens)
            .set({ usedAt: new Date() })
            .where(eq(emailVerificationTokens.id, vt.id));
          throw conflict(
            'email_in_use',
            'That address is already verified on another account. Remove it and add a different email.',
          );
        }
      }

      let result: { userId: string; email: string } | null;
      try {
        result = await db.transaction(async (tx) => {
          // Atomic claim: only the request that flips usedAt from null wins, so two
          // concurrent clicks can't both verify (and double-send the welcome email).
          const claimed = await tx
            .update(emailVerificationTokens)
            .set({ usedAt: new Date() })
            .where(and(eq(emailVerificationTokens.id, vt.id), sql`${emailVerificationTokens.usedAt} is null`))
            .returning({ id: emailVerificationTokens.id });
          if (!claimed.length) return null;
          const [ue] = await tx
            .update(userEmails)
            .set({ isVerified: true, verifiedAt: new Date() })
            .where(eq(userEmails.id, vt.userEmailId))
            .returning({ userId: userEmails.userId, email: userEmails.email });
          return ue!;
        });
      } catch (err) {
        // Concurrent verification of the same address by another account.
        if (isUniqueViolation(err)) {
          throw conflict(
            'email_in_use',
            'That address is already verified on another account. Remove it and add a different email.',
          );
        }
        throw err;
      }
      if (!result) {
        throw badRequest('invalid_token', 'This verification link is invalid or has expired');
      }
      await audit.record({
        actorUserId: result.userId,
        actorType: 'user',
        action: 'email.verified',
        targetType: 'user_email',
        targetId: vt.userEmailId,
      });
      const [u] = await db
        .select({ username: users.username })
        .from(users)
        .where(eq(users.id, result.userId))
        .limit(1);
      if (u) await email.send(result.email, 'welcome', { username: u.username });
      return { userId: result.userId };
    },

    /** Password step of login. Enforces lockout + timing-equalized verify. */
    async login(input: {
      username: string;
      password: string;
      ip?: string | null;
    }): Promise<LoginResult> {
      const threshold = await settings.get('lockout_threshold');
      const lockMinutes = await settings.get('lockout_duration_minutes');

      const [user] = await db
        .select()
        .from(users)
        .where(and(eq(users.username, input.username), sql`${users.status} <> 'deleted'`))
        .limit(1);

      if (!user || !user.passwordHash) {
        await verifyDummy(input.password);
        throw new AppError(401, 'invalid_credentials', GENERIC_AUTH_ERROR);
      }

      if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
        throw new AppError(401, 'invalid_credentials', GENERIC_AUTH_ERROR);
      }

      const ok = await verifyPassword(user.passwordHash, input.password);

      // Only reveal a disabled account to someone who proves they own it (correct
      // password). Checking before verify would let anyone enumerate disabled
      // usernames via the distinct 403, without knowing the password.
      if (ok && user.status === 'disabled') {
        throw new AppError(403, 'account_disabled', 'This account has been disabled');
      }

      if (!ok) {
        // Single-statement increment: a read-modify-write let parallel attempts
        // overwrite each other and dodge the lockout threshold.
        const [after] = await db
          .update(users)
          .set({
            failedLoginCount: sql`case when ${users.failedLoginCount} + 1 >= ${threshold} then 0 else ${users.failedLoginCount} + 1 end`,
            lockedUntil: sql`case when ${users.failedLoginCount} + 1 >= ${threshold} then now() + make_interval(mins => ${lockMinutes}) else ${users.lockedUntil} end`,
          })
          .where(eq(users.id, user.id))
          .returning({ lockedUntil: users.lockedUntil });
        const locked = !!after?.lockedUntil && after.lockedUntil.getTime() > Date.now();
        await audit.record({
          actorUserId: user.id,
          actorType: 'user',
          action: locked ? 'auth.lockout' : 'auth.login_failed',
          targetType: 'user',
          targetId: user.id,
          ip: input.ip ?? null,
        });
        throw new AppError(401, 'invalid_credentials', GENERIC_AUTH_ERROR);
      }

      // Success: clear counters.
      await db
        .update(users)
        .set({ failedLoginCount: 0, lockedUntil: null })
        .where(eq(users.id, user.id));

      const methods = await this.enrolledMfaMethods(user.id);
      if (methods.length > 0) {
        return { status: 'mfa_required', userId: user.id, methods };
      }
      await audit.record({
        actorUserId: user.id,
        actorType: 'user',
        action: 'auth.login',
        targetType: 'user',
        targetId: user.id,
        ip: input.ip ?? null,
      });
      return { status: 'ok', userId: user.id };
    },

    /**
     * Password re-entry for step-up, subject to the same lockout as login.
     *
     * `requireStepUp` falls back to password confirmation when the account has
     * no MFA enrolled, and that fallback used to call `verifyPassword` bare: no
     * attempt counter, no lockout, no audit trail. Most step-up-gated routes
     * carry no per-route rate limit, so they inherit the loose global per-IP
     * budget — which makes an attacker holding a stolen session cookie able to
     * brute-force the account password against a slow argon2id hash, spreading
     * guesses across IPs, with the owner never notified. Recovering the
     * password is what turns a stolen cookie into a durable takeover, so this
     * path needs login's counters, not weaker ones.
     */
    async confirmPassword(input: {
      userId: string;
      password: string;
      ip?: string | null;
    }): Promise<boolean> {
      const [user] = await db.select().from(users).where(eq(users.id, input.userId)).limit(1);
      if (!user?.passwordHash) return false;

      const ok = await verifyPassword(user.passwordHash, input.password);
      if (!ok) {
        // Step-up failures use their own counter, so a stolen cookie can't lock
        // the owner out of password login by deliberately failing re-auth.
        await this.registerStepUpFailure(user.id, input.ip ?? null);
        return false;
      }
      await this.clearStepUpFailures(user.id);
      return true;
    },

    /**
     * Step-up attempt budget. Five wrong factors (or password re-entries) put
     * re-auth on a cooldown; without it, a session holder could grind a 6-digit
     * TOTP at the 10/min rate limit indefinitely.
     */
    async assertStepUpAllowed(userId: string): Promise<void> {
      const [u] = await db
        .select({ lockedUntil: users.stepUpLockedUntil })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (u?.lockedUntil && u.lockedUntil.getTime() > Date.now()) {
        throw new AppError(429, 'step_up_locked', 'Too many verification attempts. Try again later.');
      }
    },

    async registerStepUpFailure(userId: string, ip?: string | null): Promise<void> {
      const threshold = await settings.get('lockout_threshold');
      const lockMinutes = await settings.get('lockout_duration_minutes');
      const [after] = await db
        .update(users)
        .set({
          stepUpFailedCount: sql`case when ${users.stepUpFailedCount} + 1 >= ${threshold} then 0 else ${users.stepUpFailedCount} + 1 end`,
          stepUpLockedUntil: sql`case when ${users.stepUpFailedCount} + 1 >= ${threshold} then now() + make_interval(mins => ${lockMinutes}) else ${users.stepUpLockedUntil} end`,
        })
        .where(eq(users.id, userId))
        .returning({ lockedUntil: users.stepUpLockedUntil });
      const locked = !!after?.lockedUntil && after.lockedUntil.getTime() > Date.now();
      await audit.record({
        actorUserId: userId,
        actorType: 'user',
        action: locked ? 'auth.step_up_lockout' : 'auth.step_up_failed',
        targetType: 'user',
        targetId: userId,
        ip: ip ?? null,
      });
    },

    async clearStepUpFailures(userId: string): Promise<void> {
      const [u] = await db
        .select({ count: users.stepUpFailedCount, lockedUntil: users.stepUpLockedUntil })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (u && (u.count > 0 || u.lockedUntil)) {
        await db
          .update(users)
          .set({ stepUpFailedCount: 0, stepUpLockedUntil: null })
          .where(eq(users.id, userId));
      }
    },

    /** Overridden with the real implementation once MFA service is wired. */
    async enrolledMfaMethods(_userId: string): Promise<('totp' | 'webauthn' | 'email_otp')[]> {
      return [];
    },

    async requestPasswordReset(input: {
      identifier: string;
      sendToBackups?: boolean;
      ip?: string | null;
    }): Promise<void> {
      // Always identical externally. Resolve by username OR any email.
      const id = input.identifier.trim().toLowerCase();
      const byUsername = await db
        .select()
        .from(users)
        .where(and(eq(users.username, id), sql`${users.status} = 'active'`))
        .limit(1);
      let user = byUsername[0];
      if (!user) {
        const byEmail = await db
          .select({ user: users })
          .from(userEmails)
          .innerJoin(users, eq(userEmails.userId, users.id))
          .where(and(eq(userEmails.email, id), eq(userEmails.isVerified, true), sql`${users.status} = 'active'`))
          .limit(1);
        user = byEmail[0]?.user;
      }
      if (!user) return; // silent

      // 3/hr throttle.
      const perHour = await settings.get('password_reset_per_hour');
      const now = new Date();
      const [throttle] = await db
        .select()
        .from(passwordResetThrottle)
        .where(eq(passwordResetThrottle.userId, user.id))
        .limit(1);
      if (throttle) {
        const windowFresh = throttle.windowStart.getTime() + 60 * 60_000 > now.getTime();
        if (windowFresh) {
          if (throttle.count >= perHour) return; // silently cap
          await db
            .update(passwordResetThrottle)
            .set({ count: throttle.count + 1 })
            .where(eq(passwordResetThrottle.userId, user.id));
        } else {
          await db
            .update(passwordResetThrottle)
            .set({ windowStart: now, count: 1 })
            .where(eq(passwordResetThrottle.userId, user.id));
        }
      } else {
        await db.insert(passwordResetThrottle).values({ userId: user.id, windowStart: now, count: 1 });
      }

      // Choose recipients: primary, or all verified backups when requested.
      const emails = await db
        .select()
        .from(userEmails)
        .where(and(eq(userEmails.userId, user.id), eq(userEmails.isVerified, true)));
      const primary = emails.find((e) => e.isPrimary);
      const recipients = input.sendToBackups ? emails : primary ? [primary] : [];

      for (const rec of recipients) {
        const token = generateToken(32);
        await db.insert(passwordResetTokens).values({
          userId: user.id,
          sentToEmailId: rec.id,
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + LIFETIMES.passwordReset),
        });
        const url = `${config.APP_URL}/reset-password?token=${token}`;
        await email.send(rec.email, 'password-reset', { username: user.username, url });
      }
      await audit.record({
        actorUserId: user.id,
        actorType: 'user',
        action: 'auth.password_reset_requested',
        targetType: 'user',
        targetId: user.id,
        ip: input.ip ?? null,
      });
    },

    async resetPassword(input: { token: string; password: string }): Promise<void> {
      const [row] = await db
        .select()
        .from(passwordResetTokens)
        .where(eq(passwordResetTokens.tokenHash, hashToken(input.token)))
        .limit(1);
      if (!row || row.usedAt || row.expiresAt.getTime() <= Date.now()) {
        throw badRequest('invalid_token', 'This reset link is invalid or has expired');
      }
      if (config.HIBP_CHECK_ENABLED) {
        const breach = await isPasswordBreached(input.password, log);
        if (breach.breached) throw badRequest('password_breached', 'This password has appeared in a data breach', { count: breach.count });
      }
      const passwordHash = await hashPassword(input.password);
      const claimed = await db.transaction(async (tx) => {
        // The link was mailed to a specific address; if that address was removed
        // or unverified since, the link must die with it. Checked inside the
        // transaction so a concurrent email removal can't slip through.
        const [sentTo] = await tx
          .select({ id: userEmails.id })
          .from(userEmails)
          .where(
            and(
              eq(userEmails.id, row.sentToEmailId),
              eq(userEmails.userId, row.userId),
              eq(userEmails.isVerified, true),
            ),
          )
          .limit(1);
        if (!sentTo) throw badRequest('invalid_token', 'This reset link is invalid or has expired');
        // Atomic claim so a concurrent replay of the same token can't run the reset
        // (and its side effects) twice.
        const c = await tx
          .update(passwordResetTokens)
          .set({ usedAt: new Date() })
          .where(and(eq(passwordResetTokens.id, row.id), sql`${passwordResetTokens.usedAt} is null`))
          .returning({ id: passwordResetTokens.id });
        if (!c.length) return false;
        // Invalidate all other outstanding reset tokens for this user.
        await tx
          .update(passwordResetTokens)
          .set({ usedAt: new Date() })
          .where(and(eq(passwordResetTokens.userId, row.userId), sql`${passwordResetTokens.usedAt} is null`));
        await tx.update(users)
          .set({
            passwordHash,
            mustChangePassword: false,
            // A reset is the documented way out of a lockout; leaving the
            // counters behind meant the user reset the password and still could
            // not sign in.
            failedLoginCount: 0,
            lockedUntil: null,
            stepUpFailedCount: 0,
            stepUpLockedUntil: null,
          })
          .where(eq(users.id, row.userId));
        return true;
      });
      if (!claimed) return; // token consumed concurrently; the winning request finished the reset
      // Revoke all sessions (log-out-everywhere).
      await session.revokeAll(row.userId);
      const [u] = await db
        .select({ username: users.username })
        .from(users)
        .where(eq(users.id, row.userId))
        .limit(1);
      const primary = await db
        .select({ email: userEmails.email })
        .from(userEmails)
        .where(and(eq(userEmails.userId, row.userId), eq(userEmails.isPrimary, true)))
        .limit(1);
      if (u && primary[0]) await email.send(primary[0].email, 'password-changed', { username: u.username });
      await audit.record({
        actorUserId: row.userId,
        actorType: 'user',
        action: 'auth.password_reset',
        targetType: 'user',
        targetId: row.userId,
      });
    },

    async logoutEverywhere(userId: string, exceptSessionId?: string): Promise<number> {
      return session.revokeAll(userId, { exceptId: exceptSessionId });
    },

    /**
     * Re-sends the verification link for the account's unverified address.
     * Without this a user whose first email was lost (or whose address was
     * mistyped) had no path forward: login was allowed but checkout was blocked
     * forever.
     */
    async resendVerification(userId: string): Promise<void> {
      const rows = await db
        .select()
        .from(userEmails)
        .where(eq(userEmails.userId, userId))
        .orderBy(userEmails.createdAt);
      const target = rows.find((e) => e.isPrimary && !e.isVerified) ?? rows.find((e) => !e.isVerified);
      if (!target) throw badRequest('already_verified', 'This account has no unverified email address');

      // One resend per minute per address: the mail itself is the thing an
      // attacker would otherwise use to flood an inbox.
      const [latest] = await db
        .select({ createdAt: emailVerificationTokens.createdAt })
        .from(emailVerificationTokens)
        .where(eq(emailVerificationTokens.userEmailId, target.id))
        .orderBy(desc(emailVerificationTokens.createdAt))
        .limit(1);
      if (latest && latest.createdAt.getTime() + 60_000 > Date.now()) {
        throw new AppError(429, 'rate_limited', 'Please wait a minute before requesting another email');
      }

      await db
        .update(emailVerificationTokens)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(emailVerificationTokens.userEmailId, target.id),
            sql`${emailVerificationTokens.usedAt} is null`,
          ),
        );

      const [u] = await db
        .select({ username: users.username })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      await this.issueEmailVerification(target.id, target.email, u?.username ?? 'there');
      await audit.record({
        actorUserId: userId,
        actorType: 'user',
        action: 'email.verification_resent',
        targetType: 'user_email',
        targetId: target.id,
      });
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
