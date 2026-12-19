import { spawnSync } from "node:child_process";
import { openSync, closeSync, cpSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const fixtures = join(root, "verification", "halden");
const temp = mkdtempSync(join(tmpdir(), "halden-offline-"));
const trials = 3;
const expected = { v1: 37, v2: 45 };
try {
  // Mirror only the files under test, never a .env, saved database, or model client.
  const target = join(temp, "verification", "halden");
  const scripts = join(temp, "scripts");
  mkdirSync(scripts);
  cpSync(fixtures, target, { recursive: true });
  copyFileSync(join(root, "scripts/halden-retry.mjs"), join(scripts, "halden-retry.mjs"));
  for (const version of Object.keys(expected)) {
    const product = join(target, version);
    const mold = JSON.parse(readFileSync(join(product, "MOLD.json"), "utf8"));
    if (mold.version !== version || mold.product_id !== "halden-trail" || !mold.rules?.length) {
      throw new Error("Invalid policy snapshot for " + version);
    }
    copyFileSync(join(root, "scripts/halden-regressions.mjs"), join(product, "tests/returns.test.mjs"));
    for (let trial = 1; trial <= trials; trial++) {
      const report = join(temp, "results.tap");
      const fd = openSync(report, "w");
      const result = spawnSync(process.execPath, [
        "--import", "./offline.mjs", "--test", "--test-isolation=none", "--test-reporter=tap",
        version + "/tests/app.test.ts", version + "/tests/returns.test.mjs", "holdouts/" + version + ".test.ts",
      ], { cwd: target, env: { TZ: "UTC", NODE_NO_WARNINGS: "1" }, stdio: ["ignore", fd, fd], timeout: 15000 });
      closeSync(fd);
      const output = readFileSync(report, "utf8");
      const totals = Object.fromEntries([...output.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$/gm)]
        .map(([, key, value]) => [key, Number(value)]));
      if (result.status !== 0 || totals.tests !== expected[version] || totals.pass !== totals.tests ||
          ["fail", "skipped", "cancelled", "todo"].some(k => totals[k] !== 0)) {
        console.error(result.error ?? "", output);
        process.exitCode = 1;
        console.error(`${version} failed on trial ${trial}. Expected ${expected[version]} passing checks.`);
        break;
      }
      console.log(`${version} trial ${trial}/${trials} passed all ${totals.pass} checks`);
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
