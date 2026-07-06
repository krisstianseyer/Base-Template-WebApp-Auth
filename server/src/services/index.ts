import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from '../config';
import type { Database } from '../db/client';
import { createAuditService } from './audit.service';

export interface ServiceContext {
  db: Database;
  config: AppConfig;
  log: FastifyBaseLogger;
}

/**
 * Central service container. Every piece of business logic lives here and is
 * shared by HTTP routes AND the admin CLI so the two can never diverge.
 * Services are added phase-by-phase.
 */
export function buildServices(ctx: ServiceContext) {
  const audit = createAuditService(ctx.db);

  return {
    audit,
  };
}

export type Services = ReturnType<typeof buildServices>;
