# Runbook

Operational procedures for a deployed Auth Template environment. Read alongside
[deployment.md](deployment.md), which explains the topology and why it is shaped
that way.

- [Inventory](#inventory)
- [Deploy](#deploy)
- [Rollback](#rollback)
- [Migrations](#migrations)
- [Backups and restore](#backups-and-restore)
- [Secrets and rotation](#secrets-and-rotation)
- [Incident response](#incident-response)
- [Monitoring](#monitoring)
- [Capacity and scaling](#capacity-and-scaling)
- [Recurring drills](#recurring-drills)

## Inventory

| What | Where | Notes |
| --- | --- | --- |
| Public SPA | `app.<domain>` | static site, `/api/*` + `/r/*` proxied to the server |
| Admin console | `admin.<domain>` | static site, `/admin/api/*` proxied; Cloudflare Access optional |
| API | App Platform `server` component, `:16010` | `GET /health` is the platform health check |
| Database | App Platform managed Postgres | private connection string from `${db.DATABASE_URL}` |
| Backups | Spaces bucket `base-template-backups/db/` | nightly 05:00 UTC, 30-day retention |
| Local services | client 16000, API 16010, Postgres 16020, Mailpit 16030/16040, Caddy edge 16050, admin 16500 | see [PORTS.md](../PORTS.md) |

## Deploy

App Platform deploys on push to `master` (Autodeploy on the `server` and both
static site components). The `migrate` job is `PRE_DEPLOY`, so schema changes are
applied before new code takes traffic; a failing migration aborts the deploy and
leaves the previous version serving.

1. Merge to `master`. Watch **Activity → Deployments**.
2. The `migrate` job runs `node server/dist/db/migrate.js`. It is idempotent.
3. `DEPLOYMENT_FAILED` / `DOMAIN_FAILED` alerts are configured in
   [`ops/do-app.yaml`](../ops/do-app.yaml), so a bad deploy pages instead of
   going unnoticed.
4. Verify:

   ```bash
   SMOKE_APP_URL=https://app.<domain> \
   SMOKE_ADMIN_URL=https://admin.<domain> \
   SMOKE_PROD=1 node scripts/smoke.mjs
   ```

   The same script runs daily from `.github/workflows/smoke.yml` once the
   `SMOKE_APP_URL` / `SMOKE_ADMIN_URL` repository secrets are set.

Release bookkeeping (tag, GitHub Release, archives) is unchanged: bump every
manifest, `pnpm build`, commit, `git tag v<version>`, publish the `.7z` archives
with `SHA256SUMS.txt`.

## Rollback

**Code rollback is cheap; database rollback is not.** Prefer code.

- Fast path: App Platform → **Activity** → pick the last good deployment →
  **Redeploy**. This reuses the built image and its pre-deploy migration state.
- Git path: `git revert <bad-commit> && git push` deploys the reverted tree. Do
  not force-push `master`; the platform tracks the branch.
- If the bad deploy ran a destructive migration, rolling the code back is not
  enough — see [Backups and restore](#backups-and-restore). Restore into a new
  database and repoint `DATABASE_URL`; never restore over a live one while it is
  taking traffic.

Never "fix forward" by editing the database by hand during an incident unless the
change is recorded in a migration afterwards.

## Migrations

- Drizzle SQL lives in `server/src/db/migrations/` and is applied by the
  `PRE_DEPLOY` job. Migrations are forward-only: the runner tracks what has been
  applied and skips it on re-run.
- Deploy in **expand → migrate → contract** order when a column changes:
  1. expand: add the new column/table, deploy code that writes both;
  2. backfill;
  3. deploy code that reads the new shape;
  4. contract: drop the old column in a later release.
  A single release that renames a column breaks the rollback path, because the
  previous image still expects the old name.
- Never edit an applied migration file. CI applies migrations from scratch on a
  throwaway database, but production only ever moves forward.
- Destructive statements (`DROP TABLE`, `DROP COLUMN`, `DELETE` without a
  `WHERE` on real data) require a backup that has been verified by the drill.

## Backups and restore

### What runs

- **App Platform scheduled job** `backup` (`ops/backup.Dockerfile`, cron
  `0 5 * * *` UTC, after the 04:00 retention job) runs
  `ops/backup.sh`: custom-format `pg_dump`, SHA-256 sidecar, upload to
  `s3://base-template-backups/db/`, then remote pruning older than 30 days.
  `REQUIRE_UPLOAD=1`, so an unset bucket fails the job instead of leaving an
  archive on an ephemeral disk.
- **Managed Postgres daily backups** stay enabled as the second copy.
- **Local runs** (dev, or a one-off from a laptop):

  ```bash
  DATABASE_URL='postgres://…' ./ops/backup.sh --no-upload --dir ./backups
  ```

### Targets

| Measure | Value | Basis |
| --- | --- | --- |
| RPO | ≤ 24 h (≤ 5 min if managed PITR is enabled on the cluster) | nightly dump at 05:00 UTC |
| RTO | ~15 min for a database under ~1 GB | restore into a new cluster/database, repoint `DATABASE_URL`, run smoke |
| Retention | 30 days remote, 30 days local staging | `BACKUP_RETENTION_DAYS` |

### Proving the path (do this before trusting a backup)

```bash
node scripts/backup-drill.mjs        # or: pnpm test:backup
```

The drill starts a throwaway Postgres 16 container, seeds awkward data (jsonb,
bytea, unicode, NULLs, 2000 rows), runs the **real** `ops/backup.sh`, destroys
the schema, runs the **real** `ops/restore.sh`, and compares a content
fingerprint before and after. It also proves the guard: a restore into a
populated database without `--force` must refuse. It runs in CI on every push.

### Restoring

1. Take a fresh backup of the current database if it is still reachable — even a
   broken database is evidence.
2. Download the archive and its `.sha256` from Spaces
   (`s3://base-template-backups/db/`).
3. Prefer restoring into a **new** database, then repointing `DATABASE_URL`:

   ```bash
   RESTORE_DATABASE_URL='postgres://…' ./ops/restore.sh \
     --file ./base-template-20261209T050000Z.dump --yes
   ```

   The script verifies the checksum, refuses a populated target without
   `--force`, and restores inside a single transaction.

4. Re-run `migrate` (the archive predates newer migrations, which must be
   re-applied).
5. Sign every session out after restoring: the dump contains sessions that were
   live when it was taken, so restoring **resurrects cookies that were revoked
   afterwards**. In the admin console, sign out users (or rotate
   `SESSION_SECRET_PUBLIC` / `SESSION_SECRET_ADMIN`, see below).
6. Re-check: `node scripts/smoke.mjs` against the environment, then sign in,
   run one admin read, and confirm the audit log's newest row is from before the
   incident.
7. Note the incident, the archive timestamp used, and the observed data loss
   window in the postmortem.

Things a restore cannot make consistent by itself: Stripe webhook events claimed
after the dump will be re-processed (the `processed_at` guard rows regress), and
the pg-boss queue returns to its dump-time state (in-flight emails may resend).
Both are idempotent, but expect duplicate-ish activity and say so in the
postmortem.

## Secrets and rotation

Secrets live in the App Platform component environment (or are synced from
Doppler). `ops/do-app.yaml` declares them as value-less `SECRET` entries. Rotate
one at a time and run smoke after each.

| Secret | Blast radius if leaked | Rotation |
| --- | --- | --- |
| `SESSION_SECRET_PUBLIC` | forge public sessions (any member) | generate 32+ random bytes, redeploy; **all public sessions become invalid** |
| `SESSION_SECRET_ADMIN` | forge admin sessions | same, but this one is behind forced MFA on the seeded admins; rotate immediately, review `audit_log` for `admin.*` actions |
| `TOTP_ENC_KEY` | decrypt stored TOTP seeds → bypass MFA for every enrolled admin | rotate only with the re-enrolment plan below; it is **not** a drop-in replacement |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | charge/refund, forge webhooks | roll in the Stripe dashboard; for the signing secret, Stripe keeps the previous secret valid briefly so a rolling deploy does not drop events |
| `SMTP_PASS` | send mail as the domain | rotate at the provider; update `EMAIL_FROM` senders if the account changes |
| `TURNSTILE_SECRET_KEY` | solve challenges programmatically | rotate in Cloudflare; rebuild the static sites only if the site key changes |
| `SPACES_KEY` / `SPACES_SECRET` | read/write backups (PII) | create a new Spaces key limited to the backup bucket, update the job env, delete the old key, re-verify with a manual job run |
| `DATABASE_URL` credentials | full data access | rotate the managed user password, update `${db.DATABASE_URL}` consumers, redeploy |

Other production knobs that are security controls, not preferences:
`TRUST_PROXY` (must list the platform's proxy ranges), `CF_ACCESS_ENABLED` with
its two Access values, and `TURNSTILE_DEV_BYPASS` (must never be true in
production — the config loader refuses to boot if it is).

### Rotating `TOTP_ENC_KEY` without locking everyone out

Enrolled TOTP secrets are encrypted with this key and nothing else can decrypt
them, so a rotation is a forced re-enrolment:

1. Announce the change.
2. Generate the new key; keep the old one available to an operator only.
3. Rotate and redeploy.
4. Every admin's TOTP verification now fails. Recovery codes still work (they are
   hashed independently), and passkeys are unaffected.
5. Each admin signs in with a recovery code, then re-enrols TOTP. Any admin who
   cannot must be reset from the console (reset MFA requires the typed
   confirmation and is logged).

Test the whole sequence on staging before doing it in production.

## Incident response

1. **Declare and timestamp.** One owner, one channel, one note of the first
   observed symptom and the current version/migration.
2. **Contain.** If the issue is abuse, billing, or data exposure:
   - Admin console → **Config** → enable maintenance mode (typed `MAINTENANCE`).
     Public routes return 503 with the maintenance message, `/status` keeps
     answering, admin routes keep working, and all public sessions are revoked
     on enable.
   - Rotate the implicated secret (table above) if the cause is a leak.
3. **Diagnose from evidence, not guesses.** Activity → Deployments,
   `audit_log` (admin actions), `GET /health`, and the job invocation logs for
   `migrate`/`backup`.
4. **Recover** with the narrowest tool: redeploy the last good version, restore a
   backup, or disable the feature flag. Roll back before restoring — restoring
   should be the last resort.
5. **Verify** with `scripts/smoke.mjs` plus a real sign-in and one admin read,
   then disable maintenance mode.
6. **Communicate** to affected users (billing: say which invoices are affected).
7. **Postmortem** within a week: timeline, root cause, blast radius, what the
   backup/RPO math actually was, and the specific check that would have caught
   it earlier.

Severity guide: **S1** data loss/corruption, payment failures, admin compromise;
**S2** public app down or MFA unusable; **S3** degraded feature, no data risk.

## Monitoring

- App Platform health check: `GET /health` (200 when the DB answers, 503 when it
  does not). Alerts are configured for deployment and domain failures.
- Daily smoke workflow (`.github/workflows/smoke.yml`) checks both SPAs, the API,
  the DB through `/api/status`, the host guard, referral redirect, webhook
  rejection, and the helmet headers. A red run is a page.
- Logs: stdout from the server component (`pino` JSON). Cookies and
  authorization headers are redacted; do not add PII to log fields.
- Error tracking: `SENTRY_DSN` currently only enables error log lines — the
  Sentry SDK is intentionally not installed. Boot logs a warning when it is set
  so nobody mistakes it for real forwarding. Use log-based alerts on
  `"level":50` until it is wired in `server/src/plugins/error-tracking.ts`.

## Capacity and scaling

- The API and pg-boss worker run in the same process. With **one** instance that
  is correct; with more than one, `pg-boss` already coordinates job locking, but
  rate limits stop being global.
- Multi-instance checklist: set `REDIS_URL` (shared rate-limit store), keep the
  queue worker on a dedicated service if email volume grows, and re-check
  `TRUST_PROXY` against the new proxy path.
- Rate limits per namespace are in the Fastify plugins; they are keyed by
  `req.ip`, which is only correct when `TRUST_PROXY` matches reality.
- Retention windows (`app_settings`: sessions, single-use tokens, webhook
  payloads, password-reset throttle) are edited from the admin console and
  enforced by the 04:00 UTC job. Audit rows are never pruned.
- Instance size: start at `basic-xxs`; look at CPU during the nightly jobs and
  Stripe webhook bursts before scaling up.

## Recurring drills

| Cadence | Drill | Command / action |
| --- | --- | --- |
| Every push | backup/restore round-trip | `pnpm test:backup` (CI job `backup-drill`) |
| Daily | anonymous smoke | `SMOKE_PROD=1 node scripts/smoke.mjs` (CI `smoke`) |
| Monthly | restore a real archive into staging | download from Spaces, `ops/restore.sh --yes`, then smoke |
| Quarterly | admin recovery-code + MFA reset path | use one recovery code, verify reset MFA needs the typed confirmation |
| Quarterly | secret rotation dry-run on staging | rotate `SESSION_SECRET_ADMIN`, confirm global sign-out |
| Before every release | Stripe test-mode purchase + refund | test card on staging, confirm webhook delivered and credit matured |

After any drill that touches real data, record the date, the archive used and
how long it took in the postmortem/notes so the RTO estimate stays honest.
