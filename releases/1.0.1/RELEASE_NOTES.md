# Auth Template 1.0.1 — CI Semgrep fixes

- **Favicons**: moved the public and admin SPAs from inline `data:` URI icons to local
  `favicon.svg` assets, removing two Semgrep `missing-integrity` false positives.
- **Admin broadcast**: the schedule-broadcast handler now sets
  `application/json` explicitly, removing a Semgrep `direct-response-write` false
  positive on the Fastify response.
- Bumped all workspace manifests and the admin About page to 1.0.1.

## Validation

- `pnpm lint`, `pnpm typecheck`, `pnpm build` pass.
- 156 server tests pass.
- Semgrep CI scan: 0 findings.

## Contents

- `AuthTemplate-client-1.0.1.7z` — built public SPA (`client/dist`).
- `AuthTemplate-admin-1.0.1.7z` — built admin SPA (`admin-client/dist`).
- `AuthTemplate-server-1.0.1.7z` — `dist/`, `Dockerfile`, `package.json`, `ops/`.
- `SHA256SUMS.txt` — SHA-256 checksums for the three archives.
