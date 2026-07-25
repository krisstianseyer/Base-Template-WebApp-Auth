import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { badRequest } from '../lib/errors';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/**
 * Cloudflare Turnstile server-side verification. Exposes `assertTurnstile(req)`
 * which reads `turnstileToken` from the request body and calls siteverify.
 * `TURNSTILE_DEV_BYPASS=true` short-circuits for local dev/tests.
 */
export const turnstile = fp(async function turnstile(app: FastifyInstance) {
  const { TURNSTILE_SECRET_KEY, TURNSTILE_DEV_BYPASS } = app.config;

  async function assertTurnstile(req: FastifyRequest): Promise<void> {
    if (TURNSTILE_DEV_BYPASS) return;
    const token = (req.body as { turnstileToken?: string } | undefined)?.turnstileToken;
    if (!token) throw badRequest('turnstile_required', 'Captcha verification required');

    const form = new URLSearchParams();
    form.set('secret', TURNSTILE_SECRET_KEY);
    form.set('response', token);
    if (req.ip) form.set('remoteip', req.ip);

    let ok = false;
    try {
      // Node's fetch has no default timeout: without this a hung siteverify
      // holds the connection open on register/login/forgot-password, the three
      // routes an attacker is already hammering. Fail closed instead.
      const res = await fetch(SITEVERIFY_URL, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(5000),
      });
      const data = (await res.json()) as { success: boolean };
      ok = data.success === true;
    } catch (err) {
      app.log.error({ err }, 'turnstile siteverify failed');
      throw badRequest('turnstile_failed', 'Captcha verification failed');
    }
    if (!ok) throw badRequest('turnstile_failed', 'Captcha verification failed');
  }

  app.decorate('assertTurnstile', assertTurnstile);
});

declare module 'fastify' {
  interface FastifyInstance {
    assertTurnstile(req: FastifyRequest): Promise<void>;
  }
}
