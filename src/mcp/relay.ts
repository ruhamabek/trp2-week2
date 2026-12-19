import {retryDelay, transient, expired} from "../retry.js";
import { deliveryLimit, withinDelivery, remainingMs } from "../deadline.js";
import { createHash } from "node:crypto";
import { inRun, logEvent, measured } from "../trace.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { setTimeout as delay } from "node:timers/promises";
import {
  createFrontDoorMcpServer,
  type FrontDoorHandlers,
} from "./front-door.js";
import type { HarnessConfig } from "../config.js";
import type { HarnessStore } from "../store/db.js";

type Fields = Record<string, unknown>;
function object(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : {};
}

function stringField(v: unknown) {
  return typeof v === "string" && v ? v : undefined;
}

export function progressArgs(fields: string[], run_id: string, data: Fields) {
  const event = { type: "progress", data };
  if (fields.includes("event")) return { run_id, event };
  if (fields.includes("body")) return { run_id, body: event };
  if (fields.includes("webhook_id")) {
    const webhook_id = createHash("sha256")
      .update(JSON.stringify([run_id, data.order_id, data.version, data.stage]))
      .digest("hex");
    return { run_id, webhook_id, ...event };
  }
  return { run_id, ...event };
}

function withMessage<T>(
  item: Fields,
  config: HarnessConfig,
  store: HarnessStore,
  fn: () => Promise<T>,
) {
  const payload = object(item.payload ?? item.request);
  const args = object(
    item.arguments ??
      item.args ??
      item.input ??
      payload.arguments ??
      payload.args ??
      payload.input ??
      item.payload,
  );
  const envelope = object(
    item.webhook ?? item.body ?? payload.body ?? payload.webhook ?? payload,
  );
  const data = object(args.payload ?? envelope.data);
  const product = stringField(
    args.product_id ?? item.product_id ?? payload.product_id,
  );
  const order =
    typeof args.order_id === "string"
      ? store.getOrder(store.localOrderId(args.order_id))
      : null;
  const run =
    stringField(
      args.run_id ?? item.run_id ?? payload.run_id ?? envelope.run_id,
    ) ??
    order?.run_id ??
    (product ? store.getLatestOrderForProduct(product)?.run_id : undefined) ??
    "unassigned";
  const tool = String(
    item.tool ?? item.tool_name ?? payload.tool ?? payload.name ?? item.kind,
  );
  return inRun(
    config.workdir,
    run,
    {
      ...data,
      ...args,
      message_id: item.message_id,
      kind: args.kind ?? envelope.type ?? item.kind,
    },
    async () => {
      logEvent("endpoint.called", tool);
      try {
        return await fn();
      } catch (error) {
        logEvent("endpoint.failed", tool);
        throw error;
      }
    },
  );
}

export async function dispatchRelay(
  item: Fields,
  config: HarnessConfig,
  store: HarnessStore,
  handlers: FrontDoorHandlers,
) {
  const payload = object(item.payload ?? item.request);
  if (item.kind === "probe") {
    const live = store.liveOrder(
      stringField(item.product_id ?? payload.product_id),
      stringField(item.run_id ?? payload.run_id),
    );
    return {
      ok: !!live,
      status: live ? 200 : 503,
      body: { ok: !!live, version: live?.release?.version },
    };
  }
  if (item.kind === "webhook") {
    const envelope = object(
      item.webhook ??
        item.body ??
        payload.body ??
        payload.webhook ??
        item.payload ??
        item.request,
    );
    const run = stringField(item.run_id ?? payload.run_id ?? envelope.run_id);
    const product = stringField(
      item.product_id ?? payload.product_id ?? envelope.product_id,
    );
    if (!run && !product) throw Error("Webhook has no destination");
    const order = store.liveOrder(product, run);
    if (
      !order ||
      typeof envelope.type !== "string" || !envelope.type.trim() ||
      (config.registeredHarnesses.includes("halden-wednesday") && !["approval.decided", "refund.settled"].includes(envelope.type))
    )
      throw Error("Unhandled webhook");
    const data = object(envelope.data);
    const id = String(
      envelope.event_id ??
        data.event_id ??
        item.webhook_id ??
        payload.webhook_id ??
        item.message_id,
    );
    const eventKey = JSON.stringify(["event", order.run_id, envelope.type, id]);
    return store.runWebhookOnce(eventKey, async () => {
      const input = {
        product_id: order.product_id,
        request_id: "webhook:" + id,
        kind: String(envelope.type),
        virtual_now: String(
          envelope.timestamp ?? item.virtual_now ?? order.virtual_now,
        ),
        payload: data,
      };
      if (handlers.inbox) {
        handlers.inbox.enqueue(eventKey, order.run_id, input);
        return { ok: true, status: 200, body: { ok: true } };
      }
      const result = await handlers.onDeliver(input);
      if (result.status === "rejected") throw Error("Webhook rejected");
      return { ok: true, status: 200, body: { ok: true } };
    });
  }
  const name =
    item.kind === "health"
      ? "describe"
      : (item.tool ?? item.tool_name ?? payload.tool ?? payload.name);
  if (
    typeof name !== "string" ||
    !["describe", "submit_order", "order_status", "deliver"].includes(name)
  )
    throw Error("Unsupported relay item");
  const args = object(
    item.arguments ??
      item.args ??
      item.input ??
      payload.arguments ??
      payload.args ??
      payload.input ??
      item.payload,
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  const local = new Client({ name: "factory-relay", version: "1.0.0" });
  const server = createFrontDoorMcpServer(
    config,
    store,
    handlers,
    "relay:" + item.message_id,
  );
  try {
    await server.connect(a);
    await local.connect(b);
    const invoke = () =>
      local.callTool(
        {
          name,
          arguments: name === "describe" ? {} : args,
        },
        undefined,
        name === "deliver" ? { timeout: remainingMs() } : undefined,
      );
    const result = await (name === "deliver"
      ? withinDelivery(deliveryLimit(item), invoke)
      : invoke());
    if (result.isError || !result.structuredContent)
      throw Error("Factory tool failed");
    return object(result.structuredContent);
  } finally {
    await Promise.allSettled([local.close(), server.close()]);
  }
}

// A stale connection must not consume the whole 10s order deadline.
export function relayTimeout(name: string) {
  if (name === "endpoint_inbox_next") return 12000;
  if (name === "endpoint_inbox_ack") return 6000;
  return 10000;
}

function transientTransport(error: unknown) {
  const cause = object(object(error).cause);
  const code = cause.code ?? object(error).code;
  return transient(error) || [
    "ECONNRESET",
    "EPIPE",
    "UND_ERR_SOCKET",
    "EAI_AGAIN",
    "ETIMEDOUT",
    "UND_ERR_CONNECT_TIMEOUT",
    "-32001", // MCP request timeout
  ].includes(String(code));
}

export type Call = (
  name: string,
  args: Fields,
  timeout?: number,
) => Promise<Fields>;
export async function poll(
  call: Call,
  fields: string[],
  dispatch: (item: Fields) => Promise<Fields>,
  trace?: { config: HarnessConfig; store: HarnessStore },
  pending?: Set<Promise<void>>,
) {
  const next = await call("endpoint_inbox_next", { wait_s: 3 });
  const item = object(next.item ?? next.message ?? next);
  const message_id = item.message_id;
  if (typeof message_id !== "string" || !message_id) {
    if (
      Object.keys(next).length &&
      !("item" in next || "message" in next || next.empty || next.timeout)
    )
      throw new Error("Unknown inbox envelope");
    return;
  }
  let proceed!: () => void;
  const acknowledgedItem = new Promise<void>((resolve) => {
    proceed = resolve;
  });
  const handle = async () => {
    const received = Date.now();
    const sent = Number(item.sent_wall_ms);
    const age = Number.isFinite(sent) ? received - sent : undefined;
    const tool = item.tool ?? item.tool_name ?? object(item.payload).tool;
    const order = tool === "submit_order";
    const end = order
      ? (sent > 0 ? Math.min(sent, received) : received) + 9700
      : tool === "deliver"
        ? deliveryLimit(item, received)
        : received + 30000;
    const budget = (limit: number) =>
      Math.max(1, Math.min(limit, end - Date.now()));
    const acknowledge = (retry = false) =>
      measured("relay", "endpoint_inbox_ack", {}, () =>
        call(
          "endpoint_inbox_ack",
          { message_id },
          budget(
            order ? (retry ? 2000 : 4000) : relayTimeout("endpoint_inbox_ack"),
          ),
        ),
      );
    try {
      await acknowledge();
    } catch (error) {
      // Retry only the receipt for this message, before any order dispatch.
      if (
        (!order && tool !== "deliver" && item.kind !== "webhook") ||
        !transientTransport(error) ||
        end - Date.now() < 3000
      )
        throw error;
      const wait = retryDelay(0,(error as {retryAfter?:string}).retryAfter);
      if (end-Date.now() < wait+2000) throw error;
      await delay(wait);
      await acknowledge(true);
    }
    const acknowledged = Date.now();
    proceed();
    const reply: Fields = { message_id };
    const field = fields.find((x) =>
      ["output", "result", "response", "body"].includes(x),
    );
    if (!field) throw Error("Unknown reply format");
    try {
      reply[field] = await dispatch(
        item.sent_wall_ms == null ? { ...item, sent_wall_ms: received } : item,
      );
      if (fields.includes("ok")) reply.ok = true;
    } catch {
      console.warn("[relay] Unsupported item or Factory tool error");
      if (!fields.includes("error")) throw Error("Cannot send error");
      reply.error = { code: "tool_error" };
      if (fields.includes("ok")) reply.ok = false;
    }
    const ready = Date.now();
    const label = [
      "describe",
      "order_status",
      "submit_order",
      "deliver",
    ].includes(String(tool))
      ? tool
      : "message";
    const timing = {
      ageMs: age,
      ackMs: acknowledged - received,
      handlerMs: ready - acknowledged,
    };
    let receipt: Fields;
    try {
      receipt = await measured("relay", "endpoint_reply", {}, () =>
        call("endpoint_reply", reply, budget(relayTimeout("endpoint_reply"))),
      );
    } catch (error) {
      const transient = transientTransport(error);
      console.warn("[relay] reply failed", label, timing, { transient });
      // Repeat only the same envelope on a transport failure, never the tool action.
      const wait = retryDelay(0,(error as {retryAfter?:string}).retryAfter);
      if (!transient || end - Date.now() < wait+500) throw error;
      await delay(wait);
      receipt = await measured("relay", "endpoint_reply", {}, () =>
        call("endpoint_reply", reply, budget(relayTimeout("endpoint_reply"))),
      );
    }
    if (receipt.status === "expired" || receipt.status === "unknown")
      throw Error("Relay reply not accepted");
    logEvent(
      reply.error ? "endpoint.failed" : "endpoint.answered",
      String(label === "message" ? item.kind : label),
      {},
      { ...object(reply[field]), durationMs: Date.now() - received },
    );
    console.log("[relay] Reply sent", label, {
      ...timing,
      replyMs: Date.now() - ready,
    });
  };
  const task = trace
    ? withMessage(item, trace.config, trace.store, handle)
    : handle();
  if (!pending) return task;
  // Only one long poll. Resume it after ACK while slow world calls finish.
  const worker = task
    .catch(() => console.warn("[relay] Message processing failed"))
    .finally(() => pending.delete(worker));
  pending.add(worker);
  await Promise.race([acknowledgedItem, task]);
  // Cap queued envelopes separately from the active Wednesday app calls.
  if (pending.size >= 48) await Promise.race(pending);
}

export function startRelay(
  config: HarnessConfig,
  store: HarnessStore,
  handlers: FrontDoorHandlers,
) {
  const key = process.env.SIMHOURS_RELAY_KEY?.trim();
  if (!key?.startsWith("swrelay.v1."))
    throw Error("Set SIMHOURS_RELAY_KEY in .env to your Relay endpoint key.");
  const stop = new AbortController();
  let client: Client | undefined;
  async function run() {
    const retiring = new Set<Promise<void>>();
    let failures = 0;
    let backoff = 0;
    while (!stop.signal.aborted) {
      const remote = new Client({ name: "sapphire-factory", version: "1.0.0" });
      client = remote;
      let stage = "connect";
      let retryAfter: string | null = null;
      let unauthorized = false;
      const pending = new Set<Promise<void>>();
      try {
        await remote.connect(
          new StreamableHTTPClientTransport(
            new URL("https://simhours.10academy.org/api/mcp/relay"),
            {
              fetch: async (url, init) => {
                if (unauthorized) throw Error("HTTP 401");
                const res = await fetch(url, init);
                if (res.status === 401) unauthorized = true;
                if (!res.ok) retryAfter = res.headers.get("retry-after");
                return res;
              },
              requestInit: {
                headers: { Authorization: "Bearer " + key },
                redirect: "error",
              },
            },
          ),
          { timeout: 9000 },
        );
        stage = "tools/list";
        const { tools } = await remote.listTools(undefined, { timeout: 9000 });
        const fields = Object.keys(
          tools.find((t) => t.name === "endpoint_reply")?.inputSchema
            .properties ?? {},
        );
        if (
          ![
            "endpoint_inbox_next",
            "endpoint_inbox_ack",
            "endpoint_reply",
          ].every((n) => tools.some((t) => t.name === n)) ||
          !fields.some((x) =>
            ["output", "result", "response", "body"].includes(x),
          )
        ) {
          console.error(
            "[relay] Unsupported tool schema. Reply fields:",
            fields,
          );
          process.exitCode = 1;
          return;
        }
        const call: Call = async (name, args, timeout) => {
          stage = name;
          const response = await remote.callTool(
            { name, arguments: args },
            undefined,
            { timeout: timeout ?? relayTimeout(name) },
          ).catch(error => { throw Object.assign(error, {retryAfter}); });
          if (response.isError) {
            const detail = JSON.stringify(response.content);
            if (name === "endpoint_inbox_next" && expired(detail)) unauthorized = true;
            throw Error(transient(detail) ? "Relay 503" : "Relay tool failed");
          }
          if (response.structuredContent)
            return object(response.structuredContent);
          const text = Array.isArray(response.content)
            ? response.content[0]?.text
            : null;
          return object(JSON.parse(text || "{}"));
        };
        const progress = tools.find((t) => t.name === "run_webhook_send");
        if (progress && handlers.setProgress) {
          const props = Object.keys(progress.inputSchema.properties ?? {});
          handlers.setProgress(async (run, data) => {
            const response = await measured(
              "relay",
              "run_webhook_send",
              data,
              () =>
                remote.callTool({
                  name: "run_webhook_send",
                  arguments: progressArgs(props, run, data),
                }),
            );
            if (response.isError) throw Error("Progress rejected");
          });
        }
        console.log("[relay] Connected. Polling Sim Hours.");
        while (!stop.signal.aborted) {
          const started = Date.now();
          await poll(
            call,
            fields,
            (item) => dispatchRelay(item, config, store, handlers),
            { config, store },
            config.registeredHarnesses.includes("halden-wednesday")
              ? pending
              : undefined,
          );
          failures = 0;
          retryAfter = null;
          // Respect 600 polls/min without sleeping after a long poll.
          const remaining = 110 - (Date.now() - started);
          if (remaining > 0) await delay(remaining);
        }
      } catch (error) {
        if (unauthorized || (stage === "connect" && expired(error))) {
          console.error("[relay] Authentication rejected. Check relay key before restarting.");
          process.exitCode = 1;
          return;
        }
        backoff = retryDelay(failures++,retryAfter);
        if (!stop.signal.aborted)
          console.warn(
            "[relay] Failed at",
            stage,
            "retrying in",
            backoff / 1000,
            "seconds",
          );
      } finally {
        // Keep the old client available to its outstanding replies while
        // the next connection starts polling. Drain all sessions on shutdown.
        const drain = Promise.allSettled(pending)
          .then(() => remote.close())
          .catch(() => {})
          .finally(() => retiring.delete(drain));
        retiring.add(drain);
        if (stop.signal.aborted || process.exitCode === 1)
          await Promise.allSettled(retiring);
      }
      await delay(backoff, undefined, { signal: stop.signal }).catch(() => {});

    }
    await Promise.allSettled(retiring);
  }
  const done = run();
  return {
    mode: "relay" as const,
    close: async () => {
      stop.abort();
      await client?.close();
      await done;
      await handlers.inbox?.close();
    },
  };
}
