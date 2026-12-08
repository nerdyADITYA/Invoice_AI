#!/usr/bin/env bash
# Aditya: replace the database with a backup. Takes a safety backup of the current data first and
# asks for confirmation (set ASSUME_YES=1 for unattended use). Optional second argument: the release
# VERSION to start afterwards (rollback.sh uses this so old data never meets newer migrations).
set -euo pipefail
cd "$(dirname "$0")"

file=${1:?Usage: ./restore.sh backups/<file>.sql.gz [version]}
version=${2:-}
[ -f "$file" ] || { echo "No such file: $file" >&2; exit 1; }
gzip -t "$file"
if [ -n "$version" ] && ! [[ "$version" =~ ^[0-9A-Za-z._-]+$ ]]; then echo "Invalid version: $version" >&2; exit 1; fi

bash backup.sh > /dev/null || echo "WARNING: could not back up the current data before restoring." >&2

if [ "${ASSUME_YES:-}" != "1" ]; then
  read -r -p "This REPLACES all Invoice AI data with $file. Type RESTORE to continue: " answer
  [ "$answer" = "RESTORE" ] || { echo "Aborted." >&2; exit 1; }
fi

docker compose stop backend worker
# Aditya: documents are immutable, so extracting only adds back missing files; newer files are left in place.
docs="${file%.sql.gz}.documents.tar.gz"
if [ -f "$docs" ]; then
  docker compose run --rm --no-deps -T --entrypoint tar backend -C /data/documents -xzf - < "$docs"
else
  echo "WARNING: no documents backup next to $file; only the database is restored." >&2
fi
docker compose exec -T mysql sh -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -e "DROP DATABASE IF EXISTS $MYSQL_DATABASE; CREATE DATABASE $MYSQL_DATABASE"'
gunzip -c "$file" | docker compose exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot "$MYSQL_DATABASE"'

if [ -n "$version" ]; then sed -i.bak "s/^VERSION=.*/VERSION=$version/" .env && rm -f .env.bak; fi
docker compose up -d --wait
echo "Restored $file and started release $(grep -E '^VERSION=' .env | cut -d= -f2-)." >&2
