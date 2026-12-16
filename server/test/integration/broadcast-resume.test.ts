import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type PgBoss from 'pg-boss';
import type { Stripe } from '../../src/lib/stripe';
import { broadcasts, userEmails, users } from '../../src/db/schema/index';
import { registerBroadcastWorker, type BroadcastJobData } from '../../src/jobs/broadcast.job';
import type { EmailService } from '../../src/services/email.service';
import {
  createTestApp,
  resetDatabase,
  closeTestApp,
  isPostgresReachable,
  type TestApp,
} from '../helpers/app';

const dbUp = await isPostgresReachable();

type Handler = (jobs: { data: BroadcastJobData }[]) => Promise<void>;

describe.skipIf(!dbUp)('broadcast fan-out resume (needs Postgres)', () => {
  let t: TestApp;
  let handler: Handler;
  const sent: string[] = [];
  const state = { failAfter: Number.POSITIVE_INFINITY };

  const email = {
    send: async (to: string) => {
      if (sent.length >= state.failAfter) throw new Error('smtp down');
      sent.push(to);
    },
  } as unknown as EmailService;

  const boss = {
    work: async (_name: string, fn: Handler) => {
      handler = fn;
    },
  } as unknown as PgBoss;

  const log = { info() {}, warn() {}, error() {} } as never;

  beforeAll(async () => {
    t = await createTestApp({ stripe: {} as Stripe });
    await registerBroadcastWorker(boss, t.db, email, log);
  });
  afterAll(async () => {
    await closeTestApp(t);
  });
  beforeEach(async () => {
    await resetDatabase(t.db);
    sent.length = 0;
    state.failAfter = Number.POSITIVE_INFINITY;
  });

  it('resumes after the last committed page instead of re-sending the audience', async () => {
    const [bc] = await t.db
      .insert(broadcasts)
      .values({ subject: 'Hello', bodyText: 'Body', status: 'scheduled', sendAt: new Date(Date.now() - 1000) })
      .returning({ id: broadcasts.id });

    const total = 120;
    const userRows = await t.db
      .insert(users)
      .values(Array.from({ length: total }, (_, i) => ({ username: `blast${i}`, passwordHash: 'x' })))
      .returning({ id: users.id });
    await t.db.insert(userEmails).values(
      userRows.map((u, i) => ({
        userId: u.id,
        email: `blast${i}@example.com`,
        isPrimary: true,
        isVerified: true,
      })),
    );

    // First attempt dies five sends into the second page.
    state.failAfter = 105;
    await expect(handler([{ data: { broadcastId: bc!.id } }])).rejects.toThrow('smtp down');
    let [row] = await t.db.select().from(broadcasts).where(eq(broadcasts.id, bc!.id));
    expect(row?.status).toBe('failed');
    expect(row?.recipientCount).toBe(100);
    expect(row?.lastRecipientId).not.toBeNull();
    expect(sent).toHaveLength(105);

    // Second attempt resumes from the committed cursor.
    state.failAfter = Number.POSITIVE_INFINITY;
    await handler([{ data: { broadcastId: bc!.id } }]);
    [row] = await t.db.select().from(broadcasts).where(eq(broadcasts.id, bc!.id));
    expect(row?.status).toBe('sent');
    expect(row?.recipientCount).toBe(total);
    expect(new Set(sent).size).toBe(total);
    // Only the in-flight page (<= one page) is re-sent.
    expect(sent.length).toBeLessThanOrEqual(total + 100);
  });
});
