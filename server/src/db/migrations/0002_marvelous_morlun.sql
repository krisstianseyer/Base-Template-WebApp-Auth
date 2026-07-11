ALTER TABLE "referral_program_config" ADD COLUMN "referee_reward_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "referral_program_config" ADD COLUMN "perk_days_per_credit" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "referral_program_config" ADD COLUMN "perk_plan_code" text DEFAULT 'pro' NOT NULL;