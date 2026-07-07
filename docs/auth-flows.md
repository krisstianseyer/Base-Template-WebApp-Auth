# Authentication & MFA Flows

Step-by-step flows with token lifetimes. Implementation lives in
`server/src/services/auth.service.ts`, `mfa.service.ts`, `session.service.ts`,
and the session/mfa-challenge plugins.

## Token lifetimes

| Token | Lifetime | Notes |
|---|---|---|
| Email verification | 24 h | single-use, hashed |
| Password reset | 30 min | single-use, hashed |
| Email OTP | 10 min | 8 digits, 5 attempts, 30 s resend throttle |
| MFA pending token | 10 min | cookie between password-OK and factor-OK |
| Public session | idle 14 d / absolute 30 d | rotated on login & privilege change |
| Admin session | idle 30 min / absolute 12 h | separate cookie + signing key |
| Step-up window | 5 min | `sessions.mfa_verified_at` freshness |

Central definitions: `server/src/lib/durations.ts`.

## Registration → verification

1. Turnstile siteverify.
2. zod-validate username/email/password.
3. Reject if username taken/reserved OR email already verified elsewhere — same
   generic message (no enumeration).
4. Create `users` + primary `user_emails` (unverified) + hashed verification
   token; queue confirmation email.
5. Verify link: hash token → match unexpired/unused row → mark used, set
   `is_verified` + `verified_at`, send welcome email.

Referral capture: `/r/<code>` sets a 30-day `ref` cookie; registration reads the
cookie (or `?ref=`) and writes a `pending` attribution after commit.

## Login (per factor)

1. Turnstile → lockout check (N fails → lock, admin-tunable).
2. Fetch user by username; **always** run argon2 verify (dummy hash if no user)
   to equalize timing.
3. On failure: increment counter, generic error.
4. On success with no MFA: rotate — create session, set cookie.
5. On success with MFA: issue MFA pending cookie, return enrolled methods:
   - **TOTP** — 6-digit, ±1 step drift.
   - **WebAuthn** — challenge stored against the pending token; verified with
     origin + RP ID checks; counter must strictly increase (clone detection).
   - **Email OTP** (users only) — code to primary email, 30 s resend throttle.
   - **Recovery code** — accepted in place of any factor, single-use, warns by email.
6. On factor success: consume pending token, create full session (rotation),
   set `mfa_verified_at = now()`.

## Forgot → reset

1. Turnstile; accept username OR any email; **identical response always**.
2. If resolved: enforce 3/hr cap; send reset token to primary, or to all verified
   backups when the user picks "send to backup" (never reveals which exist).
3. Reset page: token + new password → verify hash/expiry/unused → update hash,
   mark used, invalidate other outstanding reset tokens, **revoke all sessions**,
   queue password-changed notice.

## Step-up (sensitive actions)

Email change, primary-email change, MFA disable, credential add/remove, account
deletion require `mfa_verified_at` within 5 min; otherwise re-challenge with any
enrolled factor. Users with no MFA re-enter their password.

## Admin login

Separate endpoint on the admin host. Turnstile + same throttles. Role check
happens **after** password verification (generic failure otherwise). A freshly
bootstrapped admin has `must_change_password = true` and no MFA: they receive an
admin session but `requireAdmin` blocks every route except the forced
password-change and MFA-enrollment routes until both are complete. Admin MFA is
TOTP or WebAuthn only.

## Self-deletion & anonymization

Password + step-up MFA → username set to `deleted_<uuid>`, emails deleted,
password hash nulled, sessions revoked, Stripe subscription cancelled,
MFA/WebAuthn/recovery rows deleted. `audit_log`, `referral_attributions`, and
`credit_ledger` rows are retained (no PII remains).
