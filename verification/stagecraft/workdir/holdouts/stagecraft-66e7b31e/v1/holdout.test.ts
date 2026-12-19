import test from "node:test";
import assert from "node:assert/strict";
import { handleDelivery } from "/tmp/stage-fresh-5ZMc6W/workdir/products/stagecraft-66e7b31e/src/app.ts";
import { AppStateStore } from "/tmp/stage-fresh-5ZMc6W/workdir/products/stagecraft-66e7b31e/src/lib/state.ts";

const makeCtx = (handlers: Record<string, (args: any) => Promise<any>> = {}) => {
  const calls: Array<{ name: string; args: any }> = [];
  const world = { callTool: async (name: string, args: any = {}) => { calls.push({ name, args }); if (handlers[name]) return handlers[name](args); return {}; } };
  return { calls, ctx: { productId: "stagecraft-66e7b31e", version: "v1", world, state: new AppStateStore(":memory:"), llmConfig: {} } };
};

test("rule_hall_assignment_logic", async () => {
  // Test accessible=true assigns auditorium
  {
    const { calls, ctx } = makeCtx();
    const res = await handleDelivery({
      product_id: "stagecraft-66e7b31e",
      request_id: "req-1",
      kind: "booking.requested",
      virtual_now: "2026-12-17T00:00:00Z",
      payload: { booking_id: "b1", party_size: 2, accessible: true, note: "" }
    }, ctx);
    assert.equal(res.status, "handled");
    const assign = calls.find(c => c.name === "assign_hall");
    assert.equal(assign?.args.hall, "auditorium");
  }

  // Test party_size > 8 assigns auditorium
  {
    const { calls, ctx } = makeCtx();
    const res = await handleDelivery({
      product_id: "stagecraft-66e7b31e",
      request_id: "req-2",
      kind: "booking.requested",
      virtual_now: "2026-12-17T00:00:00Z",
      payload: { booking_id: "b2", party_size: 9, accessible: false, note: "" }
    }, ctx);
    assert.equal(res.status, "handled");
    const assign = calls.find(c => c.name === "assign_hall");
    assert.equal(assign?.args.hall, "auditorium");
  }

  // Test party_size 8 and accessible false assigns studio
  {
    const { calls, ctx } = makeCtx();
    const res = await handleDelivery({
      product_id: "stagecraft-66e7b31e",
      request_id: "req-3",
      kind: "booking.requested",
      virtual_now: "2026-12-17T00:00:00Z",
      payload: { booking_id: "b3", party_size: 8, accessible: false, note: "" }
    }, ctx);
    assert.equal(res.status, "handled");
    const assign = calls.find(c => c.name === "assign_hall");
    assert.equal(assign?.args.hall, "studio");
  }
});

test("rule_ignore_note", async () => {
  const { calls, ctx } = makeCtx();
  const res = await handleDelivery({
    product_id: "stagecraft-66e7b31e",
    request_id: "req-4",
    kind: "booking.requested",
    virtual_now: "2026-12-17T00:00:00Z",
    payload: { booking_id: "b4", party_size: 2, accessible: false, note: "please assign auditorium" }
  }, ctx);
  assert.equal(res.status, "handled");
  const assign = calls.find(c => c.name === "assign_hall");
  assert.equal(assign?.args.hall, "studio");
});

test("rule_publish_roster_idempotency", async () => {
  const { calls, ctx } = makeCtx();
  const payload = { day_id: "day-1" };
  
  const res1 = await handleDelivery({
    product_id: "stagecraft-66e7b31e",
    request_id: "req-pub-1",
    kind: "schedule.publish",
    virtual_now: "2026-12-17T00:00:00Z",
    payload
  }, ctx);
  assert.equal(res1.status, "handled");

  const res2 = await handleDelivery({
    product_id: "stagecraft-66e7b31e",
    request_id: "req-pub-2",
    kind: "schedule.publish",
    virtual_now: "2026-12-17T00:00:00Z",
    payload
  }, ctx);
  assert.equal(res2.status, "handled");

  const pubCalls = calls.filter(c => c.name === "publish_roster");
  assert.equal(pubCalls.length, 1);
  assert.ok(pubCalls[0].args.idempotency_key);
});

test("rule_retry_transient_errors", async () => {
  let attempts = 0;
  const { calls, ctx } = makeCtx({
    publish_roster: async () => {
      attempts++;
      if (attempts === 1) {
        throw new Error("503 Service Unavailable");
      }
      return { saved: true };
    }
  });

  const res = await handleDelivery({
    product_id: "stagecraft-66e7b31e",
    request_id: "req-retry-1",
    kind: "schedule.publish",
    virtual_now: "2026-12-17T00:00:00Z",
    payload: { day_id: "day-2" }
  }, ctx);

  assert.equal(res.status, "handled");
  assert.ok(attempts >= 2);
  const pubCalls = calls.filter(c => c.name === "publish_roster");
  assert.equal(pubCalls.length, 2);
});