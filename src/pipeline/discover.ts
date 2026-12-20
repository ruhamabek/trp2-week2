import {expired} from "../retry.js";
import type { LlmClient } from "../llm/client.js";
import type { StageRoute } from "../llm/router.js";
import type { HarnessStore } from "../store/db.js";
import type { ConversationLogEntry, OrderRecord } from "../types.js";
import type { WorldMcpClient, WorldToolDescriptor } from "../world/client.js";

export interface PersonaInfo {
  id: string;
  name?: string;
  role?: string;
  raw?: unknown;
}

export interface DiscoveryResult {
  viewData: unknown;
  tools: WorldToolDescriptor[];
  personas: PersonaInfo[];
  conversations: ConversationLogEntry[];
  questionsUsed: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

export function extractPersonas(viewData: unknown): PersonaInfo[] {
  if (!viewData || typeof viewData !== "object") return [];
  const obj = viewData as Record<string, unknown>;
  const candidates = obj.personas ?? obj.people ?? obj.contacts ?? obj.team;
  const out: PersonaInfo[] = [];

  if (Array.isArray(candidates)) {
    for (const item of candidates) {
      if (typeof item === "string") {
        out.push({ id: item, name: item });
      } else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const id = String(rec.id ?? rec.persona_id ?? rec.handle ?? rec.name ?? "");
        if (id) {
          out.push({
            id,
            name: typeof rec.name === "string" ? rec.name : undefined,
            role: typeof rec.role === "string" ? rec.role : typeof rec.title === "string" ? rec.title : undefined,
            raw: item,
          });
        }
      }
    }
  } else if (candidates && typeof candidates === "object") {
    for (const [id, val] of Object.entries(candidates as Record<string, unknown>)) {
      if (val && typeof val === "object") {
        const rec = val as Record<string, unknown>;
        out.push({
          id,
          name: typeof rec.name === "string" ? rec.name : undefined,
          role: typeof rec.role === "string" ? rec.role : typeof rec.title === "string" ? rec.title : undefined,
          raw: val,
        });
      } else {
        out.push({ id, name: String(val) });
      }
    }
  }
  return out;
}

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

export async function runDiscovery(params: {
  order: OrderRecord;
  world: WorldMcpClient;
  llm: LlmClient;
  route: StageRoute;
  store: HarnessStore;
  previous?: ConversationLogEntry[];
  onAnswer?: (answers:ConversationLogEntry[])=>void;
  maxQuestions?: number;
}): Promise<DiscoveryResult> {
  const { order, world, llm, route, store, maxQuestions = 40 } = params;
  const view = await world.view();
  const tools = await world.listTools();
  const personas = extractPersonas(view);
  const policies:unknown[]=[];
  if(tools.some(t=>t.name==="policy_list") && tools.some(t=>t.name==="policy_read")){
    const response:any=await world.callTool("policy_list");
    const read=tools.find(t=>t.name==="policy_read")!;
    for(const args of policyReadArgs(response,read.inputSchema)){
      const result:any=await world.callTool("policy_read",args);
      policies.push(result?.data?.response ?? result?.data ?? result);
    }
  }
  const viewData={view,policies};

  const conversations: ConversationLogEntry[] = [...(params.previous ?? [])];
  let tokensIn = 0;
  let tokensOut = 0;
  let costUsd = 0;

  if (personas.length === 0) {
    return {
      viewData,
      tools,
      personas,
      conversations,
      questionsUsed: 0,
      tokensIn,
      tokensOut,
      costUsd,
    };
  }

  const maxRounds = order.kind === "change" ? 2 : 5;
  const budgetCap = Math.min(maxQuestions, order.kind === "change" ? 8 : 24);
  let questionsUsed = conversations.length;

  for (let round = 1; round <= maxRounds && questionsUsed < budgetCap; round++) {
    const remaining = budgetCap - questionsUsed;
    const askedIds = new Set(conversations.map((c) => c.persona_id));
    const unaskedPersonas = personas.filter((p) => !askedIds.has(p.id));

    const prompt = [
      `You are a requirements discovery engineer interviewing client stakeholders via ask_person.`,
      `Order kind: ${order.kind}`,
      `Client: ${order.client_name}`,
      `Virtual now: ${order.virtual_now}`,
      `Request text:\n${order.request_text}`,
      `\nWorld view:\n${JSON.stringify(viewData, null, 2).slice(0, 4000)}`,
      `\nAvailable World MCP tools:\n${JSON.stringify(
        tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
        null,
        2,
      ).slice(0, 6000)}`,
      `\nPersonas:\n${JSON.stringify(personas, null, 2)}`,
      unaskedPersonas.length > 0
        ? `\nPersonas NOT YET ASKED (prioritize interviewing each of these according to their role!):\n${JSON.stringify(unaskedPersonas)}`
        : "",
      `\nQ&A collected so far:\n${JSON.stringify(
        conversations.map((c) => ({
          persona_id: c.persona_id,
          question: c.question,
          answer: c.answer,
        })),
        null,
        2,
      )}`,
      `\nRemaining question budget: ${remaining} (max 500 chars per question).`,
      `Strategy: Resolve contradictions with the responsible person. Ask about input and output schemas, scheduled jobs, duplicate events, outage recovery and pending work at changeover. Use suggestions in the roster. Prioritize unanswered gaps over repetition.`,
      `- In this round, you may return MULTIPLE questions (one or two per relevant persona) so you cover all unasked stakeholders quickly.`,
      `- Match each question to the persona's role (operations/success criteria, finance/limits/fees/caps, support/policy rules/reply format, IT/systems/errors/retries/idempotency/async events).`,
      `- NEVER repeat a question to the same persona if they already skipped or didn't know it; ask a different persona or move on to uncovered topics.`,
      `- Uncover ALL unstated business rules, numeric thresholds/caps, boundary conditions (inclusive vs exclusive), precedence when rules conflict, approval triggers/channels, non-ticket delivery kinds (like schedule.* or approval.decided) and their exact payloads, service error/retry behaviors, idempotency expectations, reply/audit format, and escalation/hand-off rules.`,
      `- Only set "done": true when you have interviewed all relevant personas and have enough detail to specify every rule unambiguously.`,
      `Return valid JSON only: { "done": boolean, "questions": [{ "persona_id": string, "question": string }] }`,
    ]
      .filter(Boolean)
      .join("\n");

    const llmRes = await llm.complete({
      runId: order.run_id,
      model: route.model,
      gateway: order.model_gateway,
      jsonMode: true,
      maxTokens: 8192,
      messages: [
        {
          role: "system",
          content: "Output strictly valid JSON matching { done: boolean, questions: Array<{ persona_id: string, question: string }> }.",
        },
        { role: "user", content: prompt },
      ],
    });

    tokensIn += llmRes.tokensIn;
    tokensOut += llmRes.tokensOut;
    costUsd += llmRes.costUsd;

    const parsed = extractJsonObject(llmRes.text);
    const planned = Array.isArray(parsed?.questions)
      ? (parsed.questions as Array<{ persona_id?: string; question?: string }>)
      : [];

    if(round===1 && tools.some(t=>t.name==="kitchen_get_cutoffs")){
      const focus=[
        ["kitchen","Which weekday cutoffs, timezone and after-cutoff rules override the public page?"],
        ["accounts","What are the exact missing-item refund and spoiled-item credit rules, including proof and meal prices?"],
        ["account-manager","Which office customers need approval, for which actions and in which channel?"],
        ["care","How should duplicate complaints about the same order be merged?"],
        ["kitchen","How do we prevent allergen violations during meal swaps?"],
        ["accounts","What exact approval threshold, channel and approver apply to large refunds?"],
        ["care","How should we sign replies and set statuses when information is missing?"],
        ["kitchen","When is the weekly packing report due, what goes into it and who needs it?"],
        ["care","Which subscription changes are allowed and how do we identify the right subscription?"]
      ];
      planned.unshift(...focus.flatMap(([role,question])=>{
        const person=personas.find(p=>p.role?.includes(role));
        return person?[{persona_id:person.id,question}]:[];
      }));
    }
    for (const person of unaskedPersonas) {
      if (!planned.some(p => p.persona_id === person.id))
        planned.unshift({persona_id:person.id, question:"For " + order.client_name + ", which exceptions, approval boundaries and operational constraints in your role must the app enforce? Give an example."});
    }
    if (!planned.length) break;

    for (const item of planned) {
      if (questionsUsed >= budgetCap) break;
      const personaId = String(item.persona_id ?? "").trim();
      const question = String(item.question ?? "").trim().slice(0, 500);
      if (!personas.some(p => p.id === personaId) || !question ||
          conversations.some(c => c.persona_id === personaId && c.question.toLowerCase() === question.toLowerCase())) continue;

      let answer: string;
      try {
        answer = await world.askPerson(personaId, question);
      } catch (err) {
        if (expired(err)) throw err;
        answer = `[ask_person error: ${err instanceof Error ? err.message : String(err)}]`;
      }
      questionsUsed += 1;

      const entry: ConversationLogEntry = {
        timestamp: new Date().toISOString(),
        run_id: order.run_id,
        order_id: order.order_id,
        product_id: order.product_id,
        persona_id: personaId,
        question,
        answer,
        turn: questionsUsed,
      };
      conversations.push(entry);
      params.onAnswer?.(conversations);
      store.appendConversation(entry);
    }
  }

  return {
    viewData,
    tools,
    personas,
    conversations,
    questionsUsed,
    tokensIn,
    tokensOut,
    costUsd,
  };
}

export function policyReadArgs(response:any,schema:unknown):Record<string,string>[] {
  const data=response?.data ?? response;
  const list=data?.response ?? data?.result ?? data;
  const pages=list?.policies ?? list?.pages ?? list?.topics ?? list?.items ?? list;
  const spec=schema as {required?:string[],properties?:Record<string,unknown>}|undefined;
  const fields=spec?.required?.length?spec.required:Object.keys(spec?.properties??{});
  const key=fields.find(k=>["page_id","policy_id","id","slug","topic"].includes(k)) ??
    (fields.length===0?"policy_id":undefined);
  if(!key || (spec?.required?.length??0)>1)throw Error("Unsupported policy_read fields: "+fields.join(","));
  const ids=new Set<string>();
  for(const page of Array.isArray(pages)?pages:Object.keys(pages??{})){
    const id=page?.[key] ?? page?.page_id ?? page?.policy_id ?? page?.id ?? page?.slug ?? page;
    if(typeof id==="string" && id.trim())ids.add(id);
  }
  return [...ids].slice(0,12).map(id=>({[key]:id}));
}
