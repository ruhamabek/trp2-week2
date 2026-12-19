import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { loadConfig } from "../src/config.js";
import { startFrontDoorServer } from "../src/mcp/front-door.js";
import { createHmac, randomUUID } from "node:crypto";
import { verifySimHoursRequest } from "../src/security/auth.js";
import { HarnessStore } from "../src/store/db.js";
import type { DeliverResult } from "../src/types.js";

const key = Buffer.from("test-key-for-standard-webhooks");
const secret = "whsec_" + key.toString("base64");

function signedHeaders(body: string, id: string, ts: number) {
  const signature = createHmac("sha256", key).update([id, ts, body].join(".")).digest("base64");
  return { "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": "v1," + signature };
}

function signedFetch(): typeof fetch {
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    const signed = signedHeaders(String(init?.body ?? ""), randomUUID(), Math.floor(Date.now()/1000));
    for (const [name, value] of Object.entries(signed)) headers.set(name, value);
    return fetch(input, { ...init, headers });
  };
}

test("Standard Webhooks verifies raw bytes, ID and freshness without a bearer token", () => {
  const now = 1700000000;
  const headers = signedHeaders("{}", "msg", now);
  const check = (h = headers, body = "{}", time = now) => verifySimHoursRequest({
    headers: h, rawBody: Buffer.from(body), secret, maxSkewSeconds: 300, nowUnixSeconds: time,
  }).ok;
  assert(check());
  assert(!check(headers, "{ }"));
  assert(!check({...headers, "webhook-id": "other"}));
  assert(!check(headers, "{}", now + 301));
  assert(!check(headers, "{}", now - 301));
});

test("Factory contract v1 tools work over Streamable HTTP with idempotency", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trp2-frontdoor-"));

  const config = loadConfig({
    PORT: "0",
    HOST: "127.0.0.1",
    SIMHOURS_REGISTRATION_SECRET: secret,
    SIMHOURS_WORKDIR: path.join(tmpDir, "workdir"),
    HARNESS_ARTIFACTS_DIR: tmpDir,
  });
  const store = new HarnessStore(config.workdir, config.artifactsRoot);

  let acceptedCalls = 0;
  let deliverCalls = 0;

  const frontDoor = startFrontDoorServer(config, store, {
    onOrderAccepted: () => {
      acceptedCalls += 1;
    },
    onDeliver: async (input): Promise<DeliverResult> => {
      deliverCalls += 1;
      return {
        request_id: input.request_id,
        status: "handled",
        served_by_version: "v1",
        summary: `Handled ${input.kind} #${deliverCalls}`,
      };
    },
  });

  await new Promise<void>((resolve) => {
    if (frontDoor.server.listening) resolve();
    else frontDoor.server.once("listening", () => resolve());
  });
  const addr = frontDoor.server.address();
  assert(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}/mcp`;

  try {
    // Reject unauthenticated request
    const unauth = await fetch(baseUrl, { method: "POST", body: "{}" });
    assert.equal(unauth.status, 401);

    const client = new Client({ name: "contract-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(baseUrl), {
      fetch: signedFetch(),
    });
    await client.connect(transport);

    const descRes = await client.callTool({ name: "describe", arguments: {} });
    const desc = descRes.structuredContent as Record<string, unknown>;
    assert.equal(desc.contract_version, "1");
    assert(Array.isArray(desc.harnesses));
    assert(Array.isArray(desc.models));

    const orderArgs = {
      order_id: "ord-1",
      run_id: "run-1",
      kind: "new_product",
      client_name: "Halden Trail",
      request_text: "Build refund desk",
      world: {
        mcp_url: "http://127.0.0.1:9999/mcp",
        factory_token: "ftok",
        app_token: "atok",
      },
      virtual_now: "2026-12-14T10:00:00Z",
    };

    const submit = async (id: number, timestamp: number) => {
      const body = JSON.stringify({jsonrpc:"2.0", id, method:"tools/call",
        params:{name:"submit_order", arguments:orderArgs}});
      const res = await fetch(baseUrl, {method:"POST", body, headers:{
        ...signedHeaders(body, "retry-id", timestamp),
        "content-type":"application/json", accept:"application/json, text/event-stream",
      }});
      assert.equal(res.status, 200);
      const rpc = await res.json();
      assert.equal(rpc.id, id);
      return rpc.result.structuredContent;
    };
    const now = Math.floor(Date.now()/1000);
    const sub1 = await submit(41, now - 2);
    assert.equal(sub1.message, "Order accepted");
    assert.deepEqual(await submit(42, now), sub1);
    const sub2 = (await client.callTool({ name: "submit_order", arguments: orderArgs }))
      .structuredContent as Record<string, unknown>;

    assert.equal(sub1.accepted, true);
    assert.deepEqual(sub1, sub2);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(acceptedCalls, 1);

    const status = (
      await client.callTool({ name: "order_status", arguments: { order_id: "ord-1" } })
    ).structuredContent as Record<string, unknown>;
    assert.equal(status.state, "queued");
    assert.equal("release" in status, false);

    const delArgs = {
      product_id: String(sub1.product_id),
      request_id: "req-abc",
      kind: "ticket.created",
      virtual_now: "2026-12-14T10:05:00Z",
      payload: { ticket_id: "T1" },
    };

    const del1 = (await client.callTool({ name: "deliver", arguments: delArgs }))
      .structuredContent as unknown as DeliverResult;
    const del2 = (await client.callTool({ name: "deliver", arguments: delArgs }))
      .structuredContent as unknown as DeliverResult;

    assert.equal(del1.status, "handled");
    assert.equal(del1.served_by_version, "v1");
    assert.deepEqual(del2, del1);
    assert.equal(deliverCalls, 1);

    const deliveryLog = fs.readFileSync(
      path.join(tmpDir, "deliveries", "run-1.jsonl"),
      "utf8",
    );
    assert(deliveryLog.includes("req-abc"));

    await transport.close();
    await client.close();
  } finally {
    await frontDoor.close();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("webhook compatibility verifies full digest and rejects forged or stale retries", () => {
  const raw = Buffer.alloc(32, 187);
  const token = "whsec_" + raw.toString("base64");
  const now = 1700000000;
  for (const k of [raw, Buffer.from(token), Buffer.from(token.slice(6))]) {
    const mac = createHmac("sha256", k).update("evt.1700000000.{}").digest();
    const check = (sig: string, body = "{}", time = now) => verifySimHoursRequest({
      secret: token, rawBody: Buffer.from(body), maxSkewSeconds: 300, nowUnixSeconds: time,
      headers: {"webhook-id":"evt","webhook-timestamp":String(now),"webhook-signature":"v1," + sig}
    }).ok;
    for (const format of ["base64", "base64url"] as const) {
      const sig = mac.toString(format);
      assert(check(sig));
      assert(!check(sig, "{ }"));
      assert(!check(sig, "{}", now + 301));
      assert(!check(sig + "!"));
      assert(!check(sig.slice(0, 40)));
      assert(!check(Buffer.alloc(32).toString(format)));
    }
  }
});
