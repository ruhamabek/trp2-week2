import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotRepository } from "../src/pipeline/github.js";
import { ProductGitHome } from "../src/pipeline/git-home.js";
import { loadConfig } from "../src/config.js";
import { HarnessStore } from "../src/store/db.js";
import { dispatchRelay } from "../src/mcp/relay.js";
import { LlmClient } from "../src/llm/client.js";
import { buildOrUpdateMold } from "../src/pipeline/mold.js";
import { runDiscovery } from "../src/pipeline/discover.js";
function temporary(t: any) {
  const root = mkdtempSync(join(tmpdir(), "friday-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
test("Bot checks login before provisioning a private product and issue", async (t) => {
  const calls: string[] = [];
  const bot = new BotRepository("fixturebot", "sample", "dummy");
  const results = [
    { login: "wrong" },
    { login: "fixturebot" },
    null,
    { full_name: "fixturebot/factory-sample", private: true },
    { number: 7 },
  ];
  t.mock.method(
    globalThis,
    "fetch",
    async (url: string, options: RequestInit) => {
      calls.push(options.method + " " + new URL(url).pathname);
      if (url.endsWith("/user/repos"))
        assert.equal(JSON.parse(String(options.body)).private, true);
      const data = results.shift();
      return Response.json(data, { status: data ? 200 : 404 });
    },
  );
  await assert.rejects(bot.provision(), /identity/);
  await bot.provision();
  assert.equal(await bot.issue("one", "two"), "7");
  assert.deepEqual(calls, [
    "GET /user",
    "GET /user",
    "GET /repos/fixturebot/factory-sample",
    "POST /user/repos",
    "POST /repos/fixturebot/factory-sample/issues",
  ]);
  assert(!bot.url.includes("dummy"));
});
test("Failed push blocks release and invalid product paths are refused", async (t) => {
  const root = temporary(t);
  const config = loadConfig({
    SIMHOURS_WORKDIR: root,
    SIMHOURS_GIT_REMOTE: join(root, "absent.git"),
  });
  assert.throws(() => new ProductGitHome(config, "../outside"));
  const git = new ProductGitHome(config, "desk");
  await git.ensureInitialized();
  const issueId = await git.createIssue({
    runId: "r",
    orderId: "o",
    title: "test",
    body: "fixture",
  });
  await assert.rejects(
    git.commitAndPush({ issueId, runId: "r", message: "test" }),
    /Release blocked/,
  );
});
test("Order kinds cannot be mistaken for live event kinds", async (t) => {
  const repoDir = temporary(t);
  const bad = {
    rules: [{ statement: "store" }],
    delivery_kinds: [{ kind: "new_product" }],
  };
  await assert.rejects(
    buildOrUpdateMold({
      repoDir,
      order: {},
      route: {},
      discovery: { conversations: [], tools: [] },
      llm: { complete: async () => ({ text: JSON.stringify(bad) }) },
    } as any),
    /no complete rule/,
  );
});
test("Discovery asks omitted owners, reads policies and suppresses duplicate questions", async () => {
  let calls = 0;
  const r = await runDiscovery({
    order: { client_name: "A" },
    route: {},
    store: { appendConversation() {} },
    world: {
      view: async () => ({ people: [{ id: "a" }, { id: "b" }] }),
      listTools: async () => [{ name: "policy_list" }, { name: "policy_read" }],
      callTool: async (n: string) =>
        n === "policy_list" ? { data: { pages: ["limits"] } } : { limit: 8 },
      askPerson: async () => {
        calls++;
        return "8";
      },
    },
    llm: {
      complete: async () => ({
        text: JSON.stringify({
          questions: [
            { persona_id: "a", question: "limit?" },
            { persona_id: "bad", question: "?" },
          ],
        }),
        tokensIn: 1,
        tokensOut: 1,
        costUsd: 0,
      }),
    },
  } as any);
  assert.equal(calls, 2);
  assert.deepEqual((r.viewData as any).policies, [{ limit: 8 }]);
});
test("Zero budget and per-run stop file prevent provider requests", async (t) => {
  const root = temporary(t);
  const opts = { runId: "a", model: "model", messages: [] };
  const client = new LlmClient(
    loadConfig({ SIMHOURS_WORKDIR: root, SIMHOURS_BUDGET_USD: "0" }),
  );
  await assert.rejects(client.complete(opts), /budget/);
  writeFileSync(join(root, "STOP-a"), "");
  await assert.rejects(client.complete(opts), /kill switch/);
  assert(!client.guard.isKilled("b"));
});
test("Relay handles novel events and coalesces concurrent retries by business request", async (t) => {
  const root = temporary(t),
    config = loadConfig({ SIMHOURS_WORKDIR: root }),
    store = new HarnessStore(root, root);
  t.after(() => store.close());
  const effects: string[] = [];
  const dispatch = (item: any) =>
    dispatchRelay(item, config, store, {
      onOrderAccepted() {},
      async onDeliver(input) {
        effects.push(input.kind);
        await new Promise((r) => setTimeout(r, 25));
        return {
          status: "handled",
          request_id: input.request_id,
          served_by_version: "v1",
          summary: "ok",
        };
      },
    });
  const order = {
    order_id: "o",
    run_id: "r",
    client_name: "Depot",
    request_text: "move",
    kind: "new_product",
    virtual_now: "2026-12-17T00:00:00Z",
    world: { mcp_url: "test", app_token: "a", factory_token: "f" },
  };
  const { product_id } = await dispatch({
    message_id: "o",
    kind: "call",
    tool: "submit_order",
    arguments: order,
  });
  store.updateOrderStatus("o", {
    state: "live",
    release: { product_id: String(product_id), version: "v1" },
  });
  const notify = (message_id: string) =>
    dispatch({
      message_id,
      webhook_id: "same",
      kind: "webhook",
      product_id,
      run_id: "r",
      webhook: { type: "batch.sealed", data: {} },
    });
  await Promise.all([notify("a"), notify("b")]);
  const all = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      dispatch({
        message_id: "d" + i,
        kind: "call",
        tool: "deliver",
        arguments: {
          product_id,
          request_id: "x",
          kind: "schedule.close",
          virtual_now: order.virtual_now,
          payload: {},
        },
      }),
    ),
  );
  assert(all.every((x) => x.status === "handled"));
  assert.deepEqual(effects, ["batch.sealed", "schedule.close"]);
});

test("A failed change announcement leaves the earlier process serving traffic", async (t) => {
  const root = temporary(t);
  const { scaffoldProductRuntime } =
    await import("../src/pipeline/product-template.js");
  const { ProcessManager } = await import("../src/runtime/process-manager.js");
  const config = loadConfig({ SIMHOURS_WORKDIR: root });
  const repoDir = join(root, "candidate");
  scaffoldProductRuntime(repoDir, "test", "v1");
  writeFileSync(
    join(repoDir, "src", "app.ts"),
    'export async function handleDelivery(){ return {status:"handled",summary:"online"} }',
  );
  const manager = new ProcessManager(config);
  t.after(() => manager.stopAll());
  const params = {
    productId: "test",
    repoDir,
    worldMcpUrl: "http://localhost:1",
    appToken: "test",
    runtimeNluModel: "test",
  };
  await manager.deployVersion({ ...params, version: "v1" });
  await assert.rejects(
    manager.deployVersion({
      ...params,
      version: "v2",
      announce: async () => {
        throw Error("denied");
      },
    }),
    /denied/,
  );
  const res = await manager.deliver({
    product_id: "test",
    request_id: "d",
    virtual_now: "2026-12-16T00:00:00Z",
    kind: "event",
    payload: {},
  });
  assert.equal(res.served_by_version, "v1");
  assert.equal(res.summary, "online");
});

test("Business keys survive simultaneous retries, a restart and incompatible app versions", async (t) => {
  const root = temporary(t);
  const { businessKey, Decisions } =
    await import("../src/runtime/decisions.js");
  const identities = new Map([["lot.arrived", ["lot_id"]]]);
  const input = {
    request_id: "a",
    kind: "lot.arrived",
    product_id: "cold",
    virtual_now: "2026-12-20",
    payload: { lot_id: "A" },
  };
  const key = businessKey(input, identities)!;
  assert(key);
  assert.equal(businessKey({ ...input, payload: {} }, identities), undefined);
  assert.notEqual(
    key,
    businessKey({ ...input, product_id: "different" }, identities),
  );
  const file = join(root, "actions.db");
  const first = new Decisions(file);
  let calls = 0;
  const work = async () => {
    calls++;
    return {
      request_id: "a",
      status: "handled" as const,
      summary: "store",
      served_by_version: "v1",
    };
  };
  await Promise.all(
    Array.from({ length: 25 }, (_, i) => first.once(key, "req" + i, work)),
  );
  assert.equal(calls, 1);
  first.close();
  const second = new Decisions(file);
  const repeat = await second.once(key, "b", async () =>
    assert.fail("would quarantine lot twice"),
  );
  assert.deepEqual(repeat, {
    request_id: "b",
    status: "handled",
    summary: "store",
    served_by_version: "v1",
  });
  second.close();
});

test("Practice probe requires a sample, keeps tokens outside the app and resets after failures", async (t) => {
  const { practiceCheck } = await import("../src/pipeline/practice.js");
  const { scaffoldProductRuntime } =
    await import("../src/pipeline/product-template.js");
  const dir = temporary(t);
  scaffoldProductRuntime(dir, "depot", "v1");
  writeFileSync(
    join(dir, "src/app.ts"),
    `
 export async function handleDelivery(input,ctx) {
   if(process.env.WORLD_APP_TOKEN || process.env.SIMHOURS_MODEL_API_KEY) throw Error("unexpected access");
   await ctx.world.callTool(input.payload.tool,{idempotency_key:"test"});
   return {status:"handled",summary:"ok"};
 }`,
  );
  const called: string[] = [];
  const world = {
    callTool: async (n: string) => {
      called.push(n);
      return { ok: true };
    },
    practiceReset: async () => {
      called.push("reset");
    },
  };
  const mold = {
    delivery_kinds: [{ kind: "event" }],
    available_tools: ["seal", "practice_reset", "mark_build_complete"].map(
      (name) => ({ name }),
    ),
  };
  const probe = (tool: string) =>
    practiceCheck(
      world as any,
      { kind: "new_product" } as any,
      mold as any,
      dir,
      [{ kind: "event", payload: { tool } }],
    );
  assert.equal(await probe("seal"), 1);
  await assert.rejects(probe("mark_build_complete"), /Invalid practice/);
  assert.deepEqual(called, ["seal", "reset", "reset"]);
});
