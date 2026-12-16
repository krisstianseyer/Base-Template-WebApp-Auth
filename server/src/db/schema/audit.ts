import { pgTable, uuid, text, jsonb, index } from 'drizzle-orm/pg-core';
import { createdAt, primaryId } from './_helpers';

export const actorType = ['user', 'admin', 'system', 'cli'] as const;

/**
 * Audit trail. Deliberately NO foreign key to users: rows must survive account
 * deletion (the user id becomes a dangling but non-PII reference).
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: primaryId(),
    actorUserId: uuid('actor_user_id'),
    actorType: text('actor_type', { enum: actorType }).notNull(),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    metadata: jsonb('metadata'),
    ip: text('ip'),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_log_action_idx').on(t.action),
    index('audit_log_target_idx').on(t.targetType, t.targetId),
    index('audit_log_actor_idx').on(t.actorUserId),
    index('audit_log_created_idx').on(t.createdAt),
  ]
);
