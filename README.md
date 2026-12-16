# Base Template - WebApp Auth

A reusable, security-first base template: username-based auth, multi-email
accounts, MFA (TOTP / WebAuthn / email OTP), Stripe subscriptions, a referral +
credit system, and a network-isolated admin control plane with full CLI parity.

- **Backend**: Fastify + Drizzle (Postgres) + pg-boss + Stripe
- **Frontend**: Vue 3 + Vite + Tailwind (two SPAs: public `client/`, `admin-client/`)
- **Monorepo**: pnpm workspaces (`server/`, `shared/`, `client/`, `admin-client/`)
- **Deploy**: one API service + two static sites behind one same-origin reverse proxy
  (`ops/do-app.yaml`)

See [`SECURITY.md`](./SECURITY.md) and [`docs/`](./docs) for the threat model,
ERD, auth flows, referral design, admin isolation, and deployment. Ports live in
[`PORTS.md`](./PORTS.md).

## Prerequisites

- Node ≥ 20, pnpm ≥ 11
- Docker (for local Postgres + Mailpit) — optional; DB-dependent tests skip
  gracefully when Postgres is unreachable.

## Quick start (local)

```bash
pnpm install
cp .env.example .env            # dev defaults match docker-compose
docker compose up -d            # Postgres + Mailpit
pnpm migrate                    # apply migrations
pnpm seed                       # plans + referral program config
pnpm dev                        # API on http://localhost:16010
pnpm dev:client                 # public SPA on http://localhost:16000
pnpm dev:admin                  # admin SPA on http://localhost:16500
```

Then register → verify (open Mailpit at http://localhost:16040) → login →
subscribe (Stripe test mode / stripe-cli) → refer → admin.

For a production-shaped local run (same-origin hosts, cookies and referral links
behaving exactly like prod):

```bash
docker compose --profile edge up -d
# http://app.localhost:16050 and http://admin.localhost:16050
```

## Environment variables

Every variable is documented in [`.env.example`](./.env.example). Highlights:

| Variable | Secret | Notes |
|---|---|---|
| `APP_URL`, `ADMIN_URL` | no | public + admin origins (must be different hosts) |
| `DATABASE_URL` | yes | Postgres; prod: `sslmode=require`, least-privilege user |
| `SESSION_SECRET_PUBLIC` / `SESSION_SECRET_ADMIN` | yes | **distinct** cookie signing keys |
| `TOTP_ENC_KEY` | yes | base64 32-byte AES-256-GCM key |
| `SMTP_*`, `EMAIL_FROM` | yes | Mailpit in dev |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` / `STRIPE_PUBLISHABLE_KEY` | mixed | publishable is frontend-safe |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` / `VITE_TURNSTILE_SITE_KEY` | mixed | dev bypass only outside production |
| `ADMIN_USERNAME` / `ADMIN_EMAIL` | no | read only by `bootstrap-admin` |
| `SENTRY_DSN`, `CF_ACCESS_ENABLED` | opt | absent = no-op |
| `REDIS_URL` | yes | optional; required for horizontal scaling (shared rate limits) |
| `HIBP_CHECK_ENABLED` | no | check new passwords against Have I Been Pwned (default false) |
| `TRUST_PROXY` | no | must name the reverse proxy — see `docs/deployment.md` |

> Password validation caps input at **1024 characters** to bound request size.
> argon2id itself does not truncate; the cap is a request-size guard. Minimum 12.

## Common commands

```bash
pnpm dev                 # API (tsx watch)
pnpm dev:client          # public SPA (Vite, :16000)
pnpm dev:admin           # admin SPA (Vite, :16500)
pnpm build               # production builds (tsup for the API, vue-tsc + Vite for SPAs)
pnpm start               # run the built API bundle (node server/dist/main.js)
pnpm typecheck           # tsc/vue-tsc across the workspace
pnpm lint                # ESLint (TS + Vue)
pnpm format              # Prettier write
pnpm test                # vitest (DB suites skip without Postgres)
pnpm test:server         # server suite only
pnpm test:e2e            # Playwright: public + admin journeys (dev stack) and edge smoke
pnpm migrate             # apply migrations
pnpm migrate:generate    # generate a migration from schema changes
pnpm seed                # seed plans + referral config
pnpm seed:e2e            # create e2e-admin / e2e-member fixtures for Playwright
pnpm test:backup         # backup/restore rehearsal in throwaway containers
pnpm smoke               # live smoke checks (local dev servers by default)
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
enabled admin, recorded in the audit log) and delegates to the same
`admin.service` function as the corresponding web route. Full command list:
`server/src/cli/admin/commands.ts`.

## Frontend

Both SPAs share one HTTP client and the appearance composables
(`shared/src/http.ts`, `shared/src/vue.ts`). Appearance — light / dark / system,
accent colour, Ctrl+wheel zoom, font family (Verdana by default) and font size —
persists per app in `localStorage`; the public site defaults to orange, the
admin console to amber. Account settings covers username, email addresses,
password, sessions, TOTP / email OTP / passkeys, recovery codes, appearance,
and account deletion.

Landing prices and referral amounts come from `/api/billing/plans` and
`/api/referrals/program`, so an admin change shows up without a deploy.

The admin console (`admin-client/`) covers every management section: users,
payments, subscriptions, referrals, credits, broadcast, audit log, and config.
Lists page and search server-side, irreversible/monetary/security actions take a
typed word (`REFUND`, `VOID`, `RESET`, `PROMOTE`, `SEND`, …), and any mutation
whose session factor went stale opens the step-up dialog (authenticator,
recovery code, or passkey) and replays the request. Broadcasts are queued with a
grace delay (5 / 15 / 60 minutes) or a chosen send time, listed, and cancellable
until they start.

When maintenance mode is on, public API routes return `503 maintenance` and the
public SPA shows a status interstitial with the admin message instead of
mounting the app; sign-in stays reachable and the admin console is unaffected.

## Testing

```bash
pnpm test          # unit + Postgres-backed integration
pnpm test:e2e      # Playwright: public signup/verify/sign-in, admin login/MFA/step-up, broadcast scheduling
pnpm test:backup   # disaster-recovery rehearsal: dump, destroy, restore, compare fingerprint
pnpm smoke         # anonymous checks against running dev servers (SMOKE_PROD=1 for a deployment)
```

Unit tests always run. Integration suites that need Postgres use
`describe.skipIf(!dbUp)` and skip cleanly when Docker/Postgres is unavailable. To
run the full suite, start Postgres (`docker compose up -d`) first.

The Playwright projects are separate: `public` and `admin` run against the local
dev stack (`pnpm dev`, `pnpm dev:client`, `pnpm dev:admin`, Mailpit on :16040)
after one `pnpm seed:e2e`, and drive Chromium only. The e2e admin fixtures are
`e2e-admin` / `e2e-member` with fixed dev passwords and a fixed TOTP secret
(see `server/src/db/seed-e2e.ts`); the script refuses to run in production. The
`edge` project self-skips unless `docker compose --profile edge up -d` is
running. The admin spec ages the session factor through Postgres so the step-up
dialog is exercised, and cancels the broadcast it schedules.

## Deployment

DigitalOcean App Platform + managed Postgres, with Doppler as an optional secrets
source of truth. One API service, two static sites (`app.<domain>` /
`admin.<domain>`), and ingress rules that keep `/api`, `/r` and `/admin/api`
same-origin with each SPA. A nightly scheduled job writes a Postgres dump to
Spaces, verifies it with a checksum and prunes it after 30 days. Walkthrough:
[`docs/deployment.md`](./docs/deployment.md); on-call procedures, secret
rotation, rollback and the restore checklist: [`docs/runbook.md`](./docs/runbook.md).

CI runs the backup/restore drill on every push, and `.github/workflows/smoke.yml`
checks a deployed environment daily once `SMOKE_APP_URL` / `SMOKE_ADMIN_URL` are
set as repository secrets.

## Project layout

```
server/        Fastify API, services (business logic shared by routes + CLI), jobs, CLI
shared/        Types, zod schemas, HTTP client, appearance composables
client/        Public Vue SPA
admin-client/  Admin Vue SPA
ops/           Reverse-proxy config (Caddy dev profile), DO App Platform spec, backup/restore scripts
scripts/       Backup drill and live smoke checks (plain Node, no build step)
docs/          ERD, auth flows, referral system, admin isolation, deployment, runbook
```

## License

MIT.
