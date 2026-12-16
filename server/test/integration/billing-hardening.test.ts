import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import type { Stripe } from '../../src/lib/stripe';
import {
  creditLedger,
  payments,
  plans,
  passwordResetTokens,
  referralAttributions,
  referralCodes,
  referralProgramConfig,
  stripeCustomers,
  subscriptions,
  userEmails,
  users,
} from '../../src/db/schema/index';
import { generateToken, hashToken } from '../../src/lib/crypto';
import {
  createTestApp,
  resetDatabase,
  closeTestApp,
  isPostgresReachable,
  type TestApp,
} from '../helpers/app';

const dbUp = await isPostgresReachable();

interface StripeCall {
  params: Record<string, unknown>;
  options?: { idempotencyKey?: string };
}

function fakeStripe(state: { failBalance: boolean }): { stripe: Stripe; balance: StripeCall[]; refunds: StripeCall[] } {
  const balance: StripeCall[] = [];
  const refunds: StripeCall[] = [];
  const stripe = {
    customers: {
      create: async () => ({ id: 'cus_hardening' }),
      createBalanceTransaction: async (_customer: string, params: Record<string, unknown>, options?: { idempotencyKey?: string }) => {
        if (state.failBalance) {
          state.failBalance = false;
          throw new Error('stripe down');
        }
        balance.push({ params, options });
        return { id: `txn_${balance.length}` };
      },
    },
    invoices: { retrieve: async () => ({ payment_intent: 'pi_hardening' }) },
    refunds: {
      create: async (params: Record<string, unknown>, options?: { idempotencyKey?: string }) => {
        refunds.push({ params, options });
        return { id: `re_${refunds.length}` };
      },
    },
    checkout: { sessions: { create: async () => ({ url: 'https://checkout.test/session' }) } },
  } as unknown as Stripe;
  return { stripe, balance, refunds };
}

describe.skipIf(!dbUp)('billing hardening (needs Postgres)', () => {
  let t: TestApp;
  const state = { failBalance: false };
  let balance: StripeCall[];
  let refunds: StripeCall[];

  beforeAll(async () => {
    const fake = fakeStripe(state);
    balance = fake.balance;
    refunds = fake.refunds;
    t = await createTestApp({ stripe: fake.stripe });
  });
  afterAll(async () => {
    await closeTestApp(t);
  });
  beforeEach(async () => {
    await resetDatabase(t.db);
    balance.length = 0;
    refunds.length = 0;
    state.failBalance = false;
  });

  async function makeUser(username: string) {
    const [u] = await t.db
      .insert(users)
      .values({ username, passwordHash: 'x', role: 'user', status: 'active' })
      .returning({ id: users.id });
    return u!.id;
  }

  it('revoking credit debits the Stripe balance (positive transaction), never credits it', async () => {
    const userId = await makeUser('revoke1');
    await t.app.services.credit.revoke(userId, userId, 500, 'chargeback');

    expect(balance).toHaveLength(1);
    // Stripe: positive balance transaction = debit the customer.
    expect(balance[0]!.params.amount).toBe(500);
    expect(balance[0]!.options?.idempotencyKey).toMatch(/^credit-revoke-/);

    const [row] = await t.db.select().from(creditLedger).where(eq(creditLedger.userId, userId));
    expect(row?.status).toBe('paid');
    expect(row?.amountCents).toBe(-500);
  });

  it('granting credit credits the customer and strands nothing when Stripe fails', async () => {
    const userId = await makeUser('grant1');
    await t.app.services.credit.grant(userId, userId, 700, 'goodwill');
    expect(balance[0]!.params.amount).toBe(-700);
    expect(balance[0]!.options?.idempotencyKey).toMatch(/^credit-grant-/);

    state.failBalance = true;
    await expect(t.app.services.credit.grant(userId, userId, 300, 'retry')).rejects.toThrow(/stripe/i);
    const rows = await t.db.select().from(creditLedger).where(eq(creditLedger.userId, userId));
    const failed = rows.find((r) => r.amountCents === 300);
    expect(failed?.status).toBe('voided');
  });

  it('blocks a second checkout while a Stripe subscription is good standing', async () => {
    const userId = await makeUser('checkout1');
    await t.db.insert(userEmails).values({ userId, email: 'checkout1@example.com', isPrimary: true, isVerified: true });
    const [plan] = await t.db
      .insert(plans)
      .values({ code: 'pro', name: 'Pro', priceCents: 1000, stripePriceId: 'price_pro' })
      .returning({ id: plans.id });
    await t.db.insert(subscriptions).values({
      userId,
      planId: plan!.id,
      source: 'stripe',
      stripeSubscriptionId: 'sub_existing',
      status: 'active',
    });

    await expect(t.app.services.billing.createCheckoutSession(userId, 'pro')).rejects.toMatchObject({
      statusCode: 409,
      code: 'already_subscribed',
    });
  });

  it('tracks partial refunds cumulatively and refuses to over-refund', async () => {
    const userId = await makeUser('refund1');
    const [p] = await t.db
      .insert(payments)
      .values({ userId, stripeInvoiceId: 'in_refund1', amountCents: 1000, status: 'paid', paidAt: new Date() })
      .returning({ id: payments.id });

    await t.app.services.admin.refundPayment(userId, p!.id, 'first', 400);
    let [row] = await t.db.select().from(payments).where(eq(payments.id, p!.id));
    expect(row?.refundedCents).toBe(400);
    expect(row?.status).toBe('partially_refunded');
    expect(refunds[0]!.params.amount).toBe(400);
    expect(refunds[0]!.options?.idempotencyKey).toBe(`refund-${p!.id}-400`);

    await t.app.services.admin.refundPayment(userId, p!.id, 'second');
    [row] = await t.db.select().from(payments).where(eq(payments.id, p!.id));
    expect(row?.refundedCents).toBe(1000);
    expect(row?.status).toBe('refunded');
    expect(refunds[1]!.params.amount).toBe(600);

    await expect(t.app.services.admin.refundPayment(userId, p!.id)).rejects.toMatchObject({
      code: 'already_refunded',
    });
    expect(refunds).toHaveLength(2);
  });

  it('keeps comp subscriptions out of the past_due sweep on payment failure', async () => {
    const userId = await makeUser('compfreeze');
    await t.db.insert(stripeCustomers).values({ userId, stripeCustomerId: 'cus_fail' });
    const [plan] = await t.db
      .insert(plans)
      .values({ code: 'pro', name: 'Pro', priceCents: 1000, stripePriceId: 'price_pro2' })
      .returning({ id: plans.id });
    const future = new Date(Date.now() + 86_400_000);
    await t.db.insert(subscriptions).values([
      { userId, planId: plan!.id, source: 'stripe', stripeSubscriptionId: 'sub_fail', status: 'active' },
      { userId, planId: plan!.id, source: 'credit_comp', status: 'comped', compedUntil: future },
    ]);

    await t.app.services.billing.onInvoiceFailed({ id: 'in_fail', customer: 'cus_fail' } as Stripe.Invoice);

    const rows = await t.db.select().from(subscriptions).where(eq(subscriptions.userId, userId));
    const stripeRow = rows.find((r) => r.source === 'stripe');
    const compRow = rows.find((r) => r.source === 'credit_comp');
    expect(stripeRow?.status).toBe('past_due');
    expect(compRow?.status).toBe('comped');
  });

  it('does not qualify a referral on a $0 invoice, only on real money', async () => {
    const referrer = await makeUser('ref-a');
    const referred = await makeUser('ref-b');
    const [plan] = await t.db
      .insert(plans)
      .values({ code: 'pro', name: 'Pro', priceCents: 1000, stripePriceId: 'price_zero' })
      .returning({ id: plans.id });
    await t.db.insert(referralProgramConfig).values({
      qualifyingPlanIds: [plan!.id],
      creditAmountCents: 1000,
      holdDays: 0,
    });
    const [code] = await t.db
      .insert(referralCodes)
      .values({ userId: referrer, code: 'REFZERO' })
      .returning({ id: referralCodes.id });
    await t.db.insert(referralAttributions).values({
      referrerUserId: referrer,
      referredUserId: referred,
      referralCodeId: code!.id,
      status: 'pending',
      signedUpAt: new Date(),
    });
    await t.db.insert(stripeCustomers).values({ userId: referred, stripeCustomerId: 'cus_zero' });

    const invoice = (amount: number, id: string) =>
      ({
        id,
        customer: 'cus_zero',
        amount_paid: amount,
        currency: 'usd',
        lines: { data: [{ price: { id: 'price_zero' } }] },
      }) as unknown as Stripe.Invoice;

    await t.app.services.billing.onInvoicePaid(invoice(0, 'in_zero_0'));
    expect(await t.db.select().from(creditLedger)).toHaveLength(0);
    const [pending] = await t.db.select().from(referralAttributions);
    expect(pending?.status).toBe('pending');

    await t.app.services.billing.onInvoicePaid(invoice(1000, 'in_zero_1'));
    const credits = await t.db.select().from(creditLedger);
    expect(credits).toHaveLength(1);
    expect(credits[0]?.amountCents).toBe(1000);
  });

  it('invalidates a reset link when its recipient address is no longer verified', async () => {
    const userId = await makeUser('resetgone');
    const [mail] = await t.db
      .insert(userEmails)
      .values({ userId, email: 'gone@example.com', isPrimary: true, isVerified: true })
      .returning({ id: userEmails.id });
    const token = generateToken(32);
    await t.db.insert(passwordResetTokens).values({
      userId,
      sentToEmailId: mail!.id,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    // Removing the address cascades the token away, so the interesting case is
    // an address that still exists but no longer proves ownership.
    await t.db.update(userEmails).set({ isVerified: false }).where(eq(userEmails.id, mail!.id));

    await expect(
      t.app.services.auth.resetPassword({ token, password: 'brand new password 123' }),
    ).rejects.toMatchObject({ code: 'invalid_token' });
    const [row] = await t.db.select().from(passwordResetTokens);
    expect(row?.usedAt).toBeNull();
  });

  it('claims banked credits exactly once under concurrent redemption', async () => {
    const userId = await makeUser('perk1');
    await t.db.insert(plans).values({ code: 'pro', name: 'Pro', priceCents: 1000 });
    await t.db
      .insert(referralProgramConfig)
      .values({ qualifyingPlanIds: [], perkDaysPerCredit: 7, perkPlanCode: 'pro', holdDays: 0 });
    await t.db.insert(creditLedger).values({ userId, amountCents: 1000, type: 'referral', status: 'payable' });

    const results = await Promise.allSettled([
      t.app.services.credit.redeemPerk(userId),
      t.app.services.credit.redeemPerk(userId),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

    const rows = await t.db.select().from(subscriptions).where(eq(subscriptions.userId, userId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.source).toBe('perk');
    const days = Math.round((rows[0]!.compedUntil!.getTime() - Date.now()) / 86_400_000);
    expect(days).toBe(7);
    const [credit] = await t.db.select().from(creditLedger).where(eq(creditLedger.userId, userId));
    expect(credit?.status).toBe('paid');
  });

  it('creates one comp subscription row under concurrent grants', async () => {
    const userId = await makeUser('compgrant');
    await t.db.insert(plans).values({ code: 'pro', name: 'Pro', priceCents: 1000 });

    const results = await Promise.allSettled([
      t.app.services.credit.grantComp(userId, userId, 5000, 'pro', 'gift one'),
      t.app.services.credit.grantComp(userId, userId, 5000, 'pro', 'gift two'),
    ]);
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);

    const rows = await t.db.select().from(subscriptions).where(eq(subscriptions.userId, userId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.source).toBe('credit_comp');
    const burns = await t.db
      .select()
      .from(creditLedger)
      .where(and(eq(creditLedger.userId, userId), eq(creditLedger.type, 'comp_burn')));
    expect(burns.length).toBeLessThanOrEqual(1);
  });
});
