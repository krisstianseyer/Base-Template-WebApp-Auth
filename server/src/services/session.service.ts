import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Database } from '../db/client';
import { sessions, users, type User } from '../db/schema/index';
import { generateToken, hashToken } from '../lib/crypto';
import { sessionLifetime } from '../lib/durations';

export type SessionKind = 'public' | 'admin';

export interface SessionContext {
  session: typeof sessions.$inferSelect;
  user: User;
}

export interface CreateSessionInput {
  userId: string;
  kind: SessionKind;
  ip?: string | null;
  userAgent?: string | null;
  mfaVerified?: boolean;
}

export function createSessionService(db: Database) {
  return {
    /** Creates a session row and returns the plaintext token (shown once, in cookie). */
    async create(input: CreateSessionInput): Promise<{ token: string; sessionId: string }> {
      const token = generateToken(32);
      const { absoluteMs } = sessionLifetime(input.kind);
      const now = new Date();
      const [row] = await db
        .insert(sessions)
        .values({
          userId: input.userId,
          tokenHash: hashToken(token),
          kind: input.kind,
          mfaVerifiedAt: input.mfaVerified ? now : null,
          lastSeenAt: now,
          expiresAt: new Date(now.getTime() + absoluteMs),
          ip: input.ip ?? null,
          userAgent: input.userAgent ?? null,
        })
        .returning({ id: sessions.id });
      return { token, sessionId: row!.id };
    },

    /**
     * Resolves and validates a session token for a namespace. Enforces idle +
     * absolute expiry and revocation. Refreshes last_seen on success.
     */
    async resolve(token: string, kind: SessionKind): Promise<SessionContext | null> {
      const rows = await db
        .select()
        .from(sessions)
        .innerJoin(users, eq(sessions.userId, users.id))
        .where(and(eq(sessions.tokenHash, hashToken(token)), eq(sessions.kind, kind)))
        .limit(1);
      const row = rows[0];
      if (!row) return null;

      const s = row.sessions;
      const now = Date.now();
      const { idleMs } = sessionLifetime(kind);
      if (s.revokedAt) return null;
      if (s.expiresAt.getTime() <= now) return null;
      if (s.lastSeenAt.getTime() + idleMs <= now) return null;
      if (row.users.status !== 'active') return null;

      // Sliding idle window, but don't write on every single request: a busy
      // session would issue one UPDATE per API call. A minute of granularity is
      // well below the shortest idle window (30 minutes for admin).
      const lastSeen = s.lastSeenAt.getTime();
      if (lastSeen + 60_000 < now) {
        await db
          .update(sessions)
          .set({ lastSeenAt: new Date() })
          .where(eq(sessions.id, s.id));
      }

      return { session: { ...s, lastSeenAt: new Date() }, user: row.users };
    },

    async markMfaVerified(sessionId: string): Promise<void> {
      await db
        .update(sessions)
        .set({ mfaVerifiedAt: new Date() })
        .where(eq(sessions.id, sessionId));
    },

    async revoke(sessionId: string): Promise<void> {
      await db
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
    },

    /** Log out everywhere. Optionally scoped to a namespace; keeps `exceptId`. */
    async revokeAll(
      userId: string,
      opts: { kind?: SessionKind; exceptId?: string } = {}
    ): Promise<number> {
      const conds = [eq(sessions.userId, userId), isNull(sessions.revokedAt)];
      if (opts.kind) conds.push(eq(sessions.kind, opts.kind));
      if (opts.exceptId) conds.push(sql`${sessions.id} <> ${opts.exceptId}`);
      const res = await db
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(...conds))
        .returning({ id: sessions.id });
      return res.length;
    },

    /** System-wide logout for a namespace (e.g. maintenance mode). Admins are a
     * separate `kind` and are never touched by a `'public'` call here. */
    async revokeAllInNamespace(kind: SessionKind): Promise<number> {
      const res = await db
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.kind, kind), isNull(sessions.revokedAt)))
        .returning({ id: sessions.id });
      return res.length;
    },

    async listActive(userId: string, kind: SessionKind) {
      return db
        .select()
        .from(sessions)
        .where(
          and(
            eq(sessions.userId, userId),
            eq(sessions.kind, kind),
            isNull(sessions.revokedAt)
          )
        );
    },

    async isStepUpFresh(sessionId: string, windowMs: number): Promise<boolean> {
      const [row] = await db
        .select({ mfaVerifiedAt: sessions.mfaVerifiedAt })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .limit(1);
      if (!row?.mfaVerifiedAt) return false;
      return row.mfaVerifiedAt.getTime() + windowMs > Date.now();
    },
  };
}

export type SessionService = ReturnType<typeof createSessionService>;
