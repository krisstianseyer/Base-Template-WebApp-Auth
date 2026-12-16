import { integer, pgTable, text, boolean, index, uuid } from 'drizzle-orm/pg-core';
import { citext, createdAt, primaryId, tstz } from './_helpers';

export const userRole = ['user', 'admin'] as const;
export const userStatus = ['active', 'disabled', 'deleted'] as const;

export const users = pgTable(
  'users',
  {
    id: primaryId(),
    username: citext('username').notNull().unique(),
    passwordHash: text('password_hash'),
    role: text('role', { enum: userRole }).notNull().default('user'),
    status: text('status', { enum: userStatus }).notNull().default('active'),
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    usernameChangedAt: tstz('username_changed_at'),
    lockedUntil: tstz('locked_until'),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    // Step-up (re-auth for sensitive actions) has its own counter. Sharing the
    // login counter let anyone holding a stolen session cookie lock the owner
    // out of password login by guessing TOTP codes; separate columns keep the
    // two budgets independent while still making step-up guesses finite.
    stepUpFailedCount: integer('step_up_failed_count').notNull().default(0),
    stepUpLockedUntil: tstz('step_up_locked_until'),
    deletedAt: tstz('deleted_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('users_status_idx').on(t.status),
    index('users_created_idx').on(t.createdAt),
  ]
);

export const usernameHistory = pgTable(
  'username_history',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    oldUsername: citext('old_username').notNull(),
    newUsername: citext('new_username').notNull(),
    reservedUntil: tstz('reserved_until').notNull(),
    changedAt: createdAt(),
  },
  (t) => [index('username_history_old_idx').on(t.oldUsername)]
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
