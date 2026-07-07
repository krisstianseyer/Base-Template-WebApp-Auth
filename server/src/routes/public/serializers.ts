import { and, eq } from 'drizzle-orm';
import type { Database } from '../../db/client';
import { userEmails, users } from '../../db/schema/index';
import type { PublicUser } from '@auth-template/shared';

/** Builds the PublicUser payload (id, username, role, primary email state). */
export async function serializeUser(db: Database, userId: string): Promise<PublicUser | null> {
  const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!u) return null;
  const [primary] = await db
    .select()
    .from(userEmails)
    .where(and(eq(userEmails.userId, userId), eq(userEmails.isPrimary, true)))
    .limit(1);
  return {
    id: u.id,
    username: u.username,
    role: u.role,
    primaryEmail: primary?.email ?? null,
    primaryEmailVerified: primary?.isVerified ?? false,
    createdAt: u.createdAt.toISOString(),
  };
}
