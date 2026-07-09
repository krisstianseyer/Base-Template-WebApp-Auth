import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Stripe } from '../../src/lib/stripe';
import { auditLog } from '../../src/db/schema/index';
import { createTestApp, resetDatabase, closeTestApp, isPostgresReachable, type TestApp } from '../helpers/app';

const dbUp = await isPostgresReachable();
const SYSTEM_ACTOR = randomUUID();

function fakeStripe(): Stripe {
  return { customers: { create: async () => ({ id: 'cus_x' }) } } as unknown as Stripe;
}

describe.skipIf(!dbUp)('admin broadcast email (needs Postgres)', () => {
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
    await expect(t.app.services.admin.broadcastEmail(SYSTEM_ACTOR, '', 'body')).rejects.toThrow();
    await expect(t.app.services.admin.broadcastEmail(SYSTEM_ACTOR, 'subject', '')).rejects.toThrow();
  });

  it('enqueues the fan-out job and audit-logs the trigger, not per recipient', async () => {
    await t.app.services.admin.broadcastEmail(SYSTEM_ACTOR, 'Scheduled maintenance', 'We will be down at 3am UTC.');

    const rows = await t.db.select().from(auditLog).where(eq(auditLog.action, 'admin.broadcast_sent'));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actorUserId).toBe(SYSTEM_ACTOR);
    expect((rows[0]?.metadata as { subject?: string } | null)?.subject).toBe('Scheduled maintenance');
  });
});
