import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import { verifyCfAccessJwt } from '../lib/cf-access';

/**
 * Rejects admin routes on the public host and public routes on the admin host.
 * The URL prefix (`/admin/api` vs `/api`) selects the namespace; this plugin
 * enforces that the request's Host header matches the configured origin for that
 * namespace. Combined with `__Host-` cookies, an app cookie can never ride to
 * admin and vice versa.
 */
export const hostGuard = fp(async function hostGuard(app: FastifyInstance) {
  // app.config, not getConfig(): the app instance is the single source of truth
  // for the config it was built with, so a test (or an embedded build) that
  // passes a different config cannot end up with a guard keyed to process.env.
  const config = app.config;
  const adminHost = config.adminOrigin.host;
  const publicHost = config.appOrigin.host;

  app.addHook('onRequest', async (req, reply) => {
    const url = req.url.split('?', 1)[0]!;
    // `req.host` honours the server's `trustProxy` setting: it only reads
    // X-Forwarded-Host when an upstream we actually trust set it, and falls back
    // to the Host header otherwise. Reading the header directly would let anyone
    // who can reach the origin pick their own namespace.
    const host = req.host;
    // Match whole path segments: a prefix test also classified `/administrator`
    // as an admin route, which is a fragile way to express a security boundary.
    const isAdminRoute = url === '/admin' || url.startsWith('/admin/');
    const isPublicRoute = url === '/api' || url.startsWith('/api/');

    // In development, hosts are localhost:PORT for the API; skip strict matching
    // unless explicitly the same-origin proxy setup. Enforce in production.
    if (!config.isProduction) return;

    if (isAdminRoute && host !== adminHost) {
      return reply.code(404).send({ error: 'not_found', message: 'Not found' });
    }
    if (!isAdminRoute && isPublicRoute && host !== publicHost) {
      return reply.code(404).send({ error: 'not_found', message: 'Not found' });
    }

    // Optional Cloudflare Access belt-and-suspenders for the admin host. The
    // assertion header is only evidence if its signature and audience check out
    // — otherwise anyone reaching the origin directly can just set the header.
    if (isAdminRoute && config.CF_ACCESS_ENABLED) {
      const token = req.headers['cf-access-jwt-assertion'];
      const forbidden = { error: 'forbidden', message: 'Access required' };
      if (typeof token !== 'string' || token === '') {
        return reply.code(403).send(forbidden);
      }
      try {
        await verifyCfAccessJwt(token, {
          teamDomain: config.CF_ACCESS_TEAM_DOMAIN,
          aud: config.CF_ACCESS_AUD,
        });
      } catch (err) {
        req.log.warn({ err }, 'cloudflare access assertion rejected');
        return reply.code(403).send(forbidden);
      }
    }
  });
});
