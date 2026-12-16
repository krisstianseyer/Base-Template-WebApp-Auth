import { integer, pgTable, text, uuid, index } from 'drizzle-orm/pg-core';
import { createdAt, primaryId, tstz } from './_helpers';
import { users } from './users';

export const broadcastStatus = ['scheduled', 'sending', 'sent', 'cancelled', 'failed'] as const;
export type BroadcastStatus = (typeof broadcastStatus)[number];

/**
 * Admin-authored broadcast emails. The row is the durable source of truth; the
 * pg-boss job only carries `broadcastId`, so cancelling, retrying, or inspecting
 * a send never depends on payloads living inside the queue.
 */
export const broadcasts = pgTable(
  'broadcasts',
  {
    id: primaryId(),
    subject: text('subject').notNull(),
    bodyText: text('body_text').notNull(),
    status: text('status', { enum: broadcastStatus }).notNull().default('scheduled'),
    sendAt: tstz('send_at').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    jobId: text('job_id'),
    recipientCount: integer('recipient_count'),
    /** Resume cursor: id of the last `user_emails` row fanned out. */
    lastRecipientId: uuid('last_recipient_id'),
    sentAt: tstz('sent_at'),
    cancelledAt: tstz('cancelled_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('broadcasts_status_send_at_idx').on(t.status, t.sendAt),
    index('broadcasts_created_idx').on(t.createdAt),
  ]
);

export type Broadcast = typeof broadcasts.$inferSelect;
export type NewBroadcast = typeof broadcasts.$inferInsert;
