# Deployment

Target: DigitalOcean App Platform + managed Postgres, with Doppler (optional) as
the secrets source of truth. The template spec is [`ops/do-app.yaml`](../ops/do-app.yaml);
this document explains why it is shaped that way.

## Topology (same-origin per host)

```
app.<domain>     static client SPA
                 /api/*   -> API service
                 /r/*     -> API service (referral capture + redirect)

admin.<domain>   static admin SPA
                 /admin/api/* -> API service
```

Everything the app assumes follows from this:

- Session cookies are first-party on both hosts, so no CORS and no
  `SameSite=None`.
- CSRF `Origin` checks compare against `APP_URL` / `ADMIN_URL` exactly.
- `host-guard` rejects `/api` on the admin host and `/admin/api` on the app host.
- Referral links (`APP_URL/r/<code>`) and email links resolve because the API
  paths are proxied on the same host as the SPA.

If `/api` is not routed to the API service, the SPAs load but every request
404s. If the two hosts collapse onto one, boot fails on purpose (`APP_URL` and
`ADMIN_URL` must differ).

## Components

- **Server** (`server/Dockerfile`): `tsup` bundles `src/main.ts` (plus
  `db/migrate.ts`, `db/seed.ts`, `cli/index.ts`) to `server/dist/`; the image runs
  `node server/dist/main.js`. Node module dependencies stay external, so the
  runtime image keeps `node_modules`. Migrations are copied to
  `server/dist/db/migrations` because the migrator resolves them next to itself.
- **Static sites**: `pnpm --filter @auth-template/client build` → `client/dist`,
  `... admin-client build` → `admin-client/dist`. Set the catch-all document to
  `index.html` or history-mode deep links 404 on refresh.
- **Database**: DO Managed Postgres. Connect with `sslmode=require` and the DO CA
  cert through `DATABASE_URL`. Restrict access with Trusted Sources/VPC and use a
  least-privilege user.

## Environment

Required in production:

- `NODE_ENV=production`, `PORT=16010`
- `APP_URL=https://app.<domain>`, `ADMIN_URL=https://admin.<domain>` (both https)
- `DATABASE_URL` (managed PG, `sslmode=require`)
- `SESSION_SECRET_PUBLIC`, `SESSION_SECRET_ADMIN` (distinct)
- `TOTP_ENC_KEY` (base64 32-byte key)
- `SMTP_*`, `EMAIL_FROM`
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PUBLISHABLE_KEY`
- `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` (never enable
  `TURNSTILE_DEV_BYPASS` in production); `VITE_TURNSTILE_SITE_KEY` for the static
  builds
- `TRUST_PROXY`
- Optional: `REDIS_URL` (multi-instance), `SENTRY_DSN`, `CF_ACCESS_ENABLED` with
  `CF_ACCESS_TEAM_DOMAIN` / `CF_ACCESS_AUD`

### `TRUST_PROXY` is a security control, not a hint

`req.ip` (rate-limit and lockout keys) and `req.host` (namespace guard) are only
correct if this matches the actual proxy path:

- `false` — direct exposure only. Behind DO ingress every request looks like it
  came from the proxy, so all users share one rate-limit bucket. This is the
  default failure mode of a naive deploy.
- `<ip,cidr>` — **use this** behind a proxy; e.g. DO's private ranges.
- `true` — never in production; any client can spoof the forwarded headers.
- Hop counts are rejected at boot: a count cannot validate the immediate peer.

## Migrations

The `migrate` job in the spec is `PRE_DEPLOY`:

```bash
node server/dist/db/migrate.js
```

It creates the `citext`/`pgcrypto` extensions and applies pending Drizzle SQL
before new code serves traffic. Already-applied migrations are tracked and
skipped, so it is safe to re-run.

## Seed and bootstrap (one-time, manual)

App Platform has no persistent shell. Use the component **Console** (or
`doctl apps console <app-id> --component server`) and run:

```bash
node server/dist/db/seed.js          # plans + referral programme
node server/dist/cli/index.js bootstrap-admin
```

`bootstrap-admin` prints the one-time password once and refuses to run if an
admin already exists. Capture it immediately: it is stored only as an argon2id
hash. If it is lost, delete the admin row and re-run.

After first login the admin must change the password and enrol TOTP/WebAuthn;
until then every admin route except the onboarding ones is blocked.

## Stripe

- Webhook endpoint: `https://app.<domain>/api/billing/webhook`; put the signing
  secret in `STRIPE_WEBHOOK_SECRET`.
- The webhook is registered at the app root (no CSRF/Turnstile/session hooks) and
  verifies the signature against the raw buffer.
- Event claims are atomic (`processed_at IS NULL` conditional update), and the
  claim is released if dispatch throws so Stripe's retry can finish the work.
- Checkout success/cancel and the billing portal return to `/app/billing`.

## Background jobs

pg-boss runs in-process against the same Postgres (schema `pgboss`):

- daily credit maturation (03:00 UTC)
- daily comp-credit burn (03:30 UTC)
- daily retention/prune (04:00 UTC) — sessions, expired single-use tokens,
  Stripe webhook payloads, password-reset throttle rows. Audit rows are kept.
  Windows are `app_settings` values, editable from the admin API.
- broadcast fan-out and email delivery

Retention keeps running during maintenance mode; billing jobs skip while it is
enabled. For higher volume run a second service that only starts the queue
worker (`startQueue`) and keep the web service out of the job pool.

## Backups

Two independent copies, because managed-PG snapshots and a logical dump fail
differently:

- **Nightly logical backup**: the `backup` job in the spec (`kind: SCHEDULED`,
  cron `0 5 * * *` UTC, image `ops/backup.Dockerfile`) runs `ops/backup.sh`:
  custom-format `pg_dump` with a SHA-256 sidecar, uploaded to
  `s3://<SPACES_BUCKET>/db/`, with objects older than `BACKUP_RETENTION_DAYS`
  (30) pruned. `REQUIRE_UPLOAD=1` makes an unconfigured bucket a failed job
  rather than a dump on ephemeral disk. Set `SPACES_KEY` / `SPACES_SECRET` from a
  Spaces key scoped to that bucket.
- **Managed Postgres dailies**: keep enabled; enable point-in-time recovery on
  the cluster if the plan offers it (that is what shrinks RPO from 24 h to
  minutes).

Restore with `ops/restore.sh` (checksum verified, refuses a populated target
without `--force`, single transaction). The path is rehearsed by
`pnpm test:backup`, which runs the real scripts against throwaway containers in
CI. RPO/RTO, the restore checklist and the post-restore session caveat are in
[runbook.md](runbook.md#backups-and-restore).

## Verification

```bash
# local dev servers
node scripts/smoke.mjs

# a deployed environment (adds host-guard and TLS checks)
SMOKE_APP_URL=https://app.<domain> SMOKE_ADMIN_URL=https://admin.<domain> \
  SMOKE_PROD=1 node scripts/smoke.mjs
```

The same script runs daily in `.github/workflows/smoke.yml` once the
`SMOKE_APP_URL` / `SMOKE_ADMIN_URL` repository secrets exist. It is anonymous on
purpose: no session, no MFA secret, no write access.

## Rate limiting and scale

`@fastify/rate-limit` uses one shared ioredis client when `REDIS_URL` is set.
Each namespace has its own Redis key prefix, so public traffic can't consume the
admin budget for the same IP. `skipOnError` is enabled: a Redis outage degrades
to unlimited rather than taking every request down with a 500.

Without Redis the stores are per-instance, which is only correct for a single
instance.

## Local production-shaped run

```bash
docker compose up -d                    # Postgres + Mailpit
docker compose --profile edge up -d     # Caddy on :16050
pnpm dev:client                         # :16000
pnpm dev:admin                          # :16500
pnpm dev                                # API :16010
```

Open `http://app.localhost:16050` and `http://admin.localhost:16050`. Where
`*.localhost` does not resolve, `http://localhost:16050` serves the app host
(fine for GET smoke checks). For real browser flows start the API with
`APP_URL=http://app.localhost:16050` and
`ADMIN_URL=http://admin.localhost:16050`, otherwise CSRF Origin rejects
mutations from the edge origin. The Caddy config is
[`ops/Caddyfile`](../ops/Caddyfile) and mirrors the ingress rules above.

## Post-deploy checklist

1. `node scripts/smoke.mjs` (with `SMOKE_PROD=1`) passes every check.
2. `GET /health` returns `{"status":"ok","db":"up"}`.
3. Register → verify (real SMTP) → login → MFA → subscribe in test mode.
4. Admin login → forced password change → TOTP/WebAuthn enrolment → one mutation.
5. Referral link `/r/<code>` sets the `ref` cookie and lands on `/signup`.
6. Run the `backup` job once by hand (Activity → Jobs) and confirm the archive
   appears in Spaces with its `.sha256`.
7. Put Cloudflare Access in front of `admin.<domain>` and set
   `CF_ACCESS_ENABLED=true` if you want the second gate.
8. Set the `SMOKE_APP_URL` / `SMOKE_ADMIN_URL` repository secrets so the daily
   smoke workflow starts checking.
9. Read [runbook.md](runbook.md) once end to end; it is the document you will
   need when the site is down, not this one.
