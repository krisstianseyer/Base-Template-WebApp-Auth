# Auth Template 1.0.0 — full base sync

First complete release of the reusable Auth Template. This syncs the Silo26
foundation into this repository with Silo26 branding and sports content
removed.

## What's included

- **Backend**: Fastify + Drizzle (Postgres) + pg-boss + Stripe; username auth,
  multi-email accounts, MFA (TOTP / passkeys / email OTP / recovery codes),
  referrals and credits, rate limits, retention, broadcasts, and the
  host-guarded admin control plane with full CLI parity.
- **Frontends**: Vue 3 SPAs — public `client/` (landing, auth, account, billing,
  credits, referrals) and `admin-client/` (users, payments, subscriptions,
  referrals, credits, broadcast, audit log, config, about).
- **Admin About page** with the ❤️ Give Back link (https://ko-fi.com/krisstian).
- **Appearance**: light / dark / system, accent colour, Ctrl+wheel zoom, font
  family (Verdana default) and font size, persisted per app.
- **Ops / quality**: Playwright e2e (public, admin, edge), backup/restore drill,
  live smoke checks, server Dockerfile, Caddy edge config, DO App Platform
  template, refreshed CI action pins, and combined dependency overrides.
- **Server updates from Silo26 v1.3–v1.10**: retention service/job, broadcasts,
  Redis-backed rate-limit store, env validation, subscription helper, public
  status route, e2e seed, migrations 0000–0010, and the hardening tests.

## Ports

Base port **16000**, registered in `~/.agents/ports-registry.md` (see `PORTS.md`):
client 16000, API 16010, Postgres 16020, Mailpit 16030/16040, local edge 16050,
admin 16500.

## Quick start

```bash
pnpm install
docker compose up -d
cp .env.example .env
pnpm migrate
pnpm seed
pnpm dev          # API
pnpm dev:client   # public SPA
pnpm dev:admin    # admin SPA
```

## Validation

- `pnpm lint`, `pnpm typecheck`, `pnpm build` pass.
- 156 server unit/integration tests pass.
- 6 Playwright e2e tests pass (public, admin, edge), including the About page
  Give Back link.
- App smoke-tested in Brave and Chromium.

## Contents

- `AuthTemplate-client-1.0.0.7z` — built public SPA (`client/dist`).
- `AuthTemplate-admin-1.0.0.7z` — built admin SPA (`admin-client/dist`).
- `AuthTemplate-server-1.0.0.7z` — `dist/`, `Dockerfile`, `package.json`, `ops/`.
- `SHA256SUMS.txt` — SHA-256 checksums for the three archives.
