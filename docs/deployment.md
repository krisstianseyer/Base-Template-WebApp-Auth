# Deployment

Target: DigitalOcean App Platform + managed Postgres, with Doppler (optional) as
the secrets source of truth. The app only ever reads `process.env`.

## Components

- **Server** (`server/`): Node service, exposes the public + admin APIs and the
  Stripe webhook. Runs `pnpm --filter server start` (`tsx src/main.ts`) — the
  workspace's `moduleResolution: "Bundler"` + extensionless relative imports
  aren't plain-Node-ESM-compatible, so `tsc`'s `dist/` output isn't
  runnable with `node` directly; `pnpm build` still typechecks and is a
  useful CI/pre-deploy gate, just not the process that serves traffic.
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
- `TRUST_PROXY` (see `.env.example`) — must match your actual proxy topology.
  It decides whether `X-Forwarded-For`/`X-Forwarded-Host` are believed, which in
  turn decides whether rate-limit keys and the admin host check can be spoofed.
- Optional: `SENTRY_DSN`, `CF_ACCESS_ENABLED=true` (then `CF_ACCESS_TEAM_DOMAIN`
  and `CF_ACCESS_AUD` are required — the assertion header is verified against
  the team's JWKS and the application's audience tag, not merely checked for
  presence)

`APP_URL` and `ADMIN_URL` must be different hosts and both https in production;
`SESSION_SECRET_PUBLIC` and `SESSION_SECRET_ADMIN` must differ. Boot fails
otherwise rather than starting in a state where the namespace isolation is
cosmetic.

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
   service under `doppler run -- pnpm --filter server start`.
3. Rotate secrets in Doppler; syncs propagate. The app needs no code change.

## Post-deploy: executing one-off commands on App Platform

App Platform gives you no persistent SSH shell into the running Service, so
`migrate` / `seed` / `bootstrap-admin` are run one of two ways:

### Migrations (automatic, every deploy)

`pnpm migrate` applies the Drizzle-generated SQL migration files under
`server/drizzle/` against whatever Postgres `DATABASE_URL` points at — it
creates/evolves the schema (users, emails, sessions, MFA, subscriptions,
referrals, credits, audit log, etc.) in order. It is schema-only, not a data
migration/backfill tool, and it's idempotent: already-applied migrations are
tracked in a Drizzle history table and skipped on re-run, so running it again
when nothing changed is a safe no-op.

It must run **before** new app code goes live, otherwise the freshly deployed
server could query columns/tables the old schema doesn't have yet. That's why
it's wired as a `PRE_DEPLOY` job rather than something run manually after
deploy: add a component of type **Job**, trigger `PRE_DEPLOY`, run command
`pnpm --filter server migrate`, with the same env vars/secrets as the Service
component (already listed as step 4 in Path A above). This runs before every
deploy goes live and is idempotent, so it needs no manual step.

### Seed and bootstrap-admin (one-time, manual)

Two supported ways to get a shell against the deployed environment:

**Console tab (dashboard, interactive)** — open the `server` component in the
DO dashboard → **Console** tab. This opens an ephemeral shell inside a running
container instance with the real production env vars loaded. Run:
```
pnpm --filter server seed
pnpm cli bootstrap-admin
```

**doctl (CLI, scriptable)**:
```
doctl apps list
doctl apps console <app-id> --component server
```
then run the same two commands inside that shell.

`seed` is safe to re-run (inserts default plans/config, idempotent on a
populated DB). `bootstrap-admin` is one-time by design — it refuses to run if
any admin user already exists, so accidental re-runs are harmless no-ops that
error out rather than creating a second admin silently.

**Capture the printed one-time password immediately.** The Console/doctl
session output is not stored by DO anywhere, and the app never persists the
plaintext password — if you lose it before completing the forced
password-change + MFA-enrollment flow, you must delete the admin row directly
in the database and re-run `bootstrap-admin`.

**Fully scripted alternative:** if you don't want to rely on an interactive
Console session (e.g. for a repeatable IaC-style deploy), define a one-off
**Job** component (not `PRE_DEPLOY`/`POST_DEPLOY` — a manually-triggered job)
with run command `pnpm --filter server seed && pnpm cli bootstrap-admin`,
trigger it once via `doctl apps create-deployment`, capture the printed
password from the job's logs in the dashboard, then delete or disable that job
component so it can't be re-triggered by accident.

### Order of operations for a fresh production deploy

1. Deploy the app (the `PRE_DEPLOY` job runs `migrate` automatically).
2. Open the server Console (or `doctl apps console`) and run:
   ```
   pnpm --filter server seed
   pnpm cli bootstrap-admin
   ```
3. Save the printed one-time admin password in a password manager immediately.
4. Log into `admin.<domain>`, complete the forced password change and
   TOTP/WebAuthn MFA enrollment right away — no other admin route resolves
   until both are done.
5. Put Cloudflare Access in front of `admin.<domain>` (see
   `docs/admin-isolation.md`) and set `CF_ACCESS_ENABLED=true`.
6. Point Stripe's webhook at `https://app.<domain>/api/billing/webhook` and
   copy the signing secret into `STRIPE_WEBHOOK_SECRET` (also listed in Path A
   above) — do this before the smoke test so subscription events land.
7. Smoke test: register → verify (real SMTP) → login → subscribe (Stripe test
   or live) → admin login → forced password change + MFA → one admin
   mutation (e.g. `pnpm cli user:disable` against a throwaway test user, or
   the equivalent web route) to confirm CLI/route parity end-to-end in prod.

## Rate limiting and horizontal scale

`@fastify/rate-limit` defaults to an in-memory store, which is correct for a
single instance but lets an attacker bypass limits by hitting different
instances behind a load balancer. Set `REDIS_URL` (see `.env.example`) when
running more than one server instance so limit counters are shared across
instances.

Login lockout counters are DB-backed (not instance-local), so they are
unaffected by this and scale correctly without Redis.

## Background jobs

pg-boss runs in-process on the same Postgres (schema `pgboss`). The daily
credit-maturation job is scheduled automatically at boot (03:00 UTC). No extra
worker/infra is required at template scale; for higher volume, run a dedicated
worker process that calls `startQueue` with the services container.
