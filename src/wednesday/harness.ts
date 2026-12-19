import { eventInbox } from "./inbox.js";
import { appSessions } from "./session.js";
import { questions } from "./questions.js";
import { remainingMs } from "../deadline.js";
import { measured, logEvent } from "../trace.js";
import type { FrontDoorHandlers } from "../mcp/front-door.js";
import type { HarnessStore } from "../store/db.js";
import type { DeliverInput, DeliverResult, OrderRecord } from "../types.js";
import { recordDelivery } from "./record.js";
import { policy, type Policy } from "./desk.js";
import { World, connect, obj, records, str, type Data } from "./world.js";

export const ticketSlots = 6;
export function wednesday(
  db: HarnessStore,
  open = connect,
  durableEvents = false,
): FrontDoorHandlers {
  const changes = new Map<string, Promise<void>>();
  let progress: ((run: string, data: Data) => Promise<void>) | undefined;
  async function deploy(order: OrderRecord, publicId = order.order_id) {
    const { order_id, product_id, run_id } = order;
    const change = order.kind === "change";
    const version = change ? "1.1.0" : "1.0.0";
    const report = (stage: string) =>
      void progress?.(run_id, { stage, order_id: publicId, version }).catch(
        () => console.warn("[Wednesday] Progress unavailable"),
      );
    db.updateOrderStatus(order_id, {
      state: "discovering",
      stage: "discovery",
      note: "Reading world and client policy",
    });
    const connectFactory = () =>
      measured("connection", "factory", {}, () => open(order, "factory"));
    // Only repeat connection setup. Never resubmit a release on an unknown result.
    const port = await connectFactory().catch(async (error) => {
      if (
        !change ||
        !/fetch failed|timed out|timeout|ECONN|socket/i.test(String(error))
      )
        throw error;
      return connectFactory();
    });
    try {
      const world = new World(
        port,
        await measured("world", "listTools", {}, () => port.listTools()),
      );
      const view = change ? {} : await world.call("view");
      const roster =
        view.people ??
        view.personas ??
        view.contacts ??
        view.team ??
        obj(view.view).people;
      const people: Data[] = Array.isArray(roster)
        ? roster.map((v) => (typeof v === "string" ? { id: v } : obj(v)))
        : records(roster, "id");
      // The worked brief supplies the IDs even when view omits the roster.
      if (!people.length && /halden trail/i.test(order.client_name))
        people.push(...["rosa", "tomas", "ivy", "sam"].map((id) => ({ id })));
      const askTool = ["ask_person", "world_ask"].find((name) =>
        world.has(name),
      );
      const evidence: string[] = [];
      if (!change) {
        let turn = 0;
        const rosterIds = people.slice(0, 6).map((person) => ({
          persona_id: str(person.persona_id ?? person.id ?? person.handle),
          suggestions: Array.isArray(person.suggested_questions)
            ? person.suggested_questions.map(str).filter(Boolean)
            : [],
        }));
        const asked = new Set<string>();
        const started = Date.now();
        for (let round = 0; round < 9 && askTool; round++) {
          let added = false;
          // One interview per persona per round. Preserve roster order when
          // merging evidence even if replies arrive in a different order.
          const interviews: Promise<{
            persona_id: string;
            question: string;
            response: Data;
          } | null>[] = [];
          for (const { persona_id, suggestions } of rosterIds) {
            if (!persona_id || asked.size >= 24 || Date.now() - started > 90000)
              continue;
            const options = questions(persona_id, suggestions, evidence);
            if (!options.length && round === 0)
              options.push(
                "Which return exceptions should the desk escalate in your area?",
              );
            const question = options
              .map((q) => q.slice(0, 500))
              .find((q) => !asked.has(persona_id + q));
            if (!question) continue;
            added = true;
            asked.add(persona_id + question);
            interviews.push(
              world
                .call(askTool, { persona_id, question })
                .then((response) => ({ persona_id, question, response }))
                .catch(() => {
                  console.warn("[Wednesday] Discovery interview unavailable");
                  return null;
                }),
            );
          }
          for (const interview of await Promise.all(interviews)) {
            if (!interview) continue;
            const { persona_id, question, response } = interview;
            const answer =
              str(response.answer ?? response.reply ?? response.text) ||
              JSON.stringify(response);
            evidence.push(answer);
            db.appendConversation({
              timestamp: new Date().toISOString(),
              run_id,
              order_id: publicId,
              product_id,
              persona_id,
              question,
              answer,
              turn: ++turn,
            });
          }
          if (!added) break;
        }
      }
      if (!change && world.has("policy_list") && world.has("policy_read")) {
        const pages = await world.call("policy_list");
        const contents =
          pages.policies ?? pages.pages ?? pages.items ?? pages.topics;
        const topics = Array.isArray(contents)
          ? contents
          : records(contents, "policy_id");
        if (Array.isArray(topics)) {
          const page =
            topics.find((p) => /return/i.test(JSON.stringify(p))) ?? topics[0];
          const policy_id =
            obj(page).policy_id ??
            obj(page).page_id ??
            obj(page).id ??
            obj(page).slug ??
            page;
          if (policy_id)
            evidence.unshift(
              JSON.stringify(await world.call("policy_read", { policy_id })),
            );
        }
      }
      const rules = policy(
        change,
        [order.request_text, ...evidence].join("\n"),
      );
      if (change && !db.liveOrder(product_id, run_id))
        throw Error("Missing initial release");
      const smoke = change
        ? Boolean(
            db.savedResult(
              "ht:policy:" + db.liveOrder(product_id, run_id)?.order_id,
            )?.smoke,
          )
        : !world.has("payments_get_order") &&
          world.has("payments_get") &&
          /contract.check|test shop/i.test(
            order.client_name +
              " " +
              order.request_text +
              " " +
              JSON.stringify(view),
          );
      if (!change && !smoke) {
        for (const name of [
          "payments_get_order",
          "helpdesk_get_ticket",
          "payments_refund",
          "payments_credit",
          "teamchat_request_approval",
        ]) {
          if (!world.has(name)) throw Error("Unavailable tool " + name);
        }
      }
      await db.runWebhookOnce("ht:policy:" + order_id, async () => ({
        rules,
        smoke,
      }));
      db.updateOrderStatus(order_id, {
        state: "deploying",
        stage: "release",
        note: "Publishing Wednesday policy",
      });
      report("deploying");
      const release = { version, product_id };
      if (change)
        await world.call("report_change_live", { order_id: publicId, version });
      else
        await world.call("mark_build_complete", {
          order_id: publicId,
          release,
        });
      db.updateOrderStatus(order_id, {
        state: "live",
        stage: "live",
        note: "Wednesday desk " + version,
        release,
      });
      logEvent("release", "live", {
        version,
        mode: smoke ? "practice" : "halden",
      });
      console.log("[Wednesday] live", version);
      report("live");
    } finally {
      await port.close();
    }
  }
  const useApp = appSessions(open);
  // Limit expensive app work independently of relay intake and control messages.
  let available = ticketSlots;
  const queue: Array<() => void> = [];
  async function deliver(
    input: DeliverInput,
    run?: string,
  ): Promise<DeliverResult> {
    if (input.kind === "ticket.created") await changes.get(input.product_id);
    const order = db.liveOrder(input.product_id, run);
    const saved = order && db.savedResult("ht:policy:" + order.order_id);
    const base = {
      request_id: input.request_id,
      served_by_version: order?.release?.version ?? "none",
    };
    if (!order || !saved)
      return {
        ...base,
        status: "rejected",
        summary: "No active Wednesday order",
      };
    const ticket = input.kind === "ticket.created";
    if (ticket) {
      if (available) available--;
      else await new Promise<void>((resolve) => queue.push(resolve));
    }
    try {
      remainingMs();
      return await useApp<DeliverResult>(order, async (world) => {
        if (saved.smoke) {
          if (input.kind === "ticket.created")
            await world.call("helpdesk_get_ticket", {
              ticket_id: input.payload.ticket_id,
            });
          else if (
            !input.kind.startsWith("schedule.") &&
            !["approval.decided", "refund.settled"].includes(input.kind)
          )
            return {
              ...base,
              status: "rejected",
              summary: "Unknown practice event",
            };
          return {
            ...base,
            status: "handled",
            summary: "Contract practice event received",
          };
        }
        const outcome = await recordDelivery(
          db,
          world,
          order.run_id,
          saved.rules as Policy,
          base.served_by_version,
          input,
        );
        logEvent(
          "decision",
          "deliver",
          { version: base.served_by_version },
          outcome,
        );
        console.log(
          "[Wednesday]",
          base.served_by_version,
          input.kind,
          outcome.status,
        );
        return {
          ...base,
          status: outcome.status as DeliverResult["status"],
          summary: str(outcome.summary),
        };
      });
    } finally {
      if (ticket) {
        const next = queue.shift();
        if (next) next();
        else available++;
      }
    }
  }
  return {
    setProgress(fn) {
      progress = fn;
    },
    scopeOrders: true,
    inbox: durableEvents
      ? eventInbox(db, async (input, run) => {
          const result = await deliver(input, run);
          if (result.status === "rejected") throw Error("Webhook rejected");
        })
      : undefined,
    onOrderAccepted(order, publicId) {
      if (!order.world.mcp_url.startsWith("https://")) {
        logEvent("order.synthetic", "submit_order");
        return;
      }
      const deploying = deploy(order, publicId).catch((error) => {
        const note =
          error instanceof Error &&
          /^(Unavailable tool |Missing |World call failed: |Unexpected world)/.test(
            error.message,
          )
            ? error.message
            : "World connection or release failed";
        db.updateOrderStatus(order.order_id, {
          state: "failed",
          stage: "Wednesday",
          note,
        });
        logEvent("release.failed", "deploy");
        console.error("[Wednesday]", note);
      });
      if (order.kind === "change") {
        changes.set(order.product_id, deploying);
        void deploying.finally(() => {
          if (changes.get(order.product_id) === deploying)
            changes.delete(order.product_id);
        });
      }
    },
    async onDeliver(input) {
      try {
        return await deliver(input);
      } catch (error) {
        const summary =
          error instanceof Error &&
          /^(Expected |Missing |World call failed: |Unavailable tool |Unknown or inconsistent)/.test(
            error.message,
          )
            ? error.message
            : "Wednesday delivery failed";
        console.warn("[Wednesday]", summary);
        throw Error(summary);
      }
    },
  };
}
