import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HarnessStore } from "../src/store/db.js";
import { deliveryLimit, remainingMs, withinDelivery } from "../src/deadline.js";
import { eventInbox } from "../src/wednesday/inbox.js";
import { questions } from "../src/wednesday/questions.js";
import { World, normalizeResult } from "../src/wednesday/world.js";
import { loadFrames, replay } from "../src/wednesday/replay.js";
import { setTimeout as delay } from "node:timers/promises";

test("deadline accounts for time spent in the inbox and reserves reply time", () => {
  const now = Date.now();
  assert.equal(
    deliveryLimit({ sent_wall_ms: now - 15000, timeout_ms: 120000 }, now),
    now + 102000,
  );
  assert.equal(
    deliveryLimit({ deadline_wall_ms: now + 50000 }, now),
    now + 47000,
  );
  assert.throws(() =>
    deliveryLimit({ deadline_at: new Date(now - 500).toISOString() }, now),
  );
  assert.throws(() => withinDelivery(now - 1, remainingMs));
  assert.equal(remainingMs(), undefined);
});
test("discovery follows suggestions and skips an already disclosed topic", () => {
  const q = questions(
    "ivy",
    ["Ask about exchanges"],
    ["The delivery date is day 0."],
  );
  assert.equal(q[0], "Ask about exchanges");
  assert.ok(q.some((x) => x.includes("out of stock")));
  assert.ok(!q.some((x) => x.includes("count the return window")));
});
test("durable inbox recovers after restart, retries, and coalesces duplicate notifications", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "inbox-"));
  let db = new HarnessStore(root, root);
  const event = {
    product_id: "p",
    request_id: "a",
    virtual_now: "now",
    kind: "approval.decided",
    payload: { approval_id: "a", decision: "approved" },
  };
  let calls = 0;
  const first = eventInbox(db, async () => {
    assert.fail();
  });
  first.enqueue("key", "r", event);
  first.enqueue("key", "r", event);
  await first.close();
  db.close();
  db = new HarnessStore(root, root);
  const second = eventInbox(db, async (input, run) => {
    assert.deepEqual(input, event);
    assert.equal(run, "r");
    if (++calls === 1) throw Error("temporary");
  });
  t.after(async () => {
    await second.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  for (let n = 0; n < 60 && calls < 2; n++) await delay(50);
  assert.equal(calls, 2);
  assert.deepEqual(db.dueEvents(), []);
  assert.throws(() => second.enqueue("x", "r", { ...event, payload: {} }));
});
test("ticket read recovers after three 503s, payment uncertainty never becomes stock refusal", async () => {
  let attempts = 0;
  const port = {
    async listTools() {
      return [];
    },
    async close() {},
    async callTool(name: string) {
      if (name === "payments_replacement")
        throw Error("uncertain result while checking out_of_stock");
      if (++attempts <= 3) throw Error("503");
      return { ok: true, data: { ticket_id: "t", text: "Recovered" } };
    },
  };
  const w = new World(
    port,
    ["helpdesk_get_ticket", "payments_replacement"].map((name) => ({
      name,
      inputSchema: { type: "object" },
    })),
  );
  assert.equal(
    (await w.call("helpdesk_get_ticket", { ticket_id: "t" })).text,
    "Recovered",
  );
  assert.equal(attempts, 4);
  await assert.rejects(
    w.call("payments_replacement", { order_id: "o", idempotency_key: "k" }),
  );
});
const run = "01a27f71-a426-7682-ad3e-35f65d46d283";
test(
  "local incident replay with explicit stock refusals, delayed note and simulated restored ticket",
  {
    skip:
      !existsSync(".workdir/replays/" + run + ".jsonl") &&
      "Local recording absent",
  },
  async (t) => {
    const net = t.mock.method(globalThis, "fetch", () => {
      throw Error("offline");
    });
    const frames = loadFrames(".workdir", run);
    const baseline = await replay(run, frames);
    assert.equal(frames.length, 72);
    assert.equal(baseline.filter((r) => r.issues.length).length, 5);
    assert.equal(baseline.filter((r) => r.changed).length, 0);
    for (const f of frames) {
      for (const c of f.calls) {
        if (!c.failed) continue;
        if (c.tool === "payments_replacement") {
          // Server events #266 and #467. No success is assumed for an unknown replacement.
          assert.ok(["TK-115", "TK-130"].includes(f.input.request_id));
          c.result = normalizeResult(c.tool, {
            ok: false,
            error: "tool_error",
            data: { result: { error: "out_of_stock" } },
          });
        } else if (c.tool === "helpdesk_note") {
          // Same note actually succeeded later for this refund.
          const later = frames.find(
            (v) =>
              v.input.payload.refund_id === f.input.payload.refund_id &&
              v.status === "handled" &&
              v.calls.some((x) => x.tool === c.tool),
          );
          assert.ok(later);
          c.result = later.calls.find((x) => x.tool === c.tool)!.result;
        } else {
          assert.equal(f.input.request_id, "TK-122");
          assert.equal(c.tool, "helpdesk_get_ticket");
          // The outage lost the actual text. Exercise safe escalation with synthetic data only.
          c.result = {
            ticket_id: "TK-122",
            text: "Please escalate this safety issue.",
          };
        }
        c.failed = false;
      }
    }
    const rows = await replay(run, frames);
    assert.ok(
      rows.every(
        (r) =>
          !r.after.startsWith("failed") &&
          !r.issues.some((i) =>
            /missing read|duplicate payout|check approval|removed |amount changed|incomplete/.test(
              i,
            ),
          ),
      ),
    );
    for (const [id, amount] of [
      ["TK-115", 14000],
      ["TK-130", 1800],
    ]) {
      const row = rows.find((r) => r.request === id)!;
      assert.match(row.after, new RegExp("payments_refund " + amount + "\\b"));
      assert.match(row.after, /payments_label free/);
    }
    assert.match(
      rows.find((r) => r.request === "TK-122")!.after,
      /with_person/,
    );
    const repeats = rows.filter((r) => r.request.startsWith("again-"));
    assert.equal(repeats.length, 7);
    assert.ok(
      repeats.every((r) => !r.changed && r.after.endsWith("no writes")),
    );
    assert.equal(net.mock.callCount(), 0);
    console.log(
      "Offline recovery",
      rows.length,
      "frames,",
      rows.filter((r) => r.changed).length,
      "changed,",
      repeats.length,
      "repeats without writes",
    );
  },
);

import { readFileSync } from "node:fs";
import { ticketSlots } from "../src/wednesday/harness.js";
import { dispatchRelay } from "../src/mcp/relay.js";
import { loadConfig } from "../src/config.js";
const traceFile = ".workdir/traces/" + run + ".jsonl";
test(
  "recorded relay traffic: model queueing with recorded call times",
  {
    skip: !existsSync(traceFile) && "Local trace absent",
  },
  () => {
    const events = readFileSync(traceFile, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const arrivals = events.filter(
      (e) => e.event === "endpoint.called" && e.tool === "deliver",
    );
    const slots = Array<number>(ticketSlots).fill(0);
    let worst = 0;
    for (const event of arrivals) {
      const trace = events.filter((r) => r.message_id === event.message_id);
      const at = Date.parse(event.at);
      const duration = (name: string) =>
        trace
          .filter(
            (r) => r.tool === name && /\.(returned|failed)$/.test(r.event),
          )
          .reduce((n, r) => n + (r.result?.durationMs ?? 0), 0);
      const calls = trace.filter((r) =>
        /^world\.(returned|failed)$/.test(r.event),
      );
      const slot = slots.indexOf(Math.min(...slots));
      const start = Math.max(slots[slot], at + duration("endpoint_inbox_ack"));
      const costs = calls.reduce((n, r) => n + r.result.durationMs, 0);
      // Only observed service calls. No extrapolation for missing outage data.
      const overlap = Math.min(
        duration("helpdesk_get_ticket"),
        duration("payments_get_order"),
      );
      slots[slot] = start + costs - overlap;
      worst = Math.max(worst, slots[slot] + duration("endpoint_reply") - at);
    }
    assert.equal(arrivals.length, 47);
    console.log("Recorded timings, warm session estimate (ms)", worst);
    assert.ok(worst < 120000);
  },
);
test("relay confirms durable receipt before slow work, repeated event is applied once", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "relay-inbox-"));
  const db = new HarnessStore(root, root);
  const now = new Date().toISOString();
  db.upsertOrder({
    order_id: "order",
    product_id: "p",
    kind: "new_product",
    client_name: "Test",
    request_text: "test",
    run_id: "r",
    virtual_now: now,
    world: { mcp_url: "mock", factory_token: "fake", app_token: "fake" },
    state: "live",
    release: null,
    stage: "live",
    note: "",
    created_at: now,
    updated_at: now,
  });
  const done = Promise.withResolvers<void>();
  let count = 0;
  const inbox = eventInbox(db, async () => {
    count++;
    await done.promise;
  });
  t.after(async () => {
    done.resolve();
    await inbox.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const send = (message_id: string) =>
    dispatchRelay(
      {
        message_id,
        kind: "webhook",
        run_id: "r",
        payload: {
          event_id: "same",
          type: "refund.settled",
          data: { refund_id: "rf", status: "settled" },
        },
      },
      loadConfig({}),
      db,
      {
        inbox,
        onOrderAccepted: () => {},
        onDeliver: async () => assert.fail(),
      },
    );
  assert.equal((await send("1")).status, 200);
  assert.equal((await send("2")).status, 200);
  await delay(25);
  assert.equal(count, 1);
  done.resolve();
  await inbox.close();
  assert.equal((await send("3")).status, 200);
  assert.equal(db.dueEvents().length, 0);
});
