// Runs inside an isolated copy of the generated product, without relay caching.
import assert from "node:assert/strict";
import { handleDelivery } from "./src/app.ts";
import { AppStateStore } from "./src/lib/state.ts";
const writes = [];
const world = {
  async callTool(name, args) {
    if (name === "helpdesk_get_ticket")
      return {
        ticket_id: "T-19",
        order_id: "O-19",
        text: "Please refund $5.25.",
        status: "open",
      };
    if (name === "payments_get")
      return { paid: 1200, remaining: 1200, credited: 0, refunded: 0 };
    writes.push([name, args]);
    return { ok: true };
  },
};
const state = new AppStateStore(":memory:");
try {
  const ctx = {
    productId: "replay-shop",
    version: process.argv[2],
    state,
    world,
    llmConfig: {},
  };
  const deliver = (request_id) =>
    handleDelivery(
      {
        product_id: ctx.productId,
        request_id,
        kind: "ticket.created",
        virtual_now: "2026-01-05T09:03:00Z",
        payload: { ticket_id: "T-19", order_id: "O-19" },
      },
      ctx,
    );
  const result = await deliver("first");
  assert.equal(result.status, "handled");
  assert.deepEqual(
    writes.filter(([n]) => n === "payments_refund").map(([, a]) => a.amount),
    [525],
  );
  const count = writes.length;
  const retry = await deliver("retry");
  assert.equal(writes.length, count, "duplicate writes detected");
  assert.deepEqual(retry, result);
} finally {
  state.close();
}
