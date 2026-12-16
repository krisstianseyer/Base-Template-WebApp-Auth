import { pgTable, uuid, text, integer, index } from 'drizzle-orm/pg-core';
import { citext, createdAt, primaryId, tstz } from './_helpers';
import { users } from './users';

export const sessionKind = ['public', 'admin'] as const;

export const sessions = pgTable(
  'sessions',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: citext('token_hash').notNull().unique(),
    kind: text('kind', { enum: sessionKind }).notNull(),
    mfaVerifiedAt: tstz('mfa_verified_at'),
    lastSeenAt: tstz('last_seen_at').notNull().defaultNow(),
    expiresAt: tstz('expires_at').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    revokedAt: tstz('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('sessions_user_idx').on(t.userId),
    // Retention prunes on these two columns; both predicates are otherwise a
    // sequential scan of the whole session table.
    index('sessions_expires_idx').on(t.expiresAt),
    index('sessions_revoked_idx').on(t.revokedAt),
  ]
);

/** Short-lived cookie between password-OK and factor-OK during MFA login. */
export const mfaPendingTokens = pgTable('mfa_pending_tokens', {
  id: primaryId(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: citext('token_hash').notNull().unique(),
  kind: text('kind', { enum: sessionKind }).notNull(),
  // WebAuthn assertion challenge bound to this pending token (base64url).
  webauthnChallenge: text('webauthn_challenge'),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  expiresAt: tstz('expires_at').notNull(),
  consumedAt: tstz('consumed_at'),
  ip: text('ip'),
  userAgent: text('user_agent'),
  createdAt: createdAt(),
},
(t) => [
  index('mfa_pending_expires_idx').on(t.expiresAt),
  index('mfa_pending_consumed_idx').on(t.consumedAt),
]);

export type Session = typeof sessions.$inferSelect;
export type MfaPendingToken = typeof mfaPendingTokens.$inferSelect;
