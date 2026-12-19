import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";

const root = resolve(process.argv[2] ?? "verification/polar-final");
const product = JSON.parse(
  readFileSync(join(root, "ledger/run-e2e.jsonl"), "utf8")
    .trim()
    .split("\n")[0],
).product_id;
assert(/^[a-z0-9-]+$/.test(product));
const bundle = product === "polar-depot" ? "polar.bundle" : "product.bundle";
const scratch = mkdtempSync(join(tmpdir(), "polar-replay-"));
const remote = existsSync(join(root, bundle))
  ? join(scratch, "remote.git")
  : join(root, "remote.git");
const git = (...args) =>
  execFileSync("git", ["--git-dir", remote, ...args], { maxBuffer: 10000000 });
try {
  if (!existsSync(remote))
    execFileSync("git", [
      "clone",
      "--quiet",
      "--mirror",
      join(root, bundle),
      remote,
    ]);
  for (const v of ["v1", "v2"]) {
    const target = join(scratch, v);
    mkdirSync(target);
    const sha = git("rev-parse", "refs/tags/releases/" + product + "/" + v)
      .toString()
      .trim();
    const ledger = readFileSync(join(root, "ledger/run-e2e.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x));
    assert(
      ledger.some(
        (r) => r.stage === "release" && r.version === v && r.commit_sha === sha,
      ),
    );
    execFileSync("tar", ["xf", "-", "-C", target], {
      input: git("archive", sha),
    });
    const mold = JSON.parse(readFileSync(join(target, "MOLD.json"), "utf8"));
    const suiteDir = join(root, "workdir/holdouts", product, v);
    const suite = readFileSync(
      join(suiteDir, "holdout.test.ts"),
      "utf8",
    ).replaceAll(/\/[^"'\n ]*\/products\/[a-z0-9-]+\/src\//g, target + "/src/");
    const tests = JSON.parse(
      readFileSync(join(suiteDir, "rule-coverage.json"), "utf8"),
    );
    for (const rule of mold.rules)
      assert(
        tests.some((t) => t.rule_id === rule.id && suite.includes(t.test_name)),
      );
    writeFileSync(join(target, "private.test.ts"), suite);
    writeFileSync(
      join(target, "offline.mjs"),
      'import net from "node:net"; net.Socket.prototype.connect=globalThis.fetch=()=>{throw Error("Network disabled in replay")};',
    );
    for (let n = 1; n <= 3; n++) {
      const log = execFileSync(
        process.execPath,
        [
          "--permission",
          "--allow-fs-read=" + target,
          "--import",
          "./offline.mjs",
          "--test-isolation=none",
          "--test-reporter=tap",
          "--test",
          "tests/app.test.ts",
          "private.test.ts",
        ],
        { cwd: target, env: { PATH: process.env.PATH }, timeout: 30000 },
      ).toString();
      assert.match(log, /# pass [1-9]/);
      for (const field of ["fail", "cancelled", "skipped", "todo"])
        assert(log.includes("# " + field + " 0"));
      console.log(v, sha, "trial", n, log.match(/# pass [0-9]+/)[0]);
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
