import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Stripe } from '../../src/lib/stripe';
import {
  creditLedger,
  referralAttributions,
  referralProgramConfig,
  plans,
  subscriptions,
  stripeCustomers,
  users,
} from '../../src/db/schema/index';
import {
  createTestApp,
  resetDatabase,
  closeTestApp,
  isPostgresReachable,
  type TestApp,
} from '../helpers/app';
import { headers, registerVerifyLogin } from '../helpers/flows';

const dbUp = await isPostgresReachable();

function fakeStripe(balanceSpy?: (args: unknown) => void): Stripe {
  const coupons = new Map<string, unknown>();
  return {
    customers: {
      create: async () => ({ id: `cus_${Math.random().toString(36).slice(2)}` }),
      createBalanceTransaction: async (_id: string, args: unknown) => {
        balanceSpy?.(args);
        return { id: 'cbtxn_fake' };
      },
    },
    coupons: {
      retrieve: async (id: string) => {
        const c = coupons.get(id);
        if (!c) {
          const err = new Error('No such coupon') as Error & { code: string };
          err.code = 'resource_missing';
          throw err;
        }
        return c;
      },
      create: async (args: { id: string }) => {
        coupons.set(args.id, args);
        return args;
      },
    },
    checkout: {
      sessions: {
        create: async (args: unknown) => ({ id: 'cs_fake', url: 'https://checkout.stripe.com/fake', __args: args }),
      },
    },
  } as unknown as Stripe;
}

describe('referral capture /r/<code> (no DB needed)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ stripe: fakeStripe(), skipMigrate: true });
  });
  afterAll(async () => {
    await t.app.close();
  });

  it('redirects any code to register and always sets the cookie (no validity leak)', async () => {
    // The response must be identical for known and unknown codes — setting the
    // cookie only on a hit would leak code validity. Validity is enforced at
    // signup instead. Both requests here get a 302 + a ref cookie.
    const res = await t.app.inject({ method: 'GET', url: '/r/nope' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain('/register');
    const cookie = res.cookies.find((c) => c.name === 'ref');
    expect(cookie?.value).toBe('nope');
  });

  it('caps an oversized code to 64 chars', async () => {
    // 90 chars: over the 64 cap, under Fastify's default 100-char maxParamLength.
    const res = await t.app.inject({ method: 'GET', url: `/r/${'a'.repeat(90)}` });
    const cookie = res.cookies.find((c) => c.name === 'ref');
    expect(cookie?.value.length).toBe(64);
  });
});

describe.skipIf(!dbUp)('referral attribution + credit lifecycle (needs Postgres)', () => {
  let t: TestApp;
  const balanceCalls: unknown[] = [];
  beforeAll(async () => {
    t = await createTestApp({ stripe: fakeStripe((a) => balanceCalls.push(a)) });
  });
  afterAll(async () => {
    await closeTestApp(t);
  });
  beforeEach(async () => {
    await resetDatabase(t.db);
    balanceCalls.length = 0;
    await seedProgram(t);
  });

  it('/r/<code> sets a 30-day ref cookie for a valid code', async () => {
    const referrer = await registerVerifyLogin(t);
    const code = await t.app.services.referral.getOrCreateCode(referrer.userId);
    const res = await t.app.inject({ method: 'GET', url: `/r/${code}` });
    expect(res.statusCode).toBe(302);
    const cookie = res.cookies.find((c) => c.name === 'ref');
    expect(cookie?.value).toBe(code);
    expect(cookie?.maxAge).toBeGreaterThan(25 * 24 * 3600);
  });

  it('attributes a signup carrying the ref cookie', async () => {
    const referrer = await registerVerifyLogin(t);
    const code = await t.app.services.referral.getOrCreateCode(referrer.userId);
    const reg = await t.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { ...headers(), cookie: `ref=${code}` },
      payload: {
        username: 'referred1',
        email: 'referred1@example.com',
        password: 'correct horse battery',
        turnstileToken: '1x00000000000000000000AA',
      },
    });
    expect(reg.statusCode).toBe(201);
    const [attr] = await t.db
      .select()
      .from(referralAttributions)
      .where(eq(referralAttributions.referrerUserId, referrer.userId));
    expect(attr?.status).toBe('pending');
  });

  it('rejects self-referral (own code)', async () => {
    const u = await registerVerifyLogin(t);
    const code = await t.app.services.referral.getOrCreateCode(u.userId);
    await t.app.services.referral.attributeSignup(u.userId, code);
    const rows = await t.db.select().from(referralAttributions);
    expect(rows).toHaveLength(0);
  });

  it('matures a held credit to paid and applies it to Stripe balance', async () => {
    const referrer = await registerVerifyLogin(t);
    const referred = await registerVerifyLogin(t);
    const code = await t.app.services.referral.getOrCreateCode(referrer.userId);
    await t.app.services.referral.attributeSignup(referred.userId, code);

    const [pro] = await t.db.select().from(plans).where(eq(plans.code, 'pro'));
    // Referred user is in good standing on the qualifying plan.
    await t.db.insert(stripeCustomers).values({ userId: referrer.userId, stripeCustomerId: 'cus_ref' });
    await t.db.insert(subscriptions).values({
      userId: referred.userId,
      planId: pro!.id,
      stripeSubscriptionId: 'sub_referred',
      status: 'active',
    });
    // Referrer is also a paying customer, so their matured credit applies to
    // Stripe balance rather than being banked.
    await t.db.insert(subscriptions).values({
      userId: referrer.userId,
      planId: pro!.id,
      stripeSubscriptionId: 'sub_referrer',
      status: 'active',
    });

    await t.app.services.referral.onQualifyingInvoice(referred.userId, pro!.id);
    const [pending] = await t.db
      .select()
      .from(creditLedger)
      .where(eq(creditLedger.userId, referrer.userId));
    expect(pending?.status).toBe('pending');
    expect(pending?.holdUntil).not.toBeNull();

    // Advance past the hold window.
    const future = new Date(Date.now() + 40 * 24 * 3600 * 1000);
    const result = await t.app.services.credit.matureCredits(future);
    expect(result.applied).toBe(1);
    expect(balanceCalls).toHaveLength(1);
    const [paid] = await t.db
      .select()
      .from(creditLedger)
      .where(eq(creditLedger.userId, referrer.userId));
    expect(paid?.status).toBe('paid');
  });

  it('never double-credits the same qualifying event (attribution + ledger UNIQUE)', async () => {
    const referrer = await registerVerifyLogin(t);
    const referred = await registerVerifyLogin(t);
    const code = await t.app.services.referral.getOrCreateCode(referrer.userId);
    await t.app.services.referral.attributeSignup(referred.userId, code);
    const [pro] = await t.db.select().from(plans).where(eq(plans.code, 'pro'));
    await t.db.insert(subscriptions).values({
      userId: referred.userId,
      planId: pro!.id,
      stripeSubscriptionId: 'sub_idem',
      status: 'active',
    });
    await t.app.services.referral.onQualifyingInvoice(referred.userId, pro!.id);
    await t.app.services.referral.onQualifyingInvoice(referred.userId, pro!.id);
    const rows = await t.db
      .select()
      .from(creditLedger)
      .where(eq(creditLedger.userId, referrer.userId));
    expect(rows).toHaveLength(1);
  });

  it('voids a still-held pending credit on a void trigger (refund/cancel)', async () => {
    const referrer = await registerVerifyLogin(t);
    const referred = await registerVerifyLogin(t);
    const code = await t.app.services.referral.getOrCreateCode(referrer.userId);
    await t.app.services.referral.attributeSignup(referred.userId, code);
    const [pro] = await t.db.select().from(plans).where(eq(plans.code, 'pro'));
    await t.db.insert(subscriptions).values({
      userId: referred.userId,
      planId: pro!.id,
      stripeSubscriptionId: 'sub_referred2',
      status: 'active',
    });
    await t.app.services.referral.onQualifyingInvoice(referred.userId, pro!.id);

    await t.app.services.referral.voidPendingForReferred(referred.userId, 'charge.refunded');
    const [row] = await t.db
      .select()
      .from(creditLedger)
      .where(eq(creditLedger.userId, referrer.userId));
    expect(row?.status).toBe('voided');
    expect(row?.reason).toBe('charge.refunded');
  });

  it('banks a matured credit for a free-tier referrer instead of applying it to Stripe balance', async () => {
    const referrer = await createUser(t);
    const referred = await createUser(t);
    const code = await t.app.services.referral.getOrCreateCode(referrer.userId);
    await t.app.services.referral.attributeSignup(referred.userId, code);

    const [pro] = await t.db.select().from(plans).where(eq(plans.code, 'pro'));
    await t.db.insert(subscriptions).values({
      userId: referred.userId,
      planId: pro!.id,
      stripeSubscriptionId: 'sub_referred_free',
      status: 'active',
    });
    // Referrer has no paying subscription — free tier.
    await t.app.services.referral.onQualifyingInvoice(referred.userId, pro!.id);

    const future = new Date(Date.now() + 40 * 24 * 3600 * 1000);
    const result = await t.app.services.credit.matureCredits(future);
    expect(result.applied).toBe(0);
    expect(balanceCalls).toHaveLength(0);
    const [row] = await t.db.select().from(creditLedger).where(eq(creditLedger.userId, referrer.userId));
    expect(row?.status).toBe('payable');
  });

  it('redeems banked credits as comped perk-plan days', async () => {
    const referrer = await createUser(t);
    await t.db.update(referralProgramConfig).set({ perkDaysPerCredit: 14, perkPlanCode: 'pro' });
    await t.db.insert(creditLedger).values({
      userId: referrer.userId,
      amountCents: 1000,
      currency: 'usd',
      type: 'referral',
      status: 'payable',
    });

    const result = await t.app.services.credit.redeemPerk(referrer.userId);
    expect(result.days).toBe(14);
    expect(result.planCode).toBe('pro');
    expect(await t.app.services.billing.currentPlanCode(referrer.userId)).toBe('pro');

    const [row] = await t.db.select().from(creditLedger).where(eq(creditLedger.userId, referrer.userId));
    expect(row?.status).toBe('paid');
    expect(row?.reason).toBe('perk_redemption');

    await expect(t.app.services.credit.redeemPerk(referrer.userId)).rejects.toThrow();
  });

  it('rejects redemption when perk redemption is disabled', async () => {
    const referrer = await createUser(t);
    await t.db.insert(creditLedger).values({
      userId: referrer.userId,
      amountCents: 1000,
      currency: 'usd',
      type: 'referral',
      status: 'payable',
    });
    await expect(t.app.services.credit.redeemPerk(referrer.userId)).rejects.toThrow();
  });

  it('applies a referee discount to checkout for a pending attribution', async () => {
    const referrer = await createUser(t);
    const referred = await createUser(t);
    const code = await t.app.services.referral.getOrCreateCode(referrer.userId);
    await t.app.services.referral.attributeSignup(referred.userId, code);
    await t.db.update(referralProgramConfig).set({ refereeRewardCents: 500 });

    const discount = await t.app.services.billing.refereeDiscount(referred.userId);
    expect(discount).toEqual([{ coupon: `referral-referee-500-usd` }]);
  });

  it('does not apply a referee discount once the attribution has qualified', async () => {
    const referrer = await createUser(t);
    const referred = await createUser(t);
    const code = await t.app.services.referral.getOrCreateCode(referrer.userId);
    await t.app.services.referral.attributeSignup(referred.userId, code);
    await t.db.update(referralAttributions).set({ status: 'qualified' }).where(eq(referralAttributions.referredUserId, referred.userId));
    await t.db.update(referralProgramConfig).set({ refereeRewardCents: 500 });

    const discount = await t.app.services.billing.refereeDiscount(referred.userId);
    expect(discount).toBeNull();
  });

  it('converts banked credits to Stripe balance when the referrer starts checkout', async () => {
    const referrer = await createUser(t);
    await t.db.insert(creditLedger).values({
      userId: referrer.userId,
      amountCents: 1000,
      currency: 'usd',
      type: 'referral',
      status: 'payable',
    });

    await t.app.services.credit.applyPayable(referrer.userId);
    expect(balanceCalls).toHaveLength(1);
    const [row] = await t.db.select().from(creditLedger).where(eq(creditLedger.userId, referrer.userId));
    expect(row?.status).toBe('paid');
  });
});

let userCounter = 0;
/** Creates a bare user row directly (no HTTP register call, so it doesn't burn the register rate limit). */
async function createUser(t: TestApp): Promise<{ userId: string }> {
  userCounter += 1;
  const [row] = await t.db
    .insert(users)
    .values({ username: `direct${userCounter}${Date.now() % 100000}` })
    .returning({ id: users.id });
  return { userId: row!.id };
}

/** Ensure a program-config row exists with pro/business as qualifying tiers. */
async function seedProgram(t: TestApp): Promise<void> {
  await t.db
    .insert(plans)
    .values([
      { code: 'free', name: 'Free', stripePriceId: null, features: {}, active: true },
      { code: 'pro', name: 'Pro', stripePriceId: 'price_pro', features: {}, active: true },
      { code: 'business', name: 'Business', stripePriceId: 'price_biz', features: {}, active: true },
    ])
    .onConflictDoNothing({ target: plans.code });
  const paid = await t.db.select({ id: plans.id, code: plans.code }).from(plans);
  const qualifying = paid.filter((p) => p.code !== 'free').map((p) => p.id);
  await t.db.delete(referralProgramConfig);
  await t.db.insert(referralProgramConfig).values({
    qualifyingPlanIds: qualifying,
    creditAmountCents: 1000,
    holdDays: 30,
    stackingAllowed: false,
  });
}
