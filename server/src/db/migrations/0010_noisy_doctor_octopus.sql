ALTER TABLE "subscriptions" ADD COLUMN "last_event_created" integer;--> statement-breakpoint
CREATE INDEX "email_verification_expires_idx" ON "email_verification_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "password_reset_throttle_window_idx" ON "password_reset_throttle" USING btree ("window_start");--> statement-breakpoint
CREATE INDEX "password_reset_expires_idx" ON "password_reset_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "mfa_pending_expires_idx" ON "mfa_pending_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "mfa_pending_consumed_idx" ON "mfa_pending_tokens" USING btree ("consumed_at");--> statement-breakpoint
CREATE INDEX "sessions_expires_idx" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "sessions_revoked_idx" ON "sessions" USING btree ("revoked_at");--> statement-breakpoint
CREATE INDEX "email_otp_expires_idx" ON "email_otp_codes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "stripe_webhook_events_created_idx" ON "stripe_webhook_events" USING btree ("created_at");