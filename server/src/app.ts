import Fastify, { LogController, type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import sensible from '@fastify/sensible';
import helmet from '@fastify/helmet';
import { sql } from 'drizzle-orm';
import type { AppConfig } from './config';
import type { Database } from './db/client';
import { errorTracking } from './plugins/error-tracking';
import { hostGuard } from './plugins/host-guard';
import { rateLimitPlugin } from './plugins/rate-limit';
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
    logger:
      config.NODE_ENV === 'test'
        ? false
        : {
            level: 'info',
            redact: {
              paths: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
              censor: '[redacted]',
            },
          },
    trustProxy: config.trustProxy,
    // Fastify 5 deprecated the top-level flag; the controller replacement keeps
    // test runs quiet without touching request handling.
    ...(config.NODE_ENV === 'test'
      ? { logController: new LogController({ disableRequestLogging: true }) }
      : {}),
    genReqId: () => crypto.randomUUID(),
    bodyLimit: 65536,
  });

  app.decorate('config', config);
  app.decorate('db', db);
  app.decorate('services', opts.services ?? buildServices({ config, db, log: app.log }));
  app.decorateRequest('auth', null);

  await app.register(sensible);
  await app.register(cookie, { hook: 'onRequest' });
  await app.register(errorTracking);
  await app.register(hostGuard);

  // API-only: no HTML served, so headers can be maximally locked down.
  await app.register(helmet, {
    global: true,
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"] } },
    hsts: config.isProduction ? { maxAge: 15552000, includeSubDomains: true } : false,
    noSniff: true,
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'no-referrer' },
    permittedCrossDomainPolicies: false,
  });
  // helmet v8 doesn't set Permissions-Policy; add a minimal deny-by-default one.
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  });

  // Central error handler: AppError -> structured JSON; everything else -> 500.
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof AppError) {
      return reply
        .code(error.statusCode)
        .send({ error: error.code, message: error.message, details: error.details, requestId: req.id });
    }
    if ((error as { validation?: unknown }).validation) {
      return reply
        .code(400)
        .send({ error: 'validation_error', message: (error as Error).message, requestId: req.id });
    }
    if ((error as { statusCode?: number }).statusCode === 429) {
      return reply
        .code(429)
        .send({ error: 'rate_limited', message: 'Too many requests', requestId: req.id });
    }
    // Fastify's own 4xx (malformed JSON, empty body, entity too large, …) carry
    // a statusCode; turning them into 500s hid a client mistake and tripped
    // error tracking for something that isn't an incident.
    const status = (error as { statusCode?: number }).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return reply
        .code(status)
        .send({ error: 'bad_request', message: (error as Error).message, requestId: req.id });
    }
    req.log.error({ err: error }, 'unhandled error');
    return reply
      .code(500)
      .send({ error: 'internal_error', message: 'Something went wrong', requestId: req.id });
  });

  // Health: app up + DB reachability.
  // Root-mounted routes sit outside both namespace limiters, so they get their
  // own encapsulated one — otherwise /health is a free DB query per request and
  // the webhook is free signature work for anyone who can reach the origin.
  await app.register(async (root) => {
    await root.register(rateLimitPlugin, { max: 120, timeWindow: 60_000, nameSpace: 'rl-root' });

    root.get('/health', async (_req, reply) => {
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

    await root.register(registerWebhookRoutes);
    await root.register(registerReferralCapture);
  });

  await app.register(registerPublicRoutes, { prefix: '/api' });
  await app.register(registerAdminRoutes, { prefix: '/admin/api' });

  return app;
}
