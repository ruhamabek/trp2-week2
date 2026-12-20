import { test } from "node:test";
import assert from "node:assert/strict";
import { cutover } from "../src/runtime/cutover.js";
test("hold new claims during failed change, settle prior refunds and drain once after publication", async () => {
  const rows = new Map(),
    calls: string[] = [];
  const order: any = {
    order_id: "change",
    kind: "change",
    state: "failed",
    run_id: "r",
    request_text: "new approval threshold",
  };
  const db: any = {
    getLatestOrderForProduct: () => order,
    liveOrder: () => ({ release: { version: "v1" } }),
    enqueueEvent: (id: string, run_id: string, data: any) =>
      rows.set(id, { id, run_id, body: JSON.stringify(data) }),
    dueEvents: () => [...rows.values()],
    completeEvent: (id: string) => rows.delete(id),
  };
  let version = "v1";
  const q = cutover(
    db,
    () => version,
    async (i) => {
      calls.push(i.kind + version);
      return {
        request_id: i.request_id,
        served_by_version: version,
        status: "handled",
        summary: "ok",
      };
    },
    () => false,
  );
  try {
    const input = {
      kind: "ticket.created",
      product_id: "p",
      request_id: "r1",
      payload: {},
      virtual_now: "",
    };
    assert.equal((await q.deliver(input)).status, "deferred");
    await q.pump();
    assert.equal(calls.length, 0);
    await q.deliver({ ...input, kind: "refund.settled", request_id: "r2" });
    order.state = "live";
    order.release = { version: "v2" };
    version = "v2";
    await Promise.all([q.pump(), q.pump()]);
    assert.deepEqual(calls, ["refund.settledv1", "ticket.createdv2"]);
    assert.equal(rows.size, 0);
  } finally {
    await q.close();
  }
});
