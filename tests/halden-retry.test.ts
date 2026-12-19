import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.js";
import { LlmClient } from "../src/llm/client.js";
import { runExaminerAndGate } from "../src/pipeline/examiner.js";
import { scaffoldProductRuntime } from "../src/pipeline/product-template.js";
import type { OrderRecord } from "../src/types.js";

test("Halden examiner runs fixed retry scenarios even when generated tests omit them", async t => {
  const dir = mkdtempSync(join(tmpdir(), "halden-examiner-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = loadConfig({ SIMHOURS_WORKDIR: dir, HARNESS_ARTIFACTS_DIR: dir });
  config.haldenRetryFixtureUrl = new URL("../scripts/halden-retry.mjs", import.meta.url).href;
  const repoDir = join(dir, "product");
  scaffoldProductRuntime(repoDir, "halden-trail", "v2");
  cpSync(new URL("../verification/halden/v2/", import.meta.url), repoDir, { recursive: true });
  const llm = new LlmClient(config);
  t.mock.method(llm, "complete", async () => ({
    text: JSON.stringify({ holdout_test_ts: 'import test from "node:test"; test("smoke", () => {});' }),
    tokensIn: 0, tokensOut: 0, costUsd: 0,
  }));
  const params = {
    config, repoDir, llm, conversations: [],
    order: { product_id: "halden-trail", run_id: "fixture" } as OrderRecord,
    mold: JSON.parse(readFileSync(join(repoDir, "MOLD.json"), "utf8")),
    route: { harness: "fixture", model: "fixture", reason: "offline integration test" },
  };
  // The smoke-only generated suite cannot stand in for the other 16 policy rules.
  const incomplete=await runExaminerAndGate(params);
  assert.equal(incomplete.passed,false);
  assert.match(incomplete.failureSummary,/complete named checks/);
  params.mold.rules=[{id:"retry",statement:"Recover from two 503 errors without duplicate payments"}];
  const good = await runExaminerAndGate(params);
  assert.ok(good.passed, good.failureSummary);
  assert.equal(good.passKTrials, 3);
  // A no-op app would pass the smoke test alone. The independent fixture must reject it.
  writeFileSync(join(repoDir, "src/app.ts"), "export async function handleDelivery() {}");
  const broken = await runExaminerAndGate({ ...params, regenerateHoldouts: false });
  assert.equal(broken.passed, false);
  assert.match(broken.failureSummary, /Two ticket 503s/);
});
