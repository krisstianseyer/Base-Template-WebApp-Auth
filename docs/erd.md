# Entity-Relationship Diagram (text)

Source of truth: the Drizzle schema in `server/src/db/schema/`. This is a
human-readable mirror. All PKs are `uuid` (`gen_random_uuid()`), all tables have
`created_at timestamptz`. Tokens/codes are stored SHA-256-hashed; TOTP secrets
are AES-256-GCM encrypted.

## Identity

- **users** (id, username `citext` UNIQUE, password_hash, role `user|admin`,
  status `active|disabled|deleted`, must_change_password, username_changed_at,
  locked_until, failed_login_count, step_up_failed_count, step_up_locked_until,
  deleted_at)
- **username_history** (user_id → users, old_username `citext`, new_username,
  reserved_until, changed_at) — old names blocked for reuse until `reserved_until`.
- **user_emails** (user_id → users, email `citext`, is_verified, is_primary,
  verified_at) — partial UNIQUE on `email WHERE is_verified`; partial UNIQUE on
  `(user_id) WHERE is_primary`.

## Sessions & tokens

- **sessions** (token_hash UNIQUE, user_id → users, kind `public|admin`,
  mfa_verified_at, last_seen_at, expires_at, ip, user_agent, revoked_at)
- **email_verification_tokens** (user_email_id → user_emails, token_hash,
  expires_at, used_at) — 24 h, single-use.
- **password_reset_tokens** (user_id, sent_to_email_id, token_hash, expires_at,
  used_at) — 30 min, single-use.
- **password_reset_throttle** (user_id, window_start, count) — 3/hr.
- **mfa_pending_tokens** (user_id, token_hash, kind, webauthn_challenge,
  expires_at, consumed_at, ip, user_agent) — bridges password-OK → factor-OK.

## MFA

- **mfa_enrollments** (user_id, type `totp|webauthn|email_otp`, totp_secret_enc,
  verified_at) — UNIQUE (user_id, type) for totp/email_otp.
- **webauthn_credentials** (user_id, credential_id UNIQUE, public_key, counter,
  transports, nickname, last_used_at) — many per user.
- **email_otp_codes** (user_id, sent_to_email_id, code_hash, purpose
  `login|step_up`, expires_at, consumed_at, attempt_count, last_sent_at).
- **recovery_codes** (user_id, code_hash, used_at).

## Billing

- **plans** (code `free|pro|business`, name, stripe_price_id (null for free),
  features jsonb, active)
- **stripe_customers** (user_id UNIQUE, stripe_customer_id UNIQUE)
- **subscriptions** (user_id, plan_id → plans, source `stripe|admin_comp|credit_comp|perk`,
  stripe_subscription_id UNIQUE (NULL unless `source='stripe'`), status,
  current_period_end, cancel_at_period_end, comped_until) — access = good Stripe
  status for `stripe` rows, `comped_until > now()` for internal grants.
- **stripe_webhook_events** (stripe_event_id UNIQUE, type, processed_at, payload
  jsonb) — idempotency via insert-first.
- **payments** (user_id, stripe_invoice_id UNIQUE, amount_cents, currency,
  status, paid_at)

## Referrals & credits

- **referral_codes** (user_id, code UNIQUE base58, active)
- **referral_attributions** (referrer_user_id, referred_user_id UNIQUE,
  referral_code_id, clicked_at, signed_up_at, status
  `pending|qualified|credited|voided`)
- **credit_ledger** (user_id, amount_cents, currency, type
  `referral|admin_grant|admin_revoke|applied_to_stripe`, status
  `pending|payable|paid|voided`, hold_until, expires_at, reason,
  referral_attribution_id UNIQUE-where-set, actor_user_id, status_changed_at)
- **referral_program_config** (singleton: qualifying_plan_ids uuid[],
  credit_amount_cents, hold_days, per_user_cap, global_cap, credit_expiry_days,
  stacking_allowed)

## Ops

- **app_settings** (key, value jsonb) — admin-tunable knobs (lockout threshold,
  reset cap, etc.)
- **audit_log** (actor_user_id nullable, actor_type `user|admin|system|cli`,
  action, target_type, target_id, metadata jsonb, ip) — **no FK cascade from
  users**; rows survive account deletion.
- **pgboss.*** — pg-boss's own queue/schedule/retry tables.

## Key integrity rules

- One verified owner per email address (partial UNIQUE).
- One attribution per referred account; one credit per attribution (UNIQUE).
- Credit amounts come from `referral_program_config`, never from payment values.
- Deleting a user anonymizes it but preserves `audit_log`, `referral_attributions`,
  and `credit_ledger` rows (they hold no PII after scrub).
