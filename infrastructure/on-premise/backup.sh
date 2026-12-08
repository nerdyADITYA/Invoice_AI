#!/usr/bin/env bash
# Aditya: consistent online MySQL backup (no downtime). Prints the backup path on stdout.
# The file name carries the running VERSION so rollback.sh knows which release matches the data.
# shortcut: database only; add the document storage volume here when Week 2 adds invoice uploads.
set -euo pipefail
cd "$(dirname "$0")"

version=$(grep -E '^VERSION=' .env | cut -d= -f2-)
keep_days=$(grep -E '^BACKUP_KEEP_DAYS=' .env | cut -d= -f2- || true)
mkdir -p backups
file="backups/invoice-ai-${version}-$(date +%Y%m%d-%H%M%S).sql.gz"

docker compose exec -T mysql sh -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump -uroot --single-transaction --routines --triggers --no-tablespaces "$MYSQL_DATABASE"' \
  | gzip > "$file.partial"
mv "$file.partial" "$file"

find backups -name 'invoice-ai-*.sql.gz' -mtime +"${keep_days:-30}" -delete
echo "Backup written: $file" >&2
echo "$file"
