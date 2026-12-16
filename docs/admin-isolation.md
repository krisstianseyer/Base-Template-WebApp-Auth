# Admin Isolation

The admin control plane runs in the **same Fastify process** as the public API
but is isolated by host, cookie namespace, network gate, and RBAC. Two Vite SPAs
(`client/`, `admin-client/`) deploy to their respective hostnames, with the API
paths proxied on each host so everything stays same-origin.

## Layers

1. **Host guard** (`plugins/host-guard.ts`): the `/admin/api` route tree only
   resolves when `Host == ADMIN_URL` host; the public `/api` tree rejects the
   admin host. Whole path segments are matched (`/admin` or `/admin/…`) so a path
   like `/administrator` can't be classified as admin. Enforced in production;
   relaxed in dev/test for localhost.
2. **Separate session namespace** (`plugins/session.ts`, registered per tree):
   - Cookie name: `__Host-admin_session` vs `__Host-session` (dev:
     `admin_session` / `session`).
   - Distinct signing secret: `SESSION_SECRET_ADMIN` vs `SESSION_SECRET_PUBLIC`.
   - Distinct `sessions.kind` (`admin` vs `public`); `resolve()` filters by kind.
   - The `__Host-` prefix pins cookies to the exact host — an `app.` cookie can
     never ride to `admin.`.
   - No code path upgrades a public session to admin; admin login is always full
     auth + MFA.
3. **Forced MFA + password gate** (`plugins/admin-guard.ts`): `requireAdmin`
   refuses until the admin has cleared the bootstrap password change AND enrolled
   a strong factor (TOTP or WebAuthn — email OTP is never an admin factor).
   `requireAdminEnroll` looks at *strong* factors only, so a promoted user whose
   only factor is email OTP can still reach enrolment instead of deadlocking.
4. **Step-up on mutations** (`plugins/admin-guard.ts`): reads are open for the
   session's lifetime, but any non-GET admin request needs a factor proven in the
   last 15 minutes. `POST /admin/api/auth/step-up` (TOTP, recovery code, or
   WebAuthn via `/auth/step-up/webauthn/challenge`) refreshes the window; a stale
   one returns `403 mfa_stale`. Five failed attempts lock step-up for 15 minutes
   (`429 step_up_locked`) using the dedicated `users.step_up_*` counters. A stolen
   admin cookie is therefore read-only. CLI actions are unaffected — they have no
   session. The public namespace has the equivalent pair at `POST
   /api/account/step-up`.
5. **Stricter limits & CSP**: admin scope gets tighter rate limits, its own Redis
   key prefix, and (deployment) a stricter per-host CSP. Admin expiries: 30 min
   idle / 12 h absolute.
6. **Network gate** in front of `admin.<domain>`.

## Cloudflare Access setup (recommended)

1. In Cloudflare Zero Trust → Access → Applications, add a **Self-hosted**
   application for `admin.<domain>`.
2. Add an **Allow** policy scoped to your admin identities (email list,
   IdP group, or hardware-key-gated policy).
3. Cloudflare injects `Cf-Access-Jwt-Assertion` on allowed requests.
4. Set `CF_ACCESS_ENABLED=true` plus `CF_ACCESS_TEAM_DOMAIN` (e.g.
   `acme.cloudflareaccess.com`) and `CF_ACCESS_AUD` (the application's audience
   tag). The app fetches the team's JWKS and rejects any admin-host request
   whose assertion is missing, unsigned, signed by another key, issued for a
   different application, or expired.

### Minimum alternative

A WAF/firewall IP-allowlist rule on `admin.<domain>` restricting to your office/VPN
egress IPs. Weaker than Access (no per-identity audit) but acceptable as a floor.

## Bootstrapping the first admin

```
node server/dist/cli/index.js bootstrap-admin   # or: pnpm cli bootstrap-admin
```

Refuses if any admin exists. Reads `ADMIN_USERNAME` / `ADMIN_EMAIL`, prints a
one-time password **once** (stored only as an argon2id hash), sets
`must_change_password = true` with no MFA, and audit-logs the action as
`actor_type = cli`. First login forces a password change, then MFA enrollment,
before any admin route resolves.

## CLI parity

Every state-mutating admin action has a `pnpm cli <command>` that calls the exact
same `admin.service` function as its web route, with `--as <admin-username>`
(validated as an existing enabled admin). Parity is enforced by
`test/integration/admin-parity.test.ts`.

> Note: actions performed **through the CLI** are audit-logged by
> `admin.service` with `actor_type = 'admin'` (the same row shape as the web
> route); only `bootstrap-admin` writes `actor_type = 'cli'`. If you need to
> distinguish the origin, add it to the action metadata rather than the type.

## Database boundary

The DB is reachable only via Trusted Sources/VPC regardless of host — the
public/admin split is a session/network boundary, not a DB boundary.
