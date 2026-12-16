import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { citext, createdAt, primaryId, tstz } from './_helpers';
import { users } from './users';
import { planCode } from './billing';

export const attributionStatus = ['pending', 'qualified', 'credited', 'voided'] as const;
export const creditType = [
  'referral',
  'admin_grant',
  'admin_revoke',
  'applied_to_stripe',
  'comp_grant',
  'comp_burn',
  'comp_revoke',
] as const;
export const creditStatus = ['pending', 'payable', 'paid', 'voided'] as const;
export type CreditStatus = (typeof creditStatus)[number];

export const referralCodes = pgTable(
  'referral_codes',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    code: citext('code').notNull().unique(),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index('referral_codes_user_idx').on(t.userId)]
);

export const referralAttributions = pgTable(
  'referral_attributions',
  {
    id: primaryId(),
    referrerUserId: uuid('referrer_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    referredUserId: uuid('referred_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' })
      .unique(),
    referralCodeId: uuid('referral_code_id')
      .notNull()
      .references(() => referralCodes.id),
    clickedAt: tstz('clicked_at'),
    signedUpAt: tstz('signed_up_at'),
    status: text('status', { enum: attributionStatus }).notNull().default('pending'),
    createdAt: createdAt(),
  },
  (t) => [
    index('referral_attributions_referrer_idx').on(t.referrerUserId),
    index('referral_attributions_created_idx').on(t.createdAt),
  ]
);

export const creditLedger = pgTable(
  'credit_ledger',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    amountCents: integer('amount_cents').notNull(),
    currency: citext('currency').notNull().default('usd'),
    type: text('type', { enum: creditType }).notNull(),
    status: text('status', { enum: creditStatus }).notNull().default('pending'),
    holdUntil: tstz('hold_until'),
    // When a payable credit stops being redeemable (program `credit_expiry_days`).
    expiresAt: tstz('expires_at'),
    reason: text('reason'),
    referralAttributionId: uuid('referral_attribution_id').references(
      () => referralAttributions.id
    ),
    actorUserId: uuid('actor_user_id'),
    statusChangedAt: tstz('status_changed_at').notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    // One credit per attribution.
    uniqueIndex('credit_ledger_attribution_unique')
      .on(t.referralAttributionId)
      .where(sql`${t.referralAttributionId} is not null`),
    index('credit_ledger_user_idx').on(t.userId),
    index('credit_ledger_status_idx').on(t.status),
    index('credit_ledger_created_idx').on(t.createdAt),
  ]
);

export const referralProgramConfig = pgTable('referral_program_config', {
  id: primaryId(),
  qualifyingPlanIds: uuid('qualifying_plan_ids').array().notNull().default(sql`'{}'::uuid[]`),
  creditAmountCents: integer('credit_amount_cents').notNull().default(1000),
  holdDays: integer('hold_days').notNull().default(30),
  perUserCap: integer('per_user_cap'),
  globalCap: integer('global_cap'),
  creditExpiryDays: integer('credit_expiry_days'),
  stackingAllowed: boolean('stacking_allowed').notNull().default(false),
  // referee discount on their first paid invoice; 0 disables. Stacking with
  // promo codes is naturally blocked since checkout never sets
  // allow_promotion_codes alongside discounts.
  refereeRewardCents: integer('referee_reward_cents').notNull().default(0),
  // free-tier redemption: payable referral credits convert to comped days
  // instead of sitting on an unused Stripe balance. 0 disables redemption.
  perkDaysPerCredit: integer('perk_days_per_credit').notNull().default(0),
  perkPlanCode: text('perk_plan_code', { enum: planCode }).notNull().default('pro'),
  updatedAt: tstz('updated_at').notNull().defaultNow(),
  createdAt: createdAt(),
});
