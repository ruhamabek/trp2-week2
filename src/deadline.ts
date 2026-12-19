import { AsyncLocalStorage } from "node:async_hooks";
const limits = new AsyncLocalStorage<number>();

// Reserve time for endpoint_reply. Use the rehearsal budget only if the
// platform supplies no absolute deadline or duration.
export function deliveryLimit(item: Record<string, unknown>, now = Date.now()) {
  const sent = Number(item.sent_wall_ms);
  const start = sent > 0 ? Math.min(sent, now) : now;
  const absolute =
    item.deadline_wall_ms ??
    item.deadline_at_ms ??
    item.deadline_at ??
    item.deadline;
  const at = Number(absolute) || Date.parse(String(absolute));
  const duration = Number(item.timeout_ms ?? item.deadline_ms);
  const end =
    at > 1e12
      ? at
      : at > 1e9
        ? at * 1000
        : duration > 1e12
          ? duration
          : start + (duration > 0 ? duration : 120000);
  const remaining = end - now;
  if (remaining <= 0) throw Error("Delivery deadline expired");
  return end - Math.min(3000, Math.floor(remaining / 10));
}
export function withinDelivery<T>(end: number, fn: () => T) {
  return limits.run(end, fn);
}
export function remainingMs() {
  const end = limits.getStore();
  if (end === undefined) return undefined;
  const ms = end - Date.now();
  if (ms <= 0) throw Error("Delivery deadline expired");
  return ms;
}
