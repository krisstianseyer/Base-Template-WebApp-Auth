import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { creditLedger, plans, subscriptions } from '../../src/db/schema/index';
import {
  createTestApp,
  resetDatabase,
  closeTestApp,
  isPostgresReachable,
  type TestApp,
} from '../helpers/app';
import { registerVerifyLogin } from '../helpers/flows';

const dbUp = await isPostgresReachable();
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

describe.skipIf(!dbUp)('admin comp credits fund paid-plan access (needs Postgres)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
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
        { code: 'business', name: 'Business', stripePriceId: 'price_biz', priceCents: 2000, features: {}, active: true },
      ])
      .onConflictDoNothing({ target: plans.code });
  });

  function expireComp(userId: string) {
    return t.db
      .update(subscriptions)
      .set({ compedUntil: new Date(Date.now() - HOUR_MS) })
      .where(and(eq(subscriptions.userId, userId), sql`${subscriptions.stripeSubscriptionId} is null`));
  }

  const templateCount = (template: string) =>
    t.app.services.email.outbox.filter((m) => m.template === template).length;
  const compEndingCount = () => templateCount('comp-ending');

  it('grant gives immediate access to the chosen plan, burning the first period', async () => {
    const u = await registerVerifyLogin(t);
    const actor = await registerVerifyLogin(t);
    await t.app.services.credit.grantComp(actor.userId, u.userId, 5000, 'business', 'vip customer');

    expect(await t.app.services.billing.currentPlanCode(u.userId)).toBe('business');
    expect(await t.app.services.credit.compBalance(u.userId)).toBe(3000);

    const rows = await t.db.select().from(creditLedger).where(eq(creditLedger.userId, u.userId));
    expect(rows.map((r) => [r.type, r.amountCents]).sort()).toEqual([
      ['comp_burn', -2000],
      ['comp_grant', 5000],
    ]);

    const [sub] = await t.db
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.userId, u.userId), sql`${subscriptions.stripeSubscriptionId} is null`));
    expect(sub!.status).toBe('comped');
    expect(sub!.compedUntil!.getTime()).toBeGreaterThan(Date.now() + 29 * DAY_MS);
  });

  it('renews per period, warns at the final covered period, then lapses to free', async () => {
    const u = await registerVerifyLogin(t);
    const svc = t.app.services;
    await svc.credit.grantComp(u.userId, u.userId, 5000, 'business', 'vip');
    const warningsAtStart = compEndingCount(); // first burn leaves 3000 >= 2000: no warning yet
    expect(await svc.credit.compBalance(u.userId)).toBe(3000);

    // Period ends -> daily job burns another 2000; remaining 1000 < price -> warn.
    await expireComp(u.userId);
    await svc.credit.burnComp();
    expect(await svc.credit.compBalance(u.userId)).toBe(1000);
    expect(await svc.billing.currentPlanCode(u.userId)).toBe('business');
    expect(compEndingCount()).toBe(warningsAtStart + 1);

    // Balance can no longer cover a period -> no burn, access lapses:
    // row flips to canceled and the lapse-day email goes out once.
    await expireComp(u.userId);
    await svc.credit.burnComp();
    expect(await svc.credit.compBalance(u.userId)).toBe(1000);
    expect(await svc.billing.currentPlanCode(u.userId)).toBe('free');
    expect(compEndingCount()).toBe(warningsAtStart + 1); // no duplicate warning
    expect(templateCount('comp-ended')).toBe(1);
    const [sub] = await t.db
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.userId, u.userId), sql`${subscriptions.stripeSubscriptionId} is null`));
    expect(sub!.status).toBe('canceled');

    // Next daily run: row no longer comped -> no second lapse email.
    await svc.credit.burnComp();
    expect(templateCount('comp-ended')).toBe(1);

    // Admin top-up re-activates the comp on the same row.
    await svc.credit.grantComp(u.userId, u.userId, 2000, 'business', 'top-up');
    expect(await svc.billing.currentPlanCode(u.userId)).toBe('business');
  });

  it('banks the balance while a paying subscription already covers the rank', async () => {
    const u = await registerVerifyLogin(t);
    const [biz] = await t.db.select().from(plans).where(eq(plans.code, 'business')).limit(1);
    await t.db.insert(subscriptions).values({
      userId: u.userId,
      planId: biz!.id,
      stripeSubscriptionId: 'sub_fake',
      status: 'active',
    });
    await t.app.services.credit.grantComp(u.userId, u.userId, 5000, 'business', 'vip');
    expect(await t.app.services.credit.compBalance(u.userId)).toBe(5000); // banked, nothing burned
    expect(await t.app.services.billing.currentPlanCode(u.userId)).toBe('business');
  });

  it('derives the plan when omitted: first paid tier for free users, current plan for paid', async () => {
    const u = await registerVerifyLogin(t);
    const svc = t.app.services;

    // Free user, no plan given -> pro.
    await svc.credit.grantComp(u.userId, u.userId, 3000, undefined, 'starter');
    expect(await svc.billing.currentPlanCode(u.userId)).toBe('pro');

    // Explicit upgrade mid-comp.
    await svc.credit.grantComp(u.userId, u.userId, 4000, 'business', 'upgrade');
    expect(await svc.billing.currentPlanCode(u.userId)).toBe('business');

    // Top-up with no plan sticks to the current (business) plan.
    await svc.credit.grantComp(u.userId, u.userId, 2000, undefined, 'top-up');
    const [sub] = await t.db
      .select({ code: plans.code })
      .from(subscriptions)
      .innerJoin(plans, eq(subscriptions.planId, plans.id))
      .where(and(eq(subscriptions.userId, u.userId), sql`${subscriptions.stripeSubscriptionId} is null`));
    expect(sub!.code).toBe('business');
  });

  it('rejects invalid grants and supports revoking a balance', async () => {
    const u = await registerVerifyLogin(t);
    const c = t.app.services.credit;
    await expect(c.grantComp(u.userId, u.userId, 0, 'business', 'x')).rejects.toThrow(/positive/i);
    await expect(c.grantComp(u.userId, u.userId, 1000, 'business', '   ')).rejects.toThrow(/reason/i);
    await expect(c.grantComp(u.userId, u.userId, 1000, 'free', 'x')).rejects.toThrow(/paid plan/i);

    await c.grantComp(u.userId, u.userId, 5000, 'pro', 'vip'); // pro price 1000 -> 4000 left
    expect(await t.app.services.billing.currentPlanCode(u.userId)).toBe('pro');
    await c.revokeComp(u.userId, u.userId, 3000, 'granted too much');
    expect(await c.compBalance(u.userId)).toBe(1000);
    await expect(c.revokeComp(u.userId, u.userId, 0, 'x')).rejects.toThrow(/positive/i);
  });

  it('admin comps carry no Stripe id, expire, and refuse Stripe-only actions', async () => {
    const u = await registerVerifyLogin(t);
    await t.app.services.admin.compSubscription(
      u.userId,
      u.userId,
      new Date(Date.now() + DAY_MS),
      'pro',
    );

    const [row] = await t.db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.userId, u.userId));
    expect(row!.source).toBe('admin_comp');
    expect(row!.stripeSubscriptionId).toBeNull();
    expect(await t.app.services.billing.currentPlanCode(u.userId)).toBe('pro');

    // Stripe-only actions must fail fast instead of sending a fake id to Stripe.
    await expect(t.app.services.admin.pauseSubscription(u.userId, u.userId)).rejects.toThrow(
      /no Stripe subscription/i,
    );
    await expect(
      t.app.services.admin.changeSubscriptionTier(u.userId, u.userId, 'business'),
    ).rejects.toThrow(/no Stripe subscription/i);

    // Once the comp date passes, access lapses: status alone must not grant it.
    await t.db
      .update(subscriptions)
      .set({ compedUntil: new Date(Date.now() - HOUR_MS) })
      .where(eq(subscriptions.id, row!.id));
    expect(await t.app.services.billing.currentPlanCode(u.userId)).toBe('free');

    // ...and it is never burnable against a credit balance.
    const before = await t.app.services.credit.compBalance(u.userId);
    await t.app.services.credit.burnComp(new Date(), u.userId);
    expect(await t.app.services.credit.compBalance(u.userId)).toBe(before);
  });
});
