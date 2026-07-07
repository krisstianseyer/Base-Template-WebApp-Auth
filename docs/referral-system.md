# Referral & Credit System

Implementation: `server/src/services/referral.service.ts`,
`credit.service.ts`, `routes/referral-capture.ts`, `routes/public/referrals.ts`,
and `jobs/mature-credits.job.ts`.

## Lifecycle

```
share code ──▶ /r/<code> (30d ref cookie) ──▶ register (attribution: pending)
   ──▶ referred user's first qualifying invoice.paid
       ──▶ attribution: qualified, credit_ledger: pending (hold_until = now + hold_days)
           ──▶ daily maturation job, past hold, referred sub in good standing
               ──▶ credit_ledger: payable ──▶ Stripe customer balance ──▶ paid
```

## Codes

- Per-user, unguessable base58 (~10 chars), created on demand
  (`getOrCreateCode`). Regeneration deactivates the previous code.
- `/r/<code>` validates the code and sets a 30-day `ref` cookie
  (SameSite=Lax, httpOnly), then redirects to `/register`. The response is
  identical for valid and invalid codes (no enumeration).

## Attribution (at signup)

`referral.attributeSignup(referredUserId, code)`:
- No-op if code missing/unresolved.
- Rejects **self-referral** (referrer == referred) and **shared verified email**.
- The DB UNIQUE on `referred_user_id` blocks a second attribution per account.

## Qualification

On the referred user's first `invoice.paid` for a qualifying tier
(`billing.service` → `referral.onQualifyingInvoice`):
- Reads `referral_program_config` at decision time (rules-as-data).
- Enforces `per_user_cap`.
- Inserts a `pending` credit with `hold_until = now + hold_days`; the ledger
  UNIQUE on `referral_attribution_id` makes this idempotent.
- Notifies the referrer ("credit earned — pending").

## Maturation

Daily pg-boss job → `credit.matureCredits(now)`:
- Selects `pending` referral credits past `hold_until`.
- If the referred subscription is still in good standing (`active|trialing|
  past_due`): promote to `payable`, apply a negative Stripe **customer balance**
  transaction (auto-applies to the next invoice), mark `paid`, email the referrer.
- Otherwise: `voided` with a reason (row kept, never deleted).
- Stripe failures leave the row `payable` for the next run — credit is never lost.

## Voiding (refund / cancel / failed payment inside hold)

`billing.service` void triggers → `referral.voidPendingForReferred`: any
still-`pending` credit earned from that referred user is set `voided` with the
trigger reason, and the attribution is marked `voided`.

## Fraud controls (summary)

- Self-referral + same-verified-email rejection.
- One attribution per referred user; one credit per attribution (DB UNIQUE).
- Fixed amount from config — never derived from the payment.
- Per-user and global caps; code regeneration deactivates the old code.

## Admin controls

Via `admin.service` (web + CLI parity): `voidAttribution`,
`regenerateReferralCode`, `grantCredit`/`revokeCredit` (reason required),
`setProgramConfig`. All audit-logged.
