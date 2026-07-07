# Deployment

Target: DigitalOcean App Platform + managed Postgres, with Doppler (optional) as
the secrets source of truth. The app only ever reads `process.env`.

## Components

- **Server** (`server/`): Node service, exposes the public + admin APIs and the
  Stripe webhook. Runs `pnpm --filter server build && node dist/main.js`.
- **Postgres**: DO Managed Database. Connect with `sslmode=require` and the DO CA
  cert. Use a dedicated least-privilege DB user. Restrict access with Trusted
  Sources / VPC.
- **Two static sites**: `client/` → `app.<domain>`, `admin-client/` →
  `admin.<domain>` (separate build/deploy targets; the admin bundle never ships
  to the public host).

## Environment variables

See `.env.example` for the full annotated list. Required in production:

- `NODE_ENV=production`, `PORT`
- `APP_URL=https://app.<domain>`, `ADMIN_URL=https://admin.<domain>`
- `DATABASE_URL` (managed PG, `sslmode=require`)
- `SESSION_SECRET_PUBLIC`, `SESSION_SECRET_ADMIN` (distinct random secrets)
- `TOTP_ENC_KEY` (base64 32-byte key)
- `SMTP_*`, `EMAIL_FROM`
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PUBLISHABLE_KEY`
- `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` (never set `TURNSTILE_DEV_BYPASS`)
- `ADMIN_USERNAME`, `ADMIN_EMAIL` (read only by bootstrap)
- Optional: `SENTRY_DSN`, `CF_ACCESS_ENABLED=true`

## Path A — DO App Platform encrypted env

1. Create the App from the repo. Add the server as a **Service**, `client/` and
   `admin-client/` as **Static Sites** with their domains.
2. Add the managed Postgres as a component; bind `DATABASE_URL`.
3. Set every secret as an **encrypted** env var in the App settings.
4. Add a **pre-deploy job** running migrations: `pnpm --filter server migrate`.
5. Deploy. Point Stripe's webhook at
   `https://app.<domain>/api/billing/webhook` and copy the signing secret to
   `STRIPE_WEBHOOK_SECRET`.

## Path B — Doppler as source of truth

1. Create a Doppler project/config; add all secrets there.
2. Use the Doppler ↔ DO integration to sync into the App's env, OR run the
   service under `doppler run -- node dist/main.js`.
3. Rotate secrets in Doppler; syncs propagate. The app needs no code change.

## Post-deploy

1. `pnpm cli bootstrap-admin` (run once, in the server environment) → store the
   one-time password securely.
2. Put Cloudflare Access in front of `admin.<domain>` (see
   `docs/admin-isolation.md`) and set `CF_ACCESS_ENABLED=true`.
3. Smoke test: register → verify (real SMTP) → login → subscribe (Stripe test or
   live) → admin login → forced password change + MFA → one admin mutation.

## Background jobs

pg-boss runs in-process on the same Postgres (schema `pgboss`). The daily
credit-maturation job is scheduled automatically at boot (03:00 UTC). No extra
worker/infra is required at template scale; for higher volume, run a dedicated
worker process that calls `startQueue` with the services container.
