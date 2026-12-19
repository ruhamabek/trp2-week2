import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import { safeId } from "./trace.js";
import { pathToFileURL } from "node:url";

export function summarize(file: string) {
  const rows = readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const events = (name: string) => rows.filter((x) => x.event === name);
  const services = events("world.returned");
  const unique = (tool: string) =>
    new Map(
      services
        .filter((x) => x.tool === tool)
        .map((x, i) => [x.args.action ?? i, x]),
    ).values();
  const count = (tool: string) => Array.from(unique(tool)).length;
  const total = (tool: string) =>
    Array.from(unique(tool)).reduce(
      (s, x) => s + (x.args.amount ?? x.args.amount_cents ?? 0),
      0,
    );
  return {
    run: rows[0]?.run,
    received: events("endpoint.called").length,
    answered: events("endpoint.answered").length,
    orders: events("endpoint.called").filter((x) => x.tool === "submit_order")
      .length,
    releases: services
      .filter((x) =>
        ["mark_build_complete", "report_change_live"].includes(x.tool),
      )
      .map((x) => x.args.version),
    worldCalls: events("world.called").length,
    refunds: count("payments_refund"),
    refundCents: total("payments_refund"),
    credits: count("payments_credit"),
    creditCents: total("payments_credit"),
    approvalsRequested: count("teamchat_request_approval"),
    escalations: services.filter(
      (x) =>
        x.tool === "helpdesk_set_status" && x.args.status === "with_person",
    ).length,
    cacheHits: events("duplicate").length,
    failedAttempts: rows
      .filter((x) => x.event.endsWith(".failed"))
      .map((x) => ({
        at: x.at,
        tool: x.tool,
        ticket: x.ticket_id ?? x.args.ticket_id,
      })),
    timeline: rows,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const dir = join(loadConfig().workdir, "traces");
  const id = process.argv[2];
  const files = existsSync(dir) ? readdirSync(dir) : [];
  const file = id
    ? safeId(id) + ".jsonl"
    : files
        .filter((f) => f.endsWith(".jsonl") && f !== "unassigned.jsonl")
        .sort(
          (a, b) =>
            statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs,
        )[0];
  if (!file || !files.includes(file)) {
    console.error("No matching run trace yet. Check for a Relay submit_order.");
    process.exitCode = 1;
  } else {
    const { timeline, ...totals } = summarize(join(dir, file));
    console.log(JSON.stringify(totals, null, 2));
    const ticket = process.argv[3];
    if (ticket) {
      const matching = timeline.filter(
        (r) => r.ticket_id === ticket || r.args.ticket_id === ticket,
      );
      const approvals = new Set(
        matching.map((r) => r.result.approval_id).filter(Boolean),
      );
      const refunds = new Set(
        matching.map((r) => r.result.refund_id).filter(Boolean),
      );
      const messages = new Set(
        timeline
          .filter(
            (r) =>
              matching.includes(r) ||
              approvals.has(r.approval_id) ||
              refunds.has(r.refund_id),
          )
          .map((r) => r.message_id)
          .filter(Boolean),
      );
      for (const row of timeline)
        if (matching.includes(row) || messages.has(row.message_id))
          console.log(JSON.stringify(row));
    }
  }
}
