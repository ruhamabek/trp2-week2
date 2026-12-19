import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { loadConfig } from "../src/config.js";
import { HarnessStore } from "../src/store/db.js";
import { wednesday } from "../src/wednesday/harness.js";
import { dispatchRelay, poll } from "../src/mcp/relay.js";
import type { Data } from "../src/wednesday/world.js";

const timed = process.env.REHEARSE_TIMING === "1";
test(
  "Wednesday rehearsal: discovery, four slow tickets, change deadline, policy switch and second run",
  { timeout: 115000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), "rehearsal-"));
    const cfg = loadConfig({ HARNESS_ARTIFACTS_DIR: root });
    cfg.registeredHarnesses = ["halden-wednesday"];
    const db = new HarnessStore(cfg.workdir, root);
    t.after(() => {
      db.close();
      rmSync(root, { recursive: true, force: true });
    });
    const pending = new Set<Promise<void>>();
    const log: { tool: string; args: Data; run: string }[] = [];
    const names =
      "view ask_person policy_list policy_read mark_build_complete report_change_live payments_get_order helpdesk_customer_returns helpdesk_get_ticket helpdesk_reply helpdesk_set_status payments_label payments_refund payments_credit teamchat_request_approval".split(
        " ",
      );
    let changeConnections = 0;
    const interviewing = new Set<unknown>();
    let peak = 0;
    const handlers = wednesday(db, async (order, role) => {
      if (
        role === "factory" &&
        order.kind === "change" &&
        ++changeConnections === 1
      )
        throw Error("fetch failed");
      return {
        async close() {},
        async listTools() {
          return names.map((name) => ({
            name,
            inputSchema: { type: "object" },
          }));
        },
        async callTool(tool, args = {}) {
          log.push({ tool, args, run: order.run_id });
          if (tool === "view") return { result: { brief: "Halden Trail" } }; // fallback roster
          if (tool === "ask_person") {
            assert.ok(!interviewing.has(args.persona_id));
            interviewing.add(args.persona_id);
            peak = Math.max(peak, interviewing.size);
            await delay(15);
            interviewing.delete(args.persona_id);
            return { result: { answer: "See the returns policy." } };
          }
          if (tool === "policy_list")
            return { result: { pages: { returns: { title: "Returns" } } } };
          if (tool === "policy_read")
            return {
              result: { text: "Approval limit $250. $8 return label." },
            };
          if (tool === "report_change_live" || tool === "mark_build_complete") {
            await delay(65);
            return { ok: true };
          }
          if (role !== "app") throw Error("unexpected role");
          if (tool === "helpdesk_get_ticket") {
            if (String(args.ticket_id).startsWith("slow"))
              await delay(timed ? 61000 : 1250);
            return {
              result: {
                ticket: { order_id: args.ticket_id },
                text: "Unused, tags on.",
              },
            };
          }
          if (tool === "payments_get_order")
            return {
              result: {
                order: {
                  customer: "C",
                  delivered_on:
                    args.order_id === "late" ? "2026-10-20" : "2026-12-01",
                  lines: {
                    L1: { paid: args.order_id === "late" ? 16000 : 18000 },
                  },
                },
              },
            };
          if (tool === "helpdesk_customer_returns") return { count: 0 };
          if (tool === "teamchat_request_approval")
            return { approval_id: "A" + args.subject };
          return { ok: true };
        },
      };
    });
    let serial = 0;
    const replies = new Map<string, Data>();
    const durations = new Map<string, number>();
    const send = async (tool: string, args: Data) => {
      const sent = Date.now();
      const message_id = "message" + ++serial;
      await poll(
        async (name, params) => {
          if (name === "endpoint_inbox_next")
            return {
              item: {
                kind: "call",
                tool,
                arguments: args,
                message_id,
                sent_wall_ms: sent,
              },
            };
          if (timed && name === "endpoint_inbox_ack") await delay(982);
          if (name === "endpoint_reply") {
            if (timed) await delay(1155);
            durations.set(message_id, Date.now() - sent);
            replies.set(message_id, params.output as Data);
          }
          return { status: "accepted" };
        },
        ["output", "error"],
        (item) => dispatchRelay(item, cfg, db, handlers),
        undefined,
        pending,
      );
      return message_id;
    };
    async function until(f: () => unknown) {
      for (let i = 0; i < 1800; i++) {
        if (f()) return;
        await delay(5);
      }
      assert.fail("expected progress");
    }
    const now = "2026-12-14T18:00:00Z";
    const order = {
      kind: "new_product",
      run_id: "one",
      order_id: "halden-order-1",
      client_name: "Halden Trail",
      virtual_now: now,
      request_text: "Return desk",
      world: {
        mcp_url: "https://example.invalid",
        factory_token: "fake",
        app_token: "fake",
      },
    };
    const initial = await send("submit_order", order);
    await until(() => db.liveOrder(undefined, "one") && replies.has(initial));
    const product_id = replies.get(initial)!.product_id;
    const calls = (tool: string) =>
      log.filter((l) => l.tool === tool).map((l) => l.args);
    const asked = calls("ask_person");
    assert.equal(peak, 4);
    assert.deepEqual(
      asked.slice(0, 4).map((a) => a.persona_id),
      ["rosa", "tomas", "ivy", "sam"],
    );
    for (const a of asked) assert.ok(String(a.question).length <= 500);
    assert.ok(asked.length >= 17);
    assert.equal(new Set(asked.map((a) => a.question)).size, asked.length);
    for (const topic of [
      /503/,
      /prorated/,
      /approval threshold/,
      /out of stock/,
      /dispute/,
    ])
      assert.ok(asked.some((a) => topic.test(String(a.question))));
    assert.equal(calls("policy_read")[0].policy_id, "returns");
    assert.ok(
      log.findIndex((x) => x.tool === "policy_read") <
        log.findIndex((x) => x.tool === "mark_build_complete"),
    );
    assert.equal(calls("mark_build_complete")[0].order_id, order.order_id);
    const ticket = (id: string, product = product_id) =>
      send("deliver", {
        kind: "ticket.created",
        request_id: id,
        virtual_now: now,
        payload: { ticket_id: id, order_id: id },
        product_id: product,
      });
    const slow = [];
    for (let i = 0; i < 4; i++) slow.push(await ticket("slow" + i));
    await until(() => calls("helpdesk_get_ticket").length === 4);
    const change = await send("submit_order", {
      ...order,
      product_id,
      kind: "change",
      order_id: "change",
      request_text: "Holiday returns 45 days, 10% bonus, approval limit $150",
    });
    await until(() => replies.has(change));
    assert.equal(replies.get(change)?.accepted, true);
    assert.equal(
      slow.some((id) => replies.has(id)),
      false,
      "change queued behind long-running tickets",
    );
    assert.ok(durations.get(change)! < 10000);
    const after = await ticket("new");
    const late = await ticket("late");
    await Promise.all(pending);
    assert.equal(changeConnections, 2);
    assert.equal(calls("report_change_live").length, 1);
    assert.equal(calls("report_change_live")[0].version, "1.1.0");
    assert.equal(replies.get(after)?.served_by_version, "1.1.0");
    assert.equal(replies.get(after)?.status, "deferred");
    assert.equal(calls("teamchat_request_approval")[0].amount, 17200);
    assert.match(String(replies.get(late)?.summary), /167.20/);
    for (const id of slow)
      assert.equal(replies.get(id)?.served_by_version, "1.0.0");
    assert.equal(calls("payments_refund").length, 4);
    const slowest = Math.max(
      ...[...slow, after, late].map((id) => durations.get(id)!),
    );
    assert.ok(slowest < 120000);
    if (timed) assert.ok(slowest > 60000);
    for (const id of slow) assert.equal(replies.get(id)?.status, "handled");
    console.log("Local rehearsal (ms)", {
      change: durations.get(change),
      slowestDelivery: slowest,
    });
    const second = await send("submit_order", { ...order, run_id: "two" });
    await until(() => replies.has(second));
    assert.notEqual(
      replies.get(second)?.product_id,
      product_id,
      "stale acceptance from a previous run",
    );
    await until(() => db.liveOrder(undefined, "two"));
    const again = await ticket("new", replies.get(second)?.product_id);
    await Promise.all(pending);
    assert.equal(replies.get(again)?.served_by_version, "1.0.0");
    assert.equal(calls("payments_refund").length, 5);
    assert.equal(calls("mark_build_complete")[1].order_id, order.order_id);
  },
);
