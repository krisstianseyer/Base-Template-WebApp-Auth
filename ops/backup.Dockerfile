# Backup job image for the scheduled App Platform job (`kind: SCHEDULED`).
# Built from the repo root:  docker build -f ops/backup.Dockerfile -t base-template-backup .
#
# postgres:16-alpine ships pg_dump/pg_restore/psql matching the database engine;
# aws-cli is only needed for the Spaces upload, and coreutils/busybox provide
# sha256sum, awk and find.
FROM postgres:16-alpine

RUN apk add --no-cache bash aws-cli \
  && mkdir -p /backups \
  && chown postgres:postgres /backups

COPY ops/backup.sh /usr/local/bin/base-template-backup
COPY ops/restore.sh /usr/local/bin/base-template-restore
RUN chmod 0755 /usr/local/bin/base-template-backup /usr/local/bin/base-template-restore

USER postgres
WORKDIR /backups

# The job spec's run_command can override this (e.g. /usr/local/bin/base-template-restore).
CMD ["/usr/local/bin/base-template-backup"]
