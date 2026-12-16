import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError, forbidden, unauthorized } from '../lib/errors';
import type { AuthContext } from './session';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// ponytail: one flat window for every mutation, not per-action risk tiers.
const STEP_UP_MAX_AGE_MS = 15 * 60 * 1000;

/**
 * Admin authorization gates. Layered on top of the admin-namespace session
 * plugin (separate cookie + secret). Two tiers:
 *
 *  - requireAdminSession: authenticated admin (role=admin). Reachable while the
 *    admin still must change their bootstrap password or enroll MFA — used only
 *    by the password-change and MFA-enrollment routes.
 *  - requireAdmin: the full gate for every other admin route. Refuses until the
 *    admin has cleared the forced password change AND enrolled a strong factor
 *    (TOTP or WebAuthn — email OTP is never an admin factor, decision §12.1),
 *    and additionally requires a recently proven factor for any mutation.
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
    // Step-up: a stolen admin session cookie is worth far less if it can only
    // read. Every state change needs a factor proven recently, refreshed via
    // POST /admin/api/auth/step-up. Reads stay open for the session's lifetime.
    if (!READ_METHODS.has(req.method)) {
      const verifiedAt = auth.session.mfaVerifiedAt?.getTime() ?? 0;
      if (Date.now() - verifiedAt > STEP_UP_MAX_AGE_MS) {
        throw new AppError(403, 'mfa_stale', 'Re-verify your second factor to continue');
      }
    }
    return auth;
  });

  /**
   * Guard for the MFA *enrollment* routes. Confirming an enrollment stamps the
   * step-up window, so a plain session check here would let a stolen admin
   * cookie enroll an attacker-controlled factor and mint its own step-up —
   * defeating `requireAdmin` entirely. First-factor onboarding stays open (an
   * admin with nothing enrolled has no way to prove anything); adding a further
   * factor needs a recently proven one, which is what the public tree already
   * does via `requireStepUp`.
   */
  app.decorate(
    'requireAdminEnroll',
    async function requireAdminEnroll(req: FastifyRequest): Promise<AuthContext> {
      const auth = app.requireAdminSession(req);
      const methods = await app.services.mfa.enrolledMethods(auth.user.id);
      // Only a *strong* factor counts here. A user promoted after enrolling
      // email OTP on the public side has methods.length > 0 but no acceptable
      // admin factor, and requiring step-up would deadlock them out of the one
      // route that can fix it.
      const strong = methods.filter((m) => m === 'totp' || m === 'webauthn');
      if (strong.length === 0) return auth;
      const verifiedAt = auth.session.mfaVerifiedAt?.getTime() ?? 0;
      if (Date.now() - verifiedAt > STEP_UP_MAX_AGE_MS) {
        throw new AppError(403, 'mfa_stale', 'Re-verify your second factor to continue');
      }
      return auth;
    }
  );
});

declare module 'fastify' {
  interface FastifyInstance {
    requireAdminSession(req: FastifyRequest): AuthContext;
    requireAdmin(req: FastifyRequest): Promise<AuthContext>;
    requireAdminEnroll(req: FastifyRequest): Promise<AuthContext>;
  }
}
