import { pgTable, uuid, boolean, integer, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { citext, createdAt, primaryId, tstz } from './_helpers';
import { users } from './users';

export const userEmails = pgTable(
  'user_emails',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    email: citext('email').notNull(),
    isVerified: boolean('is_verified').notNull().default(false),
    isPrimary: boolean('is_primary').notNull().default(false),
    verifiedAt: tstz('verified_at'),
    createdAt: createdAt(),
  },
  (t) => [
    // One verified owner per address globally (no enumeration of unverified).
    uniqueIndex('user_emails_verified_unique')
      .on(t.email)
      .where(sql`${t.isVerified}`),
    // One primary email per user.
    uniqueIndex('user_emails_primary_unique')
      .on(t.userId)
      .where(sql`${t.isPrimary}`),
    index('user_emails_user_idx').on(t.userId),
  ]
);

export const emailVerificationTokens = pgTable(
  'email_verification_tokens',
  {
    id: primaryId(),
    userEmailId: uuid('user_email_id')
      .notNull()
      .references(() => userEmails.id, { onDelete: 'cascade' }),
    tokenHash: citext('token_hash').notNull().unique(),
    expiresAt: tstz('expires_at').notNull(),
    usedAt: tstz('used_at'),
    createdAt: createdAt(),
  },
  (t) => [index('email_verification_expires_idx').on(t.expiresAt)]
);

export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sentToEmailId: uuid('sent_to_email_id')
      .notNull()
      .references(() => userEmails.id, { onDelete: 'cascade' }),
    tokenHash: citext('token_hash').notNull().unique(),
    expiresAt: tstz('expires_at').notNull(),
    usedAt: tstz('used_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('password_reset_user_idx').on(t.userId),
    index('password_reset_expires_idx').on(t.expiresAt),
  ]
);

export const passwordResetThrottle = pgTable(
  'password_reset_throttle',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' })
      .unique(),
    windowStart: tstz('window_start').notNull().defaultNow(),
    count: integer('count').notNull().default(0),
  },
  (t) => [index('password_reset_throttle_window_idx').on(t.windowStart)]
);

export type UserEmail = typeof userEmails.$inferSelect;
