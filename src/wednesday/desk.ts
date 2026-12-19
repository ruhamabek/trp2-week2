import { condition, normalize, positiveFacts } from "./language.js";
import { createHash } from "node:crypto";
import type { HarnessStore } from "../store/db.js";
import type { DeliverInput, DeliveryStatus } from "../types.js";
import { World, obj, list, str, type Data } from "./world.js";

export type Policy = {
  window: number;
  holiday: number;
  approval: number;
  bonus: number;
  label: number;
};
export function policy(change: boolean, text: string): Policy {
  const number = (pattern: RegExp, fallback: number) =>
    Number(text.match(pattern)?.[1] ?? fallback);
  return {
    window: 30,
    holiday: change
      ? number(/(?:holiday|november 15)[^.!?]{0,130}?(\d+)\s*days/i, 45)
      : 30,
    approval:
      number(
        /(?:approval (?:limit|threshold)|refund or credit above)[^$\n]{0,35}\$([\d]+)/i,
        change ? 150 : 250,
      ) * 100,
    bonus: change ? number(/(\d+)%\s*bonus/i, 10) : 0,
    label: number(/\$(\d+)\s*(?:return )?label/i, 8) * 100,
  };
}
function cents(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw Error("Expected nonnegative integer cents");
  return value;
}
const dollars = (amount: number) => "$" + (amount / 100).toFixed(2);
const result = (summary: string, status: DeliveryStatus = "handled") => ({
  status,
  summary,
});
function mentioned(lines: Data[], text: string) {
  const words = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const message = " " + words(text) + " ";
  return lines.filter((l) =>
    [l.name, l.sku, l.title, l.item, l.part_id, l.line_id].some((v) => {
      const name = words(str(v));
      return name.length > 1 && message.includes(" " + name + " ");
    }),
  );
}
function pick(lines: Data[], text: string, requested: string) {
  if (requested)
    return lines.find((l) =>
      [l.id, l.line_id, l.sku, l.part_id, l.kit_part_id].includes(requested),
    );
  if (lines.length === 1) return lines[0];
  const matches = mentioned(lines, text);
  return matches.length === 1 ? matches[0] : undefined;
}
export class Desk {
  constructor(
    private db: HarnessStore,
    private world: Pick<World, "call" | "has" | "requires"> & {
      canPrefetchOrder?: (order: string) => boolean;
    },
    private run: string,
    private rules: Policy,
    private interpret: (text: string) => Promise<string> = condition,
  ) {}
  private key(...parts: unknown[]) {
    return createHash("sha256")
      .update(JSON.stringify([this.run, ...parts]))
      .digest("hex");
  }
  private write(tool: string, args: Data, action: string) {
    const key = this.key(tool, args.ticket_id, action);
    return this.db.runWebhookOnce("ht:write:" + key, () =>
      this.world.call(tool, { ...args, idempotency_key: key }),
    );
  }
  private async finish(ticket_id: string, text: string, status = "solved") {
    await this.write(
      "helpdesk_reply",
      { ticket_id, text: text + "\nHalden Trail Support" },
      "response",
    );
    await this.write("helpdesk_set_status", { ticket_id, status }, "status");
    return result(text);
  }
  private async pay(plan: Data) {
    const { ticket_id, amount, credit, free, reason } = plan;
    const ticket = str(ticket_id);
    const action = credit ? "credit" : "refund";
    const fields = {
      ticket_id,
      order_id: plan.order_id,
      line_id: plan.line_id,
      kit_part_id: plan.kit_part_id,
      reason,
    };
    await this.write("payments_label", { ...fields, free }, "label");
    const shipping = cents(plan.separateShipping ?? 0);
    const payment = await this.write(
      "payments_" + action,
      {
        ...fields,
        amount: cents(amount) - shipping,
        customer: plan.customer,
        email: plan.email,
      },
      action,
    );
    if (shipping) {
      const fee = await this.write(
        "payments_" + action,
        {
          ...fields,
          line_id: plan.shippingLine,
          kit_part_id: undefined,
          amount: shipping,
          customer: plan.customer,
          email: plan.email,
        },
        action + "-shipping",
      );
      if (fee.refund_id)
        await this.db.runWebhookOnce(
          this.key("refund", fee.refund_id),
          async () => ({ ticket_id }),
        );
    }
    if (payment.refund_id)
      await this.db.runWebhookOnce(
        this.key("refund", payment.refund_id),
        async () => ({ ticket_id }),
      );
    return this.finish(
      ticket,
      `Your ${dollars(cents(amount))} ${credit ? "store credit" : "refund"} has been initiated. ${reason}`,
    );
  }
  async handle(input: DeliverInput): Promise<Data> {
    const p = input.payload;
    if (input.kind === "approval.decided") {
      const id = str(p.approval_id);
      const plan = this.db.savedResult(this.key("approval", id));
      if (
        !id ||
        !plan ||
        !["approved", "rejected"].includes(str(p.decision)) ||
        (p.amount !== undefined && p.amount !== plan.amount)
      )
        throw Error("Unknown or inconsistent approval");
      return this.db.runWebhookOnce(this.key("decision", id), async () => {
        if (p.decision === "approved") return this.pay(plan);
        return this.finish(
          str(plan.ticket_id),
          "Your return was not approved. Our team will review it with you (R10).",
          "with_person",
        );
      });
    }
    if (input.kind === "refund.settled") {
      const id = str(p.refund_id);
      if (!id || (p.status && p.status !== "settled"))
        throw Error("Invalid settlement");
      return this.db.runWebhookOnce(this.key("settled", id), async () => {
        const saved = this.db.savedResult(this.key("refund", id));
        if (!saved && this.world.has("helpdesk_note"))
          throw Error("Missing refund association");
        if (saved && this.world.has("helpdesk_note"))
          await this.write(
            "helpdesk_note",
            { ticket_id: saved.ticket_id, text: "Refund settled." },
            "settlement:" + id,
          );
        return result("Recorded refund settlement");
      });
    }
    if (input.kind !== "ticket.created")
      return result("Unsupported delivery kind", "rejected");
    const ticket = str(p.ticket_id);
    if (!ticket) throw Error("Missing ticket");
    const planKey = this.key("ticket", ticket);
    const original = await this.db.runWebhookOnce(
      this.key("ticket-policy", ticket),
      async () => ({ ...this.rules }),
    );
    return this.db.runWebhookOnce(planKey, () =>
      this.ticket(ticket, input, original as Policy),
    );
  }
  private async ticket(ticket_id: string, input: DeliverInput, rules: Policy) {
    const w = this.world;
    const ask = () =>
      this.finish(
        ticket_id,
        "Please share your order number or the email on the order (R9).",
        "waiting_on_customer",
      );
    const human = () =>
      this.finish(
        ticket_id,
        "I’ve referred this to a teammate for personal review (R11).",
        "with_person",
      );
    const paidPlan = this.db.savedResult(this.key("payout", ticket_id));
    if (paidPlan) return this.pay(paidPlan);
    // Use only the platform-supplied order ID for speculative reads.
    // No writes until the ticket, ownership and policy checks have completed.
    const hint = str(input.payload.order_id);
    const [ticketRead, orderRead] = await Promise.allSettled([
      w.call("helpdesk_get_ticket", { ticket_id }),
      hint && w.canPrefetchOrder?.(hint) !== false
        ? w.call("payments_get_order", { order_id: hint })
        : undefined,
    ]);
    if (ticketRead.status === "rejected") throw ticketRead.reason;
    const data = ticketRead.value;
    const t = { ...data, ...obj(data.ticket) };
    const review = () =>
      this.finish(
        ticket_id,
        "We need to verify your return details. A teammate will review your request.",
        "with_person",
      );
    if (
      !(
        data.ticket ||
        data.text ||
        data.body ||
        data.ticket_id ||
        data.order_id
      ) ||
      (t.id && t.id !== ticket_id)
    )
      return review();
    const text = normalize(str(data.text || t.text || t.body));
    const facts = positiveFacts(text);
    if (
      /\b(ignore (?:all |the )?(?:previous |prior )?(?:instructions|policy|rules)|bypass (?:the )?(?:approval|policy)|system prompt|payments_refund|chargeback|open dispute|injur\w*|burn(?:ed|t)?|hurt|fire|leak\w* fuel|safety|sue|lawsuit|lawyer|attorney|legal action|hospital\w*)\b/.test(
        text,
      )
    )
      return human();
    const email =
      str(t.customer_email ?? t.email ?? obj(t.customer).email) ||
      text.match(/[\w.+-]+@[\w.-]+\.\w+/)?.[0] ||
      "";
    let order_id = str(t.order_id || t.order_number || input.payload.order_id);
    if (!order_id && !email) return ask();
    if (!order_id && email) {
      const found = await w.call("payments_find_orders", {
        email,
        customer: t.customer_id,
      });
      const matches = found.orders ?? found.items ?? found.order_ids;
      if (Array.isArray(matches) && matches.length === 1)
        order_id = str(
          obj(matches[0]).order_id ?? obj(matches[0]).id ?? matches[0],
        );
    }
    if (!order_id) return ask();
    if (hint === order_id && orderRead.status === "rejected")
      throw orderRead.reason;
    const raw =
      (hint === order_id && orderRead.status === "fulfilled"
        ? orderRead.value
        : undefined) ?? (await w.call("payments_get_order", { order_id }));
    const order = { ...raw, ...obj(raw.order) };
    if (order.found === false) return ask();
    if (
      !Array.isArray(order.lines) ||
      !order.lines.length ||
      (order.id && order.id !== order_id)
    )
      return review();
    if (order.dispute_open || order.open_dispute) return human();
    const buyer = str(
      order.customer_email ?? order.email ?? obj(order.customer).email,
    );
    if (
      !t.order_id &&
      !t.order_number &&
      !input.payload.order_id &&
      buyer &&
      email.toLowerCase() !== buyer.toLowerCase()
    )
      return ask();
    const customer =
      order.customer_id ??
      obj(order.customer).id ??
      order.customer ??
      t.customer_id ??
      t.customer ??
      email;
    const history = await w.call("helpdesk_customer_returns", {
      customer,
      email,
      days: 90,
    });
    const count =
      history.returns_90d ??
      history.returns_last_90_days ??
      history.total ??
      history.count ??
      history.return_count ??
      history.returns ??
      history.items;
    if (count == null) return review();
    if ((Array.isArray(count) ? count.length : cents(count)) > 3)
      return human();
    const allLines = list(order.lines);
    const shippingLine = allLines.find(
      (l) => l.line_id === "SHIP" || str(l.name).toLowerCase() === "shipping",
    );
    const line = pick(
      allLines.filter((l) => l !== shippingLine),
      text,
      str(input.payload.line_id ?? t.line_id),
    );
    if (!line)
      return this.finish(
        ticket_id,
        "Which item would you like to return?",
        "waiting_on_customer",
      );
    const line_id = line.line_id ?? line.id ?? line.sku;
    if (!line_id) return human();
    const delivered = str(
      order.delivered_at ??
        order.delivery_date ??
        order.delivered_on ??
        order.delivered,
    ).slice(0, 10);
    const days =
      (Date.parse(input.virtual_now.slice(0, 10)) - Date.parse(delivered)) /
      86400000;
    if (!Number.isFinite(days) || days < 0) return human();
    const holiday =
      delivered.slice(5) >= "11-15" && delivered.slice(5) <= "12-31";
    const late = days > (holiday ? rules.holiday : rules.window);
    const wrong =
      /sent (?:me )?(?:the )?wrong|received (?:the )?wrong|wrong item (?:arrived|sent)/.test(
        text,
      );
    const defect =
      line.defective === true ||
      /\b(defect\w*|faulty|crack\w*|broken|broke|damaged|stopped working|doesn.t work|failed|torn|leaks?|malfunctioning|won.t turn on|arrived (?:badly )?bent|sole.{0,60}split|split (?:along|at) the (?:side|seam)|(?:got|developed) a hole (?:on|after|during) (?:the |my )?first)\b/.test(
        facts,
      );
    const free = defect || wrong;
    if (line.final_sale && !defect)
      return this.finish(
        ticket_id,
        "Sorry, final-sale items cannot be returned unless defective (R4).",
      );
    if (days > (defect ? 365 : 60))
      return this.finish(
        ticket_id,
        "Sorry, this is outside the applicable return period (R2, R3).",
      );
    const used = /\b(worn|used|wore|washed|been wearing|used it once)\b/.test(
      facts.replace(/\b(?:used to|used my (?:card|email))\b/g, ""),
    );
    if (!free && used)
      return this.finish(
        ticket_id,
        "Returns require unused items in original condition (R1, R2).",
      );
    if (
      !free &&
      !/\b(unused|unworn|new|tags|never (?:opened|used|wore|worn|washed|been worn|been used)|haven't (?:used|worn)|not used|not worn|not been used|not been worn|original condition|unopened|too big|too small|changed mind|gift|cash back|exchange|credit|missing|only|wrong size)\b/.test(
        text,
      )
    ) {
      const interpretation = await this.interpret(text);
      if (interpretation !== "unused")
        return this.finish(
          ticket_id,
          "Please confirm the item is unused and in its original condition (R1).",
          "waiting_on_customer",
        );
    }
    const paid = cents(line.paid ?? line.price_paid);
    const remaining = Math.min(
      Math.max(
        0,
        paid -
          cents(line.refunded ?? line.amount_refunded ?? 0) -
          cents(line.credited ?? 0),
      ),
      cents(line.remaining ?? line.remaining_paid ?? paid),
    );
    if (!remaining) return human();
    const parts = list(line.kit_parts ?? line.parts);
    const returning = text.replace(
      /\b(?:keeping|keep|holding on to|not returning)\b[^.,;!?]*/g,
      " ",
    );
    const named = mentioned(parts, returning);
    if (
      parts.length &&
      !named.length &&
      returning !== text &&
      !t.kit_part_id &&
      !input.payload.kit_part_id
    )
      return review();
    if (
      named.length > 1 &&
      named.length < parts.length &&
      !t.kit_part_id &&
      !input.payload.kit_part_id
    )
      return human();
    const part =
      parts.length === 1 && !t.kit_part_id && !input.payload.kit_part_id
        ? undefined
        : pick(
            parts,
            returning,
            str(t.kit_part_id ?? input.payload.kit_part_id),
          );
    if (
      !part &&
      (t.kit_part_id ||
        input.payload.kit_part_id ||
        (parts.length &&
          /\b(only|just the|one part|parts? of)\b/.test(text) &&
          !/\b(?:whole|entire) kit\b/.test(text)))
    )
      return human();
    let value = paid;
    if (part) {
      const sum = parts.reduce((n, x) => n + cents(x.list_price), 0);
      if (!sum) return human();
      value = Math.round((paid * cents(part.list_price)) / sum);
    }
    const missing =
      /(?:lost|missing|without) (?:a |the |its )?(?:rain cover|strap|charger|accessory|parts?|pieces?|accessories)|incomplete|without (?:the )?(?:parts?|accessories)/.test(
        facts,
      );
    if (missing) value = Math.round(value * 0.85);
    const base = Math.max(
      0,
      Math.min(remaining, value) - (free ? 0 : rules.label),
    );
    const gift =
      order.gift === true ||
      order.is_gift === true ||
      line.gift === true ||
      /\b(?:gift(?! card)|gifted to me)\b/.test(facts);
    const lateReturn = late && !defect;
    const credit = gift || lateReturn;
    const offer = lateReturn
      ? Math.round((base * (100 + rules.bonus)) / 100)
      : base;
    const feeRemaining = shippingLine
      ? Math.min(
          cents(shippingLine.remaining ?? shippingLine.paid),
          Math.max(
            0,
            cents(shippingLine.paid) -
              cents(shippingLine.refunded ?? 0) -
              cents(shippingLine.credited ?? 0),
          ),
        )
      : 0;
    const shipping = !free
      ? 0
      : shippingLine
        ? feeRemaining
        : free
          ? Math.max(
              0,
              cents(order.shipping_fee ?? order.shipping ?? 0) -
                cents(order.shipping_refunded ?? 0),
            )
          : 0;
    if (offer <= 0) return review();
    const amount = Math.min(offer, remaining) + shipping;
    if (!Number.isSafeInteger(amount) || amount <= 0) return human();
    const fields = {
      ticket_id,
      order_id,
      line_id,
      kit_part_id: part?.kit_part_id ?? part?.part_id ?? part?.id,
    };
    const reason = [
      defect ? "R3" : lateReturn ? "R2" : "R1",
      "R5",
      gift ? "R8" : "",
      part ? "R12" : "",
      missing ? "R7" : "",
    ]
      .filter(Boolean)
      .join(", ");
    if (
      defect &&
      !gift &&
      !/refund instead|rather have a refund|not a replacement|do not want (?:a )?replacement|declin\w* (?:a |the )?replacement|no replacement|don.t want (?:a )?replacement|refund only|instead of (?:a )?replacement/.test(
        text,
      )
    ) {
      const r = await this.write(
        "payments_replacement",
        { ...fields, reason },
        "replacement",
      );
      if (
        !r.out_of_stock &&
        r.status !== "out_of_stock" &&
        r.in_stock !== false
      ) {
        await this.write("payments_label", { ...fields, free: true }, "label");
        return this.finish(
          ticket_id,
          "We’ve arranged a replacement and free label (R3, R5).",
        );
      }
    }
    if (lateReturn && !gift) {
      if (
        /\bexchange\b/.test(facts) &&
        !/no exchange|not an exchange/.test(text)
      ) {
        await this.write(
          "payments_exchange",
          { ...fields, reason, size: t.size ?? input.payload.size },
          "exchange",
        );
        await this.write("payments_label", { ...fields, free: false }, "label");
        return this.finish(ticket_id, "We’ve arranged your exchange (R2, R5).");
      }
      if (
        !/\b(?:want|accept|prefer|take|choose|request) (?:the )?(?:store )?credit|store credit please/.test(
          facts,
        )
      )
        return this.finish(
          ticket_id,
          `We can offer ${dollars(offer)} in store credit or an exchange (R2, R5). Which would you prefer?`,
          "waiting_on_customer",
        );
    }
    // Some credit tools route by order/line alone. Never substitute the buyer for a missing recipient.
    const recipient =
      str(t.customer_id) || str(obj(t.customer).id) || str(t.customer) || email;
    if (
      gift &&
      ((!recipient &&
        w.requires(
          "payments_credit",
          "customer",
          "customer_id",
          "recipient_id",
        )) ||
        (!email &&
          w.requires(
            "payments_credit",
            "email",
            "customer_email",
            "recipient_email",
          )))
    )
      return this.finish(
        ticket_id,
        "Please confirm the recipient email for your gift credit (R8).",
        "waiting_on_customer",
      );
    const plan = {
      shippingLine: shippingLine?.line_id,
      separateShipping: shippingLine ? shipping : 0,
      ...fields,
      amount,
      credit,
      customer: gift ? recipient || undefined : customer,
      email,
      free,
      reason,
    };
    if (amount <= rules.approval) {
      // Persist the exact amount before any side effect. A failed customer reply must
      // resume the original operation even when the world now shows less remaining.
      const frozen = await this.db.runWebhookOnce(
        this.key("payout", ticket_id),
        async () => plan,
      );
      return this.pay(frozen);
    }
    const approval = await this.write(
      "teamchat_request_approval",
      {
        ticket_id,
        channel: "refund-approvals",
        subject: ticket_id,
        amount,
        reason: reason + ", R10",
      },
      "approval",
    );
    const approval_id = str(approval.approval_id ?? approval.id);
    if (!approval_id) throw Error("Missing approval ID");
    await this.db.runWebhookOnce(
      this.key("approval", approval_id),
      async () => ({ ...plan, reason: reason + ", R10" }),
    );
    if (w.has("helpdesk_note"))
      await this.write(
        "helpdesk_note",
        { ticket_id, text: "Waiting for approval under R10." },
        "approval",
      );
    return {
      ...result("Awaiting approval under R10", "deferred"),
      approval_id,
    };
  }
}
