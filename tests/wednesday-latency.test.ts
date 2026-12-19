import test from "node:test";
import assert from "node:assert/strict";
import { poll } from "../src/mcp/relay.js";
import { World } from "../src/wednesday/world.js";
import { setTimeout as wait } from "node:timers/promises";

test("slow relay ACK and reply fit the delivery budget without a second dispatch", async () => {
  let dispatched = 0;
  await poll(
    async (name, args, timeout) => {
      if (name === "endpoint_inbox_next")
        return { item: { tool: "deliver", message_id: "slow" } };
      const delay = name === "endpoint_reply" ? 3400 : 2800;
      assert.ok(timeout && timeout > delay);
      await wait(delay);
      return {};
    },
    ["output"],
    async () => {
      dispatched++;
      return { status: "handled" };
    },
  );
  assert.equal(dispatched, 1);
});

for (const kind of ["webhook", "call"])
  test(kind + " retries a lost ACK before dispatch", async () => {
    let attempts = 0,
      dispatched = 0;
    await poll(
      async (name, args) => {
        if (name === "endpoint_inbox_next")
          return {
            item: {
              kind,
              tool: kind === "call" ? "deliver" : undefined,
              message_id: "lost",
            },
          };
        if (name === "endpoint_inbox_ack" && !attempts++)
          throw Object.assign(Error("timeout"), { code: -32001 });
        return {};
      },
      ["output"],
      async () => {
        dispatched++;
        return {};
      },
    );
    assert.equal(attempts, 2);
    assert.equal(dispatched, 1);
  });

test("change reply respects the remaining ten-second order deadline", async () => {
  let budget = 0;
  await poll(
    async (name, args, timeout) => {
      if (name === "endpoint_inbox_next")
        return {
          item: {
            tool: "submit_order",
            message_id: "change",
            sent_wall_ms: Date.now() - 6000,
          },
        };
      if (name === "endpoint_reply") budget = timeout!;
      return {};
    },
    ["output"],
    async () => ({ accepted: true }),
  );
  assert.ok(budget > 0 && budget <= 3700);
});

test("structured JSON-RPC stock refusal survives transport", async () => {
  const world = new World(
    {
      async close() {},
      async listTools() {
        return [];
      },
      async callTool() {
        throw Object.assign(Error("service refused"), {
          data: { result: { error: "out_of_stock" } },
        });
      },
    },
    [{ name: "payments_replacement", inputSchema: { type: "object" } }],
  );
  assert.deepEqual(await world.call("payments_replacement"), {
    out_of_stock: true,
  });
});

import { existsSync } from "node:fs";
import { loadFrames, replay } from "../src/wednesday/replay.js";
import { withinDelivery } from "../src/deadline.js";
import { normalizeResult } from "../src/wednesday/world.js";
const recordedRun = "01a28000-ff36-704a-9303-c6bc92cf8898";
test(
  "December shift: replay with event 405 and a simulated recovered history read",
  {
    skip:
      !existsSync(".workdir/replays/" + recordedRun + ".jsonl") &&
      "Local recording absent",
  },
  async (t) => {
    const network = t.mock.method(globalThis, "fetch", () => {
      throw Error("offline");
    });
    const frames = loadFrames(".workdir", recordedRun);
    const original = await replay(recordedRun, frames);
    assert.deepEqual(
      original.filter((r) => r.issues.length).map((r) => r.request),
      ["TK-137", "TK-130"],
    );
    let reads = 0;
    const history = new World(
      {
        async close() {},
        async listTools() {
          return [];
        },
        async callTool() {
          if (++reads <= 6) throw Error("503 service_unavailable");
          return { count: 0 }; // simulated only, the real read never succeeded
        },
      },
      [{ name: "helpdesk_customer_returns", inputSchema: { type: "object" } }],
    );
    for (const f of frames) {
      for (const c of f.calls.filter((c) => c.failed)) {
        if (c.tool === "payments_replacement") {
          assert.equal(f.input.request_id, "TK-130");
          c.result = normalizeResult(c.tool, {
            status: "error",
            result: { error: "out_of_stock" },
          });
        } else {
          assert.equal(c.tool, "helpdesk_customer_returns");
          c.result = await withinDelivery(Date.now() + 90000, () =>
            history.call(c.tool, c.args),
          );
        }
        c.failed = false;
      }
    }
    const rows = await replay(recordedRun, frames);
    assert.equal(reads, 7);
    assert.equal(rows.length, 57);
    for (const [ticket, amount] of [
      ["TK-130", 1800],
      ["TK-137", 2400],
    ]) {
      const row = rows.find((r) => r.request === ticket)!;
      assert.match(
        row.after,
        new RegExp("handled .*payments_refund " + amount + "\\b"),
      );
      assert.ok(
        row.issues.every(
          (i) =>
            i.startsWith("simulated new write") ||
            i === "recorded delivery failed",
        ),
      );
    }
    assert.equal(network.mock.callCount(), 0);
  },
);
