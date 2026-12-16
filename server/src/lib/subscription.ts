/**
 * Subscription access rules, shared by billing, credits and admin.
 *
 * Two kinds of rows grant paid access:
 *  - `source = 'stripe'`   — the row mirrors a Stripe subscription; access
 *    follows the Stripe status and expiry is Stripe's business.
 *  - any other source      — an internal grant (admin comp, credit-funded comp,
 *    referral perk). Access follows `comped_until`; there is no Stripe object.
 *
 * Keeping this in one place stops the old failure mode where a comp row with a
 * fake Stripe id and `status = 'active'` looked like a paying subscriber forever.
 */

export const STRIPE_GOOD_STATUS = new Set(['active', 'trialing', 'past_due']);

export interface AccessRow {
  source: string;
  status: string;
  compedUntil: Date | null;
}

export function isStripeRow(row: { source: string }): boolean {
  return row.source === 'stripe';
}

export function isAccessActive(row: AccessRow, now: Date = new Date()): boolean {
  if (isStripeRow(row)) return STRIPE_GOOD_STATUS.has(row.status);
  return row.compedUntil !== null && row.compedUntil.getTime() > now.getTime();
}

/** Rows that a comp-burn job may charge against a credit balance. */
export function isBurnableComp(row: { source: string }): boolean {
  return row.source === 'credit_comp';
}
