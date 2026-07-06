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
    deletedAt: tstz('deleted_at'),
    createdAt: createdAt(),
  },
  (t) => [index('users_status_idx').on(t.status)]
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
