# Admin Isolation

The admin control plane runs in the **same Fastify process** as the public API
but is isolated by host, cookie namespace, network gate, and RBAC. Two Vite SPAs
(`client/`, `admin-client/`) deploy to their respective hostnames.

## Layers

1. **Host guard** (`plugins/host-guard.ts`): the `/admin/api` route tree only
   resolves when `Host == ADMIN_URL` host; the public `/api` tree rejects the
   admin host. Enforced in production; relaxed in dev/test for localhost.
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
4. **Stricter limits & CSP**: admin scope gets tighter rate limits and (in
   deployment) a stricter per-host CSP. Admin expiries: 30 min idle / 12 h absolute.
5. **Network gate** in front of `admin.<domain>`.

## Cloudflare Access setup (recommended)

1. In Cloudflare Zero Trust → Access → Applications, add a **Self-hosted**
   application for `admin.<domain>`.
2. Add an **Allow** policy scoped to your admin identities (email list,
   IdP group, or hardware-key-gated policy).
3. Cloudflare injects `Cf-Access-Jwt-Assertion` on allowed requests.
4. Set `CF_ACCESS_ENABLED=true`: the app then rejects any admin-host request
   missing that header (belt-and-suspenders; RBAC remains the primary wall).

### Minimum alternative

A WAF/firewall IP-allowlist rule on `admin.<domain>` restricting to your office/VPN
egress IPs. Weaker than Access (no per-identity audit) but acceptable as a floor.

## Bootstrapping the first admin

```
pnpm cli bootstrap-admin
```

Refuses if any admin exists. Reads `ADMIN_USERNAME` / `ADMIN_EMAIL`, prints a
one-time password **once** (stored only as an argon2id hash), sets
`must_change_password = true` with no MFA, and audit-logs the action as
`actor_type = cli`. First login forces a password change, then MFA enrollment,
before any admin route resolves.

## CLI parity

Every state-mutating admin action has a `pnpm cli <command>` that calls the exact
same `admin.service` function as its web route, with `--as <admin-username>`
(validated as an existing enabled admin, recorded with `actor_type = cli`).
Parity is enforced by `test/integration/admin-parity.test.ts`.

## Database boundary

The DB is reachable only via Trusted Sources/VPC regardless of host — the
public/admin split is a session/network boundary, not a DB boundary.
