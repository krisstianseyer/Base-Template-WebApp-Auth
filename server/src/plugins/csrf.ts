import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import { forbidden } from '../lib/errors';

/**
 * Origin-based CSRF protection for cookie sessions. State-changing requests
 * (non-GET/HEAD/OPTIONS) must carry an Origin (or Referer) header matching the
 * expected origin for this namespace. Combined with SameSite=Lax cookies and the
 * `__Host-` prefix, this blocks cross-site form/fetch CSRF.
 */
export interface CsrfOptions {
  expectedOrigin: string;
}

export const csrf = fp<CsrfOptions>(async function csrf(app: FastifyInstance, opts) {
  const safe = new Set(['GET', 'HEAD', 'OPTIONS']);
  const expected = new URL(opts.expectedOrigin).origin;

  app.addHook('onRequest', async (req) => {
    if (safe.has(req.method)) return;

    const origin = req.headers.origin;
    if (origin) {
      if (origin !== expected) throw forbidden('CSRF origin mismatch');
      return;
    }
    // No Origin header (older browsers / same-origin GET-turned-POST): fall back
    // to Referer host check.
    const referer = req.headers.referer;
    if (referer) {
      let refOrigin: string;
      try {
        refOrigin = new URL(referer).origin;
      } catch {
        throw forbidden('CSRF referer invalid');
      }
      if (refOrigin !== expected) throw forbidden('CSRF referer mismatch');
      return;
    }
    throw forbidden('CSRF check failed: missing Origin');
  });
});
