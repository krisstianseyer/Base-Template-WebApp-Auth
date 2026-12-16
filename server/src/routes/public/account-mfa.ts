import type { FastifyInstance } from 'fastify';
import { and, eq, gt } from 'drizzle-orm';
import { z } from 'zod';
import { parse, idParamSchema } from '../../lib/validate';
import { badRequest } from '../../lib/errors';
import { signValue, unsignValue } from '../../lib/crypto';
import {
  mfaEnrollments,
  webauthnCredentials,
  users,
} from '../../db/schema/index';
import { totpCodeSchema } from '@auth-template/shared';
import type { MfaStatus } from '@auth-template/shared';

const REG_COOKIE = 'webauthn_reg';
const REG_TTL_MS = 5 * 60 * 1000;

/**
 * The registration challenge round-trips through a signed cookie. Signing the
 * challenge *alone* makes that cookie a bearer credential anyone can mint: an
 * attacker holding a stolen session cookie calls `/options` on their own
 * account, keeps the signed value, and replays it against the victim's session
 * on `/verify` — enrolling their own authenticator on the victim's account and
 * so minting the very step-up that gates everything else. Bind the payload to
 * the user it was issued for and to when, and check both on the way back in.
 */
function packChallenge(userId: string, challenge: string): string {
  return `${userId}.${Date.now()}.${challenge}`;
}

function unpackChallenge(packed: string, userId: string): string | null {
  const parts = packed.split('.');
  if (parts.length !== 3) return null;
  const [uid, issuedAt, challenge] = parts as [string, string, string];
  if (uid !== userId) return null;
  const ts = Number(issuedAt);
  if (!Number.isFinite(ts) || Date.now() - ts > REG_TTL_MS || ts > Date.now()) return null;
  return challenge || null;
}

// Step-up verifies a factor, so it gets the same tight budget as login.
const SENSITIVE = { rateLimit: { max: 10, timeWindow: 60_000 } };

// Step-up verification is authenticated, so key its budget by user, not IP —
// an attacker holding a stolen session cookie could otherwise spread TOTP
// guesses across IPs and never hit the per-IP limit.
const SENSITIVE_PER_USER = {
  rateLimit: {
    max: 10,
    timeWindow: 60_000,
    keyGenerator: (req: import('fastify').FastifyRequest) => req.auth?.user.id ?? req.ip,
  },
};

const stepUpSchema = z.object({
  method: z.enum(['totp', 'email_otp', 'recovery', 'webauthn']),
  code: z.string().optional(),
  response: z.record(z.string(), z.unknown()).optional(),
});

/** Authenticated MFA enrollment/management. All mutations require step-up. */
export async function registerAccountMfaRoutes(app: FastifyInstance): Promise<void> {
  const regSecret = app.config.SESSION_SECRET_PUBLIC;

  // Re-establish step-up freshness mid-session. Without this, the window simply
  // expires and every step-up-gated route 403s for the rest of the session —
  // /auth/mfa/verify can't help, it needs a login-issued pending token.
  app.post('/account/step-up/challenge', { config: SENSITIVE }, async (req, reply) => {
    const auth = app.authenticate(req);
    const body = parse(z.object({ method: z.enum(['email_otp', 'webauthn']) }), req.body);
    if (body.method === 'email_otp') {
      await app.services.mfa.sendEmailOtp(auth.user.id, 'step_up');
      return reply.send({ ok: true });
    }
    const options = await app.services.mfa.beginWebauthnAuthentication(auth.user.id);
    const pendingId = await app.startMfaChallenge(req, reply, auth.user.id, 'public');
    await app.services.mfa.setPendingChallenge(pendingId, options.challenge);
    return reply.send({ options });
  });

  app.post('/account/step-up', { config: SENSITIVE_PER_USER }, async (req, reply) => {
    const auth = app.authenticate(req);
    await app.services.auth.assertStepUpAllowed(auth.user.id);
    const body = parse(stepUpSchema, req.body);
    let ok = false;
    if (body.method === 'totp' && body.code) {
      ok = await app.services.mfa.verifyTotp(auth.user.id, body.code);
    } else if (body.method === 'email_otp' && body.code) {
      ok = await app.services.mfa.verifyEmailOtp(auth.user.id, body.code, 'step_up');
    } else if (body.method === 'recovery' && body.code) {
      ok = await app.services.mfa.verifyRecoveryCode(auth.user.id, body.code);
    } else if (body.method === 'webauthn' && body.response) {
      const pending = await app.getPending(req);
      await app.services.mfa.assertPendingNotLocked(pending);
      if (pending.userId !== auth.user.id) throw badRequest('mfa_failed', 'Verification failed');
      if (!pending.webauthnChallenge) throw badRequest('no_challenge', 'No WebAuthn challenge in progress');
      ok = await app.services.mfa.finishWebauthnAuthentication(
        auth.user.id,
        pending.webauthnChallenge,
        body.response as never
      );
      if (ok) {
        await app.services.mfa.consumePendingToken(pending.id);
        app.clearMfaChallenge(reply);
      } else {
        await app.services.mfa.registerFailedPendingAttempt(pending.id);
      }
    }
    if (!ok) {
      await app.services.auth.registerStepUpFailure(auth.user.id, req.ip);
      throw badRequest('mfa_failed', 'Verification failed');
    }
    await app.services.auth.clearStepUpFailures(auth.user.id);
    await app.services.session.markMfaVerified(auth.session.id);
    return reply.send({ ok: true });
  });

  app.get('/account/mfa', async (req, reply) => {
    const auth = app.authenticate(req);
    const enrollments = await app.db
      .select()
      .from(mfaEnrollments)
      .where(and(eq(mfaEnrollments.userId, auth.user.id), gt(mfaEnrollments.verifiedAt, new Date(0))));
    const creds = await app.db
      .select()
      .from(webauthnCredentials)
      .where(eq(webauthnCredentials.userId, auth.user.id));
    const status: MfaStatus = {
      totpEnrolled: enrollments.some((e) => e.type === 'totp'),
      emailOtpEnrolled: enrollments.some((e) => e.type === 'email_otp'),
      webauthnCredentials: creds.map((c) => ({
        id: c.id,
        nickname: c.nickname,
        lastUsedAt: c.lastUsedAt?.toISOString() ?? null,
      })),
      recoveryCodesRemaining: await app.services.mfa.recoveryCodesRemaining(auth.user.id),
    };
    return reply.send(status);
  });

  // --- TOTP ---
  app.post('/account/mfa/totp/begin', async (req, reply) => {
    const auth = await app.requireStepUp(req);
    const result = await app.services.mfa.beginTotpEnrollment(auth.user.id, auth.user.username);
    return reply.send(result);
  });

  app.post('/account/mfa/totp/confirm', async (req, reply) => {
    const auth = await app.requireStepUp(req);
    const { code } = parse(z.object({ code: totpCodeSchema, password: z.string().optional() }), req.body);
    const ok = await app.services.mfa.confirmTotpEnrollment(auth.user.id, code);
    if (!ok) throw badRequest('mfa_failed', 'Invalid code');
    return reply.send({ ok: true });
  });

  app.delete('/account/mfa/totp', async (req, reply) => {
    const auth = await app.requireStepUp(req);
    await app.db.delete(mfaEnrollments).where(and(eq(mfaEnrollments.userId, auth.user.id), eq(mfaEnrollments.type, 'totp')));
    await app.services.audit.record({ actorUserId: auth.user.id, actorType: 'user', action: 'mfa.totp_disabled', targetType: 'user', targetId: auth.user.id, ip: req.ip });
    return reply.send({ ok: true });
  });

  // --- Email OTP (regular users only) ---
  app.post('/account/mfa/email-otp/enable', async (req, reply) => {
    const auth = await app.requireStepUp(req);
    // Requires a verified primary email.
    const [u] = await app.db.select().from(users).where(eq(users.id, auth.user.id)).limit(1);
    if (!u) throw badRequest('not_found', 'User not found');
    await app.services.mfa.enableEmailOtp(auth.user.id);
    await app.services.audit.record({ actorUserId: auth.user.id, actorType: 'user', action: 'mfa.email_otp_enabled', targetType: 'user', targetId: auth.user.id, ip: req.ip });
    return reply.send({ ok: true });
  });

  app.delete('/account/mfa/email-otp', async (req, reply) => {
    const auth = await app.requireStepUp(req);
    await app.db.delete(mfaEnrollments).where(and(eq(mfaEnrollments.userId, auth.user.id), eq(mfaEnrollments.type, 'email_otp')));
    return reply.send({ ok: true });
  });

  // --- WebAuthn ---
  app.post('/account/mfa/webauthn/options', async (req, reply) => {
    const auth = await app.requireStepUp(req);
    const options = await app.services.mfa.beginWebauthnRegistration(auth.user.id, auth.user.username);
    reply.setCookie(REG_COOKIE, signValue(packChallenge(auth.user.id, options.challenge), regSecret), {
      httpOnly: true,
      secure: app.config.isProduction,
      sameSite: 'lax',
      path: '/',
      maxAge: Math.floor(REG_TTL_MS / 1000),
    });
    return reply.send(options);
  });

  app.post('/account/mfa/webauthn/verify', async (req, reply) => {
    const auth = app.authenticate(req);
    const raw = req.cookies[REG_COOKIE];
    const packed = raw ? unsignValue(raw, regSecret) : null;
    const challenge = packed ? unpackChallenge(packed, auth.user.id) : null;
    if (!challenge) throw badRequest('no_challenge', 'No registration challenge in progress');
    const body = parse(
      z.object({ response: z.unknown(), nickname: z.string().max(64).optional() }),
      req.body
    );
    const ok = await app.services.mfa.finishWebauthnRegistration(
      auth.user.id,
      challenge,
      body.response as never,
      body.nickname
    );
    reply.clearCookie(REG_COOKIE, { path: '/' });
    if (!ok) throw badRequest('mfa_failed', 'WebAuthn registration failed');
    return reply.send({ ok: true });
  });

  app.delete('/account/mfa/webauthn/:id', async (req, reply) => {
    const auth = await app.requireStepUp(req);
    const { id } = parse(idParamSchema, req.params);
    await app.db
      .delete(webauthnCredentials)
      .where(and(eq(webauthnCredentials.id, id), eq(webauthnCredentials.userId, auth.user.id)));
    await app.services.audit.record({ actorUserId: auth.user.id, actorType: 'user', action: 'mfa.webauthn_removed', targetType: 'webauthn_credential', targetId: id, ip: req.ip });
    return reply.send({ ok: true });
  });

  // --- Recovery codes ---
  app.post('/account/mfa/recovery/regenerate', async (req, reply) => {
    const auth = await app.requireStepUp(req);
    const codes = await app.services.mfa.generateRecoveryCodes(auth.user.id);
    await app.services.audit.record({ actorUserId: auth.user.id, actorType: 'user', action: 'mfa.recovery_regenerated', targetType: 'user', targetId: auth.user.id, ip: req.ip });
    return reply.send({ codes });
  });
}
