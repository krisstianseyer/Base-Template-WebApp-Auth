ALTER TABLE "plans" ADD COLUMN "price_cents" integer;--> statement-breakpoint
UPDATE "plans" SET "price_cents" = 1000 WHERE "code" = 'pro' AND "price_cents" IS NULL;--> statement-breakpoint
UPDATE "plans" SET "price_cents" = 2000 WHERE "code" = 'business' AND "price_cents" IS NULL;