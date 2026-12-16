import Stripe from 'stripe';
import type { AppConfig } from '../config';

/**
 * Single Stripe client. Test-mode key only in the template.
 *
 * The SDK defaults have no request deadline (a stuck socket hangs the request
 * handler) and no retries (a transient 429/5xx fails the mutation outright).
 * Both are set explicitly: 20s per attempt, two retries with backoff, which the
 * SDK only performs for idempotent-safe calls and honours our idempotency keys.
 */
export function createStripe(config: AppConfig): Stripe {
  return new Stripe(config.STRIPE_SECRET_KEY, {
    apiVersion: '2024-11-20.acacia' as Stripe.LatestApiVersion,
    timeout: 20_000,
    maxNetworkRetries: 2,
  });
}

export type { Stripe };
