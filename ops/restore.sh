#!/usr/bin/env bash
# Restore a Auth Template backup archive produced by ops/backup.sh.
#
# The archive is custom-format, so this uses pg_restore 16+. It runs the whole
# restore in ONE transaction: a failure leaves the target exactly as it was
# instead of half-restored. --clean drops the objects the archive contains, so
# the guard below exists to stop a typo from wiping production by accident.
#
# Env:
#   RESTORE_DATABASE_URL   target database (defaults to DATABASE_URL)
#   BACKUP_DIR             where to look for the newest archive (default ./backups)
#
# Examples:
#   ops/restore.sh --file backups/base-template-20261209T050000Z.dump --yes            # empty target
#   ops/restore.sh --file ... --yes --force                                    # wipe + restore
#
# After restoring into a live database: any session that existed when the dump
# was taken is valid again (revoked cookie hashes come back), the pg-boss queue
# returns to the dump's state, and Stripe webhook dedupe rows regress. For a
# production incident prefer restoring into a new database and repointing, or
# sign every session out afterwards (admin console -> sign out users).
set -euo pipefail

FILE=""
TARGET_URL="${RESTORE_DATABASE_URL:-${DATABASE_URL:-}}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
FORCE=0
ASSUME_YES=0

usage() {
  cat <<'EOF'
Usage: ops/restore.sh [--file PATH] [--target-url URL] [--force] [--yes]

  --file PATH         archive to restore (default: newest in $BACKUP_DIR)
  --target-url URL    target database (default: $RESTORE_DATABASE_URL / $DATABASE_URL)
  --force             allow restoring over a database that already has tables
  --yes               non-interactive confirmation (required in CI/jobs)
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --file) FILE="$2"; shift 2 ;;
    --target-url) TARGET_URL="$2"; shift 2 ;;
    --force) FORCE=1; shift ;;
    --yes) ASSUME_YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

log() { printf '%s restore: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
fail() { printf '%s restore: ERROR: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; exit 1; }

[ -n "$TARGET_URL" ] || fail 'no target database: pass --target-url or set DATABASE_URL'
command -v pg_restore >/dev/null 2>&1 || fail 'pg_restore not found on PATH'
command -v psql >/dev/null 2>&1 || fail 'psql not found on PATH'

if [ -z "$FILE" ]; then
  FILE="$(ls -1t "$BACKUP_DIR"/base-template-*.dump 2>/dev/null | head -n1 || true)"
  [ -n "$FILE" ] || fail "no base-template-*.dump in $BACKUP_DIR; pass --file"
fi
[ -f "$FILE" ] || fail "archive not found: $FILE"

pg_restore --list "$FILE" >/dev/null || fail 'archive is not a readable pg_dump custom archive'

if [ -f "$FILE.sha256" ]; then
  expected="$(cut -d' ' -f1 "$FILE.sha256")"
  actual="$(sha256sum "$FILE" | cut -d' ' -f1)"
  [ "$expected" = "$actual" ] || fail "checksum mismatch: $FILE (expected $expected, got $actual)"
  log "checksum ok ($actual)"
fi

# Count user tables (exclude pg-boss internals that an empty-but-initialised app
# database legitimately has). A fresh database returns 0.
existing="$(
  psql "$TARGET_URL" -tAc \
    "select count(*) from information_schema.tables where table_schema='public'" 2>/dev/null || echo "?"
)"
if [ "$existing" = "?" ]; then
  fail 'cannot connect to the target database'
fi
if [ "$existing" != "0" ] && [ "$FORCE" -ne 1 ]; then
  fail "target already has $existing tables in schema public; refusing without --force"
fi

if [ "$ASSUME_YES" -ne 1 ]; then
  printf 'Restore %s into %s\n' "$(basename "$FILE")" "${TARGET_URL%%\?*}"
  printf 'Type "restore" to continue: '
  read -r answer
  [ "$answer" = "restore" ] || fail 'aborted'
fi

log "restoring $(basename "$FILE")"
pg_restore \
  --dbname "$TARGET_URL" \
  --clean \
  --if-exists \
  --no-owner \
  --no-privileges \
  --single-transaction \
  --exit-on-error \
  "$FILE"

public_tables="$(
  psql "$TARGET_URL" -tAc "select count(*) from information_schema.tables where table_schema='public'"
)"
pgboss_tables="$(
  psql "$TARGET_URL" -tAc "select count(*) from information_schema.tables where table_schema='pgboss'" || echo 0
)"
extensions="$(
  psql "$TARGET_URL" -tAc "select string_agg(extname, ',' order by extname) from pg_extension"
)"
users="$(
  psql "$TARGET_URL" -tAc "select count(*) from users" 2>/dev/null || echo "-"
)"

log "restored: public=$public_tables tables, pgboss=$pgboss_tables tables, users=$users"
log "extensions: $extensions"
[ "$public_tables" -gt 0 ] || fail 'restore finished but schema public is empty'
log 'done'
