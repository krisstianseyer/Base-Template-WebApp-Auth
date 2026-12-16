import { pgTable, uuid, text, integer, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { citext, createdAt, primaryId, tstz } from './_helpers';
import { users } from './users';
import { userEmails } from './emails';

export const mfaType = ['totp', 'webauthn', 'email_otp'] as const;
export const otpPurpose = ['login', 'step_up'] as const;

export const mfaEnrollments = pgTable(
  'mfa_enrollments',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type', { enum: mfaType }).notNull(),
    totpSecretEnc: text('totp_secret_enc'),
    // Highest TOTP counter already spent, so a code can't be replayed inside its
    // validity window. Null until the first successful verification.
    lastUsedStep: integer('last_used_step'),
    verifiedAt: tstz('verified_at'),
    createdAt: createdAt(),
  },
  (t) => [
    // Single totp / email_otp enrollment per user (webauthn tracked separately).
    uniqueIndex('mfa_enrollment_type_unique')
      .on(t.userId, t.type)
      .where(sql`${t.type} in ('totp','email_otp')`),
    index('mfa_enrollments_user_idx').on(t.userId),
  ]
);

export const webauthnCredentials = pgTable(
  'webauthn_credentials',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id').notNull().unique(),
    publicKey: text('public_key').notNull(),
    counter: integer('counter').notNull().default(0),
    transports: text('transports'),
    nickname: text('nickname'),
    lastUsedAt: tstz('last_used_at'),
    createdAt: createdAt(),
  },
  (t) => [index('webauthn_user_idx').on(t.userId)]
);

export const emailOtpCodes = pgTable(
  'email_otp_codes',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sentToEmailId: uuid('sent_to_email_id')
      .notNull()
      .references(() => userEmails.id, { onDelete: 'cascade' }),
    codeHash: citext('code_hash').notNull(),
    purpose: text('purpose', { enum: otpPurpose }).notNull(),
    expiresAt: tstz('expires_at').notNull(),
    consumedAt: tstz('consumed_at'),
    attemptCount: integer('attempt_count').notNull().default(0),
    lastSentAt: tstz('last_sent_at').notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    index('email_otp_user_purpose_idx').on(t.userId, t.purpose),
    index('email_otp_expires_idx').on(t.expiresAt),
  ]
);

export const recoveryCodes = pgTable(
  'recovery_codes',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: citext('code_hash').notNull(),
    usedAt: tstz('used_at'),
    createdAt: createdAt(),
  },
  (t) => [index('recovery_codes_user_idx').on(t.userId)]
);
