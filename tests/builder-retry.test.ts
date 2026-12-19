import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runBuilderStage } from "../src/pipeline/builder.js";

test("builder discards truncated files and reports failed assertions to repair", async t => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "builder-retry-"));
  t.after(() => fs.rmSync(repoDir, {recursive:true, force:true}));
  let calls = 0;
  const result = await runBuilderStage({
    repoDir, maxAttempts: 3,
    config: {artifactsRoot: process.cwd()},
    order: {product_id:"sample",run_id:"test"},
    mold: {version:"v1"},
    route: {model:"gemini-3.1-flash-lite"},
    llm: {complete: async (options: {maxTokens:number;messages:{content:string}[]}) => {
      calls++;
      const prompt = options.messages[1].content;
      if (calls === 2) {
        assert.doesNotMatch(prompt,/partial_marker/);
        assert.match(prompt,/truncated/);
        assert.ok(options.maxTokens > 16384);
      }
      if (calls === 3) {
        assert.match(prompt,/expected correct lane/);
        assert.match(prompt,/exit=1/);
      }
      const text = calls === 3
        ? JSON.stringify({edits:[{file:"src/app.ts",before:"wrong",after:"correct"}]})
        : JSON.stringify({
            app_ts:'export function handleDelivery(a?: unknown,b?: unknown) { return {status:"handled",summary:"wrong"}; }' + (calls === 1 ? ' // partial_marker' : ''),
            test_ts:'import test from "node:test"; import assert from "node:assert/strict"; import {handleDelivery} from "../src/app.ts"; test("lane",()=>assert.equal(handleDelivery().summary,"correct","expected correct lane"));'
          });
      return {text,finishReason:calls===1?"length":"stop",tokensIn:1,tokensOut:1,costUsd:0};
    }}
  } as unknown as Parameters<typeof runBuilderStage>[0]);
  assert.equal(result.success,true,result.lastError);
  assert.equal(calls,3);
  assert.equal(result.tokensOut,3);
});
