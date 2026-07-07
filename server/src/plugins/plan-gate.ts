import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { forbidden } from '../lib/errors';
import type { PlanCode } from '../db/schema/index';

/**
 * Plan-gating middleware factory. `app.requirePlan('pro')` returns a preHandler
 * that 403s unless the authenticated user's effective plan meets the minimum.
 */
export const planGate = fp(async function planGate(app: FastifyInstance) {
  app.decorate('requirePlan', function requirePlan(min: PlanCode) {
    return async function (req: FastifyRequest) {
      const auth = app.authenticate(req);
      const ok = await app.services.billing.hasPlanAtLeast(auth.user.id, min);
      if (!ok) throw forbidden(`This feature requires the ${min} plan or higher`);
    };
  });
});

declare module 'fastify' {
  interface FastifyInstance {
    requirePlan(min: PlanCode): (req: FastifyRequest) => Promise<void>;
  }
}
