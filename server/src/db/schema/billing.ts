import { pgTable, uuid, text, boolean, integer, jsonb, index } from 'drizzle-orm/pg-core';
import { citext, createdAt, primaryId, tstz } from './_helpers';
import { users } from './users';

export const planCode = ['free', 'pro', 'business'] as const;
export type PlanCode = (typeof planCode)[number];

export const plans = pgTable('plans', {
  id: primaryId(),
  code: text('code', { enum: planCode }).notNull().unique(),
  name: text('name').notNull(),
  stripePriceId: text('stripe_price_id'),
  // Monthly price in cents; null for free. Source of truth for comp-credit burns.
  priceCents: integer('price_cents'),
  features: jsonb('features').notNull().default({}),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

export const stripeCustomers = pgTable('stripe_customers', {
  id: primaryId(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' })
    .unique(),
  stripeCustomerId: text('stripe_customer_id').notNull().unique(),
  createdAt: createdAt(),
});

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    planId: uuid('plan_id')
      .notNull()
      .references(() => plans.id),
    stripeSubscriptionId: text('stripe_subscription_id').unique(),
    status: text('status').notNull(),
    currentPeriodEnd: tstz('current_period_end'),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    compedUntil: tstz('comped_until'),
    createdAt: createdAt(),
  },
  (t) => [index('subscriptions_user_idx').on(t.userId)]
);

export const stripeWebhookEvents = pgTable('stripe_webhook_events', {
  id: primaryId(),
  stripeEventId: text('stripe_event_id').notNull().unique(),
  type: text('type').notNull(),
  processedAt: tstz('processed_at'),
  payload: jsonb('payload').notNull(),
  createdAt: createdAt(),
});

export const payments = pgTable(
  'payments',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    stripeInvoiceId: text('stripe_invoice_id').notNull().unique(),
    amountCents: integer('amount_cents').notNull(),
    currency: citext('currency').notNull().default('usd'),
    status: text('status').notNull(),
    paidAt: tstz('paid_at'),
    createdAt: createdAt(),
  },
  (t) => [index('payments_user_idx').on(t.userId)]
);
