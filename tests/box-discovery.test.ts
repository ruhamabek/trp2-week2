import { test } from "node:test";
import assert from "node:assert/strict";
import { runDiscovery } from "../src/pipeline/discover.js";
import { eventEvidence } from "../src/pipeline/events.js";
test("subscription discovery asks operational questions even when model proposes none", async () => {
  const people = [
    "customer-care-lead",
    "kitchen-operations",
    "accounts",
    "account-manager",
  ].map((role) => ({ id: role, role }));
  const tools = [
    "helpdesk_get_ticket",
    "subscription_skip",
    "kitchen_get_cutoffs",
    "kitchen_file_packing_report",
    "teamchat_request_approval",
    "payments_refund",
  ].map((name) => ({ name }));
  const d = await runDiscovery({
    order: { kind: "new_product", client_name: "Meals" },
    world: {
      view: async () => ({ people }),
      listTools: async () => tools,
      askPerson: async () => "test answer",
    },
    store: { appendConversation() {} },
    route: { model: "local" },
    llm: {
      complete: async () => ({
        text: '{"done":true,"questions":[]}',
        tokensIn: 0,
        tokensOut: 0,
        costUsd: 0,
      }),
    },
  } as any);
  assert.equal(d.questionsUsed, 9);
  assert.equal(new Set(d.conversations.map((x) => x.persona_id)).size, 4);
  for (const phrase of [
    "allergen",
    "cutoffs",
    "approval threshold",
    "duplicate",
    "packing report",
  ])
    assert.ok(d.conversations.some((c) => c.question.includes(phrase)));
  const kinds = eventEvidence(d);
  for (const kind of [
    "ticket.created",
    "schedule.packing_report",
    "refund.settled",
    "approval.decided",
  ])
    assert.ok(kinds.has(kind), kind);
});
