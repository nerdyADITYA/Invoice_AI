#!/usr/bin/env bash
# Aditya: upgrade to a new release. Backs up first, switches VERSION, loads images (from the release's
# images.tar when given, otherwise pulls them), starts and waits for health checks. Migrations run on start.
set -euo pipefail
cd "$(dirname "$0")"

new=${1:?Usage: ./upgrade.sh <new-version> [path/to/images.tar]}
images=${2:-}
[[ "$new" =~ ^[0-9A-Za-z._-]+$ ]] || { echo "Invalid version: $new" >&2; exit 1; }
old=$(grep -E '^VERSION=' .env | cut -d= -f2-)

if [ -n "$images" ]; then docker load -i "$images"; fi
backup=$(bash backup.sh)

sed -i.bak "s/^VERSION=.*/VERSION=$new/" .env && rm -f .env.bak
if [ -z "$images" ]; then docker compose pull backend ai-service frontend; fi

if ! docker compose up -d --wait; then
  echo "Upgrade from $old to $new failed health checks." >&2
  echo "Roll back with: ./rollback.sh $backup" >&2
  exit 1
fi
echo "Upgraded $old -> $new. Pre-upgrade backup: $backup" >&2
