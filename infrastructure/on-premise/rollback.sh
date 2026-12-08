#!/usr/bin/env bash
# Aditya: roll back to the release recorded in a backup's file name, restoring that backup's data.
# The older release's images must still be on this machine (upgrade.sh never deletes them).
set -euo pipefail
cd "$(dirname "$0")"

file=${1:?Usage: ./rollback.sh backups/invoice-ai-<version>-<yyyymmdd>-<hhmmss>.sql.gz}
version=$(basename "$file" | sed -nE 's/^invoice-ai-(.+)-[0-9]{8}-[0-9]{6}\.sql\.gz$/\1/p')
[ -n "$version" ] || { echo "Cannot read the release version from $file" >&2; exit 1; }

bash restore.sh "$file" "$version"
