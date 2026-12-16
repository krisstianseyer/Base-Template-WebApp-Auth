import { desc, eq, and, sql, type SQL } from 'drizzle-orm';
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

export interface AuditLogRow {
  id: string;
  action: string;
  actorUserId: string | null;
  actorType: ActorType;
  targetType: string | null;
  targetId: string | null;
  metadata: unknown;
  createdAt: Date;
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

    /**
     * Paged audit-log view for the admin UI. The count query reuses the exact
     * same WHERE clause so `total` and the window can never disagree.
     */
    async listPaged(
      opts: { action?: string; targetId?: string; page?: number; pageSize?: number } = {},
    ): Promise<{ items: AuditLogRow[]; total: number }> {
      const page = opts.page ?? 1;
      const pageSize = opts.pageSize ?? 25;
      const filters: SQL[] = [];
      if (opts.action) filters.push(eq(auditLog.action, opts.action));
      if (opts.targetId) filters.push(eq(auditLog.targetId, opts.targetId));
      const where = filters.length ? and(...filters) : undefined;
      const [items, countRows] = await Promise.all([
        db
          .select({
            id: auditLog.id,
            action: auditLog.action,
            actorUserId: auditLog.actorUserId,
            actorType: auditLog.actorType,
            targetType: auditLog.targetType,
            targetId: auditLog.targetId,
            metadata: auditLog.metadata,
            createdAt: auditLog.createdAt,
          })
          .from(auditLog)
          .where(where)
          .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        db.select({ total: sql<number>`count(*)::int` }).from(auditLog).where(where),
      ]);
      return { items, total: countRows[0]?.total ?? 0 };
    },
  };
}

export type AuditService = ReturnType<typeof createAuditService>;
