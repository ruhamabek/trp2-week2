import { remainingMs } from "../deadline.js";
import { measured } from "../trace.js";
import { Ajv } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import { WorldMcpClient, type WorldToolDescriptor } from "../world/client.js";
import type { OrderRecord } from "../types.js";
import { setTimeout as wait } from "node:timers/promises";
export type Data = Record<string, unknown>;
export function obj(v: unknown): Data {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Data) : {};
}
export function list(v: unknown): Data[] {
  return Array.isArray(v) ? v.map(obj) : [];
}
export function str(v: unknown) {
  return typeof v === "string" ? v.trim() : "";
}
// Unwrap transport fields only. Never parse a ticket's text as a second tool result.
export function unpack(raw: unknown): Data {
  for (let depth = 0; depth < 6; depth++) {
    if (Array.isArray(raw)) return { items: raw };
    if (typeof raw === "string") {
      if (/^\s*[\[{]/.test(raw)) {
        try {
          raw = JSON.parse(raw);
          continue;
        } catch {}
      }
      return { text: raw };
    }
    const d = obj(raw);
    if (
      d.error ||
      d.ok === false ||
      d.success === false ||
      d.status === "error"
    )
      throw Error(JSON.stringify(d.error ?? d.code ?? "tool failed"));
    if (
      [
        "ticket",
        "order",
        "lines",
        "orders",
        "people",
        "personas",
        "pages",
        "approval_id",
        "refund_id",
        "count",
        "answer",
        "text",
        "body",
      ].some((k) => k in d) &&
      d.result === undefined
    )
      return d;
    const next =
      d.result ??
      d.data ??
      d.output ??
      d.structuredContent ??
      d.response ??
      d.value ??
      d.payload ??
      d.observation ??
      d.tool_result ??
      d.body;
    if (next == null) return d;
    raw = next;
  }
  throw Error("Nested world response");
}
export function records(value: unknown, key: string): Data[] {
  if (Array.isArray(value)) return list(value);
  return Object.entries(obj(value)).map(([id, row]) => ({
    ...obj(row),
    [key]: obj(row)[key] ?? obj(row).id ?? id,
  }));
}
export function normalizeResult(name: string, raw: unknown): Data {
  // Some MCP servers wrap a specific stock refusal inside a generic error.
  if (name === "payments_replacement") {
    // MCP errors may carry a serialized service result inside data/error.
    // Only inspect envelope fields, never a free-text description.
    function refused(value: unknown, depth = 0): boolean {
      if (depth > 7) return false;
      if (value === "out_of_stock") return true;
      if (typeof value === "string" && /^\s*[{"]/.test(value)) {
        try {
          return refused(JSON.parse(value), depth + 1);
        } catch {
          return false;
        }
      }
      const v = obj(value);
      if (v.ok === true || v.success === true || v.status === "ok")
        return false;
      return (
        v.out_of_stock === true ||
        v.code === "out_of_stock" ||
        v.status === "out_of_stock" ||
        [
          "error",
          "result",
          "data",
          "structuredContent",
          "details",
          "error_code",
        ].some((key) => v[key] != null && refused(v[key], depth + 1))
      );
    }
    if (refused(raw)) return { out_of_stock: true };
  }
  const data = unpack(raw);
  if (name === "view" && data.view) return obj(data.view);
  if (name === "payments_get_order") {
    const order = { ...data, ...obj(data.order) };
    if (order.lines !== undefined) {
      const lines = records(order.lines, "line_id").map((l) => {
        const parts = l.kit_parts ?? l.parts;
        if (parts != null) l.kit_parts = records(parts, "part_id");
        return l;
      });
      return data.order
        ? { ...data, order: { ...order, lines } }
        : { ...order, lines };
    }
  }
  return data;
}
export type Port = Pick<WorldMcpClient, "listTools" | "callTool" | "close">;
export async function connect(
  order: OrderRecord,
  role: "factory" | "app",
): Promise<Port> {
  const url = new URL(order.world.mcp_url);
  if (
    url.origin !== "https://simhours.10academy.org" ||
    url.username ||
    url.password
  )
    throw Error("Unexpected world origin");
  const client = new WorldMcpClient(
    url.href,
    role === "app" ? order.world.app_token : order.world.factory_token,
  );
  await client.open();
  return client;
}
const aliases: Record<string, string[]> = {
  person_id: ["persona_id"],
  person: ["persona_id"],
  order_number: ["order_id"],
  line: ["line_id"],
  order_line_id: ["line_id"],
  amount_cents: ["amount"],
  customer_id: ["customer"],
  recipient_id: ["customer"],
  recipient_email: ["email"],
  query: ["email", "customer"],
  lookback_days: ["days"],
  key: ["policy_id"],
  policy: ["policy_id"],
  line_item_id: ["line_id"],
  customer_email: ["email"],
  summary: ["reason"],
  message: ["text"],
  note: ["text"],
  body: ["text"],
  id: ["policy_id"],
  slug: ["policy_id"],
  page_id: ["policy_id"],
  is_free: ["free"],
  part_id: ["kit_part_id"],
  new_size: ["size"],
};

export class World {
  private validator = new Ajv({
    strict: false,
    validateFormats: false,
    addUsedSchema: false,
  });
  private modern = new Ajv2020({
    strict: false,
    validateFormats: false,
    addUsedSchema: false,
  });
  constructor(
    private port: Port,
    private tools: WorldToolDescriptor[],
  ) {}
  requires(name: string, ...fields: string[]) {
    const required = obj(
      this.tools.find((t) => t.name === name)?.inputSchema,
    ).required;
    return (
      Array.isArray(required) &&
      fields.some((field) => required.includes(field))
    );
  }
  has(name: string) {
    return this.tools.some((t) => t.name === name);
  }
  async call(name: string, values: Data = {}): Promise<Data> {
    const tool = this.tools.find((t) => t.name === name);
    if (!tool) throw Error("Unavailable tool " + name);
    const schema = obj(tool.inputSchema);
    const fields = Object.keys(obj(schema.properties));
    const args: Data = {};
    for (const key of fields.length ? fields : Object.keys(values)) {
      const source = [key, ...(aliases[key] ?? [])].find(
        (k) => values[k] !== undefined,
      );
      if (source) args[key] = values[source];
    }
    if (Array.isArray(schema.required))
      for (const key of schema.required) {
        if (args[String(key)] == null || args[String(key)] === "")
          throw Error("Missing " + name + "." + key);
      }
    if (values.idempotency_key && !args.idempotency_key)
      throw Error("No idempotency key for " + name);
    if (name === "payments_refund" || name === "payments_credit") {
      const amount = args.amount ?? args.amount_cents;
      if (
        typeof amount !== "number" ||
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        !(args.order_id || args.order_number) ||
        !args.idempotency_key
      )
        throw Error("Invalid payment arguments for " + name);
    }
    const validator = str(schema.$schema).includes("2020-12")
      ? this.modern
      : this.validator;
    if (!validator.validate(schema, args))
      throw Error("Invalid arguments for " + name);
    for (let trial = 0; ; trial++) {
      try {
        return await measured(
          "world",
          name,
          { ...args, ...obj(args.release), attempt: trial + 1 },
          async () => {
            remainingMs();
            const raw = await this.port.callTool(name, args).catch((error) => {
              // JSON-RPC errors can carry structured service results separately.
              if (name === "payments_replacement" && obj(error).data != null)
                return { ok: false, error: obj(error).data };
              throw error;
            });
            const result = normalizeResult(name, raw);
            if (
              [
                "payments_get_order",
                "helpdesk_get_ticket",
                "view",
                "policy_list",
                "helpdesk_customer_returns",
              ].includes(name)
            ) {
              const keys = Object.keys(obj(raw)).filter((k) =>
                /^[a-z_]{1,32}$/i.test(k),
              );
              console.log(
                "[Wednesday] response fields",
                name,
                keys.join(","),
                "->",
                Object.keys(result)
                  .filter((k) => /^[a-z_]{1,32}$/i.test(k))
                  .join(","),
              );
            }
            return result;
          },
        );
      } catch (error) {
        const message = String(error);
        if (
          name === "payments_get_order" &&
          /not_found|unknown order/i.test(message)
        )
          return { found: false };
        if (
          name === "payments_replacement" &&
          /^(?:Error: )?(?:World tool payments_replacement failed: )?"?out_of_stock"?$/i.test(
            message.trim(),
          )
        )
          return { out_of_stock: true };
        if (
          trial >=
            (name === "helpdesk_customer_returns" &&
            (remainingMs() ?? 0) > 10000
              ? 8
              : name === "helpdesk_get_ticket" ||
                  name === "helpdesk_note" ||
                  name === "helpdesk_customer_returns"
                ? 5
                : 2) ||
          !/unavailable|outage|timeout|timed out|temporar|fetch failed|ECONN|429|50[234]/i.test(
            message,
          )
        )
          throw Error("World call failed: " + name);
        const delay = Math.min(4000, 350 * 2 ** trial);
        if ((remainingMs() ?? Infinity) <= delay + 250)
          throw Error("Insufficient delivery time for retry");
        await wait(delay);
      }
    }
  }
}
