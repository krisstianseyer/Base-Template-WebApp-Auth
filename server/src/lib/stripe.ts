import Stripe from 'stripe';
import type { AppConfig } from '../config';

/** Single Stripe client. Test-mode key only in the template. */
export function createStripe(config: AppConfig): Stripe {
  return new Stripe(config.STRIPE_SECRET_KEY, { apiVersion: '2024-11-20.acacia' as Stripe.LatestApiVersion });
}

export type { Stripe };
