# Authentication & MFA Flows

Step-by-step flows with token lifetimes. Implementation lives in
`server/src/services/auth.service.ts`, `mfa.service.ts`, `session.service.ts`,
and the session/mfa-challenge plugins.

## Token lifetimes

| Token | Lifetime | Notes |
|---|---|---|
| Email verification | 24 h | single-use, hashed; resend permitted once a minute |
| Password reset | 30 min | single-use, hashed |
| Email OTP | 10 min | 8 digits, 5 attempts, 30 s resend throttle |
| MFA pending token | 10 min | cookie between password-OK and factor-OK |
| Public session | idle 14 d / absolute 30 d | separate cookie + signing key |
| Admin session | idle 30 min / absolute 12 h | separate cookie + signing key |
| Step-up window | 5 min | `sessions.mfa_verified_at` freshness |
| Step-up lockout | 15 min | after 5 wrong factors/passwords (admin-tunable) |

Central definitions: `server/src/lib/durations.ts`.

## Registration → verification

1. Turnstile siteverify.
2. zod-validate username/email/password.
3. Reject if username taken/reserved OR email already verified elsewhere — same
   generic message (no enumeration).
4. Create `users` + primary `user_emails` (unverified) + hashed verification
   token; queue confirmation email (`APP_URL/verify-email?token=…`).
5. Verify link: hash token → match unexpired/unused row → mark used, set
   `is_verified` + `verified_at`, send welcome email.
6. If another account verified that address first, the second click returns a
   clean `409 email_in_use` (the losing token is consumed). Login stays allowed
   before verification; billing checkout is gated until the primary address is
   verified.

`POST /api/auth/resend-verification` (authenticated) issues a fresh link for the
account's unverified address. It is limited to one per minute and returns
`400 already_verified` when there is nothing to resend.

Referral capture: `/r/<code>` sets a 30-day `ref` cookie and redirects to
`/signup`; registration reads the cookie (or the body's `referralCode`) and
writes a `pending` attribution after commit.

## Login (per factor)

1. Turnstile → lockout check (N fails → lock, admin-tunable).
2. Fetch user by username; **always** run argon2 verify (dummy hash if no user)
   to equalize timing.
3. On failure: increment counter, generic error.
4. On success with no MFA: create session, set cookie.
5. On success with MFA: issue MFA pending cookie, return enrolled methods:
   - **TOTP** — 6-digit, ±1 step drift, single-use per counter.
   - **WebAuthn** — challenge stored against the pending token; verified with
     origin + RP ID checks; counter must strictly increase (clone detection).
   - **Email OTP** (users only) — code to primary email, 30 s resend throttle.
   - **Recovery code** — accepted in place of any factor, single-use, warns by email.
6. On factor success: consume pending token, create full session with
   `mfa_verified_at = now()`. Five wrong codes consume the pending challenge.

## Forgot → reset

1. Turnstile; accept username OR any email; **identical response always**.
2. If resolved: enforce 3/hr cap; send reset token to primary, or to all verified
   backups when the user picks "send to backup".
3. Reset page: token + new password → verify hash/expiry/unused → update hash,
   mark used, invalidate other outstanding reset tokens, **revoke all sessions**,
   queue password-changed notice. The reset also clears login and step-up
   lockouts: leaving them set meant a locked-out user reset the password and
   still could not sign in.

## Step-up (sensitive actions)

Email change, primary-email change, MFA disable, credential add/remove, account
deletion and password changes require `mfa_verified_at` within 5 min; otherwise
re-challenge with any enrolled factor (`POST /api/account/step-up`, with
`/challenge` to start email OTP or WebAuthn). Users with no MFA re-enter their
password.

Failed factors feed a **dedicated** step-up counter (`users.step_up_*`), separate
from the login counter: five failures lock re-auth for 15 minutes and return
`429 step_up_locked`. A stolen session cookie can therefore neither grind TOTP
forever nor lock the owner out of password login by failing re-auth on purpose.
Successful verification clears the counter.

## Admin login

Separate endpoint on the admin host. Turnstile + same throttles. Role check
happens **after** password verification (generic failure otherwise). A freshly
bootstrapped admin has `must_change_password = true` and no MFA: they receive an
admin session but `requireAdmin` blocks every route except the forced
password-change and MFA-enrollment routes until both are complete. Admin MFA is
TOTP or WebAuthn only — an account promoted while holding only email OTP gets an
enrolment session rather than a challenge it cannot answer.

Any non-GET admin request also needs a factor proven within 15 minutes; a stale
window returns `403 mfa_stale` and is refreshed through
`POST /admin/api/auth/step-up`.

## Self-deletion & anonymization

Password + step-up MFA → username set to `deleted_<uuid>`, emails deleted,
password hash nulled, sessions revoked, MFA/WebAuthn/recovery/pending rows
deleted. The local subscription row is kept with `cancel_at_period_end = true`
and a live Stripe subscription is told to cancel at period end (paid time is
honoured; no new charges), while the Stripe customer's name/email are cleared.
`audit_log`, `referral_attributions`, and `credit_ledger` rows are retained (no
PII remains).
