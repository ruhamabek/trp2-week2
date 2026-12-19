import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { HarnessStore } from "../store/db.js";
import type { DeliverInput } from "../types.js";
import { safeId } from "../trace.js";
import { Desk, type Policy } from "./desk.js";
import { condition } from "./language.js";
import type { Data, World } from "./world.js";

export type Call = {
  tool: string;
  args: Data;
  result?: Data;
  failed?: boolean;
};
export type Frame = {
  format: 1;
  input: DeliverInput;
  rules: Policy;
  version: string;
  calls: Call[];
  notes: boolean;
  recipient: boolean;
  email: boolean;
  condition?: string;
  status: string;
  summary?: string;
};
const fields = new Set(
  "ticket_id order_id line_id kit_part_id size amount approval_id refund_id status decision ticket text body customer customer_id customer_email email order_number orders order_ids items order id found lines dispute_open open_dispute delivered_at delivery_date delivered_on delivered gift is_gift shipping_fee shipping shipping_refunded sku name title item defective final_sale paid price_paid credited total returns_last_90_days refunded amount_refunded remaining remaining_paid kit_parts parts part_id list_price returns_90d count return_count returns out_of_stock in_stock channel subject reason free days".split(
    " ",
  ),
);
function clean(value: unknown): unknown {
  if (typeof value === "string")
    return value
      .replace(
        /\b(?:Bearer\s+\S+|(?:whsec_|swrelay\.|AIza|sk-|nvapi-|gh[pousr]_)\S+|(?:token|password|secret|api[_-]?key)\s*[:=]\s*\S+)/gi,
        "[removed]",
      )
      .replace(/[\w.+-]+@[\w.-]+\.\w+/g, (m) =>
        /^user-[a-f0-9]{16}@example\.invalid$/.test(m)
          ? m
          : "user-" +
            createHash("sha256")
              .update(m.toLowerCase())
              .digest("hex")
              .slice(0, 16) +
            "@example.invalid",
      );
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k, v]) => v !== undefined && fields.has(k))
        .map(([k, v]) => [k, clean(v)]),
    );
  return value;
}
export const snapshot = (data: Data) => clean(data) as Data;
export function recordingPath(root: string, run: string) {
  return join(root, "replays", safeId(run) + ".jsonl");
}
export async function recordDelivery(
  db: HarnessStore,
  world: World,
  run: string,
  rules: Policy,
  version: string,
  input: DeliverInput,
) {
  const { product_id, request_id, kind, virtual_now, payload } = input;
  const frame: Frame = {
    format: 1,
    version,
    rules,
    input: {
      product_id: safeId(product_id),
      request_id: safeId(request_id),
      kind,
      virtual_now,
      payload: snapshot(payload),
    },
    calls: [],
    status: "failed",
    notes: world.has("helpdesk_note"),
    recipient: world.requires(
      "payments_credit",
      "customer",
      "customer_id",
      "recipient_id",
    ),
    email: world.requires(
      "payments_credit",
      "email",
      "customer_email",
      "recipient_email",
    ),
  };
  const desk = new Desk(
    db,
    {
      has: world.has.bind(world),
      requires: world.requires.bind(world),
      async call(tool, args = {}) {
        const call: Call = { tool, args: snapshot(args) };
        frame.calls.push(call);
        try {
          const result = await world.call(tool, args);
          call.result = snapshot(result);
          return result;
        } catch (error) {
          call.failed = true;
          throw error;
        }
      },
    },
    run,
    rules,
    async (text) => (frame.condition = await condition(text)),
  );
  try {
    const result = await desk.handle(input);
    frame.status = String(result.status);
    frame.summary = String(clean(result.summary));
    return result;
  } finally {
    try {
      mkdirSync(join(db.workdir, "replays"), { recursive: true, mode: 0o700 });
      appendFileSync(
        recordingPath(db.workdir, run),
        JSON.stringify(frame) + "\n",
        { mode: 0o600 },
      );
    } catch {
      console.warn(
        "[Wednesday] Replay recording incomplete. Check disk space and permissions.",
      );
    }
  }
}
