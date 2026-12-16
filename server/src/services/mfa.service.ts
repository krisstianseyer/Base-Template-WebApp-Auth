import { and, desc, eq, isNull, gt, lt, or, sql } from 'drizzle-orm';
import * as OTPAuth from 'otpauth';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
  type RegistrationResponseJSON,
  type AuthenticationResponseJSON,
} from '@simplewebauthn/server';
import type { Database } from '../db/client';
import type { AppConfig } from '../config';
import {
  mfaEnrollments,
  webauthnCredentials,
  emailOtpCodes,
  recoveryCodes,
  mfaPendingTokens,
  userEmails,
  users,
} from '../db/schema/index';
import {
  generateToken,
  hashToken,
  generateNumericCode,
  generateBase58,
  encryptSecret,
  decryptSecret,
  safeEqual,
} from '../lib/crypto';
import { LIFETIMES } from '../lib/durations';
import { badRequest, conflict, tooManyRequests, unauthorized } from '../lib/errors';
import type { EmailService } from './email.service';
import type { AuditService } from './audit.service';

export type MfaType = 'totp' | 'webauthn' | 'email_otp';
export type OtpPurpose = 'login' | 'step_up';
export type SessionKind = 'public' | 'admin';

export interface MfaDeps {
  db: Database;
  config: AppConfig;
  email: EmailService;
  audit: AuditService;
}

const TOTP_PERIOD = 30; // seconds per step
const TOTP_WINDOW = 1; // ±1 step (~30s) drift tolerance.
const MAX_PENDING_ATTEMPTS = 5;

export function createMfaService(deps: MfaDeps) {
  const { db, config, email, audit } = deps;
  const rpName = 'Auth Template';
  const totpLabel = config.appOrigin.hostname;

  /**
   * WebAuthn credentials are bound to the relying party ID, which must be the
   * host the browser is actually on. The admin control plane lives on its own
   * host, so registering/authenticating there against the public origin fails
   * outright — pick the relying party from the namespace the request came in on.
   */
  function relyingParty(kind: SessionKind) {
    const origin = kind === 'admin' ? config.adminOrigin : config.appOrigin;
    return { rpID: origin.hostname, expectedOrigin: origin.origin };
  }

  async function enrolledMethods(userId: string): Promise<MfaType[]> {
    const methods = new Set<MfaType>();
    const rows = await db
      .select({ type: mfaEnrollments.type })
      .from(mfaEnrollments)
      .where(and(eq(mfaEnrollments.userId, userId), gt(mfaEnrollments.verifiedAt, new Date(0))));
    for (const r of rows) methods.add(r.type as MfaType);
    const creds = await db
      .select({ id: webauthnCredentials.id })
      .from(webauthnCredentials)
      .where(eq(webauthnCredentials.userId, userId))
      .limit(1);
    if (creds.length) methods.add('webauthn');
    return [...methods];
  }

  // --- Pending-token lifecycle (between password-OK and factor-OK) ---------
  async function createPendingToken(input: {
    userId: string;
    kind: 'public' | 'admin';
    ip?: string | null;
    userAgent?: string | null;
  }): Promise<{ token: string; id: string }> {
    const token = generateToken(32);
    const [row] = await db
      .insert(mfaPendingTokens)
      .values({
        userId: input.userId,
        tokenHash: hashToken(token),
        kind: input.kind,
        expiresAt: new Date(Date.now() + LIFETIMES.mfaPending),
        ip: input.ip ?? null,
        userAgent: input.userAgent ?? null,
      })
      .returning({ id: mfaPendingTokens.id });
    return { token, id: row!.id };
  }

  async function resolvePendingToken(token: string, kind: 'public' | 'admin') {
    const [row] = await db
      .select()
      .from(mfaPendingTokens)
      .where(and(eq(mfaPendingTokens.tokenHash, hashToken(token)), eq(mfaPendingTokens.kind, kind)))
      .limit(1);
    if (!row || row.consumedAt || row.expiresAt.getTime() <= Date.now()) return null;
    return row;
  }

  async function consumePendingToken(id: string) {
    await db.update(mfaPendingTokens).set({ consumedAt: new Date() }).where(eq(mfaPendingTokens.id, id));
  }

  async function setPendingChallenge(id: string, challenge: string) {
    await db.update(mfaPendingTokens).set({ webauthnChallenge: challenge }).where(eq(mfaPendingTokens.id, id));
  }

  /** Throws + invalidates the challenge once too many wrong codes have been submitted. */
  async function assertPendingNotLocked(pending: { id: string; failedAttempts: number }): Promise<void> {
    if (pending.failedAttempts < MAX_PENDING_ATTEMPTS) return;
    await consumePendingToken(pending.id); // consumed tokens fail resolvePendingToken's lookup
    throw unauthorized('Too many failed attempts; please log in again');
  }

  /** Records a wrong code submission against the pending challenge (not the enrolled factor). */
  async function registerFailedPendingAttempt(id: string): Promise<number> {
    const [row] = await db
      .update(mfaPendingTokens)
      .set({ failedAttempts: sql`${mfaPendingTokens.failedAttempts} + 1` })
      .where(eq(mfaPendingTokens.id, id))
      .returning({ failedAttempts: mfaPendingTokens.failedAttempts });
    return row?.failedAttempts ?? 0;
  }

  // --- TOTP ----------------------------------------------------------------
  function newTotp(secret?: OTPAuth.Secret) {
    return new OTPAuth.TOTP({
      issuer: rpName,
      label: totpLabel,
      algorithm: 'SHA1',
      digits: 6,
      period: TOTP_PERIOD,
      secret: secret ?? new OTPAuth.Secret({ size: 20 }),
    });
  }

  async function beginTotpEnrollment(userId: string, username: string) {
    // A verified enrollment already occupies the (userId, 'totp') unique slot;
    // inserting a second row would 500 on the constraint. Replacing an active
    // factor must be an explicit disable-then-enroll, not a silent overwrite.
    const [verified] = await db
      .select({ id: mfaEnrollments.id })
      .from(mfaEnrollments)
      .where(and(eq(mfaEnrollments.userId, userId), eq(mfaEnrollments.type, 'totp'), gt(mfaEnrollments.verifiedAt, new Date(0))))
      .limit(1);
    if (verified) throw conflict('totp_already_enrolled', 'Disable the existing authenticator app first');
    const totp = newTotp();
    const secret = totp.secret.base32;
    // Store unverified enrollment (encrypted secret); replaces any prior pending one.
    await db
      .delete(mfaEnrollments)
      .where(and(eq(mfaEnrollments.userId, userId), eq(mfaEnrollments.type, 'totp'), isNull(mfaEnrollments.verifiedAt)));
    await db.insert(mfaEnrollments).values({
      userId,
      type: 'totp',
      totpSecretEnc: encryptSecret(secret, config.TOTP_ENC_KEY),
    });
    const uri = newTotp(OTPAuth.Secret.fromBase32(secret)).toString();
    void username;
    return { secret, otpauthUri: uri };
  }

  /** Absolute TOTP counter the code belongs to, or null if it doesn't validate. */
  function totpStep(secretBase32: string, code: string): number | null {
    // otpauth compares buffers of equal length and throws on anything that is not
    // a 6-digit token (e.g. a pasted recovery code or a half-typed code).
    if (!/^\d{6}$/.test(code)) return null;
    try {
      const totp = newTotp(OTPAuth.Secret.fromBase32(secretBase32));
      const delta = totp.validate({ token: code, window: TOTP_WINDOW });
      if (delta === null) return null;
      return Math.floor(Date.now() / 1000 / TOTP_PERIOD) + delta;
    } catch {
      return null;
    }
  }

  function verifyTotpCode(secretBase32: string, code: string): boolean {
    return totpStep(secretBase32, code) !== null;
  }

  async function confirmTotpEnrollment(userId: string, code: string): Promise<boolean> {
    const [enr] = await db
      .select()
      .from(mfaEnrollments)
      .where(and(eq(mfaEnrollments.userId, userId), eq(mfaEnrollments.type, 'totp'), isNull(mfaEnrollments.verifiedAt)))
      .limit(1);
    if (!enr?.totpSecretEnc) throw badRequest('no_enrollment', 'No TOTP enrollment in progress');
    const secret = decryptSecret(enr.totpSecretEnc, config.TOTP_ENC_KEY);
    if (!verifyTotpCode(secret, code)) return false;
    await db.update(mfaEnrollments).set({ verifiedAt: new Date() }).where(eq(mfaEnrollments.id, enr.id));
    await audit.record({ actorUserId: userId, actorType: 'user', action: 'mfa.totp_enrolled', targetType: 'user', targetId: userId });
    return true;
  }

  async function verifyTotp(userId: string, code: string): Promise<boolean> {
    const [enr] = await db
      .select()
      .from(mfaEnrollments)
      .where(and(eq(mfaEnrollments.userId, userId), eq(mfaEnrollments.type, 'totp'), gt(mfaEnrollments.verifiedAt, new Date(0))))
      .limit(1);
    if (!enr?.totpSecretEnc) return false;
    const step = totpStep(decryptSecret(enr.totpSecretEnc, config.TOTP_ENC_KEY), code);
    if (step === null) return false;
    // Make codes single-use. Without this, a code observed by a phishing proxy
    // or over a shoulder stays replayable for the whole validity window (~90s
    // with the ±1 step drift tolerance). The conditional UPDATE is the guard
    // itself, so two concurrent submissions of the same code can't both win.
    const claimed = await db
      .update(mfaEnrollments)
      .set({ lastUsedStep: step })
      .where(
        and(
          eq(mfaEnrollments.id, enr.id),
          or(isNull(mfaEnrollments.lastUsedStep), lt(mfaEnrollments.lastUsedStep, step))
        )
      )
      .returning({ id: mfaEnrollments.id });
    return claimed.length > 0;
  }

  // --- Email OTP -----------------------------------------------------------
  /** Email OTP is an opt-in factor (docs/auth-flows.md): a user who enrolled
   * only TOTP/WebAuthn must not be downgradable to "whoever controls the
   * mailbox". Gate both send and verify on an active enrollment. */
  async function assertEmailOtpEnrolled(userId: string): Promise<void> {
    const [enr] = await db
      .select({ id: mfaEnrollments.id })
      .from(mfaEnrollments)
      .where(and(eq(mfaEnrollments.userId, userId), eq(mfaEnrollments.type, 'email_otp'), gt(mfaEnrollments.verifiedAt, new Date(0))))
      .limit(1);
    if (!enr) throw badRequest('not_enrolled', 'Email codes are not enabled for this account');
  }

  async function sendEmailOtp(userId: string, purpose: OtpPurpose): Promise<void> {
    await assertEmailOtpEnrolled(userId);
    const [primary] = await db
      .select()
      .from(userEmails)
      .where(and(eq(userEmails.userId, userId), eq(userEmails.isPrimary, true), eq(userEmails.isVerified, true)))
      .limit(1);
    if (!primary) throw badRequest('no_verified_email', 'A verified primary email is required');

    // 30s resend throttle against the latest unconsumed code.
    const [recent] = await db
      .select()
      .from(emailOtpCodes)
      .where(and(eq(emailOtpCodes.userId, userId), eq(emailOtpCodes.purpose, purpose), isNull(emailOtpCodes.consumedAt)))
      .orderBy(desc(emailOtpCodes.lastSentAt))
      .limit(1);
    if (recent && recent.lastSentAt.getTime() + LIFETIMES.otpResendThrottle > Date.now()) {
      throw tooManyRequests('Please wait before requesting another code');
    }

    const code = generateNumericCode(8);
    await db.insert(emailOtpCodes).values({
      userId,
      sentToEmailId: primary.id,
      codeHash: hashToken(code),
      purpose,
      expiresAt: new Date(Date.now() + LIFETIMES.emailOtp),
    });
    await email.send(primary.email, 'email-otp', { code, purpose });
  }

  async function verifyEmailOtp(userId: string, code: string, purpose: OtpPurpose): Promise<boolean> {
    await assertEmailOtpEnrolled(userId);
    // Newest unexpired code only. Selecting the oldest unconsumed row instead
    // would let one expired or attempt-locked stale row shadow every code
    // issued after it, permanently breaking this factor for the user.
    const [row] = await db
      .select()
      .from(emailOtpCodes)
      .where(
        and(
          eq(emailOtpCodes.userId, userId),
          eq(emailOtpCodes.purpose, purpose),
          isNull(emailOtpCodes.consumedAt),
          gt(emailOtpCodes.expiresAt, new Date())
        )
      )
      .orderBy(desc(emailOtpCodes.createdAt))
      .limit(1);
    if (!row) return false;
    if (row.attemptCount >= 5) throw tooManyRequests('Too many attempts; request a new code');
    const match = safeEqual(row.codeHash, hashToken(code));
    if (!match) {
      // Conditional increment is the lockout: parallel guesses both read
      // `attemptCount = 4` in the old read-modify-write and slipped past 5.
      const [bumped] = await db
        .update(emailOtpCodes)
        .set({ attemptCount: sql`${emailOtpCodes.attemptCount} + 1` })
        .where(and(eq(emailOtpCodes.id, row.id), sql`${emailOtpCodes.attemptCount} < 5`))
        .returning({ attemptCount: emailOtpCodes.attemptCount });
      if (!bumped) throw tooManyRequests('Too many attempts; request a new code');
      return false;
    }
    await db.update(emailOtpCodes).set({ consumedAt: new Date() }).where(eq(emailOtpCodes.id, row.id));
    return true;
  }

  async function enableEmailOtp(userId: string): Promise<void> {
    // Without a verified primary email the factor can never be satisfied at
    // login — enabling it anyway locks the user out of their own account.
    const [primary] = await db
      .select({ id: userEmails.id })
      .from(userEmails)
      .where(and(eq(userEmails.userId, userId), eq(userEmails.isPrimary, true), eq(userEmails.isVerified, true)))
      .limit(1);
    if (!primary) throw badRequest('no_verified_email', 'A verified primary email is required');
    await db
      .insert(mfaEnrollments)
      .values({ userId, type: 'email_otp', verifiedAt: new Date() })
      .onConflictDoNothing();
  }

  // --- Recovery codes ------------------------------------------------------
  async function generateRecoveryCodes(userId: string): Promise<string[]> {
    await db.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
    const codes: string[] = [];
    const rows = [];
    for (let i = 0; i < 10; i++) {
      const code = `${generateBase58(5)}-${generateBase58(5)}`;
      codes.push(code);
      rows.push({ userId, codeHash: hashToken(code) });
    }
    await db.insert(recoveryCodes).values(rows);
    return codes;
  }

  async function verifyRecoveryCode(userId: string, code: string): Promise<boolean> {
    const rows = await db
      .select()
      .from(recoveryCodes)
      .where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)));
    const target = code.trim();
    const match = rows.find((r) => safeEqual(r.codeHash, hashToken(target)));
    if (!match) return false;
    // Atomic single-use: only the request that flips usedAt from null wins, so the
    // same recovery code can't clear MFA twice under concurrent submits.
    const claimed = await db
      .update(recoveryCodes)
      .set({ usedAt: new Date() })
      .where(and(eq(recoveryCodes.id, match.id), isNull(recoveryCodes.usedAt)))
      .returning({ id: recoveryCodes.id });
    if (!claimed.length) return false;
    const remaining = rows.length - 1;
    const [u] = await db.select({ username: users.username }).from(users).where(eq(users.id, userId)).limit(1);
    const [primary] = await db
      .select({ email: userEmails.email })
      .from(userEmails)
      .where(and(eq(userEmails.userId, userId), eq(userEmails.isPrimary, true)))
      .limit(1);
    if (u && primary) await email.send(primary.email, 'recovery-code-used', { username: u.username, remaining });
    return true;
  }

  async function recoveryCodesRemaining(userId: string): Promise<number> {
    const rows = await db
      .select({ id: recoveryCodes.id })
      .from(recoveryCodes)
      .where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)));
    return rows.length;
  }

  // --- WebAuthn ------------------------------------------------------------
  async function beginWebauthnRegistration(
    userId: string,
    username: string,
    kind: SessionKind = 'public'
  ) {
    const existing = await db
      .select({ credentialId: webauthnCredentials.credentialId })
      .from(webauthnCredentials)
      .where(eq(webauthnCredentials.userId, userId));
    const options = await generateRegistrationOptions({
      rpName,
      rpID: relyingParty(kind).rpID,
      userName: username,
      userID: new TextEncoder().encode(userId),
      attestationType: 'none',
      excludeCredentials: existing.map((c) => ({ id: c.credentialId })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
    });
    return options;
  }

  async function finishWebauthnRegistration(
    userId: string,
    expectedChallenge: string,
    response: RegistrationResponseJSON,
    nickname?: string,
    kind: SessionKind = 'public'
  ): Promise<boolean> {
    const rp = relyingParty(kind);
    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: rp.expectedOrigin,
      expectedRPID: rp.rpID,
    });
    if (!verification.verified || !verification.registrationInfo) return false;
    const { credential } = verification.registrationInfo;
    await db.insert(webauthnCredentials).values({
      userId,
      credentialId: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      transports: response.response.transports?.join(',') ?? null,
      nickname: nickname ?? null,
    });
    await audit.record({ actorUserId: userId, actorType: 'user', action: 'mfa.webauthn_enrolled', targetType: 'user', targetId: userId });
    return true;
  }

  async function beginWebauthnAuthentication(userId: string, kind: SessionKind = 'public') {
    const creds = await db.select().from(webauthnCredentials).where(eq(webauthnCredentials.userId, userId));
    const options = await generateAuthenticationOptions({
      rpID: relyingParty(kind).rpID,
      allowCredentials: creds.map((c) => ({ id: c.credentialId })),
      userVerification: 'preferred',
    });
    return options;
  }

  async function finishWebauthnAuthentication(
    userId: string,
    expectedChallenge: string,
    response: AuthenticationResponseJSON,
    kind: SessionKind = 'public'
  ): Promise<boolean> {
    const rp = relyingParty(kind);
    const [cred] = await db
      .select()
      .from(webauthnCredentials)
      .where(and(eq(webauthnCredentials.userId, userId), eq(webauthnCredentials.credentialId, response.id)))
      .limit(1);
    if (!cred) return false;
    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: rp.expectedOrigin,
      expectedRPID: rp.rpID,
      credential: {
        id: cred.credentialId,
        publicKey: new Uint8Array(Buffer.from(cred.publicKey, 'base64url')),
        counter: cred.counter,
      },
    });
    if (!verification.verified) return false;
    // Cloned-authenticator detection: counter must strictly increase (unless 0).
    const newCounter = verification.authenticationInfo.newCounter;
    if (cred.counter !== 0 && newCounter <= cred.counter) return false;
    await db
      .update(webauthnCredentials)
      .set({ counter: newCounter, lastUsedAt: new Date() })
      .where(eq(webauthnCredentials.id, cred.id));
    return true;
  }

  return {
    enrolledMethods,
    createPendingToken,
    resolvePendingToken,
    consumePendingToken,
    setPendingChallenge,
    assertPendingNotLocked,
    registerFailedPendingAttempt,
    beginTotpEnrollment,
    confirmTotpEnrollment,
    verifyTotp,
    sendEmailOtp,
    verifyEmailOtp,
    enableEmailOtp,
    generateRecoveryCodes,
    verifyRecoveryCode,
    recoveryCodesRemaining,
    beginWebauthnRegistration,
    finishWebauthnRegistration,
    beginWebauthnAuthentication,
    finishWebauthnAuthentication,
  };
}

export type MfaService = ReturnType<typeof createMfaService>;
