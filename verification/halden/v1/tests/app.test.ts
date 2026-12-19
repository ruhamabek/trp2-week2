// file: tests/app.test.ts
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { handleDelivery } from "../src/app.ts";
import { AppStateStore } from "../src/lib/state.ts";

const MOLD = JSON.parse(readFileSync(new URL("../MOLD.json", import.meta.url), "utf8"));
const version = MOLD.version;

test("Basic handleDelivery ticket creation test", async () => {
  const ticket = { ticket_id: "T1", order_number: "ORD-100", customer_email: "test@example.com", body: "Returning unused jacket." };
  const world = {
    async callTool(name: string, _args?: Record<string, unknown>) {
      if (name === "helpdesk_get_ticket") return ticket;
      if (name === "payments_get_order") return {
        order_number: "ORD-100",
        customer_email: "test@example.com",
        delivered_at: "2026-12-01T10:00:00Z",
        shipping_fee: 10,
        gift: false,
        lines: [{ item: "Jacket", price_paid: 100, already_refunded: 0 }]
      };
      if (name === "helpdesk_customer_returns") return { count: 0 };
      return {};
    }
  };

  const res = await handleDelivery({
    product_id: "halden-trail",
    request_id: "req-1",
    kind: "ticket.created",
    virtual_now: "2026-12-05T10:00:00Z",
    payload: { ticket_id: "T1" }
  }, {
    productId: "halden-trail",
    version,
    world,
    state: new AppStateStore(":memory:"),
    llmConfig: {}
  });

  assert.equal(res.status, "handled");
});