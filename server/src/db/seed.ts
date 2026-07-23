import 'dotenv/config';
import { loadConfig } from '../config';
import { getDb, closeDb } from './client';
import { plans, referralProgramConfig } from './schema/index';
import { sql } from 'drizzle-orm';

/** Seeds the plan catalogue and the singleton referral-program config row. */
async function run(): Promise<void> {
  const config = loadConfig();
  const db = getDb(config.DATABASE_URL);

  await db
    .insert(plans)
    .values([
      {
        code: 'free',
        name: 'Free',
        stripePriceId: null,
        features: { projects: 1, seats: 1 },
        active: true,
      },
      {
        code: 'pro',
        name: 'Pro',
        stripePriceId: process.env.STRIPE_PRICE_PRO ?? null,
        priceCents: Number(process.env.PLAN_PRICE_PRO_CENTS ?? 1000),
        features: { projects: 10, seats: 5 },
        active: true,
      },
      {
        code: 'business',
        name: 'Business',
        stripePriceId: process.env.STRIPE_PRICE_BUSINESS ?? null,
        priceCents: Number(process.env.PLAN_PRICE_BUSINESS_CENTS ?? 2000),
        features: { projects: 100, seats: 50 },
        active: true,
      },
    ])
    .onConflictDoNothing({ target: plans.code });

  const existing = await db.select({ id: referralProgramConfig.id }).from(referralProgramConfig).limit(1);
  if (existing.length === 0) {
    // Qualifying tiers default to paid plans (pro, business).
    const paid = await db
      .select({ id: plans.id })
      .from(plans)
      .where(sql`${plans.code} in ('pro','business')`);
    await db.insert(referralProgramConfig).values({
      qualifyingPlanIds: paid.map((p) => p.id),
      creditAmountCents: 1000,
      holdDays: 30,
      stackingAllowed: false,
    });
  }

  // eslint-disable-next-line no-console
  console.log('seed complete');
  await closeDb();
}

run().catch((err) => {
  console.error('seed failed:', err);
  process.exit(1);
});
