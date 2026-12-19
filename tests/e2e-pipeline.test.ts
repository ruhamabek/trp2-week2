import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { loadConfig } from "../src/config.js";
import { LlmClient } from "../src/llm/client.js";
import { loadRoutingPolicy } from "../src/llm/router.js";
import { DeliveryOrchestrator } from "../src/pipeline/orchestrator.js";
import { ProcessManager } from "../src/runtime/process-manager.js";
import { HarnessStore } from "../src/store/db.js";

const execFileAsync = promisify(execFile);

test("DeliveryOrchestrator runs full new_product + change pipeline with holdouts, mutation checks, and git push", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trp2-e2e-"));
  const bareRemote = path.join(tmpDir, "remote.git");
  fs.mkdirSync(bareRemote, { recursive: true });
  await execFileAsync("git", ["init", "--bare", bareRemote]);

  let markBuildCount = 0;
  let changeLiveCount = 0;
  const worldActions: string[] = [];

  // Mock World MCP Server
  const worldHttp = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = raw ? JSON.parse(raw) : undefined;

    const mcp = new McpServer({ name: "mock-world", version: "1.0.0" });
    mcp.registerTool("view", { inputSchema: {} }, async () => ({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            virtual_now: "2026-12-14T10:00:00Z",
            personas: [{ id: "rosa", name: "Rosa", role: "Ops Lead" }],
          }),
        },
      ],
    }));
    mcp.registerTool(
      "ask_person",
      { inputSchema: { persona_id: z.string(), question: z.string() } },
      async () => ({
        content: [
          {
            type: "text",
            text: "Threshold is $250. Anything strictly over $250 requires approval.",
          },
        ],
      }),
    );
    mcp.registerTool(
      "mark_build_complete",
      { inputSchema: { order_id: z.string(), release: z.record(z.unknown()) } },
      async () => {
        markBuildCount += 1;
        return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
      },
    );
    mcp.registerTool(
      "report_change_live",
      {
        inputSchema: {
          order_id: z.string(),
          version: z.string(),
          commit_sha: z.string(),
        },
      },
      async () => {
        changeLiveCount += 1;
        return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
      },
    );
    mcp.registerTool(
      "record_decision",
      {
        inputSchema: {
          amount: z.number(),
          idempotency_key: z.string(),
        },
      },
      async ({ amount }) => {
        worldActions.push(`amount=${amount}`);
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, amount }) }] };
      },
    );

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  });

  await new Promise<void>((resolve) => worldHttp.listen(0, "127.0.0.1", () => resolve()));
  const worldAddr = worldHttp.address();
  assert(worldAddr && typeof worldAddr === "object");
  const worldUrl = `http://127.0.0.1:${worldAddr.port}/mcp`;

  // Mock OpenAI-compatible Model Gateway
  let discoverCalls = 0;
  const mockOpenAi = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      messages: Array<{ content: string }>;
    };
    const prompt = body.messages.map((m) => m.content).join("\n");
    let content = "{}";

    if (prompt.includes("interviewing client stakeholders")) {
      discoverCalls += 1;
      content =
        discoverCalls % 2 === 1
          ? JSON.stringify({
              done: false,
              questions: [{ persona_id: "rosa", question: "What is the exact threshold?" }],
            })
          : JSON.stringify({ done: true, questions: [] });
    } else if (prompt.includes("spec-anchored Mold JSON")) {
      const isChange = prompt.includes("Order kind: change");
      const limit = isChange ? 150 : 250;
      content = JSON.stringify({
        delivery_kinds: [{ kind: "ticket.created", description: "Ticket", source: "request" }],
        rules: [
          {
            id: "R1",
            category: "threshold",
            statement: `Amounts strictly above ${limit} defer for approval; <= ${limit} execute immediately.`,
            source: isChange ? "request" : "person:rosa",
            is_default: false,
            reason: "Confirmed by stakeholder/change order",
            deterministic: true,
            testable_assertion: `amount=${limit} handled, amount=${limit + 1} deferred`,
          },
        ],
        defaults: [],
        open_questions: [],
        change_summary: isChange ? `Updated threshold to ${limit}` : "Initial mold",
      });
    } else if (prompt.includes("Build or update the TypeScript application")) {
      const limit = prompt.includes("strictly above 150") ? 150 : 250;
      const appTs = `
import type { RuntimeLlmConfig } from "./lib/llm.ts";

export interface DeliveryInput {
  product_id: string;
  request_id: string;
  kind: string;
  virtual_now: string;
  payload: Record<string, unknown>;
}
export interface DeliveryContext {
  productId: string;
  version: string;
  world: { callTool(name: string, args?: Record<string, unknown>): Promise<unknown> };
  state: {
    getIdempotent<T = unknown>(key: string): T | null;
    saveIdempotent(key: string, value: unknown): void;
    getKv<T = unknown>(key: string): T | null;
    setKv(key: string, value: unknown): void;
  };
  llmConfig: RuntimeLlmConfig;
}
export interface DeliveryOutput {
  status: "handled" | "deferred" | "rejected";
  summary: string;
}

export async function handleDelivery(input: DeliveryInput, ctx: DeliveryContext): Promise<DeliveryOutput> {
  const dedupKey = String(input.payload.event_id ?? input.request_id);
  const prev = ctx.state.getIdempotent<DeliveryOutput>(dedupKey);
  if (prev) return prev;

  const amount = Number(input.payload.amount ?? 0);
  const nowCheck = input.virtual_now;
  let out: DeliveryOutput;
  if (amount > ${limit}) {
    out = { status: "deferred", summary: \`Needs approval over ${limit} at \${nowCheck}\` };
  } else {
    await ctx.world.callTool("record_decision", {
      amount,
      idempotency_key: \`dec-\${dedupKey}\`,
    });
    out = { status: "handled", summary: \`Recorded \${amount} at \${nowCheck}\` };
  }
  ctx.state.saveIdempotent(dedupKey, out);
  return out;
}
`;
      const testTs = `
import test from "node:test";
import assert from "node:assert/strict";
import { handleDelivery } from "../src/app.ts";
import { AppStateStore } from "../src/lib/state.ts";

test("unit threshold check", async () => {
  const calls: unknown[] = [];
  const state = new AppStateStore(":memory:");
  const world = { callTool: async (_n: string, a?: Record<string, unknown>) => { calls.push(a); return {}; } };
  const r = await handleDelivery(
    { product_id: "p", request_id: "1", kind: "ticket.created", virtual_now: "2026-12-14T10:00:00Z", payload: { amount: ${limit} } },
    { productId: "p", version: "v1", world, state, llmConfig: {} },
  );
  assert.equal(r.status, "handled");
  assert.equal(calls.length, 1);
});
`;
      content = JSON.stringify({ app_ts: appTs, test_ts: testTs, notes: "ok" });
    } else if (prompt.includes("ZERO-TRUST EXAMINER")) {
      const limit = prompt.includes("strictly above 150") ? 150 : 250;
      const appImportMatch = prompt.match(/import \{ handleDelivery \} from (".*?");/);
      const stateImportMatch = prompt.match(/import \{ AppStateStore \} from (".*?");/);
      const appPath = appImportMatch ? appImportMatch[1] : '""';
      const statePath = stateImportMatch ? stateImportMatch[1] : '""';
      const holdoutTs = `
import test from "node:test";
import assert from "node:assert/strict";
import { handleDelivery } from ${appPath};
import { AppStateStore } from ${statePath};

test("holdout threshold + idempotency + virtual_now", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const state = new AppStateStore(":memory:");
  const world = { callTool: async (_n: string, a: Record<string, unknown> = {}) => { calls.push(a); return {}; } };
  const ctx = { productId: "p", version: "v1", world, state, llmConfig: {} };

  const ok = await handleDelivery(
    { product_id: "p", request_id: "r1", kind: "ticket.created", virtual_now: "2026-12-14T10:00:00Z", payload: { event_id: "e1", amount: ${limit} } },
    ctx,
  );
  assert.equal(ok.status, "handled");
  assert(ok.summary.includes("2026-12-14T10:00:00Z"));
  assert.equal(calls.length, 1);
  assert(typeof calls[0].idempotency_key === "string" && calls[0].idempotency_key.length > 0);

  // Duplicate event_id must not call world again
  const dup = await handleDelivery(
    { product_id: "p", request_id: "r1-dup", kind: "ticket.created", virtual_now: "2026-12-14T10:00:00Z", payload: { event_id: "e1", amount: ${limit} } },
    ctx,
  );
  assert.equal(dup.status, "handled");
  assert.equal(calls.length, 1);

  const over = await handleDelivery(
    { product_id: "p", request_id: "r2", kind: "ticket.created", virtual_now: "2026-12-14T10:00:00Z", payload: { event_id: "e2", amount: ${limit + 1} } },
    ctx,
  );
  assert.equal(over.status, "deferred");
});
`;
      content = JSON.stringify({
        holdout_test_ts: holdoutTs,
        rule_coverage: [{ rule_id: "R1", test_name: "holdout threshold + idempotency + virtual_now" }],
      });
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 100, completion_tokens: 50 },
      }),
    );
  });

  await new Promise<void>((resolve) => mockOpenAi.listen(0, "127.0.0.1", () => resolve()));
  const aiAddr = mockOpenAi.address();
  assert(aiAddr && typeof aiAddr === "object");
  const openAiUrl = `http://127.0.0.1:${aiAddr.port}/v1`;

  const config = loadConfig({
    SIMHOURS_WORKDIR: path.join(tmpDir, "workdir"),
    HARNESS_ARTIFACTS_DIR: tmpDir,
    SIMHOURS_GIT_REMOTE: bareRemote,
    SIMHOURS_MODEL_OPENAI_BASE_URL: openAiUrl,
    SIMHOURS_MODEL_API_KEY: "test-key",
    REGISTERED_MODELS: "gpt-4.1,gpt-4.1-mini",
  });
  const store = new HarnessStore(config.workdir, config.artifactsRoot);
  const llm = new LlmClient(config);
  const routing = loadRoutingPolicy(config);
  const pm = new ProcessManager(config);
  const orchestrator = new DeliveryOrchestrator({ config, store, llm, routing, processManager: pm });

  try {
    const order1 = {
      order_id: "ord-v1",
      run_id: "run-e2e",
      kind: "new_product" as const,
      product_id: "acme-app",
      client_name: "Acme",
      request_text: "Handle decisions",
      world: { mcp_url: worldUrl, factory_token: "f", app_token: "a" },
      virtual_now: "2026-12-14T10:00:00Z",
      state: "queued" as const,
      stage: "queued",
      note: "",
      release: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    store.upsertOrder(order1);
    await orchestrator.processOrder(order1);

    const s1 = store.getOrder("ord-v1");
    assert.equal(s1?.state, "live", s1?.note);
    assert.equal(s1?.release?.version, "v1");
    assert.equal(markBuildCount, 1);

    const delV1 = await pm.deliver({
      product_id: "acme-app",
      request_id: "d1",
      kind: "ticket.created",
      virtual_now: "2026-12-14T10:01:00Z",
      payload: { event_id: "ev-1", amount: 200 },
    });
    assert.equal(delV1.status, "handled");
    assert.equal(delV1.served_by_version, "v1");

    // Change order drops limit to 150
    const order2 = {
      ...order1,
      order_id: "ord-v2",
      kind: "change" as const,
      request_text: "Change threshold to 150",
      virtual_now: "2026-12-14T11:00:00Z",
    };
    store.upsertOrder(order2);
    await orchestrator.processOrder(order2);

    const s2 = store.getOrder("ord-v2");
    assert.equal(s2?.state, "live", s2?.note);
    assert.equal(s2?.release?.version, "v2");
    assert.equal(changeLiveCount, 1);

    const delV2 = await pm.deliver({
      product_id: "acme-app",
      request_id: "d2",
      kind: "ticket.created",
      virtual_now: "2026-12-14T11:01:00Z",
      payload: { event_id: "ev-2", amount: 200 },
    });
    assert.equal(delV2.status, "deferred");
    assert.equal(delV2.served_by_version, "v2");

    // Verify bare git remote received both commits
    const { stdout: revList } = await execFileAsync("git", [
      "--git-dir",
      bareRemote,
      "rev-list",
      "--all",
    ]);
    assert(revList.includes(s1!.release!.commit_sha));
    assert(revList.includes(s2!.release!.commit_sha));

    // Verify mutation report exists in holdout dir and caught mutants
    const mutReport = JSON.parse(
      fs.readFileSync(path.join(config.workdir, "holdouts", "acme-app", "mutation-report.json"), "utf8"),
    ) as { caught_mutants: number; total_mutants: number; details: unknown };
    assert(mutReport.total_mutants >= 3, JSON.stringify(mutReport));
    assert(mutReport.caught_mutants >= 2, JSON.stringify(mutReport));
  } finally {
    await pm.stopAll();
    store.close();
    await new Promise<void>((r) => worldHttp.close(() => r()));
    await new Promise<void>((r) => mockOpenAi.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
