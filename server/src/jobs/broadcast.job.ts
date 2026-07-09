import type PgBoss from 'pg-boss';
import type { FastifyBaseLogger } from 'fastify';
import { and, eq } from 'drizzle-orm';
import type { Database } from '../db/client';
import type { EmailService } from '../services/email.service';
import { userEmails, users } from '../db/schema/index';
import { QUEUES } from './queue';

export interface BroadcastJobData {
  subject: string;
  bodyText: string;
}

/**
 * Fans a single admin-triggered broadcast job out to every active user's
 * verified primary email. Each recipient send goes through `email.send`,
 * which itself enqueues onto the `send-email` queue (existing retry/backoff),
 * so this worker only needs to do cheap DB reads + fast enqueue calls, never
 * a live SMTP send in the loop.
 */
export async function registerBroadcastWorker(
  boss: PgBoss,
  db: Database,
  email: EmailService,
  log: FastifyBaseLogger
): Promise<void> {
  await boss.work<BroadcastJobData>(QUEUES.broadcast, async ([job]) => {
    if (!job) return;
    const { subject, bodyText } = job.data;
    const recipients = await db
      .select({ email: userEmails.email })
      .from(userEmails)
      .innerJoin(users, eq(userEmails.userId, users.id))
      .where(and(eq(userEmails.isPrimary, true), eq(userEmails.isVerified, true), eq(users.status, 'active')));

    for (const r of recipients) {
      await email.send(r.email, 'broadcast', { subject, bodyText });
    }
    log.info({ count: recipients.length }, 'broadcast email fan-out complete');
  });
}
