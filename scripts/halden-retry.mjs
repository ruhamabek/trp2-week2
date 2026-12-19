// This independent fixture belongs to the examiner. Never add it to the builder prompt.
import test from "node:test";
import assert from "node:assert/strict";

export function registerRetryTests(handleDelivery, AppStateStore, version) {
  for (const found of [true, false]) {
    const outcome = found ? "one $92 refund with a matching order" : "no payment without an order";
    test("Two ticket 503s then " + outcome, async t => {
      const state = new AppStateStore(":memory:");
      t.after(() => state.close());
      const ticket = {
        ticket_id: "T-1", order_number: "ORD-E1B", customer_email: "cust@example.com",
        body: "Returning the unused jacket.", status: "open",
      };
      const order = {
        order_number: ticket.order_number, customer_email: ticket.customer_email,
        delivered_at: "2026-03-01T10:00:00Z", shipping_fee: 10, gift: false, open_dispute: false,
        lines: [{ line_id: "L1", item: "Trail Jacket", price_paid: 100, final_sale: false, already_refunded: 0 }],
      };
      let attempts = 0;
      const calls = [];
      const world = { async callTool(name, args = {}) {
        calls.push({ name, args });
        switch (name) {
          case "helpdesk_get_ticket":
            if (++attempts < 3) throw new Error("503 Service Unavailable");
            return ticket;
          case "payments_get_order":
            return found && args.order_number === order.order_number ? order : { error: "not_found" };
          case "payments_find_orders": return [];
          case "helpdesk_customer_returns": return { count: 0 };
          default: return {};
        }
      }};
      await handleDelivery({
        product_id: "halden-trail", kind: "ticket.created", request_id: "retry-1",
        virtual_now: "2026-03-31T10:00:00Z",
        payload: { ticket_id: ticket.ticket_id, order_number: ticket.order_number },
      }, { productId: "halden-trail", version, state, world, llmConfig: {} });
      assert.ok(attempts >= 3, "Retry both transient helpdesk failures");
      assert.ok(calls.some(c => c.name === "payments_get_order" && c.args.order_number === order.order_number),
        "Look up the ticket's order before deciding");
      const actions = calls.filter(c => ["payments_refund", "payments_credit", "payments_exchange",
        "payments_replacement", "teamchat_request_approval"].includes(c.name));
      assert.deepEqual(actions.map(c => [c.name, c.args.order_number, c.args.amount]),
        found ? [["payments_refund", order.order_number, 92]] : [], outcome);
      if (!found) {
        assert.ok(!calls.some(c => c.name === "payments_label"));
        assert.ok(calls.some(c => c.name === "helpdesk_set_status" && c.args.status === "waiting_on_customer"));
      }
    });
  }
}
