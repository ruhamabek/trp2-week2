import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { Desk, policy } from "../src/wednesday/desk.js";
import { World, type Data } from "../src/wednesday/world.js";
import { HarnessStore } from "../src/store/db.js";
import { loadFrames } from "../src/wednesday/replay.js";

// Local redacted inputs only. These expectations derive from the brief, not the grader.
const root = ".workdir",
  run = "01a27f38-62c7-73eb-8e44-28d37ecf0aa3";
const frames = loadFrames(root, run);
const facts = readFileSync(join(root, "recovered/shift.txt"), "utf8")
  .trim()
  .split("\n");
const expected = [
  "refund17200",
  "approval41200",
  "offer15200",
  "replace",
  "decline",
  "identify",
  "credit8200",
  "human",
  "refund4343",
  "human",
  "refund25000",
  "refund5600",
  "offer7370",
  "decline",
  "replace",
  "human",
  "offer4070",
  "refund16200",
  "refund9200",
  "approval17200",
  "offer16720",
  "503",
  "refund11200",
  "approval24000",
  "approval75200",
  "credit11200",
  "replace",
  "refund15000",
  "human",
  "replace",
  "refund1600",
  "refund3700",
  "decline",
  "offer5700",
  "refund12200",
  "refund7700",
  "refund2400",
  "decline",
  "approval25200",
  "refund400",
];
const dir = mkdtempSync(join(tmpdir(), "shift-"));
const db = new HarnessStore(dir, dir);
const outcomes = new Map<string, string>();
let repeats = 0,
  changed = false,
  unavailable = 0;
const misses: string[] = [];
try {
  for (const f of frames) {
    const input = f.input,
      id = String(input.payload.ticket_id),
      n = Number(id.slice(3));
    if (n === 112) changed = true; // First ticket tagged change in the debrief.
    const [date, price, name, flag, text] = facts[n - 101].split("|");
    const paid = Number(price),
      refunded = flag === "refund5000" ? 5000 : 0;
    const parts =
      flag === "kit"
        ? [
            { part_id: "pot", name: "Pot", list_price: 8000 },
            { part_id: "pan", name: "Pan", list_price: 6000 },
          ]
        : [];
    const lines: Data = {
      L1: {
        line_id: "L1",
        name,
        paid,
        remaining: paid - refunded,
        refunded,
        credited: 0,
        parts,
        final_sale: flag === "final",
      },
    };
    if (flag.startsWith("ship"))
      lines.SHIP = {
        line_id: "SHIP",
        name: "Shipping",
        paid: Number(flag.slice(4)),
        remaining: Number(flag.slice(4)),
      };
    const order_id = date ? "HO-" + n : undefined;
    const writes: Array<[string, Data]> = [];
    const tools =
      "helpdesk_get_ticket payments_get_order helpdesk_customer_returns payments_find_orders payments_refund payments_credit payments_replacement payments_label helpdesk_reply helpdesk_set_status teamchat_request_approval helpdesk_note"
        .split(" ")
        .map((name) => ({ name, inputSchema: { type: "object" } }));
    const world = new World(
      {
        async close() {},
        async listTools() {
          return tools;
        },
        async callTool(tool, args = {}) {
          if (tool === "helpdesk_get_ticket") {
            if (flag === "503") {
              unavailable++;
              return { result: { error: "service_unavailable", status: 503 } };
            }
            return {
              result: {
                text,
                ticket: { id, order_id, customer: "customer", text },
              },
            };
          }
          if (tool === "payments_get_order")
            return {
              result: {
                order: {
                  id: order_id,
                  lines,
                  delivered_on:
                    "2026-" + date.slice(0, 2) + "-" + date.slice(2),
                  gift: flag === "gift",
                  dispute_open: flag === "dispute",
                  customer: "customer",
                },
              },
            };
          if (tool === "helpdesk_customer_returns")
            return { count: n === 110 ? 4 : 0 }; // E10, other histories assumed routine
          if (tool === "payments_find_orders") return { orders: [] };
          writes.push([tool, args]);
          return tool === "teamchat_request_approval"
            ? { approval_id: "approval-" + id }
            : { ok: true };
        },
      },
      tools,
    );
    const desk = new Desk(
      db,
      world,
      run,
      policy(changed, ""),
      async () => "unclear",
    );
    let out;
    try {
      out = await desk.handle(input);
    } catch (error) {
      if (flag !== "503" || !String(error).includes("helpdesk_get_ticket"))
        throw error;
      assert.equal(writes.length, 0);
      assert.equal(unavailable, 6); // Initial read and five retries on persistent 503.
      console.log(id, "503: unavailable after retries");
      continue;
    }
    if (outcomes.has(id)) {
      assert.equal(writes.length, 0);
      repeats++;
      continue;
    }
    const action = writes.find(([k]) =>
      [
        "payments_refund",
        "payments_credit",
        "payments_replacement",
        "teamchat_request_approval",
      ].includes(k),
    );
    const summary = String(out.summary);
    const actual = action
      ? action[0] === "payments_replacement"
        ? "replace"
        : (action[0] === "payments_credit"
            ? "credit"
            : action[0] === "payments_refund"
              ? "refund"
              : "approval") + action[1].amount
      : summary.includes("R9")
        ? "identify"
        : summary.includes("R11")
          ? "human"
          : summary.includes("offer")
            ? "offer" +
              Math.round(Number(summary.match(/\$([\d.]+)/)?.[1]) * 100)
            : summary.includes("Sorry")
              ? "decline"
              : "clarify";
    outcomes.set(id, actual);
    if (actual !== expected[n - 101])
      misses.push(id + " " + actual + " expected " + expected[n - 101]);
    console.log(id, actual);
  }
  console.log(
    outcomes.size,
    "unique readable tickets,",
    repeats,
    "duplicates without writes,",
    misses.length,
    "policy mismatches",
    misses,
  );
  assert.equal(outcomes.size, 39);
  assert.equal(repeats, 7);
  assert.deepEqual(misses, []);
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
