import type PgBoss from 'pg-boss';
import type { FastifyBaseLogger } from 'fastify';
import { and, asc, eq, gt, sql, type SQL } from 'drizzle-orm';
import type { Database } from '../db/client';
import type { EmailService } from '../services/email.service';
import { broadcasts, userEmails, users } from '../db/schema/index';
import { QUEUES } from './queue';

export interface BroadcastJobData {
  broadcastId: string;
}

/** One page of recipients. Small enough that a crash re-enqueues at most one page. */
const PAGE_SIZE = 100;

/**
 * The single audience predicate shared by the worker and the admin
 * audience-count endpoint: verified primary emails on active users.
 */
export function broadcastRecipientWhere(): SQL {
  return and(
    eq(userEmails.isPrimary, true),
    eq(userEmails.isVerified, true),
    eq(users.status, 'active'),
  )!;
}

/**
 * Sends one scheduled broadcast. The job payload only carries the row id; the
 * row decides whether the send still applies and carries the content, so a
 * cancelled or already-sent broadcast is a no-op rather than a re-send.
 *
 * Fan-out is paged and resumable: `last_recipient_id` is committed with each
 * page, so a failed or crashed attempt resumes after the last committed page
 * instead of re-sending to the whole audience. `failed` rows stay resumable so
 * pg-boss retries actually do work; a page that was in flight may re-enqueue
 * at most its own recipients because `email.send` only enqueues.
 */
export async function registerBroadcastWorker(
  boss: PgBoss,
  db: Database,
  email: EmailService,
  log: FastifyBaseLogger
): Promise<void> {
  await boss.work<BroadcastJobData>(QUEUES.broadcast, async ([job]) => {
    if (!job) return;
    const { broadcastId } = job.data;
    const [row] = await db.select().from(broadcasts).where(eq(broadcasts.id, broadcastId)).limit(1);
    if (!row) {
      log.warn({ broadcastId }, 'broadcast job references a missing row');
      return;
    }
    // Cancelled or already sent: nothing to do. Failed rows resume, which is
    // what makes a pg-boss retry meaningful.
    if (row.status === 'cancelled' || row.status === 'sent') return;

    if (row.status !== 'sending') {
      await db.update(broadcasts).set({ status: 'sending' }).where(eq(broadcasts.id, row.id));
    }

    let cursor = row.lastRecipientId ?? null;
    try {
      for (;;) {
        // A cancel can land between pages; stop before the next page instead of
        // finishing the audience because the job already started.
        const [current] = await db
          .select({ status: broadcasts.status })
          .from(broadcasts)
          .where(eq(broadcasts.id, row.id))
          .limit(1);
        if (!current || current.status === 'cancelled') return;

        const recipients = await db
          .select({ id: userEmails.id, email: userEmails.email })
          .from(userEmails)
          .innerJoin(users, eq(userEmails.userId, users.id))
          .where(cursor ? and(broadcastRecipientWhere(), gt(userEmails.id, cursor)) : broadcastRecipientWhere())
          .orderBy(asc(userEmails.id))
          .limit(PAGE_SIZE);
        if (recipients.length === 0) break;

        for (const r of recipients) {
          await email.send(r.email, 'broadcast', { subject: row.subject, bodyText: row.bodyText });
        }
        cursor = recipients[recipients.length - 1]!.id;
        await db
          .update(broadcasts)
          .set({
            lastRecipientId: cursor,
            recipientCount: sql`coalesce(${broadcasts.recipientCount}, 0) + ${recipients.length}`,
          })
          .where(eq(broadcasts.id, row.id));
      }
      await db
        .update(broadcasts)
        .set({ status: 'sent', sentAt: new Date() })
        .where(eq(broadcasts.id, row.id));
      log.info({ broadcastId: row.id, resumedFrom: row.lastRecipientId }, 'broadcast email fan-out complete');
    } catch (err) {
      // Keep the committed cursor; mark failed so the row is inspectable while
      // remaining resumable by the next pg-boss attempt.
      await db.update(broadcasts).set({ status: 'failed' }).where(eq(broadcasts.id, row.id));
      throw err;
    }
  });
}
