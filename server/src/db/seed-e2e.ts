import '../lib/env';
import * as OTPAuth from 'otpauth';
import { and, eq } from 'drizzle-orm';
import { loadConfig } from '../config';
import { getDb, closeDb } from './client';
import { mfaEnrollments, userEmails, users } from './schema/index';
import { encryptSecret } from '../lib/crypto';
import { hashPassword } from '../lib/password';

/**
 * Idempotent E2E fixtures (dev/test only). Creates a verified admin with a known
 * TOTP secret and a verified regular member so Playwright can log in without
 * driving the bootstrap/onboarding flows every run.
 *
 * Refuses to run with NODE_ENV=production: these are known credentials and a
 * shared TOTP secret.
 */

const DEFAULT_ADMIN_PASSWORD = 'E2e-Admin-Passw0rd!';
const DEFAULT_MEMBER_PASSWORD = 'E2e-Member-Passw0rd!';
// Fixed default so e2e/helpers/codes.ts can generate codes without extra setup.
const DEFAULT_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

const ADMIN_USERNAME = 'e2e-admin';
const ADMIN_EMAIL = 'e2e-admin@auth-template.test';
const MEMBER_USERNAME = 'e2e-member';
const MEMBER_EMAIL = 'e2e-member@auth-template.test';

function env(name: string, fallback: string): string {
  const value = process.env[name]?.trim();
  return value ? value : fallback;
}

interface SeedUserInput {
  username: string;
  email: string;
  passwordHash: string;
  role: 'user' | 'admin';
}

/** Upsert a user by username and guarantee a verified primary email row. */
async function upsertUser(
  db: ReturnType<typeof getDb>,
  input: SeedUserInput,
): Promise<string> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, input.username))
      .limit(1);

    let userId: string;
    if (existing) {
      userId = existing.id;
      await tx
        .update(users)
        .set({
          passwordHash: input.passwordHash,
          role: input.role,
          status: 'active',
          mustChangePassword: false,
          lockedUntil: null,
          failedLoginCount: 0,
        })
        .where(eq(users.id, userId));
    } else {
      const [created] = await tx
        .insert(users)
        .values({
          username: input.username,
          passwordHash: input.passwordHash,
          role: input.role,
          status: 'active',
          mustChangePassword: false,
        })
        .returning({ id: users.id });
      userId = created!.id;
    }

    const [primary] = await tx
      .select({ id: userEmails.id })
      .from(userEmails)
      .where(and(eq(userEmails.userId, userId), eq(userEmails.isPrimary, true)))
      .limit(1);
    if (primary) {
      await tx
        .update(userEmails)
        .set({ email: input.email, isVerified: true, verifiedAt: new Date() })
        .where(eq(userEmails.id, primary.id));
      return userId;
    }

    // No primary yet: reuse a matching address row rather than duplicating it.
    const [matching] = await tx
      .select({ id: userEmails.id })
      .from(userEmails)
      .where(and(eq(userEmails.userId, userId), eq(userEmails.email, input.email)))
      .limit(1);
    if (matching) {
      await tx
        .update(userEmails)
        .set({ isPrimary: true, isVerified: true, verifiedAt: new Date() })
        .where(eq(userEmails.id, matching.id));
      return userId;
    }

    await tx.insert(userEmails).values({
      userId,
      email: input.email,
      isPrimary: true,
      isVerified: true,
      verifiedAt: new Date(),
    });
    return userId;
  });
}

/** Confirmed TOTP enrollment with the fixed E2E secret. */
async function upsertTotp(
  db: ReturnType<typeof getDb>,
  userId: string,
  secret: string,
  totpEncKey: string,
): Promise<void> {
  const encrypted = encryptSecret(secret, totpEncKey);
  const [existing] = await db
    .select({ id: mfaEnrollments.id })
    .from(mfaEnrollments)
    .where(and(eq(mfaEnrollments.userId, userId), eq(mfaEnrollments.type, 'totp')))
    .limit(1);
  if (existing) {
    await db
      .update(mfaEnrollments)
      .set({ totpSecretEnc: encrypted, verifiedAt: new Date(), lastUsedStep: null })
      .where(eq(mfaEnrollments.id, existing.id));
    return;
  }
  await db.insert(mfaEnrollments).values({
    userId,
    type: 'totp',
    totpSecretEnc: encrypted,
    verifiedAt: new Date(),
  });
}

async function run(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('seed-e2e must not run with NODE_ENV=production');
  }

  const config = loadConfig();
  const db = getDb(config.DATABASE_URL);

  const adminPassword = env('E2E_ADMIN_PASSWORD', DEFAULT_ADMIN_PASSWORD);
  const memberPassword = env('E2E_MEMBER_PASSWORD', DEFAULT_MEMBER_PASSWORD);
  const totpSecret = env('E2E_ADMIN_TOTP_SECRET', DEFAULT_TOTP_SECRET)
    .replace(/\s+/g, '')
    .toUpperCase();

  // Validates the base32 secret before we store something no authenticator can read.
  OTPAuth.Secret.fromBase32(totpSecret);

  const [adminHash, memberHash] = await Promise.all([
    hashPassword(adminPassword),
    hashPassword(memberPassword),
  ]);

  const adminId = await upsertUser(db, {
    username: ADMIN_USERNAME,
    email: ADMIN_EMAIL,
    passwordHash: adminHash,
    role: 'admin',
  });
  await upsertTotp(db, adminId, totpSecret, config.TOTP_ENC_KEY);

  const memberId = await upsertUser(db, {
    username: MEMBER_USERNAME,
    email: MEMBER_EMAIL,
    passwordHash: memberHash,
    role: 'user',
  });

  const verbose = process.env.E2E_VERBOSE === '1';
  const summary: Record<string, unknown> = {
    admin: { id: adminId, username: ADMIN_USERNAME, email: ADMIN_EMAIL, totpSecret },
    member: { id: memberId, username: MEMBER_USERNAME, email: MEMBER_EMAIL },
  };
  if (verbose) {
    summary.passwords = { admin: adminPassword, member: memberPassword };
    summary.otpauthUri = new OTPAuth.TOTP({
      issuer: 'Auth Template',
      label: config.appOrigin.hostname,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(totpSecret),
    }).toString();
  }
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}

run()
  .then(() => closeDb())
  .catch(async (err) => {
    process.stderr.write(`seed:e2e failed: ${(err as Error).message}\n`);
    await closeDb().catch(() => undefined);
    process.exit(1);
  });
