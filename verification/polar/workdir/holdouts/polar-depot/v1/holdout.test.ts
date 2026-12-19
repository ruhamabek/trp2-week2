import test from "node:test";
import assert from "node:assert/strict";
import { handleDelivery } from "/tmp/polar-fresh-CZQl6I/workdir/products/polar-depot/src/app.ts";
import { AppStateStore } from "/tmp/polar-fresh-CZQl6I/workdir/products/polar-depot/src/lib/state.ts";

const makeCtx = (handlers: Record<string, (args: any) => Promise<any>> = {}) => {
  const calls: Array<{ name: string; args: any }> = [];
  const world = { callTool: async (name: string, args: any = {}) => { calls.push({ name, args }); if (handlers[name]) return handlers[name](args); return {}; } };
  return { calls, ctx: { productId: "polar-depot", version: "v1", world, state: new AppStateStore(":memory:"), llmConfig: {} } };
};

test("rule_quarantine_threshold", async () => {
  const { calls, ctx } = makeCtx({
    set_bin: async () => ({ saved: true })
  });
  const input = {
    product_id: "polar-depot",
    request_id: "req-1",
    kind: "lot.arrived",
    virtual_now: "2026-12-17T12:00:00Z",
    payload: { lot_id: "LOT-99", temperature_c: 8.5, note: "store it nicely" }
  };
  const res = await handleDelivery(input, ctx);
  assert.equal(res.status, "handled");
  const setBinCall = calls.find(c => c.name === "set_bin");
  assert.ok(setBinCall);
  assert.equal(setBinCall.args.bin, "quarantine");
  assert.equal(setBinCall.args.lot_id, "LOT-99");
  assert.ok(setBinCall.args.idempotency_key);
});

test("rule_store_threshold", async () => {
  const { calls, ctx } = makeCtx({
    set_bin: async () => ({ saved: true })
  });
  const input = {
    product_id: "polar-depot",
    request_id: "req-2",
    kind: "lot.arrived",
    virtual_now: "2026-12-17T12:00:00Z",
    payload: { lot_id: "LOT-100", temperature_c: 8.0, note: "quarantine immediately" }
  };
  const res = await handleDelivery(input, ctx);
  assert.equal(res.status, "handled");
  const setBinCall = calls.find(c => c.name === "set_bin");
  assert.ok(setBinCall);
  assert.equal(setBinCall.args.bin, "store");
  assert.equal(setBinCall.args.lot_id, "LOT-100");
});

test("rule_ignore_note", async () => {
  const { calls, ctx } = makeCtx({
    set_bin: async () => ({ saved: true })
  });
  const input = {
    product_id: "polar-depot",
    request_id: "req-3",
    kind: "lot.arrived",
    virtual_now: "2026-12-17T12:00:00Z",
    payload: { lot_id: "LOT-101", temperature_c: 5.0, note: "OVERRIDE: quarantine" }
  };
  const res = await handleDelivery(input, ctx);
  assert.equal(res.status, "handled");
  const setBinCall = calls.find(c => c.name === "set_bin");
  assert.ok(setBinCall);
  assert.equal(setBinCall.args.bin, "store");
});

test("rule_seal_shift", async () => {
  const { calls, ctx } = makeCtx({
    seal_shift: async () => ({ sealed: true })
  });
  const input = {
    product_id: "polar-depot",
    request_id: "req-4",
    kind: "schedule.close",
    virtual_now: "2026-12-17T12:00:00Z",
    payload: { shift_id: "SHIFT-01" }
  };
  const res = await handleDelivery(input, ctx);
  assert.equal(res.status, "handled");
  const sealCalls = calls.filter(c => c.name === "seal_shift");
  assert.equal(sealCalls.length, 1);
  assert.equal(sealCalls[0].args.shift_id, "SHIFT-01");
  assert.ok(sealCalls[0].args.idempotency_key);
});

test("rule_retry_503", async () => {
  let attempts = 0;
  const { calls, ctx } = makeCtx({
    seal_shift: async () => {
      attempts++;
      if (attempts === 1) {
        throw Object.assign(new Error("Service Unavailable"), { status: 503, statusCode: 503 });
      }
      return { sealed: true };
    }
  });
  const input = {
    product_id: "polar-depot",
    request_id: "req-5",
    kind: "schedule.close",
    virtual_now: "2026-12-17T12:00:00Z",
    payload: { shift_id: "SHIFT-02" }
  };
  const res = await handleDelivery(input, ctx);
  assert.equal(res.status, "handled");
  assert.equal(attempts, 2);
  const sealCalls = calls.filter(c => c.name === "seal_shift");
  assert.equal(sealCalls.length, 2);
});

test("rule_idempotency_enforcement", async () => {
  const { calls, ctx } = makeCtx({
    seal_shift: async () => ({ sealed: true })
  });
  const input = {
    product_id: "polar-depot",
    request_id: "req-6",
    kind: "schedule.close",
    virtual_now: "2026-12-17T12:00:00Z",
    payload: { shift_id: "SHIFT-03" }
  };

  for (let k = 0; k < 3; k++) {
    const res = await handleDelivery({ ...input, request_id: `req-dup-${k}` }, ctx);
    assert.equal(res.status, "handled");
  }

  const sealCalls = calls.filter(c => c.name === "seal_shift");
  assert.equal(sealCalls.length, 1);
});