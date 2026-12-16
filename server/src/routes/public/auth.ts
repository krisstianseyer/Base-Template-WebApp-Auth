import type { FastifyInstance } from 'fastify';
import {
  registerSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from '@auth-template/shared';
import { parse } from '../../lib/validate';
import { serializeUser } from './serializers';

const SENSITIVE = { rateLimit: { max: 10, timeWindow: 60_000 } };

/** Public authentication routes: register, verify, login, logout, forgot/reset. */
export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  app.post('/auth/register', { config: SENSITIVE }, async (req, reply) => {
    const body = parse(registerSchema, req.body);
    await app.assertTurnstile(req);
    const referralCode = body.referralCode ?? (req.cookies['ref'] || undefined);
    await app.services.auth.register({
      username: body.username,
      email: body.email,
      password: body.password,
      ip: req.ip,
      referralCode,
    });
    // Do not auto-login; user must verify (login allowed pre-verify, but keep flows explicit).
    return reply.code(201).send({ ok: true });
  });

  app.post('/auth/verify-email', { config: SENSITIVE }, async (req, reply) => {
    const body = parse(verifyEmailSchema, req.body);
    await app.services.auth.verifyEmail(body.token);
    return reply.send({ ok: true });
  });

  // Authenticated: the banner on an unverified account calls this. Keyed by
  // user, not IP, so a shared NAT can't exhaust the budget for everyone.
  app.post(
    '/auth/resend-verification',
    {
      config: {
        rateLimit: {
          max: 3,
          timeWindow: 15 * 60_000,
          keyGenerator: (req: import('fastify').FastifyRequest) =>
            req.auth?.user.id ?? req.ip,
        },
      },
    },
    async (req, reply) => {
      const auth = app.authenticate(req);
      await app.services.auth.resendVerification(auth.user.id);
      return reply.send({ ok: true });
    },
  );

  app.post('/auth/login', { config: SENSITIVE }, async (req, reply) => {
    const body = parse(loginSchema, req.body);
    await app.assertTurnstile(req);
    const result = await app.services.auth.login({
      username: body.username,
      password: body.password,
      ip: req.ip,
    });
    if (result.status === 'mfa_required') {
      await app.startMfaChallenge(req, reply, result.userId, 'public');
      return reply.send({ mfaRequired: true, methods: result.methods });
    }
    await app.startSession(req, reply, result.userId);
    const user = await serializeUser(app.db, result.userId);
    return reply.send({ user });
  });

  app.post('/auth/logout', async (req, reply) => {
    await app.endSession(req, reply);
    return reply.send({ ok: true });
  });

  app.post('/auth/logout-all', async (req, reply) => {
    const auth = app.authenticate(req);
    const revoked = await app.services.auth.logoutEverywhere(auth.user.id);
    await app.endSession(req, reply);
    return reply.send({ ok: true, revoked });
  });

  app.post('/auth/forgot-password', { config: SENSITIVE }, async (req, reply) => {
    const body = parse(forgotPasswordSchema, req.body);
    await app.assertTurnstile(req);
    await app.services.auth.requestPasswordReset({
      identifier: body.identifier,
      sendToBackups: body.sendToBackups,
      ip: req.ip,
    });
    // Identical response always (no enumeration).
    return reply.send({ ok: true });
  });

  app.post('/auth/reset-password', { config: SENSITIVE }, async (req, reply) => {
    const body = parse(resetPasswordSchema, req.body);
    await app.services.auth.resetPassword({ token: body.token, password: body.password });
    return reply.send({ ok: true });
  });

  app.get('/auth/me', async (req, reply) => {
    const auth = app.authenticate(req);
    const user = await serializeUser(app.db, auth.user.id);
    return reply.send({ user });
  });
}
