import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { signValue, unsignValue } from '../lib/crypto';
import { LIFETIMES } from '../lib/durations';
import { unauthorized } from '../lib/errors';
import type { SessionKind } from '../services/session.service';

export interface MfaChallengePluginOptions {
  kind: SessionKind;
  secret: string;
}

/**
 * Manages the short-lived MFA pending cookie that bridges password-OK and
 * factor-OK during login. Registered per namespace with a distinct cookie name
 * and the namespace signing secret.
 */
export const mfaChallengePlugin = fp<MfaChallengePluginOptions>(async function mfaChallengePlugin(
  app: FastifyInstance,
  opts
) {
  const { kind, secret } = opts;
  const isProd = app.config.isProduction;
  const cookieName = isProd
    ? kind === 'admin'
      ? '__Host-admin_mfa_pending'
      : '__Host-mfa_pending'
    : kind === 'admin'
      ? 'admin_mfa_pending'
      : 'mfa_pending';

  app.decorate(
    'startMfaChallenge',
    async function startMfaChallenge(
      req: FastifyRequest,
      reply: FastifyReply,
      userId: string,
      challengeKind: SessionKind
    ): Promise<string> {
      const { token, id } = await app.services.mfa.createPendingToken({
        userId,
        kind: challengeKind,
        ip: req.ip,
        userAgent: req.headers['user-agent'] ?? null,
      });
      reply.setCookie(cookieName, signValue(token, secret), {
        httpOnly: true,
        secure: isProd,
        sameSite: 'lax',
        path: '/',
        maxAge: Math.floor(LIFETIMES.mfaPending / 1000),
      });
      // Returned so a caller that needs the row it just created can use it
      // directly. Reading it back with getPending() cannot work: the cookie was
      // set on the reply, so it is not on this request.
      return id;
    }
  );

  /** Resolves the pending token to a userId + pending row id, or throws. */
  app.decorate('getPending', async function getPending(req: FastifyRequest) {
    const raw = req.cookies[cookieName];
    if (!raw) throw unauthorized('No MFA challenge in progress');
    const token = unsignValue(raw, secret);
    if (!token) throw unauthorized('No MFA challenge in progress');
    const row = await app.services.mfa.resolvePendingToken(token, kind);
    if (!row) throw unauthorized('MFA challenge expired');
    return row;
  });

  app.decorate('clearMfaChallenge', function clearMfaChallenge(reply: FastifyReply) {
    reply.clearCookie(cookieName, { path: '/' });
  });
});

declare module 'fastify' {
  interface FastifyInstance {
    startMfaChallenge(
      req: FastifyRequest,
      reply: FastifyReply,
      userId: string,
      challengeKind: SessionKind
    ): Promise<string>;
    getPending(req: FastifyRequest): Promise<import('../db/schema/index').MfaPendingToken>;
    clearMfaChallenge(reply: FastifyReply): void;
  }
}
