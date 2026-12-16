import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Stripe } from '../../src/lib/stripe';
import { stripeWebhookEvents, stripeCustomers } from '../../src/db/schema/index';
import {
  createTestApp,
  resetDatabase,
  closeTestApp,
  isPostgresReachable,
  type TestApp,
} from '../helpers/app';
import { headers, registerVerifyLogin } from '../helpers/flows';

const dbUp = await isPostgresReachable();

/** Minimal fake Stripe: verifies a magic signature, echoes JSON as the event. */
function fakeStripe(): Stripe {
  return {
    webhooks: {
      constructEvent(raw: Buffer, sig: string) {
        if (sig !== 'good') throw new Error('bad signature');
        return JSON.parse(raw.toString('utf8'));
      },
    },
    customers: {
      create: async () => ({ id: 'cus_fake123' }),
    },
    checkout: { sessions: { create: async () => ({ url: 'https://checkout.test/session' }) } },
    billingPortal: { sessions: { create: async () => ({ url: 'https://portal.test/session' }) } },
  } as unknown as Stripe;
}

function post(t: TestApp, event: object, sig = 'good') {
  return t.app.inject({
    method: 'POST',
    url: '/api/billing/webhook',
    headers: { 'content-type': 'application/json', 'stripe-signature': sig },
    payload: Buffer.from(JSON.stringify(event)),
  });
}

describe('billing webhook signature (no DB needed)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ stripe: fakeStripe(), skipMigrate: true });
  });
  afterAll(async () => {
    await t.app.close();
  });

  it('rejects a forged signature with 400', async () => {
    const res = await post(t, { id: 'evt_1', type: 'invoice.paid', data: { object: {} } }, 'forged');
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_signature');
  });

  it('rejects a missing signature', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/billing/webhook',
      headers: { 'content-type': 'application/json' },
      payload: Buffer.from('{}'),
    });
    expect(res.statusCode).toBe(400);
  });
});

describe.skipIf(!dbUp)('billing webhook processing (needs Postgres)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ stripe: fakeStripe() });
  });
  afterAll(async () => {
    await closeTestApp(t);
  });
  beforeEach(async () => {
    await resetDatabase(t.db);
  });

  it('processes an event once and skips replays (idempotent)', async () => {
    const u = await registerVerifyLogin(t);
    await t.db.insert(stripeCustomers).values({ userId: u.userId, stripeCustomerId: 'cus_idem' });
    const event = {
      id: 'evt_idem_1',
      type: 'invoice.payment_failed',
      data: { object: { id: 'in_1', customer: 'cus_idem' } },
    };
    const first = await post(t, event);
    expect(first.json().processed).toBe(true);
    const second = await post(t, event);
    expect(second.json().processed).toBe(false);
    const rows = await t.db
      .select()
      .from(stripeWebhookEvents)
      .where(eq(stripeWebhookEvents.stripeEventId, 'evt_idem_1'));
    expect(rows).toHaveLength(1);
  });

  it('processes a concurrently delivered event exactly once', async () => {
    const u = await registerVerifyLogin(t);
    await t.db.insert(stripeCustomers).values({ userId: u.userId, stripeCustomerId: 'cus_conc' });
    const event = {
      id: 'evt_conc_1',
      type: 'invoice.payment_failed',
      data: { object: { id: 'in_conc', customer: 'cus_conc' } },
    };

    // Two deliveries of the same event race; the conditional claim lets exactly
    // one of them run the handler.
    const [a, b] = await Promise.all([post(t, event), post(t, event)]);
    const processed = [a.json().processed, b.json().processed].filter(Boolean);
    expect(processed).toHaveLength(1);
  });

  it('blocks checkout until the primary email is verified', async () => {
    // Register without verifying (raw register).
    const reg = await t.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: headers(),
      payload: {
        username: 'unverif1',
        email: 'unverif1@example.com',
        password: 'correct horse battery',
        turnstileToken: '1x00000000000000000000AA',
      },
    });
    expect(reg.statusCode).toBe(201);
    const login = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: headers(),
      payload: { username: 'unverif1', password: 'correct horse battery', turnstileToken: '1x00000000000000000000AA' },
    });
    const cookie = `session=${login.cookies.find((c) => c.name === 'session')!.value}`;
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/billing/checkout',
      headers: headers(cookie),
      payload: { plan: 'pro' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('email_unverified');
  });
});
