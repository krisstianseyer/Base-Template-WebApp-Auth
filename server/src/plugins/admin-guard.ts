import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { forbidden, unauthorized } from '../lib/errors';
import type { AuthContext } from './session';

/**
 * Admin authorization gates. Layered on top of the admin-namespace session
 * plugin (separate cookie + secret). Two tiers:
 *
 *  - requireAdminSession: authenticated admin (role=admin). Reachable while the
 *    admin still must change their bootstrap password or enroll MFA — used only
 *    by the password-change and MFA-enrollment routes.
 *  - requireAdmin: the full gate for every other admin route. Refuses until the
 *    admin has cleared the forced password change AND enrolled a strong factor
 *    (TOTP or WebAuthn — email OTP is never an admin factor, decision §12.1).
 */
export const adminGuard = fp(async function adminGuard(app: FastifyInstance) {
  app.decorate('requireAdminSession', function requireAdminSession(req: FastifyRequest): AuthContext {
    if (!req.auth) throw unauthorized();
    if (req.auth.user.role !== 'admin') throw forbidden('Admin access required');
    return req.auth;
  });

  app.decorate('requireAdmin', async function requireAdmin(req: FastifyRequest): Promise<AuthContext> {
    const auth = app.requireAdminSession(req);
    if (auth.user.mustChangePassword) {
      throw forbidden('Password change required before continuing');
    }
    const methods = await app.services.mfa.enrolledMethods(auth.user.id);
    const strong = methods.filter((m) => m === 'totp' || m === 'webauthn');
    if (strong.length === 0) {
      throw forbidden('MFA enrollment required before continuing');
    }
    return auth;
  });
});

declare module 'fastify' {
  interface FastifyInstance {
    requireAdminSession(req: FastifyRequest): AuthContext;
    requireAdmin(req: FastifyRequest): Promise<AuthContext>;
  }
}
