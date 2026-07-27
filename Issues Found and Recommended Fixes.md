# Security Audit — Issues Found and Recommended Fixes

Date: 2026-07-27
Scope: full codebase (server, shared, CI, deployment config). Goal: base user-auth + admin template hardened against unauthorized access by humans, bots, or automated agents.

## Summary

The codebase is in strong shape. Session handling (opaque tokens hashed at rest, `__Host-` cookies, split public/admin namespaces with independent secrets and hosts), CSRF (origin check + SameSite), argon2id with timing-equalized login, lockout, Turnstile with fail-closed timeout, Cloudflare Access JWT verification (signature, aud, iss, exp), Stripe webhook signature verification, HTML-escaped email templates, Zod-validated env with production sanity refinements, read-only CI token, and admin step-up gating are all correctly implemented.

Four real issues were found and **fixed in this pass** (branch `fix/security-email-otp-stepup`). A few low-risk observations are documented below without code changes.

---

## Fixed issues

### 1. Email OTP verify/send selected the *oldest* unconsumed code — permanent factor breakage (High)

`server/src/services/mfa.service.ts`

- `verifyEmailOtp` ordered by `createdAt` **ascending** and filtered only on `consumedAt IS NULL`. The first code a user ever left unconsumed (expired, or attempt-locked at 5 tries) was selected forever afterward: expired → every later verify returns false; attempt-locked → every later verify throws 429. New codes could never be reached. Effect: a user's email OTP factor could be permanently bricked — including by an attacker who knows the password and burns 5 attempts against a pending challenge.
- `sendEmailOtp`'s 30s resend throttle read the same oldest row, so the throttle stopped applying once the oldest row aged.

**Fix:** verify now selects the newest non-expired code (`ORDER BY created_at DESC` + `expires_at > now()`); throttle now checks `ORDER BY last_sent_at DESC`.

### 2. Email OTP usable as a login/step-up factor without enrollment — factor downgrade (Medium)

`server/src/services/mfa.service.ts`, routes `POST /api/auth/mfa/email-otp/send`, `POST /api/auth/mfa/verify`, `POST /api/account/step-up[/challenge]`

Docs (`docs/auth-flows.md`) define email OTP as an opt-in factor, and the admin plane explicitly refuses it. But `sendEmailOtp`/`verifyEmailOtp` never checked enrollment: any user with a verified primary email could be challenged over email even if they deliberately enrolled only TOTP/WebAuthn. An attacker with the password plus mailbox access could bypass the stronger factor entirely.

**Fix:** `assertEmailOtpEnrolled()` now gates both send and verify (verify too, so disabling the factor also invalidates outstanding codes).

### 3. Step-up verification rate-limited per IP only — distributed TOTP brute force (Medium)

`server/src/routes/public/account-mfa.ts` (`POST /account/step-up`), `server/src/routes/admin/auth.ts` (`POST /auth/step-up`)

Login-time MFA has a 5-attempt lock per pending token, but step-up (which mints the same `mfa_verified_at` freshness that authorizes admin mutations and account changes) had only the 10/min **per-IP** limit. An attacker holding a stolen session cookie could spread 6-digit TOTP guesses across many IPs.

**Fix:** these routes now key their rate limit by authenticated user id (IP fallback), so the budget is 10/min per account regardless of source IPs. Combined with single-use TOTP steps, brute force is impractical.

### 4. TOTP re-enrollment returned 500 / confirm matched verified rows (Low)

`server/src/services/mfa.service.ts`

- `beginTotpEnrollment` with an already-verified TOTP hit the `(user_id, type)` partial unique index → unhandled 500. Now returns `409 totp_already_enrolled` (explicit disable-then-re-enroll, so an active factor is never silently replaced).
- `confirmTotpEnrollment` selected any TOTP row, including an already-verified one. Now only pending (`verified_at IS NULL`) enrollments confirm.

### 5. Email OTP could be enabled without a verified primary email — self-lockout (Low, fixed alongside #2)

`enableEmailOtp` inserted the enrollment unconditionally; a user with no verified primary email would then face an unsatisfiable factor at next login. Now requires a verified primary email.

---

## Observations (no code change)

1. **No cleanup job for expired `email_otp_codes` / consumed tokens.** With fix #1 correctness no longer depends on cleanup; remaining concern is table growth only. Add a periodic delete job if volume warrants.
2. **HIBP breach check fails open** (`lib/password-breach.ts`). Deliberate availability trade-off; documented in code. Acceptable.
3. **Sentry integration is a stub** (`plugins/error-tracking.ts`). Logs instead of reporting; wire `@sentry/node` when a DSN is set.
4. **Step-up TOTP has no per-user failure counter** beyond the new 10/min per-user limit. At 14.4k guesses/day against a 1-in-333k chance per guess, expected time-to-hit is months, and each success window is 15 min. Acceptable; a per-session failure lock would be the belt-and-braces upgrade.
5. **`TRUST_PROXY` misconfiguration** remains the deployment-time footgun (rate-limit keys and req.ip spoofable if set to `true` behind an open origin). Boot warning already exists in `main.ts`.
6. **Admin plane depends on deployment isolation** (separate host, optional Cloudflare Access). `CF_ACCESS_ENABLED=false` in production warns at boot but still runs — intentional, documented in `docs/admin-isolation.md`.
7. **`.env` is git-ignored and untracked; only `.env.example` (placeholder values) is committed.** CI secrets are dummy values. Verified clean.

## Verification

- `pnpm typecheck` and full test suite run after fixes (see commit).
- Attack-surface review covered: registration/login/reset flows, MFA (TOTP/WebAuthn/email OTP/recovery), session lifecycle, step-up, admin guard/onboarding, CSRF/CORS/host guard, Turnstile, CF Access JWT, Stripe webhook, referral capture, email rendering, rate limiting, config validation, CI workflow permissions, dependency overrides.
