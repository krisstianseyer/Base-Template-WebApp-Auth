import { desc, eq, and, type SQL } from 'drizzle-orm';
import type { Database } from '../db/client';
import { auditLog } from '../db/schema/index';

export type ActorType = 'user' | 'admin' | 'system' | 'cli';

export interface AuditEntry {
  actorUserId?: string | null;
  actorType: ActorType;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown> | null;
  ip?: string | null;
}

export function createAuditService(db: Database) {
  return {
    async record(entry: AuditEntry): Promise<void> {
      await db.insert(auditLog).values({
        actorUserId: entry.actorUserId ?? null,
        actorType: entry.actorType,
        action: entry.action,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        metadata: entry.metadata ?? null,
        ip: entry.ip ?? null,
      });
    },

    async list(opts: { action?: string; targetId?: string; limit?: number } = {}) {
      const filters: SQL[] = [];
      if (opts.action) filters.push(eq(auditLog.action, opts.action));
      if (opts.targetId) filters.push(eq(auditLog.targetId, opts.targetId));
      return db
        .select()
        .from(auditLog)
        .where(filters.length ? and(...filters) : undefined)
        .orderBy(desc(auditLog.createdAt))
        .limit(Math.min(opts.limit ?? 100, 500));
    },
  };
}

export type AuditService = ReturnType<typeof createAuditService>;
