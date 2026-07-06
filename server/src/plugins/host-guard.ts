import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { getConfig } from '../config';

/**
 * Rejects admin routes on the public host and public routes on the admin host.
 * The URL prefix (`/admin/api` vs `/api`) selects the namespace; this plugin
 * enforces that the request's Host header matches the configured origin for that
 * namespace. Combined with `__Host-` cookies, an app cookie can never ride to
 * admin and vice versa.
 */
export const hostGuard = fp(async function hostGuard(app: FastifyInstance) {
  const config = getConfig();
  const adminHost = config.adminOrigin.host;
  const publicHost = config.appOrigin.host;

  function requestHost(req: FastifyRequest): string {
    return (req.headers['x-forwarded-host'] as string | undefined) ?? req.headers.host ?? '';
  }

  app.addHook('onRequest', async (req, reply) => {
    const url = req.url;
    const host = requestHost(req);
    const isAdminRoute = url.startsWith('/admin');

    // In development, hosts are localhost:PORT for the API; skip strict matching
    // unless explicitly the same-origin proxy setup. Enforce in production.
    if (!config.isProduction) return;

    if (isAdminRoute && host !== adminHost) {
      return reply.code(404).send({ error: 'not_found', message: 'Not found' });
    }
    if (!isAdminRoute && url.startsWith('/api') && host !== publicHost) {
      return reply.code(404).send({ error: 'not_found', message: 'Not found' });
    }

    // Optional Cloudflare Access belt-and-suspenders for the admin host.
    if (isAdminRoute && config.CF_ACCESS_ENABLED && !req.headers['cf-access-jwt-assertion']) {
      return reply.code(403).send({ error: 'forbidden', message: 'Access required' });
    }
  });
});
