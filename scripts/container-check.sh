#!/usr/bin/env bash
set -euo pipefail
image=verified-delivery-harness:local-check
scratch=$(mktemp -d)
export BUILDX_CONFIG="$scratch/buildx"
cleanup() {
  if [[ -n "${cid:-}" ]]; then docker rm -f "$cid" >/dev/null; fi
  rm -rf "$scratch"
}
trap cleanup EXIT
docker build --platform linux/amd64 -t "$image" .
test "$(docker inspect -f '{{.Architecture}}' "$image")" = amd64
cid=$(docker run -d --network none --cpus 2 --memory 1g --env PORT=9187 "$image")
sleep 2
docker exec "$cid" node -e '
const fs=require("node:fs");
if(process.getuid()===0 || fs.existsSync("/app/.env") || !fs.existsSync("/work/harness.db"))process.exit(1);
fetch("http://localhost:9187/healthz").then(async r=>{if(!(await r.json()).ok)throw Error("health failed");console.log("Unprivileged image health passed on PORT=9187")})'
# Copy only the local simulation tests. The production image contains no project fixtures.
docker exec "$cid" mkdir /tmp/verify
docker cp tests/e2e-pipeline.test.ts "$cid":/tmp/verify/
docker cp tests/e2e-blue-green.test.ts "$cid":/tmp/verify/
docker exec "$cid" sh -ec 'ln -s /app/src /tmp/src; ln -s /app/node_modules /tmp/node_modules; cp /app/package.json /tmp/package.json; node --import tsx --test /tmp/verify/*.test.ts'
