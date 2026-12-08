#!/usr/bin/env bash
# Aditya: online backup (no downtime) of the database and the uploaded documents. Prints the database
# backup path on stdout; documents go next to it as <same name>.documents.tar.gz.
# The file name carries the running VERSION so rollback.sh knows which release matches the data.
# Database first, then documents: every document the database refers to was stored before its row.
# shortcut: documents are copied in full each time; switch to incremental copies (e.g. rsync) once the archive grows large.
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

docs="${file%.sql.gz}.documents.tar.gz"
docker compose exec -T backend tar -C /data/documents -czf - . > "$docs.partial"
mv "$docs.partial" "$docs"

find backups -name 'invoice-ai-*.gz' -mtime +"${keep_days:-30}" -delete
echo "Backup written: $file" >&2
echo "$file"
