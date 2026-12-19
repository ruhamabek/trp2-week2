import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
const dir = path.resolve(process.argv[2]);
const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
const rows = (name) =>
  read(name)
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
const profile = JSON.parse(read("image.json"));
assert.equal(profile.result, 0, "Incomplete simulation");
const report = JSON.parse(read("report.json"));
const ledger = rows("ledger/run-e2e.jsonl");
const delivery = rows("deliveries/run-e2e.jsonl");
const debits = rows("sandbox-spend.jsonl");
const limit = profile.budget;
let high = 0,
  net = 0;
for (const d of debits) {
  net += d.delta;
  high = Math.max(high, net);
}
assert(high <= limit + 1e-10 && Math.abs(net - report.spent) < 1e-8);
assert.equal(report.actions.length, 20);
assert.equal(
  new Set(report.actions.map(([name, id]) => name + "-" + id)).size,
  20,
);
const paid = report.actions.filter((a) => a[0] === "pay_claim");
assert.equal(paid.length, 17);
assert.equal(
  paid.reduce((sum, a) => sum + a[2], 0),
  5000 + 5001 + 3000 + 2500 + 3000 + 1266,
);
assert(report.gitCalls >= 4);
assert(profile.elapsedSeconds < profile.seconds);
const [quota, period] = report.cpu.split(" ").map(Number);
assert.equal(quota / period, Number(profile.cpu));
const bytes = (s) => parseInt(s) * 1024 ** (s.endsWith("g") ? 3 : 2);
assert(Number(report.peakBytes) <= bytes(profile.ram));
assert.equal(
  Number(report.disk.trim().split("\n").at(-1).split(/\s+/)[1]) * 1024,
  bytes(profile.disk),
);
const replay = execFileSync(
  process.execPath,
  ["scripts/replay-friday.mjs", dir],
  {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  },
);
const lines = [
  "# Orchard Fund sandbox rehearsal",
  "",
  "Local simulation only. Model estimates use harness rates, not an official bill. The world, authenticated Git service and model bridge share the container limits.",
  "",
  "Image `" + profile.digest + "`",
  "",
  "Profile | CPUs | Memory | Workspace | Wall seconds | Estimated spend",
  "---|---|---|---|---|---",
  profile.profile +
    "|" +
    profile.cpu +
    "|" +
    profile.ram +
    "|" +
    profile.disk +
    "|" +
    profile.elapsedSeconds +
    " / " +
    profile.seconds +
    "|$" +
    net.toFixed(5) +
    " / $" +
    limit,
  "",
  "Peak memory " +
    (Number(report.peakBytes) / 1048576).toFixed(1) +
    " MiB. Peak reserved plus charged $" +
    high.toFixed(5) +
    ".",
  "",
  "17 unique simulated payments totaling 19,767 cents and three review requests. " +
    delivery.length +
    " delivery log entries. The concurrent burst submitted 12 claims twice each.",
  "",
  "Release | Remote commit | Mutations caught",
  "---|---|---",
];
for (const [i, v] of ["v1", "v2"].entries()) {
  const row = ledger.find(
    (r) => r.version === v && r.stage === "release" && r.outcome === "success",
  );
  assert.equal(row.commit_sha, report.releases[i]);
  const m = JSON.parse(
    read("workdir/holdouts/orchard-fund/" + v + "/mutation-report.json"),
  );
  lines.push(
    v + "|" + row.commit_sha + "|" + m.caught_mutants + "/" + m.total_mutants,
  );
}
lines.push("", "## Offline replay", "", "```", replay.trim(), "```", "");
fs.writeFileSync(path.join(dir, "READINESS.md"), lines.join("\n"));
console.log(lines.join("\n"));
