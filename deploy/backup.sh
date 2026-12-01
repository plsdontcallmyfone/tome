#!/usr/bin/env bash
# Dump the tome database from the running compose stack to deploy/backups/ (gzip, dated).
# Run from the repo root: deploy/backup.sh   Restore: gunzip -c FILE | docker compose -f deploy/compose.yml exec -T db psql -U tome -d tome
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p backups
out="backups/tome-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
docker compose -f compose.yml exec -T db pg_dump -U tome -d tome --no-owner | gzip > "$out"
echo "wrote deploy/$out"
# keep two weeks on the box (TOME_BACKUP_KEEP_DAYS); copy them off the machine as well
find backups -name 'tome-*.sql.gz' -mtime +"${TOME_BACKUP_KEEP_DAYS:-14}" -delete
