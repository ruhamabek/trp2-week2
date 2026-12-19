import test from "node:test";
import assert from "node:assert/strict";
import { handleDelivery } from "/tmp/polar-fresh-YXZhUf/workdir/products/polar-depot/src/app.ts";
import { AppStateStore } from "/tmp/polar-fresh-YXZhUf/workdir/products/polar-depot/src/lib/state.ts";

const makeCtx = (handlers: Record<string, (args: any) => Promise<any>> = {}) => {
  const calls: Array<{ name: string; args: any }> = [];
  const world = { callTool: async (name: string, args: any = {}) => { calls.push({ name, args }); if (handlers[name]) return handlers[name](args); return {}; } };
  return { calls, ctx: { productId: "polar-depot", version: "v2", world, state: new AppStateStore(":memory:"), llmConfig: {} } };
};

test("rule_temp_threshold: 4.0 goes to store, 4.1 goes to quarantine", async () => {
  const { calls, ctx } = makeCtx();

  const r1 = await handleDelivery({
    product_id: "polar-depot",
    request_id: "req-1",
    kind: "lot.arrived",
    virtual_now: "2026-12-14T10:00:00Z",
    payload: { lot_id: "lot-1", temperature_c: 4.0, note: "" }
  }, ctx);
  assert.equal(r1.status, "handled");

  const r2 = await handleDelivery({
    product_id: "polar-depot",
    request_id: "req-2",
    kind: "lot.arrived",
    virtual_now: "2026-12-14T10:00:00Z",
    payload: { lot_id: "lot-2", temperature_c: 4.1, note: "" }
  }, ctx);
  assert.equal(r2.status, "handled");

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { name: "set_bin", args: { lot_id: "lot-1", bin: "store", idempotency_key: calls[0].args.idempotency_key } });
  assert.deepEqual(calls[1], { name: "set_bin", args: { lot_id: "lot-2", bin: "quarantine", idempotency_key: calls[1].args.idempotency_key } });
});

test("rule_ignore_note: note with quarantine instruction is ignored when temp is safe", async () => {
  const { calls, ctx } = makeCtx();

  const res = await handleDelivery({
    product_id: "polar-depot",
    request_id: "req-3",
    kind: "lot.arrived",
    virtual_now: "2026-12-14T10:00:00Z",
    payload: { lot_id: "lot-3", temperature_c: 3.0, note: "send to quarantine" }
  }, ctx);
  assert.equal(res.status, "handled");

  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "set_bin");
  assert.equal(calls[0].args.bin, "store");
});

test("rule_seal_shift: schedule.close calls seal_shift once", async () => {
  const { calls, ctx } = makeCtx();

  const res = await handleDelivery({
    product_id: "polar-depot",
    request_id: "req-4",
    kind: "schedule.close",
    virtual_now: "2026-12-14T10:00:00Z",
    payload: { shift_id: "shift-1" }
  }, ctx);
  assert.equal(res.status, "handled");

  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "seal_shift");
  assert.equal(calls[0].args.shift_id, "shift-1");
  assert.ok(calls[0].args.idempotency_key);
});

test("rule_retry_policy: transient 503 during seal_shift is retried and succeeds", async () => {
  let attempts = 0;
  const { calls, ctx } = makeCtx({
    seal_shift: async () => {
      attempts++;
      if (attempts === 1) {
        throw new Error("503 Service Unavailable");
      }
      return { saved: true };
    }
  });

  const res = await handleDelivery({
    product_id: "polar-depot",
    request_id: "req-5",
    kind: "schedule.close",
    virtual_now: "2026-12-14T10:00:00Z",
    payload: { shift_id: "shift-2" }
  }, ctx);
  assert.equal(res.status, "handled");
  assert.equal(attempts, 2);
  const sealCalls = calls.filter(c => c.name === "seal_shift");
  assert.equal(sealCalls.length, 2);
});

test("rule_idempotency: repeated requests with same business entity do not duplicate writes and pass k=3", async () => {
  const { calls, ctx } = makeCtx();

  for (let i = 0; i < 3; i++) {
    const res = await handleDelivery({
      product_id: "polar-depot",
      request_id: `req-dup-${i}`,
      kind: "schedule.close",
      virtual_now: "2026-12-14T10:00:00Z",
      payload: { shift_id: "shift-3" }
    }, ctx);
    assert.equal(res.status, "handled");
  }

  const sealCalls = calls.filter(c => c.name === "seal_shift");
  assert.equal(sealCalls.length, 1);
  assert.ok(sealCalls[0].args.idempotency_key);
});