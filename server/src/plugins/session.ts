import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { userEmails } from '../db/schema/index';
import { signValue, unsignValue } from '../lib/crypto';
import { AppError, forbidden, unauthorized } from '../lib/errors';
import { LIFETIMES, sessionLifetime } from '../lib/durations';
import type { SessionContext, SessionKind } from '../services/session.service';

export interface SessionPluginOptions {
  kind: SessionKind;
  secret: string;
}

export interface AuthContext {
  user: SessionContext['user'];
  session: SessionContext['session'];
}

/**
 * Wires cookie <-> session service for one namespace. Registered separately in
 * the public and admin route trees with distinct cookie names and signing
 * secrets, so a public cookie can never authenticate on the admin host.
 */
export const sessionPlugin = fp<SessionPluginOptions>(async function sessionPlugin(
  app: FastifyInstance,
  opts
) {
  const { kind, secret } = opts;
  const isProd = app.config.isProduction;
  // `__Host-` prefix pins the cookie to the exact host with Secure + Path=/.
  const cookieName = isProd
    ? kind === 'admin'
      ? '__Host-admin_session'
      : '__Host-session'
    : kind === 'admin'
      ? 'admin_session'
      : 'session';

  const { absoluteMs } = sessionLifetime(kind);

  function cookieOptions() {
    return {
      httpOnly: true,
      secure: isProd,
      sameSite: 'lax' as const,
      path: '/',
      maxAge: Math.floor(absoluteMs / 1000),
    };
  }

  app.addHook('onRequest', async (req: FastifyRequest) => {
    req.auth = null;
    const raw = req.cookies[cookieName];
    if (!raw) return;
    const token = unsignValue(raw, secret);
    if (!token) return;
    const ctx = await app.services.session.resolve(token, kind);
    if (ctx) req.auth = { user: ctx.user, session: ctx.session };
  });

  app.decorate(
    'startSession',
    async function startSession(
      req: FastifyRequest,
      reply: FastifyReply,
      userId: string,
      extra: { mfaVerified?: boolean } = {}
    ): Promise<string> {
      const { token, sessionId } = await app.services.session.create({
        userId,
        kind,
        ip: req.ip,
        userAgent: req.headers['user-agent'] ?? null,
        mfaVerified: extra.mfaVerified,
      });
      reply.setCookie(cookieName, signValue(token, secret), cookieOptions());
      return sessionId;
    }
  );

  app.decorate('endSession', async function endSession(req: FastifyRequest, reply: FastifyReply) {
    if (req.auth) await app.services.session.revoke(req.auth.session.id);
    reply.clearCookie(cookieName, { path: '/' });
  });

  app.decorate('authenticate', function authenticate(req: FastifyRequest): AuthContext {
    if (!req.auth) throw unauthorized();
    return req.auth;
  });

  /**
   * Requires a verified primary email for email-dependent actions. The lookup is
   * a query, so this is async — the previous synchronous version could only ever
   * return the auth context unchecked, which is worse than not having the guard
   * at all.
   */
  app.decorate(
    'requireVerifiedEmail',
    async function requireVerifiedEmail(req: FastifyRequest): Promise<AuthContext> {
      const auth = app.authenticate(req);
      const [primary] = await app.db
        .select({ isVerified: userEmails.isVerified })
        .from(userEmails)
        .where(and(eq(userEmails.userId, auth.user.id), eq(userEmails.isPrimary, true)))
        .limit(1);
      if (!primary?.isVerified) {
        throw new AppError(403, 'email_unverified', 'Verify your email address first');
      }
      return auth;
    }
  );

  app.decorate(
    'requireStepUp',
    async function requireStepUp(req: FastifyRequest): Promise<AuthContext> {
      const auth = app.authenticate(req);
      // A lockout from repeated step-up failures blocks re-auth attempts even if
      // the session's earlier factor proof is still inside the freshness window.
      await app.services.auth.assertStepUpAllowed(auth.user.id);
      const methods = await app.services.mfa.enrolledMethods(auth.user.id);
      if (methods.length > 0) {
        const fresh = await app.services.session.isStepUpFresh(
          auth.session.id,
          LIFETIMES.stepUpWindow
        );
        if (!fresh) throw forbidden('Step-up authentication required', 'step_up_required');
        return auth;
      }
      // No MFA enrolled: require password re-entry in the request body.
      const password = (req.body as { password?: string } | undefined)?.password;
      if (!password || !auth.user.passwordHash) {
        throw forbidden('Password confirmation required', 'password_confirmation_required');
      }
      const ok = await app.services.auth.confirmPassword({
        userId: auth.user.id,
        password,
        ip: req.ip,
      });
      if (!ok) throw forbidden('Password confirmation failed');
      return auth;
    }
  );

  app.decorate('sessionKind', kind);
});

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
  interface FastifyInstance {
    sessionKind: SessionKind;
    startSession(
      req: FastifyRequest,
      reply: FastifyReply,
      userId: string,
      extra?: { mfaVerified?: boolean }
    ): Promise<string>;
    endSession(req: FastifyRequest, reply: FastifyReply): Promise<void>;
    authenticate(req: FastifyRequest): AuthContext;
    requireVerifiedEmail(req: FastifyRequest): Promise<AuthContext>;
    requireStepUp(req: FastifyRequest): Promise<AuthContext>;
  }
}
