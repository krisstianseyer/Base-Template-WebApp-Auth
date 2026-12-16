import { pgTable, uuid, text, boolean, integer, jsonb, index } from 'drizzle-orm/pg-core';
import { citext, createdAt, primaryId, tstz } from './_helpers';
import { users } from './users';

export const planCode = ['free', 'pro', 'business'] as const;
export type PlanCode = (typeof planCode)[number];

/**
 * Where a subscription row's access comes from. Only `stripe` rows carry a
 * Stripe subscription id; the others are internal access grants whose expiry is
 * `comped_until`. Keeping this explicit means a comp can never be mistaken for a
 * paid subscription by billing math (which used to make comps permanent and sent
 * `comp_<uuid>` strings to the Stripe API).
 */
export const subscriptionSource = ['stripe', 'admin_comp', 'credit_comp', 'perk'] as const;
export type SubscriptionSource = (typeof subscriptionSource)[number];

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
    source: text('source', { enum: subscriptionSource }).notNull().default('stripe'),
    stripeSubscriptionId: text('stripe_subscription_id').unique(),
    status: text('status').notNull(),
    currentPeriodEnd: tstz('current_period_end'),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    compedUntil: tstz('comped_until'),
    /**
     * Highest Stripe `event.created` (unix seconds) already applied to this row.
     * Stripe does not guarantee delivery order, so an older event that arrives
     * late is dropped instead of overwriting newer state.
     */
    lastEventCreated: integer('last_event_created'),
    createdAt: createdAt(),
  },
  (t) => [index('subscriptions_user_idx').on(t.userId)]
);

export const stripeWebhookEvents = pgTable(
  'stripe_webhook_events',
  {
    id: primaryId(),
    stripeEventId: text('stripe_event_id').notNull().unique(),
    type: text('type').notNull(),
    processedAt: tstz('processed_at'),
    payload: jsonb('payload').notNull(),
    createdAt: createdAt(),
  },
  // Retention deletes by age; without this it is a full scan of a table holding
  // a JSON payload per event.
  (t) => [index('stripe_webhook_events_created_idx').on(t.createdAt)]
);

export const payments = pgTable(
  'payments',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    stripeInvoiceId: text('stripe_invoice_id').notNull().unique(),
    amountCents: integer('amount_cents').notNull(),
    /** Cumulative amount already refunded (admin or dashboard); caps refunds. */
    refundedCents: integer('refunded_cents').notNull().default(0),
    currency: citext('currency').notNull().default('usd'),
    status: text('status').notNull(),
    paidAt: tstz('paid_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('payments_user_idx').on(t.userId),
    index('payments_created_idx').on(t.createdAt),
  ]
);
