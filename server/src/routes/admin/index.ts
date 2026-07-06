import type { FastifyInstance } from 'fastify';

/**
 * Admin API route tree, mounted under `/admin/api`. Only reachable on the admin
 * host (host-guard) and behind admin sessions + forced MFA. Populated in Phase 7.
 */
export async function registerAdminRoutes(app: FastifyInstance): Promise<void> {
  app.get('/health', async () => ({ status: 'ok', scope: 'admin' }));
}
