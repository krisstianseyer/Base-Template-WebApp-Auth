ALTER TABLE "users" ADD COLUMN "step_up_failed_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "step_up_locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "source" text DEFAULT 'stripe' NOT NULL;--> statement-breakpoint
-- Data migration: older comps were stored as a fake `comp_<uuid>` Stripe id, or
-- as a null Stripe id with status 'comped'. Reclassify them so billing math never
-- treats a comp as a paying subscription and no code can send those ids to Stripe.
UPDATE "subscriptions"
  SET "source" = 'admin_comp', "stripe_subscription_id" = NULL
  WHERE "stripe_subscription_id" LIKE 'comp\_%' ESCAPE '\';--> statement-breakpoint
UPDATE "subscriptions"
  SET "source" = 'credit_comp'
  WHERE "stripe_subscription_id" IS NULL
    AND "status" = 'comped'
    AND "source" = 'stripe';--> statement-breakpoint
UPDATE "subscriptions"
  SET "source" = 'admin_comp'
  WHERE "stripe_subscription_id" IS NULL
    AND "source" = 'stripe';
