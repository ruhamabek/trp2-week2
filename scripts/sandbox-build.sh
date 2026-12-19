#!/usr/bin/env bash
set -euo pipefail
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export BUILDX_CONFIG="$scratch/buildx"
image=factory-sandbox:check
docker build --platform linux/amd64 -t "$image" .
test "$(docker inspect -f '{{.Os}}/{{.Architecture}} {{.Config.User}} {{json .Config.Cmd}}' "$image")" = 'linux/amd64 node ["node","dist/index.js"]'
docker save "$image" | tar -xOf - index.json > "$scratch/index.json"
digest=$(docker inspect -f '{{.Id}}' "$image")
node -e 'const i=require(process.argv[1]);if(i.mediaType!=="application/vnd.oci.image.index.v1+json"||i.manifests[0].digest!==process.argv[2])throw Error("OCI mismatch")' "$scratch/index.json" "$digest"
echo "Local OCI index verified $digest"
