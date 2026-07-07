import { eq } from 'drizzle-orm';
import type { Database } from '../db/client';
import type { AppConfig } from '../config';
import type { Services } from '../services/index';
import { users, userEmails } from '../db/schema/index';
import { hashPassword } from '../lib/password';
import { generateToken } from '../lib/crypto';

export interface BootstrapResult {
  username: string;
  oneTimePassword: string;
}

/**
 * Creates the first admin. Refuses if ANY admin already exists (one-time only).
 * Reads ADMIN_USERNAME/ADMIN_EMAIL, generates a strong one-time password that is
 * returned ONCE (printed by the caller, stored only as an argon2id hash), and
 * flags must_change_password + no MFA so the first login forces password change
 * then MFA enrollment before any admin route resolves. Audit-logged as `cli`.
 */
export async function bootstrapAdmin(
  db: Database,
  config: AppConfig,
  services: Services
): Promise<BootstrapResult> {
  const existing = await db.select({ id: users.id }).from(users).where(eq(users.role, 'admin')).limit(1);
  if (existing.length > 0) {
    throw new Error('An admin already exists; bootstrap-admin is one-time only.');
  }
  const username = config.ADMIN_USERNAME;
  const email = config.ADMIN_EMAIL;
  if (!username || !email) {
    throw new Error('ADMIN_USERNAME and ADMIN_EMAIL must be set to bootstrap the first admin.');
  }

  // 32 random bytes -> ~43 char base64url password. Shown once, never stored.
  const oneTimePassword = generateToken(32);
  const passwordHash = await hashPassword(oneTimePassword);

  const userId = await db.transaction(async (tx) => {
    const [u] = await tx
      .insert(users)
      .values({ username, passwordHash, role: 'admin', status: 'active', mustChangePassword: true })
      .returning({ id: users.id });
    // Admin email is pre-verified (trusted operator-provided address).
    await tx.insert(userEmails).values({
      userId: u!.id,
      email: email.toLowerCase(),
      isPrimary: true,
      isVerified: true,
      verifiedAt: new Date(),
    });
    return u!.id;
  });

  await services.audit.record({
    actorUserId: userId,
    actorType: 'cli',
    action: 'admin.bootstrapped',
    targetType: 'user',
    targetId: userId,
  });

  return { username, oneTimePassword };
}
