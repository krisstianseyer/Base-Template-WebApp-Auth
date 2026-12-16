import type { FastifyInstance } from 'fastify';
import { sessionPlugin } from '../../plugins/session';
import { mfaChallengePlugin } from '../../plugins/mfa-challenge';
import { turnstile } from '../../plugins/turnstile';
import { csrf } from '../../plugins/csrf';
import { rateLimitPlugin } from '../../plugins/rate-limit';
import { adminGuard } from '../../plugins/admin-guard';
import { registerAdminAuthRoutes } from './auth';
import { registerAdminManagementRoutes } from './management';

/**
 * Admin API route tree, mounted under `/admin/api`, reachable only on the admin
 * host (host-guard). Uses a distinct session cookie + signing secret and
 * shorter expiries (30 min idle / 12 h absolute) so a public session can never
 * authenticate here. Stricter rate limits than the public scope.
 */
export async function registerAdminRoutes(app: FastifyInstance): Promise<void> {
  const secret = app.config.SESSION_SECRET_ADMIN;

  await app.register(rateLimitPlugin, { max: 120, timeWindow: 60_000, nameSpace: 'rl-admin' });
  await app.register(csrf, { expectedOrigin: app.config.ADMIN_URL });
  await app.register(turnstile);
  await app.register(sessionPlugin, { kind: 'admin', secret });
  await app.register(mfaChallengePlugin, { kind: 'admin', secret });
  await app.register(adminGuard);

  app.get('/health', async () => ({ status: 'ok', scope: 'admin' }));

  await registerAdminAuthRoutes(app);
  await registerAdminManagementRoutes(app);
}
