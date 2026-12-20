import type { DiscoveryResult } from "./discover.js";
import type { Mold } from "../types.js";

// Prefer the world's exact input envelopes over event names guessed by a model.
export function eventEvidence(discovery: DiscoveryResult, prior?: Mold | null) {
  const view = (discovery.viewData as any)?.view ?? {};
  const events = new Map<string, string>();
  for (const item of prior?.delivery_kinds ?? [])
    events.set(item.kind, item.description);
  for (const field of [
    "practice_examples",
    "delivery_kinds",
    "event_types",
    "deliveries",
  ]) {
    if (!Array.isArray(view[field])) continue;
    for (const entry of view[field]) {
      const kind = typeof entry === "string" ? entry : entry?.kind;
      if (
        typeof kind === "string" &&
        /^[a-z][\w.-]*$/i.test(kind) &&
        !["new_product", "change", "submit_order"].includes(kind)
      )
        events.set(kind, JSON.stringify(entry).slice(0, 700));
    }
  }
  for (const { answer } of discovery.conversations) {
    for (const [kind] of answer.matchAll(
      /\b(?:ticket|schedule|approval|refund)\.[a-z][\w]*\b/g,
    ))
      if (!events.has(kind)) events.set(kind, "Named in stakeholder answer");
  }
  const tools = new Set(discovery.tools.map((t) => t.name));
  if (
    tools.has("kitchen_file_packing_report") &&
    !events.has("schedule.packing_report")
  )
    events.set(
      "schedule.packing_report",
      "Weekly packing report. Read week or derive it from virtual_now.",
    );
  for (const [tool, event] of [
    ["teamchat_request_approval", "approval.decided"],
    ["payments_refund", "refund.settled"],
  ]) {
    if (tools.has("subscription_skip") && tools.has(tool) && !events.has(event))
      events.set(
        event,
        "Webhook from " + tool + ". Correlate to persisted actions.",
      );
  }
  const contractDefault =
    tools.has("helpdesk_get_ticket") &&
    (!events.size ||
      (tools.has("subscription_skip") && !events.has("ticket.created")));
  if (contractDefault)
    events.set(
      "ticket.created",
      "Factory contract default: ticket_id, order_id. Read helpdesk_get_ticket before deciding. Use ticket_id for deduplication.",
    );
  if (
    (contractDefault || events.has("ticket.created")) &&
    tools.has("teamchat_post") &&
    ![...events.keys()].some((k) => k.startsWith("schedule."))
  )
    events.set(
      "schedule.daily_summary",
      "Factory contract scheduled job. Use virtual day if job lacks date. Return handled summary, make no external write without instructions.",
    );
  return events;
}
