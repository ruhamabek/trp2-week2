import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildOrUpdateMold } from "../src/pipeline/mold.js";

test("invalid or empty policy responses stop generation before writing a mold", async t => {
  const repoDir = mkdtempSync(join(tmpdir(), "policy-check-"));
  t.after(() => rmSync(repoDir, { recursive: true, force: true }));
  let calls = 0;
  const params = {
    repoDir, version: "v1", order: { kind: "new_product", product_id: "example" },
    discovery: { personas: [], conversations: [], tools: [] }, route: { model: "test" },
    llm: { async complete() {
      calls++;
      return { text: calls === 1 ? '{"rules":[]}' : '{"rules":[{"statement":" "}]}',
        tokensIn: 1, tokensOut: 1, costUsd: 0 };
    }},
  } as unknown as Parameters<typeof buildOrUpdateMold>[0];
  await assert.rejects(buildOrUpdateMold(params), /no complete rule set/);
  assert.equal(calls, 2);
  assert.equal(existsSync(join(repoDir, "MOLD.json")), false);
});
