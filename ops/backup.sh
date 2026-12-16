#!/usr/bin/env bash
# Logical backup of the Auth Template database.
#
# Runs inside the scheduled App Platform job (ops/backup.Dockerfile) or by hand
# from any machine that has pg_dump 16+:  DATABASE_URL=... ops/backup.sh
#
# The archive is a custom-format pg_dump (schema + data + grants of the `public`
# and `pgboss` schemas), written with a SHA-256 sidecar. When Spaces is
# configured the pair is uploaded and old objects are pruned; with
# REQUIRE_UPLOAD=1 (set by the scheduled job) a missing bucket is an error
# instead of a silent local-only run that dies with the container.
#
# Env:
#   DATABASE_URL            required, sslmode=require against managed PG
#   BACKUP_DIR              local staging dir        (default /backups)
#   BACKUP_RETENTION_DAYS   local + remote pruning   (default 30)
#   REQUIRE_UPLOAD          '1' -> fail when Spaces is not configured
#   SPACES_BUCKET           DO Spaces bucket
#   SPACES_REGION           e.g. nyc3                (default nyc3)
#   SPACES_KEY / SPACES_SECRET  Spaces access keys (falls back to AWS_*)
#   SPACES_ENDPOINT         override endpoint URL
#
# Local-only runs (dev):  ./ops/backup.sh --no-upload --dir ./backups
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
PREFIX="db"
UPLOAD=1

usage() {
  cat <<'EOF'
Usage: ops/backup.sh [--dir DIR] [--retention-days N] [--no-upload]

Writes $BACKUP_DIR/base-template-<UTC stamp>.dump plus .sha256, then uploads to Spaces
when SPACES_BUCKET is set and prunes archives older than the retention window.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) BACKUP_DIR="$2"; shift 2 ;;
    --retention-days) RETENTION_DAYS="$2"; shift 2 ;;
    --no-upload) UPLOAD=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

log() { printf '%s backup: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
fail() { printf '%s backup: ERROR: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; exit 1; }

: "${DATABASE_URL:?DATABASE_URL is required}"
command -v pg_dump >/dev/null 2>&1 || fail 'pg_dump not found on PATH'
command -v pg_restore >/dev/null 2>&1 || fail 'pg_restore not found on PATH'

mkdir -p "$BACKUP_DIR"

spaces_configured=0
if [ -n "${SPACES_BUCKET:-}" ]; then spaces_configured=1; fi

# Fail before spending a dump when this run is required to upload.
if [ "$UPLOAD" -eq 1 ] && [ "$spaces_configured" -eq 0 ] && [ "${REQUIRE_UPLOAD:-0}" = "1" ]; then
  fail 'REQUIRE_UPLOAD=1 but SPACES_BUCKET is not set (set SPACES_* or pass --no-upload)'
fi

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
archive="$BACKUP_DIR/base-template-$stamp.dump"

# --no-owner/--no-privileges: the restore target is a fresh managed cluster whose
# role differs from what the dump was taken with; ownership is re-established by
# the restore script's target user rather than baked into the archive.
log "dumping to $archive"
pg_dump "$DATABASE_URL" \
  --format=custom \
  --compress=9 \
  --no-owner \
  --no-privileges \
  --lock-wait-timeout=60s \
  --file "$archive"

[ -s "$archive" ] || fail 'pg_dump produced an empty archive'
pg_restore --list "$archive" >/dev/null || fail 'archive is not readable by pg_restore'

( cd "$BACKUP_DIR" && sha256sum "$(basename "$archive")" > "$(basename "$archive").sha256" )
log "archive $(du -h "$archive" | cut -f1) sha256 $(cut -d' ' -f1 "$archive.sha256")"

if [ "$UPLOAD" -eq 1 ] && [ "$spaces_configured" -eq 1 ]; then
  command -v aws >/dev/null 2>&1 || fail 'aws CLI not found but SPACES_BUCKET is set'
  if [ -n "${SPACES_KEY:-}" ]; then export AWS_ACCESS_KEY_ID="$SPACES_KEY"; fi
  if [ -n "${SPACES_SECRET:-}" ]; then export AWS_SECRET_ACCESS_KEY="$SPACES_SECRET"; fi
  # Spaces is S3-compatible; region is required by the CLI even with an endpoint.
  export AWS_REGION="${SPACES_REGION:-nyc3}"
  export AWS_DEFAULT_REGION="$AWS_REGION"
  endpoint="${SPACES_ENDPOINT:-https://${AWS_REGION}.digitaloceanspaces.com}"
  base="s3://$SPACES_BUCKET/$PREFIX"

  log "uploading to $base/"
  aws --endpoint-url "$endpoint" s3 cp "$archive" "$base/$(basename "$archive")" --only-show-errors
  aws --endpoint-url "$endpoint" s3 cp "$archive.sha256" "$base/$(basename "$archive").sha256" --only-show-errors

  # Prune remote objects last: an upload failure aborts before anything is deleted.
  # `@epoch` is the one form both busybox date (alpine image) and GNU date accept.
  cutoff="$(date -u -d "@$(( $(date +%s) - RETENTION_DAYS * 86400 ))" +%Y-%m-%d)"
  log "pruning remote archives older than $cutoff"
  aws --endpoint-url "$endpoint" s3 ls "$base/" \
    | awk -v c="$cutoff" '$1 < c { print $4 }' \
    | while read -r key; do
        [ -n "$key" ] || continue
        aws --endpoint-url "$endpoint" s3 rm "$base/$key" --only-show-errors
        log "removed s3://$SPACES_BUCKET/$PREFIX/$key"
      done
elif [ "$UPLOAD" -eq 1 ]; then
  if [ "${REQUIRE_UPLOAD:-0}" = "1" ]; then
    fail 'REQUIRE_UPLOAD=1 but SPACES_BUCKET is not set (set SPACES_* or pass --no-upload)'
  fi
  log 'SPACES_BUCKET unset: keeping the archive locally only'
fi

# Local pruning is for the staging dir; on the job container that is /backups,
# which is ephemeral, so this mainly keeps manual runs on a server tidy.
find "$BACKUP_DIR" -maxdepth 1 -name 'base-template-*.dump*' -type f -mtime +"$RETENTION_DAYS" -delete

log "done: $(basename "$archive")"
