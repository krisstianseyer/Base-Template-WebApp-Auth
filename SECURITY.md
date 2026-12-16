# Security Policy & Threat Model

This template is built security-first. This document maps the threat model to
mitigations and to the OWASP Top 10 (2021) and OWASP ASVS v4.

## Reporting a Vulnerability

Please report security vulnerabilities privately:

- **Preferred**: use [GitHub Security Advisories](../../security/advisories/new) for this repository.
- **Alternative**: email `security@<your-domain>` (repo owner: replace with a real monitored address before deploying this template).

Do not open public issues for vulnerabilities. We aim to acknowledge within 72 hours.

## Trust boundaries

- **Public browser ⇄ public API** (`app.<domain>`): untrusted input, Turnstile +
  rate limits + CSRF origin checks on every mutation.
- **Admin browser ⇄ admin API** (`admin.<domain>`): additionally behind a network
  gate (Cloudflare Access / WAF allowlist), separate cookie namespace + signing
  secret, forced MFA. See `docs/admin-isolation.md`.
- **API ⇄ Postgres**: reachable only via Trusted Sources/VPC; least-privilege DB
  user; TLS (`sslmode=require`).
- **API ⇄ Stripe**: webhooks verified against `STRIPE_WEBHOOK_SECRET` on the raw
  body; outbound calls use `STRIPE_SECRET_KEY`.

## OWASP Top 10 (2021) mapping

| Risk | Mitigation |
|---|---|
| A01 Broken Access Control | Role checks at both route and service layer; `requireAdmin` gate (role + forced password change + strong MFA); host-guard rejects cross-namespace routes; `__Host-` cookies pin to exact host; IDOR-safe queries scoped by `user_id`; admin mutations always take an `actor` and are audit-logged. |
| A02 Cryptographic Failures | Passwords argon2id (64 MiB / t=3 / p=4); tokens & OTPs stored SHA-256-hashed; TOTP secrets AES-256-GCM at rest (`TOTP_ENC_KEY`); cookies HMAC-signed; TLS to DB and in transit. |
| A03 Injection | Drizzle parameterized queries throughout; zod validation on every request body; no string-built SQL with user input. |
| A04 Insecure Design | Enumeration-safe flows (register/login/forgot all return generic responses with equalized timing via dummy-hash verify); one-attribution-per-user and one-credit-per-attribution enforced by DB UNIQUE; credit amounts are config-derived, never client-supplied. |
| A05 Security Misconfiguration | `config.ts` fails fast on missing/invalid env (including rejecting `TURNSTILE_DEV_BYPASS` in production); `@fastify/helmet` security headers (CSP, HSTS, frameguard, referrer policy, Permissions-Policy) plus an explicit CORS allowlist on the public API; per-host CSP and rate limits; secrets never committed (`.env` gitignored, `.env.example` documents every var). |
| A06 Vulnerable Components | `pnpm audit` in CI; minimal dependency surface; Drizzle avoids a query-engine binary. |
| A07 Identification & Authentication Failures | Lockout after N failures (admin-tunable); MFA (TOTP/WebAuthn/email-OTP for users, TOTP/WebAuthn only for admins) with a per-challenge failed-attempt cap; a separate per-user step-up attempt budget (5 failures → 15-minute cooldown, so a stolen cookie can't grind TOTP); new passwords optionally checked against Have I Been Pwned (`HIBP_CHECK_ENABLED`); opaque rotated session tokens with idle + absolute expiry; instant revocation ("log out everywhere", admin force-logout, and on password change); step-up for sensitive actions. |
| A08 Software & Data Integrity Failures | Stripe webhook signature verification on raw body; atomic event claim (conditional `processed_at IS NULL` update, released on handler failure so retries can finish); WebAuthn counter-regression (cloned-authenticator) detection. |
| A09 Logging & Monitoring Failures | Append-only `audit_log` with actor/type/action/target/metadata/ip; rows survive account deletion (no FK cascade); cookie and authorization headers are redacted from application logs; optional Sentry via `SENTRY_DSN` (no-op when unset). |
| A10 SSRF | No user-controlled outbound URLs; outbound calls limited to Stripe, SMTP, and Turnstile siteverify (fixed hosts). |

## ASVS highlights

- **V2 Authentication**: argon2id, ≥12-char minimum, 1024-char cap (documented
  request-size bound; argon2 itself does not truncate), MFA, recovery codes,
  rate limiting, generic errors.
- **V3 Session Management**: server-side opaque tokens (hashed at rest), rotation
  on login and privilege change, idle + absolute expiry, revocation, distinct
  public/admin namespaces.
- **V4 Access Control**: deny-by-default; RBAC at route + service; audit trail.
- **V6 Cryptography**: AES-256-GCM for secrets at rest, SHA-256 for token
  digests, HMAC-signed cookies, CSPRNG (`node:crypto`) for all tokens/codes.
- **V7 Error Handling & Logging**: central error handler emits structured codes,
  never stack traces; audit logging of security events.
- **V9 Communications**: TLS everywhere; `Secure` + `__Host-` cookies in prod.

## Known accepted limitations (template scope)

- Turnstile has a `TURNSTILE_DEV_BYPASS` flag for local/test only — never enable
  in production.
- Email deliverability/DKIM/SPF is deployment-specific and out of scope here.
- Cloudflare Access is the recommended admin network gate but must be configured
  at the edge; the app enforces RBAC as a second wall regardless.
