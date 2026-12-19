import { remainingMs } from "../deadline.js";
import type { OrderRecord } from "../types.js";
import { measured } from "../trace.js";
import { World, type connect, type Port } from "./world.js";

// A single multiplexed MCP connection per release. Never share a token
// across orders. Retire broken sessions without interrupting other users.
export function appSessions(open: typeof connect) {
  type Entry = {
    world: Promise<World>;
    port?: Port;
    users: number;
    timer?: NodeJS.Timeout;
  };
  const entries = new Map<string, Entry>();
  return async function use<T>(
    order: OrderRecord,
    fn: (world: World) => Promise<T>,
  ) {
    const id = order.order_id;
    let entry = entries.get(id);
    if (!entry) {
      const fresh: Entry = {
        users: 0,
        world: measured("connection", "app", {}, () => open(order, "app"))
          .catch((error) => {
            if (
              (remainingMs() ?? Infinity) < 4000 ||
              !/fetch failed|timed out|timeout|ECONN|socket/i.test(
                String(error),
              )
            )
              throw error;
            return measured("connection", "app", {}, () => open(order, "app"));
          })
          .then(async (port) => {
            fresh.port = port;
            return new World(
              port,
              await measured("world", "listTools", {}, () => port.listTools()),
            );
          }),
      };
      entry = fresh;
      entries.set(id, entry);
    }
    const current = entry;
    clearTimeout(current.timer);
    current.users++;
    const retire = () => {
      if (entries.get(id) === current) entries.delete(id);
      if (!current.users) void current.port?.close().catch(() => {});
    };
    try {
      return await fn(await current.world);
    } catch (error) {
      if (entries.get(id) === current) entries.delete(id);
      throw error;
    } finally {
      if (--current.users === 0) {
        if (entries.get(id) !== current) retire();
        else current.timer = setTimeout(retire, 90000).unref();
      }
    }
  };
}
