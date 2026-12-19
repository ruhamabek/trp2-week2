#!/usr/bin/env bash
set -euo pipefail
image=factory-sandbox:check
cleanup(){ if [ -n "${cid:-}" ]; then docker rm -f "$cid" >/dev/null; fi; }
trap cleanup EXIT
while read -r name cpu memory disk budget seconds; do
  echo "Offline $name"
  cid=$(docker run -d --network none --read-only --tmpfs "/work:size=$disk,uid=1000,gid=1000" --cpus "$cpu" --memory "$memory" --memory-swap "$memory" -e TMPDIR=/work -e PORT=9187 -e SIMHOURS_BUDGET_USD="$budget" -e SIMHOURS_MODEL_OPENAI_BASE_URL=http://127.0.0.1:9999 -v "$PWD/tests:/app/tests:ro" "$image")
  timeout "$seconds" docker exec "$cid" sh -ec '
  node -e "if(!process.getuid()||require(\"node:fs\").existsSync(\"/app/.env\"))process.exit(1);"
  until node -e "fetch(\"http://127.0.0.1:9187/healthz\").then(async r=>{if(!(await r.json()).ok)process.exit(1)})" 2>/dev/null; do sleep 1; done
  node --import tsx --test --test-concurrency=1 tests/sandbox-meter.test.ts tests/e2e-blue-green.test.ts tests/e2e-pipeline.test.ts tests/front-door.test.ts
  cat /sys/fs/cgroup/memory.peak'
  cleanup
  cid=''
done <<LIMITS
normal 2 2g 5g 1 1800
restricted 1 1g 2g 0.5 900
stress 0.5 512m 1g 0.2 600
LIMITS
