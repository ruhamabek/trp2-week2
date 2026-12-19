import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessStore } from "../src/store/db.js";
import { World, normalizeResult, type Data } from "../src/wednesday/world.js";
import { recordDelivery } from "../src/wednesday/record.js";
import { loadFrames, replay } from "../src/wednesday/replay.js";
import { policy } from "../src/wednesday/desk.js";
import { poll } from "../src/mcp/relay.js";
const ticket = {
  ticket_id: "TK-136",
  text: "Please refund the merino base layer from HO-136, unused.",
  ticket: { id: "TK-136", customer: "cust-136", order_id: "HO-136", text: "" },
};
const order = {
  id: "HO-136",
  customer: "cust-136",
  gift: false,
  dispute_open: false,
  delivered_on: "2026-12-05",
  lines: {
    L1: {
      credited: 0,
      final_sale: false,
      line_id: "L1",
      list_price: 8500,
      name: "Merino base layer",
      paid: 8500,
      parts: [],
      qty: 1,
      refunded: 0,
      remaining: 8500,
      sku: "merino-base",
    },
  },
};
for (const shape of [
  "direct",
  "wrapped",
  "missing lines",
  "unreadable ticket",
]) {
  test("TK-136 " + shape, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "tk136-"));
    const db = new HarnessStore(dir, dir);
    t.after(() => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const writes: Array<[string, Data]> = [];
    const tools = [
      "helpdesk_get_ticket",
      "payments_get_order",
      "helpdesk_customer_returns",
      "payments_label",
      "payments_refund",
      "helpdesk_reply",
      "helpdesk_set_status",
    ].map((name) => ({ name, inputSchema: { type: "object" } }));
    const world = new World(
      {
        async close() {},
        async listTools() {
          return tools;
        },
        async callTool(name, args = {}) {
          const result =
            name === "helpdesk_get_ticket"
              ? shape === "unreadable ticket"
                ? {}
                : ticket
              : name === "payments_get_order"
                ? {
                    order: shape === "missing lines" ? { id: order.id } : order,
                  }
                : name === "helpdesk_customer_returns"
                  ? { count: 0 }
                  : { ok: true };
          if (args.idempotency_key) writes.push([name, args]);
          return shape === "wrapped"
            ? { status: "ok", data: { result } }
            : result;
        },
      },
      tools,
    );
    const input = {
      kind: "ticket.created",
      request_id: "TK-136",
      product_id: "P",
      payload: { ticket_id: ticket.ticket_id, order_id: order.id },
      virtual_now: "2026-12-14T22:00:00Z",
    };
    const send = (id: string) =>
      recordDelivery(db, world, "run", policy(false, ""), "1.0.0", {
        ...input,
        request_id: id,
      });
    const first = await send("TK-136");
    await send("repeat");
    assert.doesNotMatch(String(first.summary), /share your order/);
    const payments = writes.filter(([n]) => n === "payments_refund");
    if (shape === "direct" || shape === "wrapped") {
      assert.equal(payments.length, 1);
      assert.equal(payments[0][1].amount, 7700);
      assert.equal(payments[0][1].line_id, "L1");
    } else {
      assert.equal(payments.length, 0);
      assert.equal(writes.at(-1)?.[1].status, "with_person");
    }
    const rows = await replay("run", loadFrames(dir, "run"));
    assert.ok(rows.every((r) => !r.changed && !r.issues.length));
  });
}
test("cache survives repeated ticket IDs in two runs", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "run-cache-"));
  const db = new HarnessStore(dir, dir);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  for (const run of ["a", "b"]) {
    assert.equal(db.getCachedDelivery("TK-136", "P", run), null);
    db.saveDelivery({
      run_id: run,
      product_id: "P",
      request_id: "TK-136",
      kind: "ticket.created",
      virtual_now: "now",
      duration_ms: 1,
      result: {
        request_id: "TK-136",
        summary: run,
        served_by_version: "1.0.0",
        status: "handled",
      },
    });
  }
  for (const run of ["a", "b"])
    assert.equal(db.getCachedDelivery("TK-136", "P", run)?.summary, run);
});
test(
  "relay accepts change while a slow delivery is still processing",
  { timeout: 2000 },
  async () => {
    const pending = new Set<Promise<void>>();
    const replies: unknown[] = [];
    let resume!: () => void;
    const slow = new Promise<void>((resolve) => (resume = resolve));
    const receive = (tool: string) =>
      poll(
        async (name, args) => {
          if (name === "endpoint_inbox_next")
            return { item: { message_id: tool, tool } };
          if (name === "endpoint_reply") replies.push(args.message_id);
          return {};
        },
        ["output"],
        async () => {
          if (tool === "deliver") await slow;
          return { ok: true };
        },
        undefined,
        pending,
      );
    await receive("deliver");
    await receive("submit_order");
    await Promise.race(pending);
    assert.deepEqual(replies, ["submit_order"]);
    resume();
    await Promise.all(pending);
    assert.deepEqual(replies, ["submit_order", "deliver"]);
  },
);
test("nested errors cannot appear as successful payments", () =>
  assert.throws(() =>
    normalizeResult("payments_refund", {
      result: { ok: false, error: "limit" },
    }),
  ));
