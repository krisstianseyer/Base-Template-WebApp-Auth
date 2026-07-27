# Security Audit — Issues Found and Recommended Fixes

Date: 2026-07-27 (third full pass — findings fixed and verified)
Scope: full codebase (server, shared, CI, deployment config). Goal: base user-auth + admin template hardened against unauthorized access by humans, bots, or automated agents.

## Verdict

**Push-ready.** No path to unauthenticated access was found anywhere; every primary boundary held under review. Both previously-outstanding findings are now fixed, plus one the previous pass rated Low that is in fact a stolen-cookie path to full account takeover (see "Fixed this pass").

Verified this pass against a **real Postgres** (typecheck clean; 114 tests passed, 0 failed, **0 skipped**). This matters: with no database the 47 Postgres-backed integration tests *skip silently*, and a run reports green while the auth, admin, MFA and billing paths are entirely untested. Two of the fixes below changed behavior those suites assert on — the previous pass could not have caught it.

- **Sessions**: opaque 32-byte tokens, SHA-256 hashed at rest, HMAC-signed `__Host-` cookies, split public/admin namespaces with independent secrets and hosts (enforced different at boot), idle + absolute expiry, revocation checked on every resolve, user status re-checked per request.
- **Login**: argon2id (64 MiB, t=3, p=4), timing-equalized dummy verify for unknown users, lockout with generic errors, disabled-account status revealed only after correct password, MFA challenge flow with 5-attempt pending lock and single-use tokens.
- **MFA**: TOTP secrets AES-256-GCM encrypted, step replay prevention, step-up freshness window, per-user (not per-IP) step-up rate limiting, email OTP gated on enrollment + newest-code selection (both fixed on this branch), recovery codes hashed + single-use, WebAuthn with counter and origin/RPID checks.
- **CSRF**: Origin (fallback Referer) exact-origin match on all state-changing routes in both namespaces, plus SameSite=Lax and `__Host-`.
- **Admin plane**: separate host enforced by host-guard (honours trustProxy), separate cookie + secret, `requireAdmin` gates role + MFA enrollment + step-up freshness on mutations, optional Cloudflare Access JWT verified properly (signature, kid, aud, iss, exp, JWKS refetch throttle), forced password change on bootstrap.
- **Abuse controls**: Turnstile fail-closed with 5s timeout, per-namespace + per-route rate limits, root-scope limiter on /health, webhook, and referral capture, Redis-backed limits available for multi-instance.
- **Input/output**: Zod validation everywhere, UUID param validation, HTML-escaped email templates, serializers leak no hashes or foreign emails, 64 KB body limit, helmet with deny-all CSP, redacted logging of cookies/authorization.
- **Config**: fail-fast Zod env validation with production refinements (no Turnstile bypass, distinct session secrets, distinct hosts, https-only, CF Access completeness), TRUST_PROXY parsed strictly.
- **Supply chain / hygiene**: `.env` untracked (only `.env.example` with placeholders), CI token read-only, no secrets in repo.
- **DB-level integrity**: partial unique indexes on verified email and primary email, unique username (citext), atomic single-use claims on verification/reset tokens.

---

## Fixed this pass

### 0. WebAuthn registration challenge cookie was a bearer credential — stolen-cookie escalation to takeover (High, was rated Low)

`server/src/routes/public/account-mfa.ts` (`/account/mfa/webauthn/options` → `verify`)

The previous pass called this a Low needing "cookie theft" to exploit. It is worse than that: the signed cookie is **mintable by any account holder**, so no theft of *that* cookie is needed at all.

`POST /account/mfa/webauthn/verify` was gated on `authenticate` only — not `requireStepUp` — and took its expected challenge from a cookie whose signed payload was the challenge alone, with no user binding.

**Attack chain** (prerequisite: attacker holds a stolen public session cookie):

attacker calls `/options` on **their own** account (passing their own password for step-up) → keeps the resulting validly-signed `webauthn_reg` cookie → replays it alongside the victim's session cookie on `/verify` → enrolls the attacker's own authenticator on the victim's account.

The victim now has an MFA factor the attacker controls. `requireStepUp` stops falling back to password re-entry (that fallback only applies when no MFA is enrolled), so the attacker can now clear step-up at will and reach *every* gated route — change primary email, delete the account, and so on. This bypasses the password fallback that was the only thing protecting a non-MFA account from a stolen cookie, which is precisely the layer the step-up design exists to provide.

**Fix applied:** the cookie payload is now `userId.issuedAt.challenge`; `verify` rejects it unless the user id matches the authenticated session and the issue time is within 5 minutes. Regression tests in `server/test/integration/mfa-webauthn-binding.test.ts` cover both the cross-user replay and a discriminator proving the rejection comes from the binding rather than blanket refusal.

### 1. Adding a backup email requires no step-up and never notifies the account owner — stolen-cookie escalation to takeover (Medium) — FIXED

`server/src/routes/public/account.ts` (`POST /account/emails`), `server/src/services/user.service.ts` (`addEmail`), `server/src/services/auth.service.ts` (`requestPasswordReset`)

Three behaviors compose into an escalation chain:

1. `POST /account/emails` requires only `authenticate` — no step-up, unlike remove-email, set-primary, change-username, and delete-account, which all require it.
2. The `new-email-added` notification is sent **only to the newly added address** (`user.service.ts:103`) — the existing primary email is never told a new address was attached.
3. `POST /auth/forgot-password` accepts a caller-controlled `sendToBackups` flag; when set, reset links go to **every** verified email on the account, backups included.

**Attack chain** (prerequisite: attacker holds a valid public session cookie — malware, device access, or network compromise; cookies are httpOnly/Secure/signed, so this is not remotely trivial, but bounding stolen-cookie damage is exactly what the step-up layer exists for):

stolen cookie → add attacker-controlled email (no step-up, silent) → click verification link in attacker's own mailbox → `forgot-password` with `sendToBackups: true` → reset link lands in attacker's mailbox → set new password → all sessions revoked, owner's password invalid.

- Account **without MFA**: full, persistent takeover. Owner's first signal is the `password-changed` email, after the fact.
- Account **with MFA**: login after reset still demands the second factor, so the chain degrades to lockout/disruption rather than takeover (owner also receives the reset links and can recover).

**Recommended fixes** (any one breaks the chain; the first two are the right set):

1. **Applied:** `POST /account/emails` now requires `requireStepUp`, matching every other email/identity mutation on the account.
2. **Applied:** the `new-email-added` notification now also goes to the **primary** address (a notice variant, with no confirmation link — only the new address can confirm itself).
3. **Not applied:** dropping the caller-controlled `sendToBackups` from forgot-password. With 1 and 2 in place the chain is broken twice over; `sendToBackups` is a legitimate "I've lost access to my primary" affordance, and it is bounded by the 3/hr per-user reset throttle and the 5-address cap. Left as a deliberate product call, not an oversight.

### 2. WebAuthn registration challenge cookie has no server-side expiry or user binding (Low) — superseded by finding 0 above, FIXED

`server/src/routes/public/account-mfa.ts` (`/account/mfa/webauthn/options` → `verify`)

The registration challenge is round-tripped in an HMAC-signed cookie whose signed payload is the challenge alone. The 300 s `maxAge` is enforced only by the client, and the signature does not bind the challenge to a user id or issue time — a captured signed value stays valid indefinitely and is not tied to the session that requested it. Exploitation requires cookie theft (httpOnly), so impact is low, but the fix is cheap.

**Fix applied:** the payload is now `userId.issuedAt.challenge`, rejected on verify when the user id ≠ the authenticated user or the issue time is older than 5 minutes. The login-time and step-up WebAuthn challenges do **not** share this mechanism — they are held server-side on the `mfa_pending_tokens` row and were already sound.

### 3. Admin WebAuthn enrollment did not bind the pending token to the session (Low) — FIXED

`server/src/routes/admin/auth.ts` (`POST /auth/mfa/webauthn/finish`)

The pending-challenge cookie is caller-supplied, and `finish` used the row it resolved to without checking that the row belonged to the authenticated admin. Not an escalation — the credential is always written to `auth.user.id` — but one admin could drive another admin's challenge and consume their pending token as a side effect. Now rejected with a 403 when `pending.userId` ≠ the session's user, matching the check `/auth/step-up` already performed.

---

## Fixed in the previous pass (branch `fix/security-email-otp-stepup`, verified still in place)

1. **Email OTP verify/send selected the oldest unconsumed code — permanent factor breakage (High).** Verify now selects the newest non-expired code; resend throttle keys on `last_sent_at DESC`.
2. **Email OTP usable as login/step-up factor without enrollment — factor downgrade (Medium).** `assertEmailOtpEnrolled()` now gates both send and verify.
3. **Step-up verification rate-limited per IP only — distributed TOTP brute force (Medium).** Step-up routes now rate-limit per authenticated user id (IP fallback).
4. **TOTP re-enrollment returned 500 / confirm matched verified rows (Low).** Now `409 totp_already_enrolled`; confirm only matches pending enrollments.
5. **Email OTP could be enabled without a verified primary email — self-lockout (Low).** Enable now requires a verified primary email.
---

## Fourth pass — audit categories that had never been run

The three previous passes were all the same *kind* of audit: reading request-path
auth code. These categories had never been executed at all. Results below.

| Category | Result |
| --- | --- |
| Dependency CVE scan (`pnpm audit`) | **Clean** — no known vulnerabilities at any severity. |
| Secret scanning over full git **history** (not just the working tree) | **Clean** — no `.env`/key/cert/`.npmrc` blob ever committed; pickaxe for `sk_live`, `sk_test_*`, `AKIA*`, PEM private keys and `ghp_*` matched only `.env.example` placeholders. |
| CI pipeline review (`.github/workflows/ci.yml`) | **Sound, and stronger than assumed** — already runs `pnpm audit --audit-level high` and a semgrep job (`p/default`, `p/nodejs`, `p/owasp-top-ten`, `p/secrets`) with `--error`. `permissions: contents: read`. Actions are pinned to major tags. |
| SQL injection sweep over raw `sql\`\`` usage | **Clean** — every interpolation is a Drizzle column reference; no user input reaches a raw fragment. |
| Email header injection (`email.service.ts`) | **Clean** — subjects are template constants, recipients come from Zod-validated stored addresses. |
| Error tracking (`plugins/error-tracking.ts`) | **Clean** — forwards no request body, headers, or cookies. |
| Step-up password fallback | **Finding — see 4 below.** |

### Still not executed (and not executable from a static audit)

State these plainly rather than implying full coverage:

- **DAST / live penetration testing** against a running instance.
- **Load and DoS testing** of the rate limiters, including behavior under Redis
  (multi-instance) versus in-memory (per-process). In-memory limits are per-process,
  so a multi-instance deployment without `REDIS_URL` multiplies every budget by the
  instance count.
- **Deployment/container hardening review** — no Dockerfile or deploy manifest audited.
- **8 open Dependabot branches** on the remote (helmet, rate-limit, simplewebauthn
  types, typescript, zod, and three GitHub Actions) remain unmerged. `pnpm audit` is
  clean, so these are maintenance rather than known-CVE exposure.

### 4. Step-up password fallback had no lockout — stolen-cookie password brute force (Medium/High)

`server/src/plugins/session.ts` (`requireStepUp`), `server/src/services/auth.service.ts`

When an account has **no MFA enrolled**, `requireStepUp` falls back to password
re-entry from the request body. That fallback called `verifyPassword` bare: no
attempt counter, no lockout, no audit record — while `login` on the identical
credential enforces `failedLoginCount` + `lockedUntil` against a threshold of 5.

Most step-up-gated routes carry no per-route rate limit (`DELETE /account/emails/:id`,
`POST /account/emails/:id/primary`, and every mutation in `account-mfa.ts`), so they
inherit only the **global 300/min per-IP** budget. An attacker holding a stolen
session cookie could therefore grind the victim's password against these routes,
spreading guesses across IPs to defeat the per-IP key, with the account owner never
notified and nothing recorded in the audit log.

Recovering the password is precisely what converts a stolen cookie into a durable
takeover — it survives session revocation and typically unlocks reused credentials
elsewhere. Secondary effect: each guess forces a 64 MiB argon2id verification, making
the same endpoints a cheap memory-exhaustion amplifier.

**Fix applied:** the fallback now calls a new `auth.confirmPassword()` that reuses
login's exact counters, thresholds, and lockout window, and records
`auth.step_up_password_failed` / `auth.lockout`. Regression tests in
`server/test/integration/step-up-password-lockout.test.ts`; the failing-closed
behavior was confirmed by disabling the counter and watching the test go red
(`expected 200 to be 403`).

**Accepted trade-off:** an attacker with a stolen cookie can now lock the owner out
by spamming wrong passwords. Login already has this property for anyone who knows a
username, so this adds no new capability, and unbounded password guessing is the
worse of the two.

---

## Observations (no code change required)

1. **No cleanup job for expired `email_otp_codes` / consumed tokens.** Correctness no longer depends on cleanup; concern is table growth only. Add a periodic delete job if volume warrants.
2. **HIBP breach check fails open** (`lib/password-breach.ts`). Deliberate availability trade-off; documented in code. Acceptable.
3. **Deployment config carries real security weight.** `TRUST_PROXY` set wrong makes `req.ip` and the host check spoofable; `REDIS_URL` is required for rate limits to hold across more than one instance. Neither is verifiable by reading code.
