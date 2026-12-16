import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { users } from '../../db/schema/index';
import { parse } from '../../lib/validate';
import { hashPassword, verifyPassword } from '../../lib/password';
import { isPasswordBreached } from '../../lib/password-breach';
import { AppError, GENERIC_AUTH_ERROR, badRequest, forbidden } from '../../lib/errors';

const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
  turnstileToken: z.string().optional(),
});
const totpConfirmSchema = z.object({ code: z.string().min(6).max(8) });
const changePwSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(12).max(1024),
});
const webauthnFinishSchema = z.object({ response: z.record(z.string(), z.unknown()) });
const challengeSchema = z.object({
  method: z.enum(['totp', 'webauthn', 'recovery']),
  code: z.string().optional(),
  response: z.unknown().optional(),
});

const SENSITIVE = { rateLimit: { max: 10, timeWindow: 60_000 } };

// Authenticated step-up: key the budget by user so TOTP guesses with a stolen
// admin cookie can't be spread across IPs to dodge the per-IP limit.
const SENSITIVE_PER_USER = {
  rateLimit: {
    max: 10,
    timeWindow: 60_000,
    keyGenerator: (req: import('fastify').FastifyRequest) => req.auth?.user.id ?? req.ip,
  },
};

/**
 * Admin authentication + forced onboarding routes. Admin MFA is TOTP/WebAuthn
 * only (email OTP is never an admin factor). Until an admin clears the forced
 * password change and enrolls a strong factor, `requireAdmin` blocks every other
 * route, so these are the only ones reachable.
 */
export async function registerAdminAuthRoutes(app: FastifyInstance): Promise<void> {
  app.post('/auth/login', { config: SENSITIVE }, async (req, reply) => {
    const body = parse(loginSchema, req.body);
    await app.assertTurnstile(req);
    const result = await app.services.auth.login({
      username: body.username,
      password: body.password,
      ip: req.ip,
    });
    // Role check AFTER password verification, generic failure to avoid enumeration.
    const [u] = await app.db
      .select({ role: users.role })
      .from(users)
      .where(eq(users.id, result.userId))
      .limit(1);
    if (!u || u.role !== 'admin') {
      throw new AppError(401, 'invalid_credentials', GENERIC_AUTH_ERROR);
    }
    if (result.status === 'mfa_required') {
      const strong = result.methods.filter((m) => m === 'totp' || m === 'webauthn');
      if (strong.length > 0) {
        await app.startMfaChallenge(req, reply, result.userId, 'admin');
        return reply.send({ mfaRequired: true, methods: strong });
      }
      // Email OTP is not an admin factor. A promoted user who only has email OTP
      // gets a session that can reach the enrollment routes and nothing else,
      // instead of a challenge screen with no valid method.
    }
    // No MFA yet (e.g. freshly bootstrapped admin): issue a session so the admin
    // can reach the forced password-change / enrollment routes; requireAdmin
    // still blocks everything else.
    await app.startSession(req, reply, result.userId);
    return reply.send({ ok: true, mustEnrollMfa: true });
  });

  app.post('/auth/mfa/verify', { config: SENSITIVE }, async (req, reply) => {
    const body = parse(challengeSchema, req.body);
    const pending = await app.getPending(req);
    await app.services.mfa.assertPendingNotLocked(pending);
    let ok = false;
    if (body.method === 'totp' && body.code) {
      ok = await app.services.mfa.verifyTotp(pending.userId, body.code);
    } else if (body.method === 'recovery' && body.code) {
      ok = await app.services.mfa.verifyRecoveryCode(pending.userId, body.code);
    } else if (body.method === 'webauthn' && pending.webauthnChallenge && body.response) {
      ok = await app.services.mfa.finishWebauthnAuthentication(
        pending.userId,
        pending.webauthnChallenge,
        body.response as never,
        'admin'
      );
    }
    if (!ok) {
      await app.services.mfa.registerFailedPendingAttempt(pending.id);
      throw new AppError(401, 'invalid_credentials', GENERIC_AUTH_ERROR);
    }
    await app.services.mfa.consumePendingToken(pending.id);
    app.clearMfaChallenge(reply);
    await app.startSession(req, reply, pending.userId, { mfaVerified: true });
    await app.services.audit.record({
      actorUserId: pending.userId,
      actorType: 'admin',
      action: 'admin.login',
      targetType: 'user',
      targetId: pending.userId,
      ip: req.ip,
    });
    return reply.send({ ok: true });
  });

  app.post('/auth/webauthn/challenge', { config: SENSITIVE }, async (req, reply) => {
    const pending = await app.getPending(req);
    const options = await app.services.mfa.beginWebauthnAuthentication(pending.userId, 'admin');
    await app.services.mfa.setPendingChallenge(pending.id, options.challenge);
    return reply.send({ options });
  });

  app.post('/auth/logout', async (req, reply) => {
    await app.endSession(req, reply);
    return reply.send({ ok: true });
  });

  app.get('/auth/status', async (req, reply) => {
    const auth = app.requireAdminSession(req);
    const methods = await app.services.mfa.enrolledMethods(auth.user.id);
    const strong = methods.filter((m) => m === 'totp' || m === 'webauthn');
    return reply.send({
      username: auth.user.username,
      mustChangePassword: auth.user.mustChangePassword,
      mfaEnrolled: strong.length > 0,
    });
  });

  // --- Forced password change ----------------------------------------------
  app.post('/auth/change-password', { config: SENSITIVE }, async (req, reply) => {
    const auth = app.requireAdminSession(req);
    const body = parse(changePwSchema, req.body);
    if (!auth.user.passwordHash || !(await verifyPassword(auth.user.passwordHash, body.currentPassword))) {
      throw forbidden('Current password is incorrect');
    }
    // Same breach screening the public flow applies — an admin credential is the
    // last one that should be allowed to be a known-compromised password.
    if (app.config.HIBP_CHECK_ENABLED) {
      const { breached } = await isPasswordBreached(body.newPassword, req.log);
      if (breached) throw badRequest('password_breached', 'That password appears in known breaches');
    }
    await app.db
      .update(users)
      .set({ passwordHash: await hashPassword(body.newPassword), mustChangePassword: false })
      .where(eq(users.id, auth.user.id));
    // A password change is the standard response to a suspected compromise, so
    // every other admin session must die with it. The current one survives so the
    // forced onboarding flow can continue straight into MFA enrollment.
    await app.services.session.revokeAll(auth.user.id, { exceptId: auth.session.id });
    await app.services.audit.record({
      actorUserId: auth.user.id,
      actorType: 'admin',
      action: 'admin.password_changed',
      targetType: 'user',
      targetId: auth.user.id,
    });
    return reply.send({ ok: true });
  });

  // --- Step-up re-verification ----------------------------------------------
  // `requireAdmin` refuses mutations once the session's proven factor goes
  // stale; these two routes are how it gets refreshed without logging out. They
  // sit on requireAdminSession, not requireAdmin, or re-verifying would itself
  // need a fresh verification.
  app.post('/auth/step-up/webauthn/challenge', { config: SENSITIVE }, async (req, reply) => {
    const auth = app.requireAdminSession(req);
    const options = await app.services.mfa.beginWebauthnAuthentication(auth.user.id, 'admin');
    const pendingId = await app.startMfaChallenge(req, reply, auth.user.id, 'admin');
    await app.services.mfa.setPendingChallenge(pendingId, options.challenge);
    return reply.send({ options });
  });

  app.post('/auth/step-up', { config: SENSITIVE_PER_USER }, async (req, reply) => {
    const auth = app.requireAdminSession(req);
    await app.services.auth.assertStepUpAllowed(auth.user.id);
    const body = parse(challengeSchema, req.body);
    let ok = false;
    if (body.method === 'totp' && body.code) {
      ok = await app.services.mfa.verifyTotp(auth.user.id, body.code);
    } else if (body.method === 'recovery' && body.code) {
      ok = await app.services.mfa.verifyRecoveryCode(auth.user.id, body.code);
    } else if (body.method === 'webauthn' && body.response) {
      const pending = await app.getPending(req);
      await app.services.mfa.assertPendingNotLocked(pending);
      if (pending.userId !== auth.user.id) throw forbidden('Challenge does not match this session');
      if (!pending.webauthnChallenge) throw badRequest('no_challenge', 'No WebAuthn challenge in progress');
      ok = await app.services.mfa.finishWebauthnAuthentication(
        auth.user.id,
        pending.webauthnChallenge,
        body.response as never,
        'admin'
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
      throw new AppError(401, 'invalid_credentials', GENERIC_AUTH_ERROR);
    }
    await app.services.auth.clearStepUpFailures(auth.user.id);
    await app.services.session.markMfaVerified(auth.session.id);
    await app.services.audit.record({
      actorUserId: auth.user.id,
      actorType: 'admin',
      action: 'admin.step_up',
      targetType: 'user',
      targetId: auth.user.id,
      ip: req.ip,
    });
    return reply.send({ ok: true });
  });

  // --- MFA enrollment (TOTP + WebAuthn only) --------------------------------
  app.post('/auth/mfa/totp/begin', async (req, reply) => {
    const auth = await app.requireAdminEnroll(req);
    const result = await app.services.mfa.beginTotpEnrollment(auth.user.id, auth.user.username);
    return reply.send(result);
  });

  app.post('/auth/mfa/totp/confirm', async (req, reply) => {
    const auth = await app.requireAdminEnroll(req);
    const body = parse(totpConfirmSchema, req.body);
    const ok = await app.services.mfa.confirmTotpEnrollment(auth.user.id, body.code);
    if (!ok) throw badRequest('invalid_code', 'That code did not match');
    // Enrolling proves the factor, so the session starts its step-up window here
    // — otherwise a freshly onboarded admin is locked out of every mutation.
    await app.services.session.markMfaVerified(auth.session.id);
    const recovery = await app.services.mfa.generateRecoveryCodes(auth.user.id);
    return reply.send({ ok: true, recoveryCodes: recovery });
  });

  app.post('/auth/mfa/webauthn/begin', async (req, reply) => {
    const auth = await app.requireAdminEnroll(req);
    const options = await app.services.mfa.beginWebauthnRegistration(auth.user.id, auth.user.username, 'admin');
    // Stash challenge on a pending token so /finish can verify it. Use the id
    // startMfaChallenge returns — the cookie it sets is on the reply, so reading
    // it back off this request would 401 every first enrollment attempt.
    const pendingId = await app.startMfaChallenge(req, reply, auth.user.id, 'admin');
    await app.services.mfa.setPendingChallenge(pendingId, options.challenge);
    return reply.send({ options });
  });

  app.post('/auth/mfa/webauthn/finish', async (req, reply) => {
    const auth = await app.requireAdminEnroll(req);
    const pending = await app.getPending(req);
    // The pending cookie is supplied by the caller, so it has to be checked
    // against the session it arrived on — otherwise one admin can drive another
    // admin's challenge, and consume their pending token in the process.
    if (pending.userId !== auth.user.id) {
      throw forbidden('Challenge does not match this session');
    }
    // Never fall back to '' — an empty expected challenge is one the caller can
    // trivially satisfy, turning the signature check into a no-op.
    if (!pending.webauthnChallenge) {
      throw badRequest('no_challenge', 'No registration challenge in progress');
    }
    const body = parse(webauthnFinishSchema, req.body);
    const ok = await app.services.mfa.finishWebauthnRegistration(
      auth.user.id,
      pending.webauthnChallenge,
      body.response as never,
      undefined,
      'admin'
    );
    if (!ok) throw badRequest('invalid_response', 'WebAuthn registration failed');
    await app.services.mfa.consumePendingToken(pending.id);
    await app.services.session.markMfaVerified(auth.session.id);
    const recovery = await app.services.mfa.generateRecoveryCodes(auth.user.id);
    return reply.send({ ok: true, recoveryCodes: recovery });
  });
}
