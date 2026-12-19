import { test } from "node:test";
import assert from "node:assert/strict";
import { snapshot, recordingPath } from "../src/wednesday/record.js";
import { replay } from "../src/wednesday/replay.js";
import { policy } from "../src/wednesday/desk.js";
import { dirname } from "node:path";

test("recording restricts fields, masks contact details and keeps run paths private", () => {
  const data = snapshot({
    authorization: "private",
    world: { app_token: "private" },
    ticket: {
      text: "Unused a@b.example Bearer private whsec_private swrelay.private",
      secret: "private",
    },
    lines: [{ paid: 2800, token: "private" }],
  });
  assert.doesNotMatch(JSON.stringify(data), /private|a@b.example/);
  assert.match(JSON.stringify(data), /Unused/);
  assert.deepEqual(snapshot(data), data);
  assert.equal(
    dirname(recordingPath("/tmp/example", "../../escape")),
    "/tmp/example/replays",
  );
});
test("offline interpretation uses recorded condition even with networking disabled", async (t) => {
  t.mock.method(globalThis, "fetch", () => {
    throw Error("unexpected network");
  });
  const [row] = await replay("offline", [
    {
      format: 1,
      version: "1.0.0",
      rules: policy(false, ""),
      status: "handled",
      notes: false,
      email: false,
      recipient: false,
      condition: "unused",
      input: {
        kind: "ticket.created",
        product_id: "P",
        request_id: "R",
        payload: { ticket_id: "T" },
        virtual_now: "2026-12-12",
      },
      calls: [
        {
          tool: "helpdesk_get_ticket",
          args: { ticket_id: "T" },
          result: { order_id: "O", text: "Still sealed in the box" },
        },
        {
          tool: "payments_get_order",
          args: { order_id: "O" },
          result: {
            customer_id: "C",
            delivered_at: "2026-12-10",
            lines: [{ line_id: "L", paid: 5000 }],
          },
        },
        {
          tool: "helpdesk_customer_returns",
          args: { customer: "C", email: "", days: 90 },
          result: { count: 1 },
        },
      ],
    },
  ]);
  assert.match(row.after, /payments_refund 4200/);
  assert.ok(row.changed);
  assert.equal((globalThis.fetch as any).mock.callCount(), 0);
});
