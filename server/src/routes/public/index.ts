import type { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { sessionPlugin } from '../../plugins/session';
import { mfaChallengePlugin } from '../../plugins/mfa-challenge';
import { turnstile } from '../../plugins/turnstile';
import { csrf } from '../../plugins/csrf';
import { rateLimitPlugin } from '../../plugins/rate-limit';
import { registerAuthRoutes } from './auth';
import { registerMfaChallengeRoutes } from './mfa';
import { registerAccountMfaRoutes } from './account-mfa';
import { registerAccountRoutes } from './account';
import { registerBillingRoutes } from './billing';
import { registerReferralRoutes } from './referrals';
import { registerStatusRoutes } from './status';
import { planGate } from '../../plugins/plan-gate';
import { maintenanceGate } from '../../plugins/maintenance-gate';

/**
 * Public API route tree, mounted under `/api`. Session, CSRF, rate limits and
 * Turnstile are scoped to this encapsulation so admin never inherits them.
 */
export async function registerPublicRoutes(app: FastifyInstance): Promise<void> {
  const secret = app.config.SESSION_SECRET_PUBLIC;

  await app.register(cors, {
    origin: [app.config.APP_URL],
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  });
  await app.register(maintenanceGate);
  await app.register(rateLimitPlugin, { max: 300, timeWindow: 60_000, nameSpace: 'rl-public' });
  await app.register(csrf, { expectedOrigin: app.config.APP_URL });
  await app.register(turnstile);
  await app.register(sessionPlugin, { kind: 'public', secret });
  await app.register(mfaChallengePlugin, { kind: 'public', secret });
  await app.register(planGate);

  app.get('/health', async () => ({ status: 'ok', scope: 'public' }));

  await registerAuthRoutes(app);
  await registerMfaChallengeRoutes(app);
  await registerAccountMfaRoutes(app);
  await registerAccountRoutes(app);
  await registerBillingRoutes(app);
  await registerReferralRoutes(app);
  await registerStatusRoutes(app);
}
