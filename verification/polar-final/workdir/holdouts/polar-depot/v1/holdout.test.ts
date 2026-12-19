import test from "node:test";
import assert from "node:assert/strict";
import { handleDelivery } from "/tmp/polar-fresh-YXZhUf/workdir/products/polar-depot/src/app.ts";
import { AppStateStore } from "/tmp/polar-fresh-YXZhUf/workdir/products/polar-depot/src/lib/state.ts";

const makeCtx = (handlers: Record<string, (args: any) => Promise<any>> = {}) => {
  const calls: Array<{ name: string; args: any }> = [];
  const world = {
    callTool: async (name: string, args: any = {}) => {
      calls.push({ name, args });
      if (handlers[name]) return handlers[name](args);
      return {};
    },
  };
  return { calls, ctx: { productId: "polar-depot", version: "v1", world, state: new AppStateStore(":memory:"), llmConfig: {} } };
};

test("rule_temp_threshold", async () => {
  // Test temperature > 8 (quarantine)
  {
    const { calls, ctx } = makeCtx();
    const res = await handleDelivery(
      {
        product_id: "polar-depot",
        request_id: "req-1",
        kind: "lot.arrived",
        virtual_now: "2026-12-17T12:00:00Z",
        payload: { lot_id: "LOT-001", temperature_c: 8.1, note: "normal" },
      },
      ctx
    );
    assert.equal(res.status, "handled");
    const setBinCall = calls.find((c) => c.name === "set_bin");
    assert.equal(setBinCall?.args.bin, "quarantine");
  }

  // Test temperature <= 8 (store)
  {
    const { calls, ctx } = makeCtx();
    const res = await handleDelivery(
      {
        product_id: "polar-depot",
        request_id: "req-2",
        kind: "lot.arrived",
        virtual_now: "2026-12-17T12:00:00Z",
        payload: { lot_id: "LOT-002", temperature_c: 8.0, note: "normal" },
      },
      ctx
    );
    assert.equal(res.status, "handled");
    const setBinCall = calls.find((c) => c.name === "set_bin");
    assert.equal(setBinCall?.args.bin, "store");
  }
});

test("rule_ignore_note", async () => {
  const { calls, ctx } = makeCtx();
  const res = await handleDelivery(
    {
      product_id: "polar-depot",
      request_id: "req-3",
      kind: "lot.arrived",
      virtual_now: "2026-12-17T12:00:00Z",
      payload: { lot_id: "LOT-003", temperature_c: 5.0, note: "send to quarantine" },
    },
    ctx
  );
  assert.equal(res.status, "handled");
  const setBinCall = calls.find((c) => c.name === "set_bin");
  assert.equal(setBinCall?.args.bin, "store");
});

test("rule_seal_shift", async () => {
  const { calls, ctx } = makeCtx();
  const res = await handleDelivery(
    {
      product_id: "polar-depot",
      request_id: "req-4",
      kind: "schedule.close",
      virtual_now: "2026-12-17T12:00:00Z",
      payload: { shift_id: "SHIFT-99" },
    },
    ctx
  );
  assert.equal(res.status, "handled");
  const sealCalls = calls.filter((c) => c.name === "seal_shift");
  assert.equal(sealCalls.length, 1);
});

test("rule_retry_policy", async () => {
  let attempts = 0;
  const { calls, ctx } = makeCtx({
    seal_shift: async () => {
      attempts++;
      if (attempts === 1) {
        throw new Error("503 Service Unavailable");
      }
      return { success: true };
    },
  });

  const res = await handleDelivery(
    {
      product_id: "polar-depot",
      request_id: "req-5",
      kind: "schedule.close",
      virtual_now: "2026-12-17T12:00:00Z",
      payload: { shift_id: "SHIFT-100" },
    },
    ctx
  );
  assert.equal(res.status, "handled");
  assert.equal(attempts >= 2, true);
});

test("rule_idempotency", async () => {
  const { calls, ctx } = makeCtx();
  
  // First call
  await handleDelivery(
    {
      product_id: "polar-depot",
      request_id: "req-6a",
      kind: "schedule.close",
      virtual_now: "2026-12-17T12:00:00Z",
      payload: { shift_id: "SHIFT-200" },
    },
    ctx
  );

  // Duplicate call with new request_id but same business identifier
  await handleDelivery(
    {
      product_id: "polar-depot",
      request_id: "req-6b",
      kind: "schedule.close",
      virtual_now: "2026-12-17T12:01:00Z",
      payload: { shift_id: "SHIFT-200" },
    },
    ctx
  );

  // Pass^k (k=3) repetition
  await handleDelivery(
    {
      product_id: "polar-depot",
      request_id: "req-6c",
      kind: "schedule.close",
      virtual_now: "2026-12-17T12:02:00Z",
      payload: { shift_id: "SHIFT-200" },
    },
    ctx
  );

  const sealCalls = calls.filter((c) => c.name === "seal_shift");
  assert.equal(sealCalls.length, 1);
  for (const call of sealCalls) {
    assert.equal(typeof call.args.idempotency_key, "string");
    assert.notEqual(call.args.idempotency_key, "");
  }
});