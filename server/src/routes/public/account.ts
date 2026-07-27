import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  addEmailSchema,
  changeUsernameSchema,
  changePasswordSchema,
} from '@auth-template/shared';
import type { EmailEntry, SessionEntry } from '@auth-template/shared';
import { parse, idParamSchema } from '../../lib/validate';
import { serializeUser } from './serializers';

const SENSITIVE = { rateLimit: { max: 20, timeWindow: 60_000 } };

/** Authenticated account-settings routes: emails, username, password, deletion. */
export async function registerAccountRoutes(app: FastifyInstance): Promise<void> {
  // --- Emails ---
  app.get('/account/emails', async (req, reply) => {
    const auth = app.authenticate(req);
    const rows = await app.services.user.listEmails(auth.user.id);
    const emails: EmailEntry[] = rows.map((e) => ({
      id: e.id,
      email: e.email,
      isPrimary: e.isPrimary,
      isVerified: e.isVerified,
      verifiedAt: e.verifiedAt?.toISOString() ?? null,
    }));
    return reply.send({ emails });
  });

  // Step-up, like every other email/identity mutation. A newly added address is
  // a reset-link destination (`forgot-password` with `sendToBackups`), so adding
  // one silently on a stolen cookie is a full account-takeover step, not a
  // preference change.
  app.post('/account/emails', { config: SENSITIVE }, async (req, reply) => {
    const auth = await app.requireStepUp(req);
    const body = parse(addEmailSchema, req.body);
    const created = await app.services.user.addEmail(auth.user.id, auth.user.username, body.email);
    return reply.code(201).send({ id: created.id });
  });

  app.delete('/account/emails/:id', async (req, reply) => {
    const auth = await app.requireStepUp(req);
    const { id } = parse(idParamSchema, req.params);
    await app.services.user.removeEmail(auth.user.id, id);
    return reply.send({ ok: true });
  });

  app.post('/account/emails/:id/primary', async (req, reply) => {
    const auth = await app.requireStepUp(req);
    const { id } = parse(idParamSchema, req.params);
    await app.services.user.setPrimaryEmail(auth.user.id, id);
    return reply.send({ ok: true });
  });

  // --- Username ---
  app.post('/account/username', { config: SENSITIVE }, async (req, reply) => {
    const auth = await app.requireStepUp(req);
    const body = parse(changeUsernameSchema, req.body);
    await app.services.user.changeUsername(auth.user.id, body.username);
    const user = await serializeUser(app.db, auth.user.id);
    return reply.send({ user });
  });

  // --- Password ---
  app.post('/account/password', { config: SENSITIVE }, async (req, reply) => {
    const auth = app.authenticate(req);
    const body = parse(changePasswordSchema, req.body);
    await app.services.user.changePassword(auth.user.id, body.currentPassword, body.newPassword);
    await app.startSession(req, reply, auth.user.id);
    return reply.send({ ok: true });
  });

  // --- Sessions ---
  app.get('/account/sessions', async (req, reply) => {
    const auth = app.authenticate(req);
    const rows = await app.services.session.listActive(auth.user.id, 'public');
    const sessions: SessionEntry[] = rows.map((s) => ({
      id: s.id,
      ip: s.ip,
      userAgent: s.userAgent,
      lastSeenAt: s.lastSeenAt.toISOString(),
      createdAt: s.createdAt.toISOString(),
      current: s.id === auth.session.id,
    }));
    return reply.send({ sessions });
  });

  app.delete('/account/sessions/:id', async (req, reply) => {
    const auth = app.authenticate(req);
    const { id } = parse(idParamSchema, req.params);
    const own = await app.services.session.listActive(auth.user.id, 'public');
    if (!own.some((s) => s.id === id)) return reply.code(404).send({ error: 'not_found', message: 'Not found' });
    await app.services.session.revoke(id);
    return reply.send({ ok: true });
  });

  // --- Self-deletion (password + step-up MFA) ---
  app.post('/account/delete', { config: SENSITIVE }, async (req, reply) => {
    const auth = await app.requireStepUp(req);
    parse(z.object({ password: z.string().optional(), confirm: z.literal(true) }), req.body);
    await app.services.user.deleteAccount(auth.user.id);
    await app.endSession(req, reply);
    return reply.send({ ok: true });
  });
}
