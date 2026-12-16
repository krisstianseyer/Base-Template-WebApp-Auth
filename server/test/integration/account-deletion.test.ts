import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Stripe } from '../../src/lib/stripe';
import { plans, stripeCustomers, subscriptions, users } from '../../src/db/schema/index';import {
  createTestApp,
  resetDatabase,
  closeTestApp,
  isPostgresReachable,
  type TestApp,
} from '../helpers/app';
import { headers, nextIp, registerVerifyLogin } from '../helpers/flows';

const dbUp = await isPostgresReachable();

interface Spies {
  subscriptionUpdates: Array<{ id: string; params: Record<string, unknown> }>;
  customerUpdates: Array<{ id: string; params: Record<string, unknown> }>;
}

function spyStripe(): { stripe: Stripe; spies: Spies } {
  const spies: Spies = { subscriptionUpdates: [], customerUpdates: [] };
  const stripe = {
    subscriptions: {
      update: async (id: string, params: Record<string, unknown>) => {
        spies.subscriptionUpdates.push({ id, params });
        return {};
      },
    },
    customers: {
      update: async (id: string, params: Record<string, unknown>) => {
        spies.customerUpdates.push({ id, params });
        return {};
      },
    },
  } as unknown as Stripe;
  return { stripe, spies };
}

describe.skipIf(!dbUp)('account deletion stops Stripe billing (needs Postgres)', () => {
  let t: TestApp;
  let spies: Spies;
  beforeAll(async () => {
    const fake = spyStripe();
    spies = fake.spies;
    t = await createTestApp({ stripe: fake.stripe });
  });
  afterAll(async () => {
    await closeTestApp(t);
  });
  beforeEach(async () => {
    await resetDatabase(t.db);
    await t.db
      .insert(plans)
      .values([
        { code: 'free', name: 'Free', stripePriceId: null, priceCents: null, features: {}, active: true },
        { code: 'pro', name: 'Pro', stripePriceId: 'price_pro', priceCents: 1000, features: {}, active: true },
      ])
      .onConflictDoNothing({ target: plans.code });
    spies.subscriptionUpdates.length = 0;
    spies.customerUpdates.length = 0;
  });

  it('cancels at period end, scrubs the customer, and anonymizes the account', async () => {
    const u = await registerVerifyLogin(t);
    const [plan] = await t.db.select().from(plans).limit(1);
    await t.db.insert(stripeCustomers).values({ userId: u.userId, stripeCustomerId: 'cus_live_1' });
    await t.db.insert(subscriptions).values({
      userId: u.userId,
      planId: plan!.id,
      source: 'stripe',
      stripeSubscriptionId: 'sub_live_1',
      status: 'active',
    });

    const res = await t.app.inject({
      method: 'POST',
      url: '/api/account/delete',
      remoteAddress: nextIp(),
      headers: headers(u.cookie),
      payload: { password: u.password, confirm: true },
    });
    expect(res.statusCode).toBe(200);

    expect(spies.subscriptionUpdates).toHaveLength(1);
    expect(spies.subscriptionUpdates[0]!.id).toBe('sub_live_1');
    expect(spies.subscriptionUpdates[0]!.params.cancel_at_period_end).toBe(true);

    expect(spies.customerUpdates).toHaveLength(1);
    expect(spies.customerUpdates[0]!.id).toBe('cus_live_1');
    expect(spies.customerUpdates[0]!.params.email).toBe('');

    const [row] = await t.db.select().from(users).where(eq(users.id, u.userId));
    expect(row!.status).toBe('deleted');
    expect(row!.passwordHash).toBeNull();

    const [sub] = await t.db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.userId, u.userId));
    expect(sub!.cancelAtPeriodEnd).toBe(true);
    expect(sub!.source).toBe('stripe');
  });
});
