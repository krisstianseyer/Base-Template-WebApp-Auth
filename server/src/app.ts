import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import sensible from '@fastify/sensible';
import { sql } from 'drizzle-orm';
import type { AppConfig } from './config';
import type { Database } from './db/client';
import { errorTracking } from './plugins/error-tracking';
import { hostGuard } from './plugins/host-guard';
import { AppError } from './lib/errors';
import { registerPublicRoutes } from './routes/public/index';
import { registerAdminRoutes } from './routes/admin/index';
import { registerWebhookRoutes } from './routes/webhook';
import { registerReferralCapture } from './routes/referral-capture';
import type { Services } from './services/index';
import { buildServices } from './services/index';

export interface BuildAppOptions {
  config: AppConfig;
  db: Database;
  services?: Services;
}

declare module 'fastify' {
  interface FastifyInstance {
    config: AppConfig;
    db: Database;
    services: Services;
  }
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const { config, db } = opts;
  const app = Fastify({
    logger: config.NODE_ENV === 'test' ? false : { level: 'info' },
    trustProxy: true,
    disableRequestLogging: config.NODE_ENV === 'test',
    genReqId: () => crypto.randomUUID(),
  });

  app.decorate('config', config);
  app.decorate('db', db);
  app.decorate('services', opts.services ?? buildServices({ config, db, log: app.log }));
  app.decorateRequest('auth', null);

  await app.register(sensible);
  await app.register(cookie, { hook: 'onRequest' });
  await app.register(errorTracking);
  await app.register(hostGuard);

  // Central error handler: AppError -> structured JSON; everything else -> 500.
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof AppError) {
      return reply
        .code(error.statusCode)
        .send({ error: error.code, message: error.message, details: error.details });
    }
    if ((error as { validation?: unknown }).validation) {
      return reply
        .code(400)
        .send({ error: 'validation_error', message: (error as Error).message });
    }
    if ((error as { statusCode?: number }).statusCode === 429) {
      return reply.code(429).send({ error: 'rate_limited', message: 'Too many requests' });
    }
    req.log.error({ err: error }, 'unhandled error');
    return reply.code(500).send({ error: 'internal_error', message: 'Something went wrong' });
  });

  // Health: app up + DB reachability.
  app.get('/health', async (_req, reply) => {
    let dbUp = true;
    try {
      await db.execute(sql`select 1`);
    } catch {
      dbUp = false;
    }
    return reply.code(dbUp ? 200 : 503).send({
      status: dbUp ? 'ok' : 'degraded',
      db: dbUp ? 'up' : 'down',
      time: new Date().toISOString(),
    });
  });

  await app.register(registerWebhookRoutes);
  await app.register(registerReferralCapture);
  await app.register(registerPublicRoutes, { prefix: '/api' });
  await app.register(registerAdminRoutes, { prefix: '/admin/api' });

  return app;
}
