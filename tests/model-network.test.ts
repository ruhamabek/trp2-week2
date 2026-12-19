import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";
import { LlmClient } from "../src/llm/client.js";

test("model client recovers from DNS failure and interrupted response body", async (t) => {
  let calls = 0;
  const temporary=mkdtempSync(join(tmpdir(),"model-test-"));
  t.after(()=>rmSync(temporary,{recursive:true,force:true}));
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    if (calls === 1) throw new TypeError("fetch failed", { cause: { code: "EAI_AGAIN" } });
    if (calls === 2) return new Response(new ReadableStream({
      start(controller) {
        controller.error(new TypeError("terminated", { cause: { code: "UND_ERR_SOCKET" } }));
      },
    }));
    return Response.json({ choices: [{ message: { content: "ok" } }] });
  });
  const result = await new LlmClient(loadConfig({HARNESS_ARTIFACTS_DIR: temporary})).complete({
    runId: "test", model: "test", baseUrlOverride: "https://example.invalid/v1",
    apiKeyOverride: "test", messages: [{ role: "user", content: "test" }],
  });
  assert.equal(result.text, "ok");
  assert.equal(calls, 3);
});
