import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  auditLog,
  emailOtpCodes,
  emailVerificationTokens,
  mfaPendingTokens,
  passwordResetThrottle,
  passwordResetTokens,
  sessions,
  stripeWebhookEvents,
  userEmails,
} from '../../src/db/schema/index';
import { hashToken } from '../../src/lib/crypto';
import {
  createTestApp,
  resetDatabase,
  closeTestApp,
  isPostgresReachable,
  type TestApp,
} from '../helpers/app';
import { registerVerifyLogin } from '../helpers/flows';

const dbUp = await isPostgresReachable();
const DAY_MS = 24 * 60 * 60 * 1000;

describe.skipIf(!dbUp)('retention pruning (needs Postgres)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await closeTestApp(t);
  });
  beforeEach(async () => {
    await resetDatabase(t.db);
  });

  it('drops expired sessions and tokens, and keeps audit history', async () => {
    const u = await registerVerifyLogin(t);
    const [ue] = await t.db
      .select({ id: userEmails.id })
      .from(userEmails)
      .where(eq(userEmails.userId, u.userId));
    const old = new Date(Date.now() - 60 * DAY_MS);
    const veryOld = new Date(Date.now() - 120 * DAY_MS);

    await t.db.update(sessions).set({ expiresAt: old }).where(eq(sessions.userId, u.userId));
    await t.db.insert(mfaPendingTokens).values({
      userId: u.userId,
      tokenHash: hashToken('pending'),
      kind: 'public',
      expiresAt: old,
    });
    await t.db.insert(emailOtpCodes).values({
      userId: u.userId,
      sentToEmailId: ue!.id,
      codeHash: hashToken('12345678'),
      purpose: 'login',
      expiresAt: old,
    });
    await t.db.insert(emailVerificationTokens).values({
      userEmailId: ue!.id,
      tokenHash: hashToken('verify'),
      expiresAt: old,
    });
    await t.db.insert(passwordResetTokens).values({
      userId: u.userId,
      sentToEmailId: ue!.id,
      tokenHash: hashToken('reset'),
      expiresAt: old,
    });
    await t.db.insert(passwordResetThrottle).values({ userId: u.userId, windowStart: old, count: 3 });
    await t.db.insert(stripeWebhookEvents).values({
      stripeEventId: 'evt_old',
      type: 'invoice.paid',
      payload: { id: 'evt_old' },
      createdAt: veryOld,
    });
    await t.db.insert(auditLog).values({
      actorUserId: u.userId,
      actorType: 'user',
      action: 'test.old',
      targetType: 'user',
      targetId: u.userId,
      createdAt: old,
    });

    const result = await t.app.services.retention.run();

    expect(result.sessions).toBeGreaterThanOrEqual(1);
    expect(result.mfaPending).toBe(1);
    expect(result.emailOtp).toBe(1);
    expect(result.verificationTokens).toBe(1);
    expect(result.resetTokens).toBe(1);
    expect(result.resetThrottle).toBe(1);
    expect(result.webhookEvents).toBe(1);

    expect(await t.db.select().from(sessions)).toHaveLength(0);
    expect(await t.db.select().from(stripeWebhookEvents)).toHaveLength(0);
    // Audit history is intentionally never pruned.
    const auditRows = await t.db.select().from(auditLog);
    expect(auditRows.some((r) => r.action === 'test.old')).toBe(true);
  });

  it('keeps recent rows', async () => {
    const u = await registerVerifyLogin(t);
    const [ue] = await t.db
      .select({ id: userEmails.id })
      .from(userEmails)
      .where(eq(userEmails.userId, u.userId));
    await t.db.insert(emailVerificationTokens).values({
      userEmailId: ue!.id,
      tokenHash: hashToken('fresh'),
      expiresAt: new Date(Date.now() + DAY_MS),
    });

    await t.app.services.retention.run();

    expect((await t.db.select().from(sessions)).length).toBeGreaterThan(0);
    // Registration itself leaves one verification token; the fresh one survives.
    expect((await t.db.select().from(emailVerificationTokens)).length).toBeGreaterThanOrEqual(1);
  });
});
