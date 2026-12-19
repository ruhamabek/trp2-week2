import type { HarnessStore } from "../store/db.js";
import type { DeliverInput } from "../types.js";
import { inRun, logEvent } from "../trace.js";

export function eventInbox(
  db: HarnessStore,
  processEvent: (input: DeliverInput, run: string) => Promise<unknown>,
) {
  const active = new Set<Promise<void>>();
  const busy = new Set<string>();
  let stopping = false;
  function pump() {
    if (stopping) return;
    for (const row of db.dueEvents()) {
      if (active.size >= 3) break;
      const key = String(row.id);
      if (busy.has(key)) continue;
      busy.add(key);
      const run = String(row.run_id);
      const input = JSON.parse(String(row.body)) as DeliverInput;
      const task = inRun(
        db.workdir,
        run,
        { kind: input.kind, request_id: input.request_id },
        async () => {
          try {
            await processEvent(input, run);
            db.completeEvent(key);
            logEvent("inbox.completed", input.kind);
          } catch {
            const attempt = Number(row.attempt) + 1;
            db.retryEvent(key, attempt);
            logEvent("inbox.failed", input.kind, { attempt });
            console.warn(
              "[Wednesday] webhook processing failed",
              input.kind,
              attempt,
            );
          }
        },
      ).finally(() => {
        active.delete(task);
        busy.delete(key);
        pump();
      });
      active.add(task);
    }
  }
  const timer = setInterval(pump, 500).unref();
  pump();
  return {
    enqueue(key: string, run: string, input: DeliverInput) {
      const data = input.payload;
      if (input.kind === "approval.decided") {
        if (
          !data.approval_id ||
          !["approved", "rejected"].includes(String(data.decision))
        )
          throw Error("Invalid approval");
      } else if (
        input.kind !== "refund.settled" ||
        !data.refund_id ||
        (data.status && data.status !== "settled")
      )
        throw Error("Invalid settlement");
      db.enqueueEvent(key, run, input);
      setImmediate(pump);
    },
    async close() {
      stopping = true;
      clearInterval(timer);
      await Promise.allSettled(active);
    },
  };
}
