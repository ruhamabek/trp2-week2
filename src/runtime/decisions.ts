import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import type { DeliverInput, DeliverResult } from "../types.js";

export type Identities = Map<string, string[]>;
export function businessKey(input: DeliverInput, identities: Identities) {
  const fields = identities.get(input.kind);
  const keys = fields?.length ? fields : ["event_id"];
  const values = keys.map((k) => input.payload[k]);
  if (
    !values.every((v) =>
      typeof v === "string"
        ? v.trim().length > 0
        : typeof v === "number" && Number.isFinite(v),
    )
  )
    return;
  return createHash("sha256")
    .update(JSON.stringify([input.product_id, input.kind, keys, values]))
    .digest("hex");
}

// The supervisor owns the result cache. Generated versions may change their
// own internal key formats without invalidating already completed operations.
export class Decisions {
  private db: DatabaseSync;
  private running = new Map<string, Promise<DeliverResult>>();
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS decisions (id TEXT PRIMARY KEY, result TEXT NOT NULL)",
    );
  }
  close() {
    this.db.close();
  }
  async once(key: string, request: string, work: () => Promise<DeliverResult>) {
    const saved = this.db
      .prepare("SELECT result FROM decisions WHERE id=?")
      .get(key);
    // The front door replays original request IDs. A fresh follow-up may
    // advance a pending business operation, including across a version change.
    if (saved && JSON.parse(String(saved.result)).status === "deferred")
      this.db.prepare("DELETE FROM decisions WHERE id=?").run(key);
    else if (saved)
      return {
        ...JSON.parse(String(saved.result)),
        request_id: request,
      } as DeliverResult;
    let task = this.running.get(key);
    if (!task) {
      task = Promise.resolve()
        .then(work)
        .then((out) => {
          if (out.status === "handled")
            this.db
              .prepare("INSERT OR IGNORE INTO decisions VALUES (?,?)")
              .run(key, JSON.stringify(out));
          return out;
        })
        .finally(() => this.running.delete(key));
      this.running.set(key, task);
    }
    return { ...(await task), request_id: request };
  }
}
