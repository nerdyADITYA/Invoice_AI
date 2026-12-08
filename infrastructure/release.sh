#!/usr/bin/env bash
# Aditya: Ampitics-side release build. Builds and tags the three images for one version and assembles the
# on-prem package (compose file, scripts, docs, images.tar for offline installs) in dist/release/.
# Cloud and on-prem run these same tagged images. Pushing to a registry is a separate, manual step.
set -euo pipefail
cd "$(dirname "$0")/.."

version=${1:?Usage: infrastructure/release.sh <version>}
[[ "$version" =~ ^[0-9A-Za-z._-]+$ ]] || { echo "Invalid version: $version" >&2; exit 1; }
registry=${IMAGE_REGISTRY:-ampitics}

[ -f apps/backend/src/modules/license/public-key.pem ] || {
  echo "No licence public key. Run: npm run license:keygen -w apps/backend -- <private-key-folder>" >&2; exit 1; }
if [ -n "$(git status --porcelain)" ] && [ "${ALLOW_DIRTY:-}" != "1" ]; then
  echo "Uncommitted changes: commit first so the release matches a commit (or set ALLOW_DIRTY=1 for a test build)." >&2; exit 1
fi

images=("$registry/invoice-ai-backend:$version" "$registry/invoice-ai-frontend:$version" "$registry/invoice-ai-ai-service:$version")
docker build -t "${images[0]}" -f apps/backend/Dockerfile .
docker build -t "${images[1]}" -f apps/frontend/Dockerfile .
docker build -t "${images[2]}" apps/ai-service
# Aditya: third-party images the on-prem stack needs, bundled so offline installs work.
# Aditya: Week 3 adds the Ollama runtime (model weights are shipped separately, see on-premise.md).
third_party=(mysql:8.4 redis:7-alpine clamav/clamav:stable ollama/ollama:0.40.21)
for image in "${third_party[@]}"; do docker image inspect "$image" > /dev/null 2>&1 || docker pull "$image"; done

out="dist/release/invoice-ai-$version"
rm -rf "$out"
mkdir -p "$out"
cp infrastructure/on-premise/{docker-compose.yml,nginx-tls.conf.template,.env.example,backup.sh,restore.sh,upgrade.sh,rollback.sh} "$out/"
cp docs/deployment/on-premise.md "$out/README.md"
sed -i.bak -e "s/^VERSION=.*/VERSION=$version/" -e "s/^IMAGE_REGISTRY=.*/IMAGE_REGISTRY=$registry/" "$out/.env.example" && rm -f "$out/.env.example.bak"
chmod +x "$out"/*.sh
docker save -o "$out/images.tar" "${images[@]}" "${third_party[@]}"

echo "Release $version ($(git rev-parse --short HEAD 2>/dev/null || echo 'no commit')) -> $out"
