import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { users } from '../../db/schema/index';
import { parse } from '../../lib/validate';
import { hashPassword, verifyPassword } from '../../lib/password';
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
const challengeSchema = z.object({
  method: z.enum(['totp', 'webauthn', 'recovery']),
  code: z.string().optional(),
  response: z.unknown().optional(),
});

const SENSITIVE = { rateLimit: { max: 10, timeWindow: 60_000 } };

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
      await app.startMfaChallenge(req, reply, result.userId, 'admin');
      return reply.send({ mfaRequired: true, methods: strong });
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
        body.response as never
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
    const options = await app.services.mfa.beginWebauthnAuthentication(pending.userId);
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
    await app.db
      .update(users)
      .set({ passwordHash: await hashPassword(body.newPassword), mustChangePassword: false })
      .where(eq(users.id, auth.user.id));
    await app.services.audit.record({
      actorUserId: auth.user.id,
      actorType: 'admin',
      action: 'admin.password_changed',
      targetType: 'user',
      targetId: auth.user.id,
    });
    return reply.send({ ok: true });
  });

  // --- MFA enrollment (TOTP + WebAuthn only) --------------------------------
  app.post('/auth/mfa/totp/begin', async (req, reply) => {
    const auth = app.requireAdminSession(req);
    const result = await app.services.mfa.beginTotpEnrollment(auth.user.id, auth.user.username);
    return reply.send(result);
  });

  app.post('/auth/mfa/totp/confirm', async (req, reply) => {
    const auth = app.requireAdminSession(req);
    const body = parse(totpConfirmSchema, req.body);
    const ok = await app.services.mfa.confirmTotpEnrollment(auth.user.id, body.code);
    if (!ok) throw badRequest('invalid_code', 'That code did not match');
    const recovery = await app.services.mfa.generateRecoveryCodes(auth.user.id);
    return reply.send({ ok: true, recoveryCodes: recovery });
  });

  app.post('/auth/mfa/webauthn/begin', async (req, reply) => {
    const auth = app.requireAdminSession(req);
    const options = await app.services.mfa.beginWebauthnRegistration(auth.user.id, auth.user.username);
    // Stash challenge on a pending token so /finish can verify it.
    await app.startMfaChallenge(req, reply, auth.user.id, 'admin');
    const pending = await app.getPending(req);
    await app.services.mfa.setPendingChallenge(pending.id, options.challenge);
    return reply.send({ options });
  });

  app.post('/auth/mfa/webauthn/finish', async (req, reply) => {
    const auth = app.requireAdminSession(req);
    const pending = await app.getPending(req);
    const ok = await app.services.mfa.finishWebauthnRegistration(
      auth.user.id,
      pending.webauthnChallenge ?? '',
      (req.body as { response: unknown }).response as never
    );
    if (!ok) throw badRequest('invalid_response', 'WebAuthn registration failed');
    await app.services.mfa.consumePendingToken(pending.id);
    const recovery = await app.services.mfa.generateRecoveryCodes(auth.user.id);
    return reply.send({ ok: true, recoveryCodes: recovery });
  });
}
