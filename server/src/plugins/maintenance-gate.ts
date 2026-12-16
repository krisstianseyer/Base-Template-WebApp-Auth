import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';

/**
 * Blocks the public namespace when maintenance mode is on: 503 for every
 * public route except health. Admin routes live in a separate encapsulation
 * and are never registered against this plugin, so they stay reachable to
 * turn maintenance mode back off. Existing public sessions are force-revoked
 * by `admin.setMaintenanceMode` when the flag is enabled, so this check is a
 * belt-and-suspenders guard against any request still in flight.
 */
export const maintenanceGate = fp(async function maintenanceGate(app: FastifyInstance) {
  app.addHook('onRequest', async (req, reply) => {
    // req.url includes the mount prefix (e.g. `/api/health`), so match by suffix.
    // Strip the query string first — otherwise `/api/anything?next=/health`
    // would read as a health check and skip the gate entirely.
    const path = req.url.split('?', 1)[0]!;
    // `/status` must stay reachable during maintenance so clients can show the
    // maintenance notice instead of a generic 503/unreachable error.
    if (path.endsWith('/health') || path.endsWith('/status')) return;
    const enabled = await app.services.settings.get('maintenance_mode');
    if (enabled) {
      const message = await app.services.settings.get('maintenance_message');
      return reply.code(503).send({ error: 'maintenance', message });
    }
  });
});
