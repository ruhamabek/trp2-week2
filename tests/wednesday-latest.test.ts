import { startRelay } from "../src/mcp/relay.js";
import { loadConfig } from "../src/config.js";
import { setTimeout as wait } from "node:timers/promises";

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { poll, relayTimeout } from "../src/mcp/relay.js";
import { HarnessStore } from "../src/store/db.js";
import { Desk, policy } from "../src/wednesday/desk.js";
import { loadFrames, replay } from "../src/wednesday/replay.js";
import {
  normalizeResult,
  type Data,
  type World,
} from "../src/wednesday/world.js";

test("change reply proceeds while previous delivery is blocked", async () => {
  const pending = new Set<Promise<void>>();
  const replies: unknown[] = [];
  let unblock!: () => void;
  const blocked = new Promise<void>((r) => {
    unblock = r;
  });
  const send = (tool: string) =>
    poll(
      async (name, args) => {
        if (name === "endpoint_inbox_next")
          return { item: { tool, message_id: tool } };
        if (name === "endpoint_reply") replies.push(args.message_id);
        return {};
      },
      ["output"],
      async () => {
        if (tool === "deliver") await blocked;
        return { ok: true };
      },
      undefined,
      pending,
    );
  await send("deliver");
  await send("submit_order");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(replies, ["submit_order"]);
  unblock();
  await Promise.all(pending);
  assert.deepEqual(replies, ["submit_order", "deliver"]);
  assert.ok(relayTimeout("endpoint_inbox_ack") > 3000);
  assert.ok(relayTimeout("endpoint_reply") > 6000);
});

test("only explicit structured stock refusal permits fallback", () => {
  const unpack = (error: unknown) =>
    normalizeResult("payments_replacement", { ok: false, error });
  assert.deepEqual(
    unpack(JSON.stringify({ data: { result: { error: "out_of_stock" } } })),
    { out_of_stock: true },
  );
  assert.throws(() => unpack("timeout checking out_of_stock"));
});

const run = "01a27fc0-0854-73ea-9ab3-a1049799e6bb";
test(
  "latest run baseline plus hypothetical policy change and recovered service calls",
  {
    skip:
      !existsSync(".workdir/replays/" + run + ".jsonl") &&
      "Local recording absent",
  },
  async (t) => {
    const net = t.mock.method(globalThis, "fetch", () => {
      throw Error("offline");
    });
    const frames = loadFrames(".workdir", run);
    const baseline = await replay(run, frames);
    assert.equal(baseline.length, 55);
    assert.deepEqual(
      baseline.filter((r) => r.issues.length).map((r) => r.request),
      ["TK-111", "TK-130"],
    );
    const root = mkdtempSync(join(tmpdir(), "shift-"));
    const db = new HarnessStore(root, root);
    t.after(() => {
      db.close();
      rmSync(root, { recursive: true, force: true });
    });
    for (const id of [
      "TK-111",
      "TK-121",
      "TK-122",
      "TK-124",
      "TK-130",
      "again-TK-117",
    ]) {
      const frame = frames.find((f) => f.input.request_id === id)!;
      const writes: Data[] = [];
      const world = {
        has: () => frame.notes,
        requires: () => false,
        async call(tool: string, args: Data) {
          const c = frame.calls.find((c) => c.tool === tool);
          if (
            [
              "helpdesk_get_ticket",
              "payments_get_order",
              "helpdesk_customer_returns",
            ].includes(tool)
          ) {
            if (id === "TK-111" && tool === "helpdesk_customer_returns")
              return { count: 0 }; // simulated recovery
            assert.ok(c?.result);
            return c.result;
          }
          writes.push({ tool, ...args });
          if (tool === "payments_replacement")
            return normalizeResult(tool, {
              status: "error",
              result: { error: "out_of_stock", sku: "wool-socks-clearance" },
            }); // event 412
          return tool === "teamchat_request_approval"
            ? { approval_id: "mock-" + id }
            : {};
        },
      } as unknown as World;
      const desk = new Desk(
        db,
        world,
        run,
        policy(true, "Holiday returns 45 days, approval limit $150, 10% bonus"),
      );
      const answer = await desk.handle(frame.input);
      const count = writes.length;
      assert.deepEqual(
        await desk.handle({ ...frame.input, request_id: "repeat-" + id }),
        answer,
      );
      assert.equal(writes.length, count);
      if (id === "TK-111") assert.equal(answer.status, "deferred");
      if (id === "again-TK-117") assert.equal(answer.status, "handled");
      if (id === "TK-121") assert.match(String(answer.summary), /167\.20/);
      if (id === "TK-122") assert.match(String(answer.summary), /112\.20/);
      if (id === "TK-124") {
        assert.equal(answer.status, "deferred");
        assert.ok(
          writes.some(
            (w) => w.tool === "teamchat_request_approval" && w.amount === 24000,
          ),
        );
        assert.ok(!writes.some((w) => w.tool === "payments_refund"));
      }
      if (id === "TK-130")
        assert.ok(
          writes.some((w) => w.tool === "payments_refund" && w.amount === 1800),
        );
      console.log(
        "Simulated",
        id,
        answer.status,
        writes.map((w) => w.tool).join(","),
      );
    }
    assert.equal(net.mock.callCount(), 0);
  },
);

test("MCP reconnects after a stalled ACK before the previous reply drains", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "relay-stall-"));
  const config = loadConfig({ HARNESS_ARTIFACTS_DIR: root });
  config.registeredHarnesses = ["halden-wednesday"];
  const db = new HarnessStore(config.workdir, root);
  const old = process.env.SIMHOURS_RELAY_KEY;
  process.env.SIMHOURS_RELAY_KEY = "swrelay.v1.test-only";
  let connections = 0,
    polls = 0,
    stalled = false,
    recovered = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const replies: string[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: unknown, init: RequestInit) => {
      if (init.method !== "POST") return new Response(null, { status: 405 });
      const { id, method, params } = JSON.parse(String(init.body));
      if (id === undefined) return new Response(null, { status: 202 });
      let result: Data = {};
      if (method === "initialize") {
        connections++;
        result = {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "local", version: "1" },
        };
      } else if (method === "tools/list") {
        result = {
          tools: [
            "endpoint_inbox_next",
            "endpoint_inbox_ack",
            "endpoint_reply",
          ].map((name) => ({
            name,
            inputSchema: {
              type: "object",
              properties: { output: { type: "object" } },
            },
          })),
        };
      } else if (method === "tools/call") {
        const name = params.name;
        const msg = params.arguments.message_id;
        let data: Data = {};
        if (name === "endpoint_inbox_next") {
          polls++;
          data =
            polls <= 3
              ? {
                  item: {
                    message_id: String(polls),
                    kind: "probe",
                    run_id: "fake",
                  },
                }
              : { empty: true };
        } else if (name === "endpoint_inbox_ack" && msg === "2") {
          stalled = true;
          await gate;
        } else if (name === "endpoint_reply") {
          if (msg === "1") await gate;
          replies.push(msg);
          if (msg === "3") recovered = true;
        }
        result = { content: [], structuredContent: data };
      }
      return Response.json({ jsonrpc: "2.0", id, result });
    },
  );
  const worker = startRelay(config, db, {
    onOrderAccepted: () => assert.fail(),
    onDeliver: async () => assert.fail(),
  });
  try {
    const start = Date.now();
    while (!recovered && Date.now() - start < 8000) await wait(20);
    assert.ok(stalled);
    assert.equal(connections, 2);
    assert.deepEqual(replies, ["3"]);
    console.log("Recovered polling in", Date.now() - start, "ms (local MCP)");
  } finally {
    release();
    await worker.close();
    if (old === undefined) delete process.env.SIMHOURS_RELAY_KEY;
    else process.env.SIMHOURS_RELAY_KEY = old;
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("change ACK timeout retries the receipt without repeating the order", async () => {
  const ids: unknown[] = [];
  let dispatched = 0;
  await poll(
    async (name, args) => {
      if (name === "endpoint_inbox_next")
        return {
          item: {
            message_id: "change",
            tool: "submit_order",
            arguments: { kind: "change" },
          },
        };
      if (name === "endpoint_inbox_ack") {
        ids.push(args.message_id);
        if (ids.length === 1)
          throw Object.assign(Error("Request timed out"), { code: -32001 });
      }
      return {};
    },
    ["output"],
    async () => {
      dispatched++;
      return { accepted: true };
    },
  );
  assert.deepEqual(ids, ["change", "change"]);
  assert.equal(dispatched, 1);
});
