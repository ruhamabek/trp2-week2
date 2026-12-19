import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";
import { sandboxMeter } from "../src/llm/sandbox.js";
test("Sandbox meter shares a durable ceiling between runtime and build, including parallel requests", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meter-"));
  let count = 0;
  const upstream = http.createServer(async (req, res) => {
    assert.equal(req.headers.authorization, "Bearer original");
    if (req.url === "/models")
      return res.end(
        JSON.stringify({ data: [{ id: "demo" }, { id: "embedding" }] }),
      );
    let data = "";
    for await (const c of req) data += c;
    count++;
    const b = JSON.parse(data);
    assert(b.max_tokens < 100000);
    await new Promise((r) => setTimeout(r, 100));
    res.end(
      JSON.stringify(
        count === 1
          ? { usage: { prompt_tokens: 30, completion_tokens: 10 } }
          : {},
      ),
    );
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const a = upstream.address();
  assert(a && typeof a === "object");
  const config = () =>
    loadConfig({
      SIMHOURS_WORKDIR: dir,
      SIMHOURS_MODEL_API_KEY: "original",
      SIMHOURS_MODEL_OPENAI_BASE_URL: "http://127.0.0.1:" + a.port,
      SIMHOURS_BUDGET_USD: "0.001",
    });
  const c = config();
  const meter = await sandboxMeter(c);
  t.after(() => {
    meter.server.close();
    upstream.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await meter.discover();
  assert.deepEqual(c.registeredModels, ["demo"]);
  assert.notEqual(c.modelApiKey, "original");
  const call = async (key = c.modelApiKey, model = "demo") =>
    (
      await fetch(c.modelOpenAiBaseUrl + "/chat/completions", {
        method: "POST",
        headers: { authorization: "Bearer " + key },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: "sample" }],
          max_tokens: 100000,
        }),
      })
    ).status;
  assert.equal(await call("bad"), 401);
  assert.equal(await call(undefined, "unknown"), 400);
  assert.deepEqual((await Promise.all([call(), call()])).sort(), [200, 402]);
  assert.equal(count, 1);
  assert(Math.abs(meter.spent() - 0.00007) < 1e-10);
  assert.equal(await call(), 200);
  assert.equal(await call(), 402);
  assert.equal(count, 2);
  const restarted = await sandboxMeter(config());
  t.after(() => {
    restarted.server.close();
  });
  assert.equal(restarted.spent(), meter.spent());
  assert(meter.spent() <= 0.001);
  meter.restrict(0);
  assert.equal(await call(), 402);
});
import { scaffoldProductRuntime } from "../src/pipeline/product-template.js";
import { LlmClient } from "../src/llm/client.js";
test("A generated application and builder debit the same meter and stop at zero", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meter-app-"));
  let calls = 0;
  const upstream = http.createServer(async (req, res) => {
    calls++;
    assert.equal(req.headers.authorization, "Bearer synthetic");
    res.end(
      JSON.stringify({
        choices: [{ message: { content: '{"amount":15}' } }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      }),
    );
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const a = upstream.address();
  assert(a && typeof a === "object");
  const cfg = loadConfig({
    SIMHOURS_WORKDIR: dir,
    SIMHOURS_MODEL_API_KEY: "synthetic",
    SIMHOURS_MODEL_OPENAI_BASE_URL: "http://127.0.0.1:" + a.port,
    SIMHOURS_BUDGET_USD: "0.05",
    REGISTERED_MODELS: "demo",
  });
  const meter = await sandboxMeter(cfg);
  t.after(() => {
    meter.server.close();
    upstream.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const client = new LlmClient(cfg);
  await client.complete({
    runId: "demo",
    model: "demo",
    messages: [{ role: "user", content: "sample" }],
  });
  const first = meter.spent();
  assert(first > 0);
  scaffoldProductRuntime(dir, "demo", "v1");
  const { extractStructuredJson } = await import(
    path.join(dir, "src/lib/llm.ts")
  );
  const invoke = () =>
    extractStructuredJson(
      {
        openaiBaseUrl: cfg.modelOpenAiBaseUrl,
        apiKey: cfg.modelApiKey,
        model: "demo",
      },
      "Read amount",
      "15",
    );
  assert.deepEqual(await invoke(), { amount: 15 });
  assert(Math.abs(meter.spent() - 2 * first) < 1e-10);
  meter.restrict(0);
  assert.equal(await invoke(), null);
  assert.equal(calls, 2);
});
test("Explicit unavailable responses only release reservations for a configured simulation", async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "rejection-"));
  const upstream = http.createServer((req, res) => {
    res.writeHead(503);
    res.end(JSON.stringify({ error: { status: "UNAVAILABLE" } }));
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const a = upstream.address();
  assert(a && typeof a === "object");
  const prev = process.env.FACTORY_LOCAL_TEST;
  t.after(() => {
    if (prev === undefined) delete process.env.FACTORY_LOCAL_TEST;
    else process.env.FACTORY_LOCAL_TEST = prev;
    upstream.close();
    fs.rmSync(base, { recursive: true, force: true });
  });
  for (const mode of ["0", "1"]) {
    process.env.FACTORY_LOCAL_TEST = mode;
    const c = loadConfig({
      SIMHOURS_WORKDIR: path.join(base, mode),
      SIMHOURS_MODEL_API_KEY: "demo",
      SIMHOURS_MODEL_OPENAI_BASE_URL: "http://127.0.0.1:" + a.port,
      REGISTERED_MODELS: "demo",
    });
    const m = await sandboxMeter(c);
    t.after(() => {
      m.server.close();
    });
    const r = await fetch(c.modelOpenAiBaseUrl + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + c.modelApiKey },
      body: JSON.stringify({ model: "demo", messages: [], max_tokens: 100 }),
    });
    assert.equal(r.status, 503);
    assert.equal(m.spent() === 0, mode === "1");
  }
});
