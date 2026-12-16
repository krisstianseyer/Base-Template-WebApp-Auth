import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type PgBoss from 'pg-boss';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Stripe } from '../../src/lib/stripe';
import { auditLog, broadcasts, userEmails, users } from '../../src/db/schema/index';
import { registerBroadcastWorker } from '../../src/jobs/broadcast.job';
import {
  createTestApp,
  resetDatabase,
  closeTestApp,
  isPostgresReachable,
  type TestApp,
} from '../helpers/app';
import { registerVerifyLogin } from '../helpers/flows';

const dbUp = await isPostgresReachable();

function fakeStripe(): Stripe {
  return { customers: { create: async () => ({ id: 'cus_x' }) } } as unknown as Stripe;
}

/** Schedules are validated against a 5-minute lead (60s clock-skew tolerance). */
function inMinutes(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

/** Capture the worker handler without starting pg-boss. */
async function installWorker(t: TestApp): Promise<(broadcastId: string) => Promise<void>> {
  let handler: ((jobs: { data: { broadcastId: string } }[]) => Promise<void>) | undefined;
  const fakeBoss = {
    work: async (
      _name: string,
      fn: (jobs: { data: { broadcastId: string } }[]) => Promise<void>,
    ) => {
      handler = fn;
    },
  } as unknown as PgBoss;
  await registerBroadcastWorker(fakeBoss, t.db, t.app.services.email, t.app.log);
  if (!handler) throw new Error('worker was not registered');
  return (broadcastId) => handler!([{ data: { broadcastId } }]);
}

describe.skipIf(!dbUp)('scheduled broadcasts (needs Postgres)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ stripe: fakeStripe() });
  });
  afterAll(async () => {
    await closeTestApp(t);
  });
  beforeEach(async () => {
    await resetDatabase(t.db);
  });

  it('rejects an empty subject or body', async () => {
    const { userId } = await registerVerifyLogin(t);
    await expect(
      t.app.services.admin.scheduleBroadcast(userId, { subject: ' ', bodyText: 'body', sendAt: inMinutes(10) }),
    ).rejects.toThrow();
    await expect(
      t.app.services.admin.scheduleBroadcast(userId, { subject: 'subject', bodyText: ' ', sendAt: inMinutes(10) }),
    ).rejects.toThrow();
  });

  it('rejects an invalid or too-soon sendAt', async () => {
    const { userId } = await registerVerifyLogin(t);
    await expect(
      t.app.services.admin.scheduleBroadcast(userId, {
        subject: 's',
        bodyText: 'b',
        sendAt: 'not-a-date',
      }),
    ).rejects.toThrow(/valid ISO date/);
    // 2 minutes out is inside the 5-minute minimum (plus skew tolerance).
    await expect(
      t.app.services.admin.scheduleBroadcast(userId, {
        subject: 's',
        bodyText: 'b',
        sendAt: inMinutes(2),
      }),
    ).rejects.toThrow(/5 minutes/);
  });

  it('inserts a scheduled row, returns its id/sendAt, and audit-logs the schedule', async () => {
    const { userId } = await registerVerifyLogin(t);
    const sendAt = inMinutes(10);
    const result = await t.app.services.admin.scheduleBroadcast(userId, {
      subject: 'Scheduled maintenance',
      bodyText: 'We will be down at 3am UTC.',
      sendAt,
    });

    expect(result.sendAt).toBe(new Date(sendAt).toISOString());
    const [row] = await t.db.select().from(broadcasts).where(eq(broadcasts.id, result.id));
    expect(row?.status).toBe('scheduled');
    expect(row?.createdBy).toBe(userId);
    expect(row?.subject).toBe('Scheduled maintenance');

    const audits = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'admin.broadcast_scheduled'));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.actorUserId).toBe(userId);
    expect((audits[0]?.metadata as { subject?: string } | null)?.subject).toBe('Scheduled maintenance');
  });

  it('lists broadcasts newest first with the creator username', async () => {
    const { userId, username } = await registerVerifyLogin(t);
    const first = await t.app.services.admin.scheduleBroadcast(userId, {
      subject: 'first',
      bodyText: 'b',
      sendAt: inMinutes(10),
    });
    const second = await t.app.services.admin.scheduleBroadcast(userId, {
      subject: 'second',
      bodyText: 'b',
      sendAt: inMinutes(20),
    });
    // Distinct created_at values so the newest-first assertion is deterministic.
    await t.db
      .update(broadcasts)
      .set({ createdAt: new Date(Date.now() - 10 * 60_000) })
      .where(eq(broadcasts.id, first.id));
    await t.db
      .update(broadcasts)
      .set({ createdAt: new Date(Date.now() - 5 * 60_000) })
      .where(eq(broadcasts.id, second.id));

    const items = await t.app.services.admin.listBroadcasts();
    expect(items).toHaveLength(2);
    expect(items[0]?.subject).toBe('second');
    expect(items[0]?.createdByUsername).toBe(username);
    expect(items[0]?.status).toBe('scheduled');
    expect(typeof items[0]?.sendAt).toBe('string');
  });

  it('cancels a scheduled broadcast once, then reports a conflict', async () => {
    const { userId } = await registerVerifyLogin(t);
    const { id } = await t.app.services.admin.scheduleBroadcast(userId, {
      subject: 's',
      bodyText: 'b',
      sendAt: inMinutes(10),
    });

    await t.app.services.admin.cancelBroadcast(userId, id);
    const [row] = await t.db.select().from(broadcasts).where(eq(broadcasts.id, id));
    expect(row?.status).toBe('cancelled');
    expect(row?.cancelledAt).toBeTruthy();

    const audits = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'admin.broadcast_cancelled'));
    expect(audits).toHaveLength(1);

    await expect(t.app.services.admin.cancelBroadcast(userId, id)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('returns 404 for an unknown broadcast and 409 once it has been sent', async () => {
    const { userId } = await registerVerifyLogin(t);
    await expect(
      t.app.services.admin.cancelBroadcast(userId, randomUUID()),
    ).rejects.toMatchObject({ statusCode: 404 });

    const { id } = await t.app.services.admin.scheduleBroadcast(userId, {
      subject: 's',
      bodyText: 'b',
      sendAt: inMinutes(10),
    });
    await t.db.update(broadcasts).set({ status: 'sent' }).where(eq(broadcasts.id, id));
    await expect(t.app.services.admin.cancelBroadcast(userId, id)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('counts only verified primary emails on active users', async () => {
    const first = await registerVerifyLogin(t);
    expect(await t.app.services.admin.broadcastAudienceCount()).toBe(1);

    await registerVerifyLogin(t);
    expect(await t.app.services.admin.broadcastAudienceCount()).toBe(2);

    await t.db.update(users).set({ status: 'disabled' }).where(eq(users.id, first.userId));
    await t.db
      .update(userEmails)
      .set({ isVerified: false })
      .where(eq(userEmails.userId, first.userId));
    expect(await t.app.services.admin.broadcastAudienceCount()).toBe(1);
  });

  it('worker fans out to verified active users and marks the row sent', async () => {
    const runWorker = await installWorker(t);
    const { userId, email } = await registerVerifyLogin(t);
    const [row] = await t.db
      .insert(broadcasts)
      .values({
        subject: 'Hello',
        bodyText: 'Body',
        sendAt: new Date(Date.now() + 60_000),
        createdBy: userId,
      })
      .returning();

    await runWorker(row!.id);

    const [after] = await t.db.select().from(broadcasts).where(eq(broadcasts.id, row!.id));
    expect(after?.status).toBe('sent');
    expect(after?.recipientCount).toBe(1);
    expect(after?.sentAt).toBeTruthy();
    expect(
      t.app.services.email.outbox.filter((m) => m.template === 'broadcast' && m.to === email),
    ).toHaveLength(1);
  });

  it('worker no-ops for a cancelled broadcast', async () => {
    const runWorker = await installWorker(t);
    const { userId } = await registerVerifyLogin(t);
    const [row] = await t.db
      .insert(broadcasts)
      .values({
        subject: 'Cancelled',
        bodyText: 'Body',
        sendAt: new Date(Date.now() + 60_000),
        createdBy: userId,
        status: 'cancelled',
        cancelledAt: new Date(),
      })
      .returning();
    const before = t.app.services.email.outbox.filter((m) => m.template === 'broadcast').length;

    await runWorker(row!.id);

    const [after] = await t.db.select().from(broadcasts).where(eq(broadcasts.id, row!.id));
    expect(after?.status).toBe('cancelled');
    expect(t.app.services.email.outbox.filter((m) => m.template === 'broadcast')).toHaveLength(before);
  });
});
