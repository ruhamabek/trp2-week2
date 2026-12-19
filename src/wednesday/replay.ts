import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { HarnessStore } from "../store/db.js";
import { Desk } from "./desk.js";
import { snapshot, recordingPath, type Call, type Frame } from "./record.js";
import type { Data } from "./world.js";

const reads = new Set([
  "helpdesk_get_ticket",
  "payments_get_order",
  "payments_find_orders",
  "helpdesk_customer_returns",
]);
function actions(calls: Call[]) {
  return calls
    .filter((c) => !reads.has(c.tool))
    .map(({ tool, args, failed }) => ({ tool, args, failed: !!failed }));
}
function describe(calls: Call[]) {
  return (
    actions(calls)
      .map(({ tool, args, failed }) =>
        [
          tool,
          args.amount,
          args.status,
          args.free === true ? "free" : undefined,
          failed ? "failed" : undefined,
        ]
          .filter((x) => x !== undefined)
          .join(" "),
      )
      .join(", ") || "no writes"
  );
}
export function loadFrames(root: string, run: string) {
  const rows = readFileSync(recordingPath(root, run), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Frame);
  if (
    rows.some(
      (f) =>
        f.format !== 1 ||
        !f.input?.payload ||
        !Array.isArray(f.calls) ||
        !f.rules,
    )
  )
    throw Error("Invalid recording");
  return rows;
}
export async function replay(run: string, frames: Frame[]) {
  const dir = mkdtempSync(join(tmpdir(), "halden-replay-"));
  const db = new HarnessStore(dir, dir);
  try {
    const rows = [];
    const payments = new Set<string>();
    const approvals = new Map<unknown, Data>();
    for (const f of frames) {
      const calls: Call[] = [];
      const pending = f.calls.slice();
      const issues = new Set<string>();
      const desk = new Desk(
        db,
        {
          // Historical recordings may lack a speculative order lookup.
          // Required reads are still matched strictly below.
          canPrefetchOrder: (id) =>
            pending.some(
              (c) => c.tool === "payments_get_order" && c.args.order_id === id,
            ),
          has: (tool) => tool === "helpdesk_note" && f.notes,
          requires: (_, ...fields) =>
            fields.includes("email") ? f.email : f.recipient,
          async call(tool, args = {}) {
            const data = snapshot(args);
            const current: Call = { tool, args: data };
            calls.push(current);
            const index = pending.findIndex(
              (c) => c.tool === tool && isDeepStrictEqual(c.args, data),
            );
            const match = index < 0 ? undefined : pending.splice(index, 1)[0];
            if (match?.failed) {
              current.failed = true;
              throw Error("Recorded failure");
            }
            if (match?.result) return match.result;
            if (reads.has(tool)) {
              issues.add("missing read " + tool);
              throw Error("Missing read");
            }
            issues.add("simulated new write " + tool);
            // Never fabricate an approval ID or stock response.
            if (
              tool === "teamchat_request_approval" ||
              tool === "payments_replacement"
            )
              throw Error("Unknown outcome");
            return {};
          },
        },
        run,
        f.rules,
        async () => {
          if (!f.condition) issues.add("no recorded model interpretation");
          return f.condition ?? "unclear";
        },
      );
      let result: Data = { status: "failed" };
      try {
        result = await desk.handle(f.input);
      } catch {
        if (!calls.some((c) => c.failed)) issues.add("incomplete decision");
      }
      for (const c of calls) {
        if (c.tool === "teamchat_request_approval" && !c.failed) {
          const response = f.calls.find(
            (a) => a.tool === c.tool && isDeepStrictEqual(a.args, c.args),
          )?.result;
          const id = response?.approval_id ?? response?.id;
          if (id) approvals.set(id, c.args);
        }
        if (
          c.failed ||
          !["payments_refund", "payments_credit"].includes(c.tool)
        )
          continue;
        const approval = approvals.get(f.input.payload.approval_id);
        const authorized =
          f.input.kind === "approval.decided" &&
          f.input.payload.decision === "approved" &&
          approval &&
          approval.amount === c.args.amount &&
          approval.ticket_id === c.args.ticket_id;
        if (Number(c.args.amount) > f.rules.approval && !authorized)
          issues.add("check approval before payout");
        const key = JSON.stringify([
          c.args.ticket_id,
          c.args.order_id,
          c.args.line_id,
        ]);
        if (payments.has(key)) issues.add("possible duplicate payout");
        payments.add(key);
      }
      const original = actions(f.calls),
        updated = actions(calls);
      for (const payment of original.filter(
        (a) =>
          !a.failed &&
          [
            "payments_refund",
            "payments_credit",
            "teamchat_request_approval",
          ].includes(a.tool),
      )) {
        const next = updated.find((a) => a.tool === payment.tool && !a.failed);
        if (!next) issues.add("removed " + payment.tool);
        else if (next.args.amount !== payment.args.amount)
          issues.add("amount changed " + payment.tool);
      }
      if (f.status === "failed") issues.add("recorded delivery failed");
      const changed =
        f.status !== result.status ||
        f.summary !== result.summary ||
        !isDeepStrictEqual(original, updated);
      rows.push({
        request: f.input.request_id,
        version: f.version,
        kind: f.input.kind,
        changed,
        issues: [...issues],
        before: f.status + " / " + describe(f.calls),
        after: String(result.status) + " / " + describe(calls),
      });
    }
    return rows;
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
