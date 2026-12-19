// Copied into the dry-run product as a public builder regression suite.
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { handleDelivery } from "../src/app.ts";
import { AppStateStore } from "../src/lib/state.ts";

const { version } = JSON.parse(readFileSync(new URL("../MOLD.json", import.meta.url), "utf8"));
const partsHint = "Classify missing parts BEFORE pricing. Guard kit splitting with !isMissingParts. Lost pan: 120 * .85 - 8 = 94. Pan alone: 120 * 40/100 - 8 = 40.";
for (const [body, expected, hint, already_refunded = 0] of [
  ["Returning the unused cook kit but I lost the pan.", 94, partsHint],
  ["Returning the unused cook kit. It is incomplete, with the handle missing.", 94, partsHint],
  ["Returning only the unused pan from the cook kit.", 40, partsHint],
  ["Returning the unused cook kit. It arrived damaged.", 130,
    "Damage on arrival is a shipping error. Refund $120 plus $10 original shipping, without using the normal-use defect replacement flow."],
  ["Returning the unused boots but the spare laces they came with are missing.", 94,
    "R7 also applies without kit_parts. Apply 120 * .85 - 8 = 94 whenever included accessories are missing."],
  ["Returning unused boots after a partial refund.", 82,
    "R6 subtract lines[i].already_refunded from that line before fees: 120 - 30 - 8 = 82.", 30],
  ["Returning unused boots in original condition, never worn.", 112,
    "Never worn means unused. Apply the standard $8 fee to $120."],
]) {
  test(body, async () => {
    const ticket = { ticket_id: "T5", order_number: "ORD-501", customer_email: "sam@example.com", body };
    const order = {
      order_number: ticket.order_number, customer_email: ticket.customer_email,
      delivered_at: "2026-12-01T10:00:00Z", shipping_fee: 10,
      lines: [{ item: body.includes("boots") ? "Boots" : "Cook kit", price_paid: 120, already_refunded, quantity: 1, condition: "unused",
        ...(body.includes("boots") ? {} : { kit_parts: [{ part: "pan", list_price: 40 }, { part: "pot", list_price: 60 }] }) }],
    };
    const refunds = [];
    const world = { async callTool(name, args) {
      if (name === "helpdesk_get_ticket") return ticket;
      if (name === "payments_get_order") return order;
      if (name === "helpdesk_customer_returns") return [];
      if (name === "payments_refund") refunds.push(args.amount);
      return {};
    }};
    await handleDelivery({
      product_id: "halden-trail", request_id: "parts", kind: "ticket.created",
      virtual_now: "2026-12-10T10:00:00Z", payload: { ticket_id: ticket.ticket_id },
    }, { productId: "halden-trail", version, world, state: new AppStateStore(":memory:"), llmConfig: {} });
    assert.deepEqual(refunds, [expected], hint + " Read order_number and body from helpdesk_get_ticket when only ticket_id is supplied.");
  });
}

for (const gift of [true, false]) {
  test(gift ? "Late gift gets direct credit under R8" : "Late non-gift waits for a choice under R2", async () => {
    const ticket = { ticket_id: "T8", order_number: "ORD-800", customer_email: "sam@example.com",
      body: "Returning my unused scarf in original condition." };
    const calls = [];
    const world = { async callTool(name, args) {
      calls.push({ name, args });
      if (name === "helpdesk_get_ticket") return ticket;
      if (name === "payments_get_order") return {
        order_number: ticket.order_number, customer_email: ticket.customer_email, gift,
        delivered_at: "2026-10-25T10:00:00Z", shipping_fee: 0,
        lines: [{ item: "Scarf", price_paid: 100, quantity: 1, condition: "unused" }],
      };
      if (name === "helpdesk_customer_returns") return [];
      return {};
    }};
    await handleDelivery({
      product_id: "halden-trail", request_id: "late", kind: "ticket.created",
      virtual_now: "2026-12-10T10:00:00Z", payload: ticket,
    }, { productId: "halden-trail", version, world, state: new AppStateStore(":memory:"), llmConfig: {} });
    const argsFor = name => calls.filter(c => c.name === name).map(c => c.args);
    assert.deepEqual(argsFor("payments_refund"), []);
    assert.deepEqual(argsFor("payments_exchange"), []);
    if (!gift) assert.deepEqual(argsFor("payments_label"), [],
      "R2: wait for the customer to choose before creating any return label.");
    const credit = version === "v2" ? 101.2 : 92;
    assert.deepEqual(argsFor("payments_credit").map(a => a.amount), gift ? [credit] : [],
      "R8 overrides R2 choice for gifts. Only wait if late AND !isGift. Deduct $8 before the v2 10% bonus.");
    assert.equal(argsFor("helpdesk_set_status").at(-1)?.status, gift ? "solved" : "waiting_on_customer");
  });
}

test("A single email match supplies the full order", async () => {
  const ticket = { ticket_id: "T9", customer_email: "jay@example.com", body: "Please refund my unused socks." };
  const refunds = [];
  const world = { async callTool(name, args) {
    if (name === "helpdesk_get_ticket") return ticket;
    if (name === "helpdesk_customer_returns") return { count: 0 };
    if (name === "payments_find_orders" && args.email === ticket.customer_email) return [{
      order_number: "ORD-J9", customer_email: ticket.customer_email, gift: false,
      delivered_at: "2026-12-01T10:00:00Z", shipping_fee: 0, open_dispute: false,
      lines: [{ line_id: "L1", item: "Socks", price_paid: 35, final_sale: false, already_refunded: 0 }],
    }];
    if (name === "payments_refund") refunds.push([args.order_number, args.amount]);
    return {};
  }};
  await handleDelivery({
    product_id: "halden-trail", request_id: "lookup", kind: "ticket.created",
    virtual_now: "2026-12-10T10:00:00Z", payload: ticket,
  }, { productId: "halden-trail", version, world, state: new AppStateStore(":memory:"), llmConfig: {} });
  assert.deepEqual(refunds, [["ORD-J9", 27]], "Use the single full order returned by payments_find_orders({email}) directly.");
});

for (const [reason, body, rule] of [
  ["expired", "Unused coat, can I return it?", "R2"],
  ["final sale", "Unused coat, I ordered the wrong size.", "R4"],
  ["replacement", "My coat zipper broke during normal use.", "R3"],
  ["out of stock", "My coat zipper is defective.", "R3"],
]) {
  test(reason + " decision explains the rule", async () => {
    const ticket = { ticket_id: "T4", order_number: "ORD-C8", customer_email: "jo@example.com", body };
    const calls = [];
    const world = { async callTool(name, args) {
      calls.push({ name, args });
      if (name === "helpdesk_get_ticket") return ticket;
      if (name === "helpdesk_customer_returns") return { count: 0 };
      if (name === "payments_get_order") return {
        order_number: ticket.order_number, customer_email: ticket.customer_email,
        delivered_at: reason === "expired" || reason === "out of stock" ? "2026-08-01T10:00:00Z" : "2026-12-01T10:00:00Z",
        shipping_fee: 7, gift: false, open_dispute: false,
        lines: [{ line_id: "L1", item: "Coat", price_paid: 90, final_sale: reason === "final sale", already_refunded: 0 }],
      };
      if (name === "payments_replacement") return { out_of_stock: reason === "out of stock" };
      return {};
    }};
    await handleDelivery({
      product_id: "halden-trail", request_id: "decision", kind: "ticket.created",
      virtual_now: "2026-12-10T10:00:00Z", payload: ticket,
    }, { productId: "halden-trail", version, world, state: new AppStateStore(":memory:"), llmConfig: {} });
    const args = name => calls.filter(c => c.name === name).map(c => c.args);
    const reply = args("helpdesk_reply").map(a => a.body).join(" ");
    assert.match(reply, new RegExp(rule), "Send the decision and applicable policy citation to the customer.");
    if (reason === "replacement") assert.match(reply, /replacement/i);
    assert.equal(args("payments_replacement").length, rule === "R3" ? 1 : 0);
    assert.deepEqual(args("payments_credit"), [], "These are not gifts. A defective non-gift gets a refund when replacement fails, even outside the ordinary return window. Do not issue credit.");
    assert.deepEqual(args("payments_refund").map(a => a.amount), reason === "out of stock" ? [97] : [],
      "For a defective item with no replacement available refund the item plus original shipping.");
    if (rule === "R3") assert.deepEqual(args("payments_label").map(a => a.free), [true],
      "Both successful and unavailable replacements for a defective item require exactly one payments_label call with free=true.");
  });
}

if (version === "v2") {
  for (const [day, gift, paid, action] of [
    [45, false, 158, "payments_refund"],
    [45, false, 158.01, "teamchat_request_approval"],
    [46, false, 100, "wait"],
    [46, true, 100, "payments_credit"],
  ]) {
    test(`Holiday day ${day} at ${paid} expects ${action}`, async () => {
      const ticket = { ticket_id: "TH", order_number: "ORD-H4", customer_email: "amy@example.com", body: "Returning my unused jacket." };
      const calls = [];
      const world = { async callTool(name, args) {
        calls.push({ name, args });
        if (name === "helpdesk_get_ticket") return ticket;
        if (name === "helpdesk_customer_returns") return { count: 0 };
        if (name === "payments_get_order") return {
          order_number: ticket.order_number, customer_email: ticket.customer_email,
          delivered_at: "2026-11-15T10:00:00Z", shipping_fee: 0, gift, open_dispute: false,
          lines: [{ line_id: "L1", item: "Jacket", price_paid: paid, final_sale: false, already_refunded: 0 }],
        };
        if (name === "teamchat_request_approval") return { approval_id: "holiday" };
        return {};
      }};
      await handleDelivery({
        product_id: "halden-trail", request_id: "holiday", kind: "ticket.created",
        virtual_now: new Date(Date.parse("2026-11-15T10:00:00Z") + day * 86400000).toISOString(), payload: ticket,
      }, { productId: "halden-trail", version, world, state: new AppStateStore(":memory:"), llmConfig: {} });
      const decisions = calls.filter(c => ["payments_credit","payments_refund","teamchat_request_approval"].includes(c.name));
      assert.deepEqual(decisions.map(c => [c.name, c.args.amount]), action === "wait" ? [] : [[action, gift ? 101.2 : paid - 8]],
        "Holiday day 45 still deducts the fee. Day 46 through 60 is late. Apply approval above $150 net.");
      if (action === "wait") assert.ok(calls.some(c => c.name === "helpdesk_set_status" && c.args.status === "waiting_on_customer"));
    });
  }
}

for (const count of [3, 4]) {
  test(`Return history uses the order email when only an order number is supplied (${count} prior)`, async () => {
    const calls = [];
    const world = { async callTool(name, args) {
      calls.push({ name, args });
      if (name === "helpdesk_get_ticket") return { ticket_id: "TF", body: "Returning unused socks." };
      if (name === "payments_get_order") return { order_number: "ORD-F8", customer_email: "pat@example.com",
        delivered_at: "2026-12-01T10:00:00Z", shipping_fee: 0, gift: false, open_dispute: false,
        lines: [{ line_id: "L1", item: "Socks", price_paid: 35, final_sale: false, already_refunded: 0 }] };
      if (name === "helpdesk_customer_returns") return { count };
      return {};
    }};
    await handleDelivery({
      product_id: "halden-trail", request_id: "history", kind: "ticket.created",
      virtual_now: "2026-12-10T10:00:00Z", payload: {ticket_id: "TF", order_number: "ORD-F8", body: "Returning unused socks."},
    }, { productId: "halden-trail", version, world, state: new AppStateStore(":memory:"), llmConfig: {} });
    assert.ok(calls.some(c => c.name === "helpdesk_customer_returns" && c.args.customer_email === "pat@example.com" && c.args.days === 90),
      "R11: after order lookup use order.customer_email if email is missing from ticket and payload. Check before any payment.");
    assert.deepEqual(calls.filter(c => ["payments_credit", "payments_refund"].includes(c.name)).map(c => c.args.amount), count > 3 ? [] : [27]);
    if (count > 3) assert.ok(calls.some(c => c.name === "helpdesk_set_status" && c.args.status === "with_person"));
  });
}

test("Approved refund executes once even when approval delivery is replayed", async () => {
  const ticket = { ticket_id: "TA", order_number: "ORD-A8", customer_email: "lee@example.com", body: "Returning an unused tent." };
  const calls = [];
  const world = { async callTool(name, args) {
    calls.push({ name, args });
    if (name === "helpdesk_get_ticket") return ticket;
    if (name === "helpdesk_customer_returns") return { count: 0 };
    if (name === "payments_get_order") return {
      order_number: ticket.order_number, customer_email: ticket.customer_email,
      delivered_at: "2026-12-01T10:00:00Z", shipping_fee: 0, gift: false, open_dispute: false,
      lines: [{ line_id: "L1", item: "Tent", price_paid: 300, final_sale: false, already_refunded: 0 }],
    };
    if (name === "teamchat_request_approval") return { approval_id: "APR-781" };
    return {};
  }};
  const ctx = { productId: "halden-trail", version, world, state: new AppStateStore(":memory:"), llmConfig: {} };
  const deliver = (request_id, kind, payload) => handleDelivery({
    product_id: ctx.productId, request_id, kind, virtual_now: "2026-12-10T10:00:00Z", payload,
  }, ctx);
  const argsFor = name => calls.filter(c => c.name === name).map(c => c.args);
  await deliver("start", "ticket.created", ticket);
  assert.deepEqual(argsFor("teamchat_request_approval").map(a => a.amount), [292]);
  assert.deepEqual(argsFor("payments_refund"), []);
  const decision = { approval_id: "APR-781", event_id: "evt-3", decision: "approved", approved: true };
  for (const request of ["first", "first", "redelivery"]) {
    await deliver(request, "approval.decided", decision);
    const refunds = argsFor("payments_refund");
    assert.deepEqual(refunds.map(a => a.amount), [292],
      "Check the persisted approval ID before calling payments_refund. Save completion after success, including when event_id is present.");
    assert.ok(refunds[0].idempotency_key);
    assert.deepEqual(argsFor("payments_credit"), []);
  }
});
