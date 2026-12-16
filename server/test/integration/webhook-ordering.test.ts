import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import type { Stripe } from '../../src/lib/stripe';
import {
  auditLog,
  plans,
  stripeCustomers,
  subscriptions,
  users,
} from '../../src/db/schema/index';
import {
  createTestApp,
  resetDatabase,
  closeTestApp,
  isPostgresReachable,
  type TestApp,
} from '../helpers/app';

const dbUp = await isPostgresReachable();

/**
 * Stripe delivers webhooks out of order. These tests cover the two guards that
 * make that harmless: the payload is replaced with the live subscription, and a
 * per-row `last_event_created` watermark drops anything older than what is
 * already stored.
 */
interface FakeStripe {
  stripe: Stripe;
  live: { status: string; missing: boolean };
}

function subscription(id: string, status: string) {
  return {
    id,
    customer: 'cus_order',
    status,
    items: { data: [{ price: { id: 'price_pro' } }] },
    current_period_end: 1_800_000_000,
    cancel_at_period_end: false,
  } as unknown as Stripe.Subscription;
}

function fakeStripe(): FakeStripe {
  const live = { status: 'active', missing: false };
  const stripe = {
    subscriptions: {
      async retrieve(id: string): Promise<Stripe.Subscription> {
        if (live.missing) {
          const err = Object.assign(new Error('No such subscription'), { code: 'resource_missing' });
          throw err;
        }
        return subscription(id, live.status);
      },
    },
  } as unknown as Stripe;
  return { stripe, live };
}

function event(id: string, type: string, created: number, status = 'active'): Stripe.Event {
  return {
    id,
    type,
    created,
    data: { object: subscription('sub_order', status) },
  } as unknown as Stripe.Event;
}

describe.skipIf(!dbUp)('stripe webhook ordering (needs Postgres)', () => {
  let t: TestApp;
  let fake: FakeStripe;
  let userId: string;
  let planId: string;

  beforeAll(async () => {
    fake = fakeStripe();
    t = await createTestApp({ stripe: fake.stripe });
  });
  afterAll(async () => {
    await closeTestApp(t);
  });

  async function seed(status: string, lastEventCreated: number | null) {
    const [u] = await t.db
      .insert(users)
      .values({ username: `order${Math.random().toString(36).slice(2, 8)}` })
      .returning({ id: users.id });
    userId = u!.id;
    const [p] = await t.db
      .insert(plans)
      .values({ code: 'pro', name: 'Pro', priceCents: 1000, stripePriceId: 'price_pro' })
      .returning({ id: plans.id });
    planId = p!.id;
    await t.db.insert(stripeCustomers).values({ userId, stripeCustomerId: 'cus_order' });
    await t.db.insert(subscriptions).values({
      userId,
      planId,
      source: 'stripe',
      stripeSubscriptionId: 'sub_order',
      status,
      lastEventCreated,
    });
  }

  async function row() {
    const [r] = await t.db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.stripeSubscriptionId, 'sub_order'))
      .limit(1);
    return r;
  }

  async function syncAudits() {
    return t.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(and(eq(auditLog.action, 'billing.subscription_synced'), eq(auditLog.targetId, userId)));
  }

  beforeEach(async () => {
    await resetDatabase(t.db);
    fake.live.status = 'active';
    fake.live.missing = false;
  });

  it('drops a stale event instead of overwriting newer state', async () => {
    await seed('active', 500);
    const res = await t.app.services.billing.processEvent(
      event('evt_stale_1', 'customer.subscription.updated', 400, 'trialing'),
    );

    expect(res.processed).toBe(true);
    const r = await row();
    expect(r?.status).toBe('active');
    expect(r?.lastEventCreated).toBe(500);
    expect(await syncAudits()).toHaveLength(0);
  });

  it('applies a newer event and advances the watermark', async () => {
    await seed('active', 500);
    fake.live.status = 'past_due';
    await t.app.services.billing.processEvent(
      event('evt_newer_1', 'customer.subscription.updated', 600, 'active'),
    );

    const r = await row();
    // The payload said active; the live subscription wins.
    expect(r?.status).toBe('past_due');
    expect(r?.lastEventCreated).toBe(600);
    expect(await syncAudits()).toHaveLength(1);
  });

  it('does not resurrect a canceled subscription with a stale update', async () => {
    await seed('canceled', 900);
    await t.app.services.billing.processEvent(
      event('evt_stale_2', 'customer.subscription.updated', 800),
    );

    const r = await row();
    expect(r?.status).toBe('canceled');
    expect(r?.lastEventCreated).toBe(900);
    expect(await syncAudits()).toHaveLength(0);
  });

  it('treats a live canceled subscription as a cancellation', async () => {
    await seed('active', 100);
    fake.live.status = 'canceled';
    await t.app.services.billing.processEvent(
      event('evt_cancel_1', 'customer.subscription.updated', 200),
    );

    const r = await row();
    expect(r?.status).toBe('canceled');
    expect(r?.lastEventCreated).toBe(200);
    // A cancellation is not a sync; nothing should be logged as one.
    expect(await syncAudits()).toHaveLength(0);
  });

  it('cancels when the subscription no longer exists in Stripe', async () => {
    await seed('active', 100);
    fake.live.missing = true;
    await t.app.services.billing.processEvent(
      event('evt_gone_1', 'customer.subscription.deleted', 300),
    );

    const r = await row();
    expect(r?.status).toBe('canceled');
    expect(r?.lastEventCreated).toBe(300);
  });

  it('ignores a cancellation older than the stored state', async () => {
    await seed('active', 700);
    await t.app.services.billing.processEvent(
      event('evt_old_cancel', 'customer.subscription.deleted', 650),
    );

    const r = await row();
    expect(r?.status).toBe('active');
    expect(r?.lastEventCreated).toBe(700);
  });
});
