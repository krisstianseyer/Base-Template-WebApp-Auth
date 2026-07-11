import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parse } from '../../lib/validate';
import { badRequest } from '../../lib/errors';
import { serializeUser } from './serializers';

const verifySchema = z.object({
  method: z.enum(['totp', 'email_otp', 'recovery']),
  code: z.string().min(1).max(64),
});

const SENSITIVE = { rateLimit: { max: 10, timeWindow: 60_000 } };

/**
 * Login-time MFA challenge routes. All require a valid pending cookie (issued
 * after the password step). On success the pending token is consumed and a full
 * session is created with a fresh mfa_verified_at.
 */
export async function registerMfaChallengeRoutes(app: FastifyInstance): Promise<void> {
  async function completeLogin(req: FastifyRequest, reply: FastifyReply, userId: string, pendingId: string) {
    await app.services.mfa.consumePendingToken(pendingId);
    app.clearMfaChallenge(reply);
    await app.startSession(req, reply, userId, { mfaVerified: true });
    await app.services.audit.record({ actorUserId: userId, actorType: 'user', action: 'auth.login', targetType: 'user', targetId: userId, ip: req.ip });
    const user = await serializeUser(app.db, userId);
    return reply.send({ user });
  }

  app.post('/auth/mfa/verify', { config: SENSITIVE }, async (req, reply) => {
    const body = parse(verifySchema, req.body);
    const pending = await app.getPending(req);
    await app.services.mfa.assertPendingNotLocked(pending);
    let ok = false;
    if (body.method === 'totp') ok = await app.services.mfa.verifyTotp(pending.userId, body.code);
    else if (body.method === 'email_otp') ok = await app.services.mfa.verifyEmailOtp(pending.userId, body.code, 'login');
    else if (body.method === 'recovery') ok = await app.services.mfa.verifyRecoveryCode(pending.userId, body.code);
    if (!ok) {
      await app.services.mfa.registerFailedPendingAttempt(pending.id);
      throw badRequest('mfa_failed', 'Invalid code');
    }
    return completeLogin(req, reply, pending.userId, pending.id);
  });

  app.post('/auth/mfa/email-otp/send', { config: SENSITIVE }, async (req, reply) => {
    const pending = await app.getPending(req);
    await app.services.mfa.sendEmailOtp(pending.userId, 'login');
    return reply.send({ ok: true });
  });

  app.post('/auth/mfa/webauthn/options', { config: SENSITIVE }, async (req, reply) => {
    const pending = await app.getPending(req);
    const options = await app.services.mfa.beginWebauthnAuthentication(pending.userId);
    await app.services.mfa.setPendingChallenge(pending.id, options.challenge);
    return reply.send(options);
  });

  app.post('/auth/mfa/webauthn/verify', { config: SENSITIVE }, async (req, reply) => {
    const pending = await app.getPending(req);
    await app.services.mfa.assertPendingNotLocked(pending);
    if (!pending.webauthnChallenge) throw badRequest('no_challenge', 'No WebAuthn challenge in progress');
    const ok = await app.services.mfa.finishWebauthnAuthentication(
      pending.userId,
      pending.webauthnChallenge,
      req.body as never
    );
    if (!ok) {
      await app.services.mfa.registerFailedPendingAttempt(pending.id);
      throw badRequest('mfa_failed', 'WebAuthn verification failed');
    }
    return completeLogin(req, reply, pending.userId, pending.id);
  });
}
