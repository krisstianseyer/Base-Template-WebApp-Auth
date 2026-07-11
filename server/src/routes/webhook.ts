import type { FastifyInstance } from 'fastify';
import type Stripe from 'stripe';

/**
 * Stripe webhook. Registered at the app root (outside the public encapsulation)
 * so CSRF/Turnstile/session hooks do not apply, and with a buffer content-type
 * parser so the raw body is available for signature verification.
 */
export async function registerWebhookRoutes(app: FastifyInstance): Promise<void> {
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => {
    done(null, body);
  });

  app.post('/api/billing/webhook', { bodyLimit: 1048576 }, async (req, reply) => {
    const sig = req.headers['stripe-signature'];
    const raw = req.body as Buffer;
    if (!sig || !Buffer.isBuffer(raw)) {
      return reply.code(400).send({ error: 'invalid_request', message: 'Missing signature or body' });
    }
    let event: Stripe.Event;
    try {
      event = app.services.stripe.webhooks.constructEvent(
        raw,
        sig as string,
        app.config.STRIPE_WEBHOOK_SECRET
      );
    } catch (err) {
      req.log.warn({ err }, 'stripe signature verification failed');
      return reply.code(400).send({ error: 'invalid_signature', message: 'Signature verification failed' });
    }
    const result = await app.services.billing.processEvent(event);
    return reply.send({ received: true, processed: result.processed });
  });
}
