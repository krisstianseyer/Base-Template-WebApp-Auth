import type { FastifyInstance } from 'fastify';

/**
 * Public status probe. Deliberately outside the maintenance gate: a client must
 * be able to tell "server offline for maintenance" from "server unreachable",
 * which means this endpoint answers 200 while every other public route is 503.
 */
export async function registerStatusRoutes(app: FastifyInstance): Promise<void> {
  app.get('/status', async (_req, reply) => {
    const maintenance = await app.services.settings.get('maintenance_mode');
    const message = await app.services.settings.get('maintenance_message');
    return reply.send({ maintenance, message });
  });
}
