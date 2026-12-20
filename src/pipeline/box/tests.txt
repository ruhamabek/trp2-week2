import { test } from "node:test";
import assert from "node:assert/strict";
import { handleDelivery } from "../src/app.ts";
import { AppStateStore } from "../src/lib/state.ts";
test("Retry the first ticket read after a 503 and reply once", async () => {
  const state = new AppStateStore(":memory:");
  const calls: string[] = [];
  const ctx = {
    state,
    productId: "boxes",
    version: "test",
    llmConfig: {},
    world: {
      async callTool(n: string) {
        calls.push(n);
        if (calls.length === 1) throw { status: 503 };
        if (n === "helpdesk_get_ticket")
          return { text: "Change my address", customer: "a", order_id: "o" };
        if (n === "orders_get") return { customer: "a" };
        return { ok: true };
      },
    },
  };
  try {
    const input = {
      product_id: "boxes",
      kind: "ticket.created",
      virtual_now: "2026-03-08T19:00:00Z",
      request_id: "1",
      payload: { ticket_id: "a" },
    };
    await handleDelivery(input, ctx);
    await handleDelivery({ ...input, request_id: "2" }, ctx);
    assert.deepEqual(calls, [
      "helpdesk_get_ticket",
      "helpdesk_get_ticket",
      "helpdesk_search",
      "orders_get",
      "helpdesk_reply",
      "helpdesk_set_status",
    ]);
  } finally {
    state.close();
  }
});
