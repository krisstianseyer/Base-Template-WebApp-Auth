# Base Template - WebApp Auth

A reusable, security-first base template: username-based auth, multi-email
accounts, MFA (TOTP / WebAuthn / email OTP), Stripe subscriptions, a referral +
credit system, and a network-isolated admin control plane with full CLI parity.

- **Backend**: Fastify + Drizzle (Postgres) + pg-boss + Stripe
- **Frontend**: Vue 3 + Vite + Tailwind (two SPAs: public `client/`, `admin-client/`)
- **Monorepo**: pnpm workspaces (`server/`, `shared/`, `client/`, `admin-client/`)

See [`SECURITY.md`](./SECURITY.md) and [`docs/`](./docs) for the threat model,
ERD, auth flows, referral design, admin isolation, and deployment.

## Prerequisites

- Node ≥ 20, pnpm ≥ 11
- Docker (for local Postgres + Mailpit) — optional; DB-dependent tests skip
  gracefully when Postgres is unreachable.

## Quick start (local)

```bash
pnpm install
cp .env.example .env            # fill in values (dev defaults work with docker-compose)
docker compose up -d            # Postgres + Mailpit
pnpm migrate                    # apply migrations
pnpm seed                       # plans + referral program config
pnpm dev                        # start the server (http://localhost:3000)
```

Then register → verify (open Mailpit at http://localhost:8025) → login → subscribe
(Stripe test mode / stripe-cli) → refer → admin.

## Environment variables

Every variable is documented in [`.env.example`](./.env.example). Highlights:

| Variable | Secret | Notes |
|---|---|---|
| `APP_URL`, `ADMIN_URL` | no | public + admin origins |
| `DATABASE_URL` | yes | Postgres; prod: `sslmode=require`, least-privilege user |
| `SESSION_SECRET_PUBLIC` / `SESSION_SECRET_ADMIN` | yes | **distinct** cookie signing keys |
| `TOTP_ENC_KEY` | yes | base64 32-byte AES-256-GCM key |
| `SMTP_*`, `EMAIL_FROM` | yes | Mailpit in dev |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` / `STRIPE_PUBLISHABLE_KEY` | mixed | publishable is frontend-safe |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | mixed | `TURNSTILE_DEV_BYPASS=true` for local/test only |
| `ADMIN_USERNAME` / `ADMIN_EMAIL` | no | read only by `bootstrap-admin` |
| `SENTRY_DSN`, `CF_ACCESS_ENABLED` | opt | absent = no-op |
| `REDIS_URL` | no | optional; required for horizontal scaling (shared rate-limit state) |
| `HIBP_CHECK_ENABLED` | no | check new passwords against Have I Been Pwned (default false) |

> Password validation caps input at **1024 characters** to bound request size.
> argon2id itself does not truncate; the cap is a request-size guard. Minimum 12.

## Common commands

```bash
pnpm dev                 # run the server
pnpm typecheck           # tsc across the workspace
pnpm test                # vitest (DB-dependent suites skip without Postgres)
pnpm test:server         # server suite only
pnpm migrate             # apply migrations
pnpm migrate:generate    # generate a new migration from schema changes
pnpm seed                # seed plans + referral config
pnpm cli <command>       # admin CLI (see below)
```

## Admin bootstrap & CLI

```bash
pnpm cli bootstrap-admin                 # one-time; prints a one-time password once
pnpm cli user:disable <userId> --as <admin-username>
pnpm cli credit:grant <userId> 1000 "goodwill" --as <admin-username>
pnpm cli referral-config:set '{"creditAmountCents":1500}' --as <admin-username>
```

Every mutating command requires `--as <admin-username>` (validated as an existing
enabled admin, recorded in the audit log with `actor_type = cli`) and delegates to
the same `admin.service` function as the corresponding web route. Full command
list: `server/src/cli/admin/commands.ts`.

## Testing

```bash
pnpm test
```

Unit tests always run. Integration suites that need Postgres use
`describe.skipIf(!dbUp)` and skip cleanly when Docker/Postgres is unavailable — so
`pnpm test` is green with or without a database. To run the full suite, start
Postgres (`docker compose up -d`) first.

## Deployment

DigitalOcean App Platform + managed Postgres, with Doppler as an optional secrets
source of truth. Two static SPAs deploy to `app.<domain>` and `admin.<domain>`;
put Cloudflare Access in front of the admin host. Full walkthrough:
[`docs/deployment.md`](./docs/deployment.md).

## Project layout

```
server/        Fastify API, services (business logic shared by routes + CLI), jobs, CLI
shared/        Types + zod schemas shared with the frontends
client/        Public Vue SPA        (scaffold — see docs)
admin-client/  Admin Vue SPA         (scaffold — see docs)
docs/          ERD, auth flows, referral system, admin isolation, deployment
```

## License

MIT.
