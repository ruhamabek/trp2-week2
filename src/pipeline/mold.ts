import {eventEvidence} from "./events.js";
import fs from "node:fs";
import path from "node:path";
import type { LlmClient } from "../llm/client.js";
import type { StageRoute } from "../llm/router.js";
import type { Mold, MoldRule, OrderRecord } from "../types.js";
import type { DiscoveryResult } from "./discover.js";

function extractJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate) as Record<string, unknown>;
  } catch {
    const first = candidate.indexOf("{");
    const last = candidate.lastIndexOf("}");
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(candidate.slice(first, last + 1)) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function loadExistingMold(repoDir: string): Mold | null {
  const moldPath = path.join(repoDir, "MOLD.json");
  if (!fs.existsSync(moldPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(moldPath, "utf8")) as Mold;
  } catch {
    return null;
  }
}

export function renderMoldMarkdown(mold: Mold): string {
  const lines: string[] = [
    `# Product Mold: ${mold.client_name} (${mold.product_id})`,
    ``,
    `- **Version:** ${mold.version}`,
    `- **Spec Level:** ${mold.spec_level}`,
    `- **Updated At:** ${mold.updated_at}`,
    ``,
    `## Original Request`,
    mold.request_text,
    ``,
    `## Personas`,
    ...mold.personas.map((p) => `- \`${p.id}\`${p.name ? ` — ${p.name}` : ""}${p.role ? ` (${p.role})` : ""}`),
    ``,
    `## Delivery Kinds`,
    ...mold.delivery_kinds.map((k) => `- \`${k.kind}\` (${k.source}): ${k.description}`),
    ``,
    `## Rules (Explicitly Sourced)`,
    `| ID | Category | Deterministic | Default? | Source | Statement | Reason |`,
    `|---|---|---:|---:|---|---|---|`,
    ...mold.rules.map((r) => {
      const id = String(r.id ?? "R?");
      const cat = String(r.category ?? "general");
      const src = String(r.source ?? "unknown");
      const stmt = String(r.statement ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
      const reason = String(r.reason ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
      return `| ${id} | ${cat} | ${r.deterministic ? "yes" : "nlu"} | ${r.is_default ? "**DEFAULT**" : "no"} | ${src} | ${stmt} | ${reason} |`;
    }),
    ``,
    `## Marked Defaults`,
    ...(mold.defaults.length > 0
      ? mold.defaults.map((d) => `- **${d.key}** = \`${d.value}\` — *Reason:* ${d.reason}`)
      : ["- None"]),
    ``,
    `## Available World Services`,
    ...mold.available_tools.map(
      (t) => `- \`${t.name}\`: ${(t.description ?? "").replace(/\n/g, " ")}`,
    ),
    ``,
    `## Change History`,
    ...(mold.change_history.length > 0
      ? mold.change_history.map(
          (c) => `- **${c.version}** (${c.order_id} @ ${c.virtual_now}): ${c.summary}`,
        )
      : ["- Initial release"]),
    ``,
  ];
  return lines.join("\n");
}

export async function buildOrUpdateMold(params: {
  order: OrderRecord;
  version: string;
  repoDir: string;
  discovery: DiscoveryResult;
  llm: LlmClient;
  route: StageRoute;
}): Promise<{
  mold: Mold;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}> {
  const { order, version, repoDir, discovery, llm, route } = params;
  const existing = order.kind==="change" ? loadExistingMold(repoDir) : null;
  const events=eventEvidence(discovery,existing);

  const prompt = [
    `Create or update a spec-anchored Mold JSON for product "${order.product_id}" (${order.client_name}).`,
    `Order kind: ${order.kind}`,
    `Target version: ${version}`,
    `Virtual now: ${order.virtual_now}`,
    `Order request text:\n${order.request_text}`,
    existing ? `\nExisting Mold (update cleanly while preserving unchanged rules):\n${JSON.stringify({rules: existing.rules, defaults: existing.defaults, delivery_kinds: existing.delivery_kinds})}` : "",
    existing ? `World evidence: ${JSON.stringify({ change: order.request_text })}` : `World evidence including policy pages: ${JSON.stringify(discovery.viewData ?? {}).slice(0,16000)}`,
    `\nDiscovered personas:\n${JSON.stringify(discovery.personas, null, 2)}`,
    `\nDiscovery Q&A transcript:\n${JSON.stringify(
      discovery.conversations.map((c) => ({
        persona_id: c.persona_id,
        question: c.question,
        answer: c.answer,
      })),
      null,
      2,
    )}`,
    existing
      ? `\nAvailable World MCP tools:\n${JSON.stringify(discovery.tools.map((t) => ({ name: t.name, description: t.description })))}`
      : `\nAvailable World MCP tools:\n${JSON.stringify(discovery.tools, null, 2).slice(0, 8000)}`,
    `Required inbound events: ${JSON.stringify([...events])}. Include these exact strings and rules for each. Preserve documented callbacks. Do not invent an amount or channel.`,
    `\nRequirements:`,
    `1. Every single business rule, threshold, boundary condition, precedence rule, approval rule, error-retry rule, security/prompt-injection rule, and non-ticket delivery kind MUST appear in "rules".`,
    `2. Mark "deterministic": true for math, date arithmetic (always using virtual_now, never machine wall clock), thresholds, state transitions, idempotency, and approvals. Mark "deterministic": false only for unstructured text reading/extraction.`,
    `3. If nobody answered something and you chose a fallback/assumption, you MUST set "is_default": true on that rule AND list it under "defaults" with an explicit "reason".`,
    `4. Each rule must include "testable_assertion" so an independent examiner can test it.`,
    `5. delivery_kinds are runtime events only. NEVER use new_product, change or submit_order as delivery kinds. Include every named inbound event and schedule from interviews. Use exact event names and describe payload fields, return shapes and async correlations from the client. Preserve unchanged rules on changes. Cite the stakeholder and reason for each decision.`,
    `For each runtime kind specify identity_fields, an array of exact payload field names that uniquely identify a single business action. Use the stable identifier of the unit the client says to act on once. Never use request_id, free text, status or a customer identifier. If repeatable with no stable occurrence ID use []. Preserve previous identity fields across changes.`,
    `6. Return strictly valid JSON with keys: "delivery_kinds" (array of {kind, description, source, identity_fields}), "rules" (array of {id, category, statement, source, is_default, reason, deterministic, testable_assertion}), "defaults" (array of {key, value, reason}), "open_questions" (string[]), "change_summary" (string).`,
  ]
    .filter(Boolean)
    .join("\n");

  let tokensIn = 0;
  let tokensOut = 0;
  let costUsd = 0;
  let parsed: Record<string, unknown> = {};

  for (let attempt = 1; attempt <= 2; attempt++) {
    const llmRes = await llm.complete({
      runId: order.run_id,
      model: route.model,
      gateway: order.model_gateway,
      jsonMode: attempt === 1,
      reasoningEffort: "low",
      maxTokens: 8192,
      messages: [
        {
          role: "system",
          content:
            "You produce complete, unambiguous, spec-anchored MOLD JSON documents. Output strictly valid JSON only.",
        },
        { role: "user", content: prompt + "\nKeep the JSON concise. Include all rules, use one sentence per assertion and omit tool schemas." + (attempt === 2 ? " The previous output was invalid. Supply all delivery_kinds as {kind, description, source, identity_fields} objects with exact runtime event names from the interviews. Include nonempty rules." : "") },
      ],
    });
    tokensIn += llmRes.tokensIn;
    tokensOut += llmRes.tokensOut;
    costUsd += llmRes.costUsd;

    const candidate = extractJsonObject(llmRes.text);
    if (candidate && Array.isArray(candidate.delivery_kinds) && candidate.delivery_kinds.length &&
        candidate.delivery_kinds.every(k=>typeof k?.kind==="string" && k.kind.trim() && !["new_product","change","submit_order"].includes(k.kind)) &&
        Array.isArray(candidate.rules) && candidate.rules.length > 0 &&
        candidate.rules.every(rule => typeof rule?.statement === "string" && rule.statement.trim())) {
      parsed = candidate;
      break;
    }
  }

  const rawRules = Array.isArray(parsed.rules) ? (parsed.rules as Array<Record<string, unknown>>) : [];
  if (!rawRules.length) {
    throw new Error("Policy generation failed twice: no complete rule set. Stopped before building the app.");
  }
  const rules: MoldRule[] = rawRules.map((r, idx) => ({
    id: String(r.id ?? `R${idx + 1}`),
    category: String(r.category ?? "general"),
    statement: String(r.statement ?? ""),
    source: String(r.source ?? "unknown"),
    is_default: Boolean(r.is_default),
    reason: String(r.reason ?? (r.is_default ? "Default assumption" : "Stated in requirements/discovery")),
    deterministic: r.deterministic !== false,
    testable_assertion: String(r.testable_assertion ?? ""),
  }));

  const rawDefaults = Array.isArray(parsed.defaults)
    ? (parsed.defaults as Array<Record<string, unknown>>)
    : [];
  const defaults =
    rawDefaults.length > 0
      ? rawDefaults.map((d, idx) => ({
          key: String(d.key ?? `default_${idx + 1}`),
          value: String(d.value ?? ""),
          reason: String(d.reason ?? "No answer obtained during discovery"),
        }))
      : existing?.defaults ?? [];

  const rawKinds = Array.isArray(parsed.delivery_kinds)
    ? (parsed.delivery_kinds as Array<Record<string, unknown>>)
    : [];
  const deliveryKinds =
    rawKinds.length > 0
      ? rawKinds.map((k) => ({
          kind: String(k.kind),
          identity_fields: existing?.delivery_kinds.find(old=>old.kind===k.kind)?.identity_fields ??
            (Array.isArray(k.identity_fields) && k.identity_fields.every(f=>typeof f==="string" && /^[a-zA-Z][a-zA-Z0-9_]*$/.test(f) && !["customer_id","request_id","status","text"].includes(f)) ? k.identity_fields : []),
          description: String(k.description ?? ""),
          source: String(k.source ?? "request"),
        }))
      : existing?.delivery_kinds ?? (events.size ? [] : [
          {
            kind: "ticket.created",
            description: "Inbound customer message or request",
            source: "default",
          },
        ]);

  for(const [kind,description] of events){
    if(!deliveryKinds.some(k=>k.kind===kind))
      deliveryKinds.push({kind,description,source:"contract or world evidence",identity_fields:kind==="ticket.created"?["ticket_id"]:[]});
  }
  if(events.has("ticket.created")){
    for(let i=deliveryKinds.length-1;i>=0;i--)
      if(/^(ticket_received|ticket_created|ticket[.]received)$/.test(deliveryKinds[i].kind) && !events.has(deliveryKinds[i].kind)) deliveryKinds.splice(i,1);
  }
  const changeHistory = existing?.change_history ? [...existing.change_history] : [];
  if (order.kind === "change") {
    changeHistory.push({
      order_id: order.order_id,
      version,
      virtual_now: order.virtual_now,
      request_text: order.request_text,
      summary:
        typeof parsed.change_summary === "string"
          ? parsed.change_summary
          : order.request_text.slice(0, 200),
    });
  }

  const mold: Mold = {
    schema_version: "1",
    product_id: order.product_id,
    version,
    client_name: order.client_name,
    spec_level: "spec-anchored",
    request_text: existing ? existing.request_text : order.request_text,
    personas: discovery.personas.map((p) => ({
      id: p.id,
      name: p.name,
      role: p.role,
    })),
    available_tools: discovery.tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
    delivery_kinds: deliveryKinds,
    rules,
    defaults,
    open_questions: Array.isArray(parsed.open_questions)
      ? (parsed.open_questions as string[])
      : [],
    change_history: changeHistory,
    updated_at: new Date().toISOString(),
  };

  fs.mkdirSync(repoDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, "MOLD.json"), JSON.stringify(mold, null, 2), "utf8");
  fs.writeFileSync(path.join(repoDir, "MOLD.md"), renderMoldMarkdown(mold), "utf8");

  return {
    mold,
    tokensIn,
    tokensOut,
    costUsd,
  };
}
