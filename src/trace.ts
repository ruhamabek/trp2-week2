import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

type Fields = Record<string, unknown>;
type Scope = { root: string; run: string; context: Fields };
const scope = new AsyncLocalStorage<Scope>();
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 16);
export function safeId(value: string) {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value) &&
    !/^(whsec_|AIza|sk-|nvapi-|swrelay|gh[pousr]_)/i.test(value)
    ? value
    : "ref-" + hash(value);
}
// Only project known scalar fields. Never stringify tool input, responses or errors.
function select(data: Fields) {
  const out: Fields = {};
  for (const key of [
    "ticket_id",
    "request_id",
    "order_id",
    "approval_id",
    "refund_id",
    "line_id",
    "product_id",
    "persona_id",
    "message_id",
    "policy_id",
  ]) {
    const value = data[key];
    if (typeof value === "string") out[key] = safeId(value);
  }
  for (const key of [
    "amount",
    "amount_cents",
    "days",
    "durationMs",
    "attempt",
    "count",
    "free",
    "accepted",
    "ok",
    "replayed",
    "found",
    "out_of_stock",
  ]) {
    const value = data[key];
    if (typeof value === "boolean" || Number.isFinite(value)) out[key] = value;
  }
  for (const key of [
    "version",
    "served_by_version",
    "kind",
    "status",
    "state",
    "decision",
    "stage",
    "type",
    "channel",
    "mode",
    "role",
  ]) {
    const value = data[key];
    if (
      typeof value === "string" &&
      /^[a-zA-Z0-9_.-]{1,36}$/.test(value) &&
      !/^(whsec|swrelay|sk-|nvapi|AIza)/i.test(value)
    )
      out[key] = value;
  }
  if (typeof data.idempotency_key === "string")
    out.action = hash(data.idempotency_key);
  const rules = String(data.reason ?? data.summary ?? "").match(
    /\bR(?:1[0-2]|[1-9])\b/g,
  );
  if (rules) out.rules = [...new Set(rules)];
  return out;
}
export function inRun<T>(
  root: string,
  run: string,
  context: Fields,
  fn: () => T,
) {
  return scope.run({ root, run: safeId(run), context: select(context) }, fn);
}
export function logEvent(
  event: string,
  tool: string,
  details: Fields = {},
  result: Fields = {},
) {
  const s = scope.getStore();
  if (!s) return;
  try {
    const dir = join(s.root, "traces");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const row = {
      at: new Date().toISOString(),
      run: s.run,
      event,
      tool: safeId(tool),
      ...s.context,
      args: select(details),
      result: select(result),
    };
    appendFileSync(join(dir, s.run + ".jsonl"), JSON.stringify(row) + "\n", {
      mode: 0o600,
    });
    const { ticket_id, approval_id } = row.args;
    console.log(
      "[trace]",
      s.run,
      event,
      row.tool,
      ticket_id ?? approval_id ?? s.context.ticket_id ?? "",
      row.result.status ?? row.result.state ?? "",
      row.args.amount ?? row.args.amount_cents ?? "",
      row.result.durationMs === undefined ? "" : row.result.durationMs + "ms",
    );
  } catch {
    console.warn("[trace] Local trace unavailable");
  }
}
export async function measured<T>(
  category: string,
  name: string,
  args: Fields,
  action: () => Promise<T>,
) {
  const started = performance.now();
  logEvent(category + ".called", name, args);
  try {
    const value = await action();
    const out = value && typeof value === "object" ? (value as Fields) : {};
    logEvent(category + ".returned", name, args, {
      ...out,
      durationMs: Math.round(performance.now() - started),
    });
    return value;
  } catch (error) {
    logEvent(category + ".failed", name, args, {
      durationMs: Math.round(performance.now() - started),
    });
    throw error;
  }
}
