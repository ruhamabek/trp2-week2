import type { HarnessStore } from "../store/db.js";
import type { DeliverInput, DeliverResult } from "../types.js";

// Only settlement notifications for an already-issued refund can use an
// unchanged settlement handler. Never send a new claim through obsolete rules.
export function cutover(
  store: HarnessStore,
  active: (product: string) => string | undefined,
  dispatch: (input: DeliverInput) => Promise<DeliverResult>,
  stopped: (run: string) => boolean,
) {
  let busy: Promise<void> | undefined;
  async function drain() {
    for (const row of store.dueEvents("change:")) {
      const key = String(row.id),
        run = String(row.run_id);
      const { order, input } = JSON.parse(String(row.body)) as {
        order: string;
        input: DeliverInput;
      };
      const latest = store.getLatestOrderForProduct(input.product_id);
      if (
        stopped(run) ||
        latest?.run_id !== run ||
        latest.order_id !== order ||
        latest.state !== "live" ||
        !latest.release ||
        active(input.product_id) !== latest.release.version
      )
        continue;
      try {
        const result = await dispatch(input);
        if (result.status === "rejected")
          throw Error("Rejected queued delivery");
        store.completeEvent(key);
      } catch {
        store.retryEvent(key, Number(row.attempt) + 1);
        console.warn("[Friday] Queued change delivery failed", row.attempt);
      }
    }
  }
  function pump() {
    return (busy ??= drain().finally(() => {
      busy = undefined;
    }));
  }
  const timer = setInterval(
    () => void pump().catch(() => console.error("[Friday] Change queue error")),
    500,
  ).unref();
  return {
    pump,
    async close() {
      clearInterval(timer);
      await busy;
    },
    async deliver(input: DeliverInput): Promise<DeliverResult> {
      const last = store.getLatestOrderForProduct(input.product_id);
      if (last && stopped(last.run_id)) throw Error("Run stopped by operator");
      if (last?.kind !== "change" || last.state === "live")
        return dispatch(input);
      const version = active(input.product_id);
      const prior = store.liveOrder(input.product_id, last.run_id);
      if (!version || !prior?.release || prior.release.version !== version)
        throw Error("No matching live release");
      if (
        input.kind === "refund.settled" &&
        !/settle|settlement/i.test(last.request_text)
      )
        return dispatch(input);
      const key =
        "change:" +
        JSON.stringify([last.run_id, last.order_id, input.request_id]);
      store.enqueueEvent(key, last.run_id, { order: last.order_id, input });
      return {
        request_id: input.request_id,
        status: "deferred",
        served_by_version: version,
        summary: "Saved pending change publication",
      };
    },
  };
}
