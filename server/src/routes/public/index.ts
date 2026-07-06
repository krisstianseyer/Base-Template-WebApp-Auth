import type { FastifyInstance } from 'fastify';

/**
 * Public API route tree, mounted under `/api`. Sub-route groups are registered
 * here as each phase lands (auth, account, emails, mfa, billing, referrals).
 */
export async function registerPublicRoutes(app: FastifyInstance): Promise<void> {
  app.get('/health', async () => ({ status: 'ok', scope: 'public' }));
}
