import {logEvent} from "../trace.js";
import { referenceCheck } from "../security/reference-check.js";
import crypto from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { HarnessConfig } from "../config.js";
import { verifySimHoursRequest } from "../security/auth.js";
import type { HarnessStore } from "../store/db.js";
import type {
  DeliverInput,
  DeliverResult,
  OrderRecord,
  SubmitOrderInput,
} from "../types.js";

export interface FrontDoorHandlers {
  setProgress?: (send:(run:string,data:Record<string,unknown>)=>Promise<void>)=>void;
  scopeOrders?: boolean;
  inbox?: ReturnType<typeof import("../wednesday/inbox.js").eventInbox>;
  onOrderAccepted: (order: OrderRecord, publicId?:string) => void;
  onDeliver: (input: DeliverInput) => Promise<DeliverResult>;
  getHealthInfo?: () => Record<string, unknown>;
}

function deriveProductId(input: SubmitOrderInput): string {
  if (input.product_id && input.product_id.trim()) {
    return input.product_id.trim();
  }
  const slug = input.client_name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "product";
  const suffix = crypto
    .createHash("sha256")
    .update(`${input.run_id}:${input.client_name}`)
    .digest("hex")
    .slice(0, 8);
  return `${slug}-${suffix}`;
}

async function readRawBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function formatToolResult<T extends Record<string, unknown>>(data: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

export function createFrontDoorMcpServer(
  config: HarnessConfig,
  store: HarnessStore,
  handlers: FrontDoorHandlers,
  webhookId?: string,
): McpServer {
  async function once(action: () => Promise<ReturnType<typeof formatToolResult>>) {
    if (!webhookId) return action();
    return formatToolResult(await store.runWebhookOnce(webhookId, async () => (await action()).structuredContent));
  }

  const server = new McpServer({
    name: config.harnessName,
    version: config.harnessVersion,
  });

  server.registerTool(
    "describe",
    {
      description: "Describe the delivery harness capabilities and Factory contract version.",
      inputSchema: {},
    },
    async () => once(async () => {
      return formatToolResult({
        contract_version: "1",
        name: config.harnessName,
        version: config.harnessVersion,
        repo_url: config.repoUrl,
        harnesses: config.registeredHarnesses,
        models: config.registeredModels,
      });
    }),
  );

  server.registerTool(
    "submit_order",
    {
      description: "Accept a new_product or change order and process it in the background.",
      inputSchema: {
        order_id: z.string(),
        run_id: z.string(),
        kind: z.enum(["new_product", "change"]),
        product_id: z.string().optional(),
        client_name: z.string(),
        request_text: z.string(),
        world: z.object({
          mcp_url: z.string(),
          factory_token: z.string(),
          app_token: z.string(),
          expires_at: z.string().optional(),
        }),
        virtual_now: z.string(),
        model_gateway: z.record(z.unknown()).optional(),
      },
    },
    async (rawArgs) => once(async () => {
      const args = rawArgs as SubmitOrderInput;
      if (args.kind === "change" && !args.product_id) {
        return formatToolResult({
          accepted: false,
          product_id: "",
          message: "product_id is required for kind='change'",
        });
      }

      const localId=handlers.scopeOrders?store.localOrderId(args.order_id,args.run_id):args.order_id;
      const existing = store.getOrder(localId);
      if (existing) {
        logEvent("duplicate","submit_order");
        return formatToolResult({
          accepted: true,
          product_id: existing.product_id,
          message: "Order accepted",
        });
      }

      const productId = deriveProductId(args);
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(productId))
        return formatToolResult({accepted:false,product_id:"",message:"Invalid product ID"});
      const now = new Date().toISOString();
      const record: OrderRecord = {
        order_id: localId,
        run_id: args.run_id,
        kind: args.kind,
        product_id: productId,
        client_name: args.client_name,
        request_text: args.request_text,
        world: args.world,
        virtual_now: args.virtual_now,
        model_gateway: args.model_gateway,
        state: "queued",
        stage: "queued",
        note: "Order accepted and queued",
        release: null,
        created_at: now,
        updated_at: now,
      };

      const { inserted, record: saved } = store.upsertOrder(record);
      if (inserted) {
        queueMicrotask(() => {
          handlers.onOrderAccepted(saved,args.order_id);
        });
      }

      return formatToolResult({
        accepted: true,
        product_id: saved.product_id,
        message: "Order accepted",
      });
    }),
  );

  server.registerTool(
    "order_status",
    {
      description: "Check current state, stage, note, and release record of an order.",
      inputSchema: {
        order_id: z.string(),
      },
    },
    async ({ order_id }) => once(async () => {
      const order = store.getOrder(handlers.scopeOrders?store.localOrderId(order_id):order_id);
      if (!order) {
        return formatToolResult({
          state: "failed",
          stage: "unknown",
          note: `Unknown order_id: ${order_id}`,
        });
      }
      return formatToolResult({
        state: order.state,
        stage: order.stage,
        note: order.note,
        ...(order.release ? { release: order.release.version } : {}),
      });
    }),
  );

  server.registerTool(
    "deliver",
    {
      description: "Deliver a live request or event to the product's active version.",
      inputSchema: {
        product_id: z.string(),
        request_id: z.string(),
        kind: z.string(),
        virtual_now: z.string(),
        payload: z.record(z.unknown()),
      },
    },
    async (rawArgs) => once(async () => {
      const input = rawArgs as DeliverInput;
      const started = Date.now();
      const cached = store.getCachedDelivery(input.request_id,input.product_id,store.getLatestOrderForProduct(input.product_id)?.run_id??"unknown-run");
      if (cached) {
        logEvent("duplicate","deliver");
        const order = store.getLatestOrderForProduct(input.product_id);
        if (order) {
          store.appendDeliveryLog({
            timestamp: new Date().toISOString(),
            run_id: order.run_id,
            product_id: input.product_id,
            request_id: input.request_id,
            kind: input.kind,
            virtual_now: input.virtual_now,
            served_by_version: cached.served_by_version,
            status: cached.status,
            duration_ms: Date.now() - started,
            cached_repeat: true,
            summary: cached.summary,
          });
        }
        return formatToolResult(cached as unknown as Record<string, unknown>);
      }

      const run = store.getLatestOrderForProduct(input.product_id)?.run_id ?? "unknown-run";
      const result = await store.runWebhookOnce(JSON.stringify(["request",run,input.product_id,input.request_id]),
        async () => ({...await handlers.onDeliver(input)})) as unknown as Awaited<ReturnType<typeof handlers.onDeliver>>;
      const order = store.getLatestOrderForProduct(input.product_id);
      const isTransientError =
        result.status === "rejected" &&
        /^App worker HTTP 5\d\d:/.test(result.summary ?? "");
      if (!isTransientError) {
        store.saveDelivery({
          run_id: order?.run_id ?? "unknown-run",
          product_id: input.product_id,
          request_id: input.request_id,
          kind: input.kind,
          virtual_now: input.virtual_now,
          result,
          duration_ms: Date.now() - started,
        });
      } else {
        store.appendDeliveryLog({
          timestamp: new Date().toISOString(),
          run_id: order?.run_id ?? "unknown-run",
          product_id: input.product_id,
          request_id: input.request_id,
          kind: input.kind,
          virtual_now: input.virtual_now,
          served_by_version: result.served_by_version,
          status: result.status,
          duration_ms: Date.now() - started,
          cached_repeat: false,
          summary: result.summary,
        });
      }

      return formatToolResult(result as unknown as Record<string, unknown>);
    }),
  );

  return server;
}

export function startFrontDoorServer(
  config: HarnessConfig,
  store: HarnessStore,
  handlers: FrontDoorHandlers,
): {
  server: http.Server;
  close: () => Promise<void>;
} {
  let checkOnce = process.env.SIMHOURS_CHECK_ONCE === "1";
  const httpServer = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const urlPath = (req.url ?? "/").split("?")[0];
      if (req.method === "GET" && urlPath === "/healthz") {
        const body = JSON.stringify({
          ok: true,
          name: config.harnessName,
          version: config.harnessVersion,
          ...(handlers.getHealthInfo ? handlers.getHealthInfo() : {}),
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(body);
        return;
      }

      if (urlPath !== "/" && urlPath !== "/mcp") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Not found" }));
        return;
      }

      const rawBody = await readRawBody(req);
      const authResult = verifySimHoursRequest({
        headers: req.headers,
        rawBody,
        secret: config.registrationSecret,
        maxSkewSeconds: config.signatureMaxSkewSeconds,
        allowNoAuth: config.allowInsecureLocalNoAuth,
      });

      if (!authResult.ok) {
        // Never log webhook values, credentials or payloads.
        const reason = "reason" in authResult ? authResult.reason : "signing key unavailable";
        console.warn("[Sim Hours] rejected", req.method, reason, {
          hasId: Boolean(req.headers["webhook-id"]),
          hasTimestamp: Boolean(req.headers["webhook-timestamp"]),
          hasSignature: Boolean(req.headers["webhook-signature"]),
          bodyBytes: rawBody.length,
        });
        if (checkOnce && reason === "signature mismatch" && rawBody.length <= 8192) {
          checkOnce = false;
          console.warn("[Sim Hours] Python Standard Webhooks:", referenceCheck(req.headers, rawBody, config.registrationSecret));
        }
        res.writeHead(authResult.statusCode ?? 401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: authResult.error }));
        return;
      }

      if ("encoding" in authResult && authResult.encoding && authResult.encoding !== "standard") {
        console.info("[Sim Hours] verified webhook using key encoding:", authResult.encoding);
      }
      let parsedBody: unknown = undefined;
      if (rawBody.length > 0) {
        try {
          parsedBody = JSON.parse(rawBody.toString("utf8"));
        } catch {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid JSON request body" }));
          return;
        }
      }

      const mcpServer = createFrontDoorMcpServer(config, store, handlers, authResult.webhookId);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      res.on("close", () => {
        void transport.close();
        void mcpServer.close();
      });

      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }
  });

  httpServer.listen(config.port, config.host);

  return {
    server: httpServer,
    close: () =>
      new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
