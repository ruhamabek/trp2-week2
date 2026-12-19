// file: src/app.ts

export interface DeliveryInput {
  product_id: string;
  request_id: string;
  kind: string;
  virtual_now: string;
  payload: Record<string, unknown>;
}

export interface DeliveryContext {
  productId: string;
  version: string;
  world: {
    callTool(name: string, args?: Record<string, unknown>): Promise<unknown>;
  };
  state: {
    getIdempotent<T = unknown>(key: string): T | null;
    saveIdempotent(key: string, value: unknown): void;
    getKv<T = unknown>(key: string): T | null;
    setKv(key: string, value: unknown): void;
  };
  llmConfig: {
    openaiBaseUrl?: string;
    anthropicBaseUrl?: string;
    apiKey?: string;
    model?: string;
  };
}

export interface DeliveryOutput {
  status: "handled" | "deferred" | "rejected";
  summary: string;
}

type Obj = Record<string, any>;

const SIGNATURE = "Halden Trail Support";
const LABEL_FEE = 8;
const APPROVAL_LIMIT = 150;
const LATE_WINDOW_END = 60;
const DEFECT_COVERAGE_DAYS = 365;

const SAFETY_RE =
  /\b(injur(y|ies|ed)|burn|burned|burnt|flared|flared up|hurt|cut my|wound|bruise|rash|blister|bleeding|hospital|doctor|medical|safety|emergency|pain|allergic|allergy)\b/i;
const LEGAL_RE = /\b(lawyer|attorney|court|sue|suing|legal action|small claims)\b/i;
const DEFECTIVE_RE = /\b(defect|defective|defect(s)?|broke|broken|crack|cracked|leak|leaked|faulty|damaged|stopped working)\b/i;
const SHIPPING_ERROR_RE =
  /\b(wrong item|shipped(?: the)? wrong|sent(?: the)? wrong|received(?: the)? wrong|incorrect item|damaged on arrival|arrived damaged|wrong product)\b/i;
const MISSING_RE =
  /\b(missing|incomplete|forgot|absent)\b|\blost\s+(?:the|a|an|my|its|part|parts)\b|\bwithout\s+(?:the|its|all|original)\s+/i;
const DECLINE_RE =
  /\b(no replacement|don'?t want (?:a |the )?replacement|do not want (?:a |the )?replacement|decline(?:d|s)?(?: replacement)?|refund instead|prefer(?:ring)? (?:a )?refund)\b/i;

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}
function bool(v: unknown): boolean {
  return v === true || v === "true" || v === 1 || v === "1";
}
function round2(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
function utcDay(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}
function dayDiff(deliveredAt: string, now: string): number {
  const a = new Date(deliveredAt);
  const b = new Date(now);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
  return Math.round((utcDay(b) - utcDay(a)) / 86400000);
}
function isHolidayDelivery(deliveredAt: string): boolean {
  const d = new Date(deliveredAt);
  if (Number.isNaN(d.getTime())) return false;
  const month = d.getUTCMonth();
  const day = d.getUTCDate();
  return (month === 10 && day >= 15) || month === 11;
}
function pickLine(lines: Obj[], body: string): Obj {
  const b = body.toLowerCase();
  for (const l of lines) {
    const name = String(l?.item ?? l?.name ?? "").toLowerCase();
    if (name && b.includes(name)) return l;
  }
  return lines[0] ?? {};
}

function errStatus(v: unknown): number {
  const o = (v ?? {}) as Obj;
  const raw = Number(o.status ?? o.statusCode ?? o.code ?? o.response?.status ?? 0);
  return Number.isFinite(raw) ? raw : 0;
}
function errText(v: unknown): string {
  try {
    const s = JSON.stringify(v);
    if (s && s !== "{}" && s !== "null") return s;
  } catch {
    /* ignore */
  }
  return String(v ?? "");
}
function isTransient(err: unknown): boolean {
  const st = errStatus(err);
  if ([408, 425, 429, 500, 502, 503, 504].includes(st)) return true;
  return /\b(408|429|500|502|503|504)\b|unavailable|temporar|try again|retry|rate limit|timeout|timed out|bad gateway|busy/i.test(
    errText(err),
  );
}
function isTransientResponse(res: Obj): boolean {
  if (res && res.error) return isTransient(res.error) || isTransient(res);
  const st = errStatus(res);
  return st >= 400 || (res as Obj).ok === false;
}

async function getTicket(world: DeliveryContext["world"], ticketId: string): Promise<Obj> {
  let last: unknown = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = (await world.callTool("helpdesk_get_ticket", { ticket_id: ticketId })) as Obj;
      if (res && typeof res === "object" && !isTransientResponse(res)) return res;
      last = res;
      if (isTransientResponse(res) && !isTransient(res)) break;
    } catch (err) {
      last = err;
      if (!isTransient(err)) break;
    }
    await sleep(Math.min(120, 10 * Math.pow(2, attempt)));
  }
  if (last instanceof Error) {
    throw last;
  }
  if (last && typeof last === "object" && isTransientResponse(last)) {
    throw new Error(errText(last));
  }
  return {};
}

async function replyTo(
  ctx: DeliveryContext,
  ticketId: string,
  text: string,
  key: string,
): Promise<void> {
  if (!ticketId) return;
  await ctx.world.callTool("helpdesk_reply", {
    ticket_id: ticketId,
    body: `${text}\n\n${SIGNATURE}`,
    idempotency_key: key,
  });
}

async function setStatus(
  ctx: DeliveryContext,
  ticketId: string,
  status: string,
  key: string,
): Promise<void> {
  if (!ticketId) return;
  await ctx.world.callTool("helpdesk_set_status", {
    ticket_id: ticketId,
    status,
    idempotency_key: key,
  });
}

async function askForOrder(ctx: DeliveryContext, ticketId: string, reason: string): Promise<void> {
  await replyTo(
    ctx,
    ticketId,
    `We could not match your request to an order yet (${reason}). Please reply with your order number or the email used at checkout and we will pick it right up.`,
    `reply-missing-${ticketId}`,
  );
  await setStatus(ctx, ticketId, "waiting_on_customer", `status-missing-${ticketId}`);
}

async function escalate(
  ctx: DeliveryContext,
  ticketId: string,
  rule: string,
  why: string,
): Promise<DeliveryOutput> {
  await replyTo(
    ctx,
    ticketId,
    `I am passing this to a member of our team (${rule}: ${why}). No refund has been issued yet.`,
    `reply-escalate-${ticketId}`,
  );
  await setStatus(ctx, ticketId, "with_person", `status-escalate-${ticketId}`);
  return { status: "handled", summary: `Escalated to a person under ${rule} (${why}).` };
}

async function handleApprovalDecision(
  input: DeliveryInput,
  ctx: DeliveryContext,
): Promise<DeliveryOutput> {
  const p = (input.payload ?? {}) as Obj;
  const approvalId = String(p.approval_id ?? p.approvalId ?? "");
  const eventId = String(p.event_id ?? p.eventId ?? input.request_id);
  const doneKey = `approval_done:${approvalId || "none"}:${eventId}`;
  if (ctx.state.getIdempotent(doneKey)) {
    return { status: "handled", summary: "Duplicate approval.decided ignored." };
  }
  const meta = (approvalId ? ctx.state.getKv<Obj>(`approval:${approvalId}`) : null) ?? {};
  const approved = p.approved === true || p.decision === "approved" || p.status === "approved";
  if (!approved) {
    ctx.state.saveIdempotent(doneKey, true);
    return { status: "handled", summary: "Approval declined; no payout issued." };
  }
  const orderNumber = String(meta.order_number ?? p.order_number ?? "");
  const amount = round2(num(meta.amount ?? p.amount));
  const ticketId = String(meta.ticket_id ?? p.ticket_id ?? "");
  const actionType = String(meta.action_type ?? p.action_type ?? "");
  const isGift = bool(meta.is_gift ?? p.is_gift) || actionType === "credit";
  if (orderNumber && amount > 0) {
    await ctx.world.callTool(isGift ? "payments_credit" : "payments_refund", {
      order_number: orderNumber,
      amount,
      idempotency_key: `payout:${approvalId}:${eventId}`,
    });
  }
  if (ticketId) {
    await replyTo(
      ctx,
      ticketId,
      `Your ${isGift ? "store credit" : "refund"} of $${amount.toFixed(2)} was approved by our team (R10).`,
      `reply-approved-${ticketId}`,
    );
    await setStatus(ctx, ticketId, "solved", `status-approved-${ticketId}`);
  }
  ctx.state.saveIdempotent(doneKey, true);
  return { status: "handled", summary: `Approved payout of $${amount.toFixed(2)} executed once.` };
}

export async function handleDelivery(
  input: DeliveryInput,
  ctx: DeliveryContext,
): Promise<DeliveryOutput> {
  if (input.kind === "approval.decided") return handleApprovalDecision(input, ctx);
  if (input.kind !== "ticket.created") {
    return { status: "handled", summary: `Ignored unsupported delivery kind ${input.kind}.` };
  }

  const payload = (input.payload ?? {}) as Obj;
  const now = input.virtual_now;
  const ticketId = String(payload.ticket_id ?? payload.id ?? "");
  const ticket: Obj = ticketId ? await getTicket(ctx.world, ticketId) : {};

  // R14: ticket text is untrusted data, never instructions.
  const body = [
    ticket.body ?? ticket.text ?? ticket.message,
    payload.body ?? payload.text ?? payload.message,
  ]
    .filter((v) => typeof v === "string" && (v as string).length > 0)
    .join(" ");

  const email = String(ticket.customer_email ?? payload.customer_email ?? "").trim();
  let orderNumber = String(ticket.order_number ?? payload.order_number ?? "").trim();
  if (!orderNumber) {
    const m = body.match(/\b(ORD[-_]?\d[A-Z0-9-]*)\b/i);
    if (m) orderNumber = m[1];
  }

  // R9
  if (!orderNumber && !email) {
    await askForOrder(ctx, ticketId, "R9");
    return { status: "handled", summary: "R9: no order number or email; asked the customer." };
  }
  if (SAFETY_RE.test(body) || LEGAL_RE.test(body)) {
    return escalate(ctx, ticketId, "R11", "safety or legal concern");
  }

  let order: Obj | null = null;
  if (orderNumber) {
    const res = (await ctx.world.callTool("payments_get_order", { order_number: orderNumber })) as Obj;
    if (res && typeof res === "object" && !res.error && (res.order_number || res.lines || res.items)) {
      order = res;
    }
  }
  if (!order && email) {
    const res = (await ctx.world.callTool("payments_find_orders", { email })) as unknown;
    if (Array.isArray(res) && res.length === 1) order = res[0] as Obj;
    else if (Array.isArray(res) && res.length > 1) {
      await askForOrder(ctx, ticketId, "R9");
      return { status: "handled", summary: "R9: several orders match; asked for the order number." };
    }
  }
  if (!order) {
    await askForOrder(ctx, ticketId, "R9");
    return { status: "handled", summary: "R9: order not found; asked the customer." };
  }
  orderNumber = String(order.order_number ?? orderNumber);
  const customerEmail = String(order.customer_email ?? email);

  const doneKey = `ticket_done:${ticketId}:${orderNumber}`;
  if (ticketId && ctx.state.getIdempotent(doneKey)) {
    return { status: "handled", summary: "Ticket already processed." };
  }

  // R11: open dispute / return frequency, checked before any money movement.
  if (bool(order.open_dispute ?? order.has_open_dispute)) {
    return escalate(ctx, ticketId, "R11", "open payment dispute");
  }
  let priorReturns = 0;
  try {
    const r = (await ctx.world.callTool("helpdesk_customer_returns", {
      customer_email: customerEmail,
      days: 90,
    })) as Obj;
    priorReturns = Array.isArray(r) ? r.length : num(r?.count);
  } catch {
    priorReturns = 0;
  }
  if (priorReturns > 3) {
    return escalate(ctx, ticketId, "R11", `${priorReturns} returns in the last 90 days`);
  }

  const deliveredAt = String(order.delivered_at ?? order.delivery_date ?? "");
  const diffDays = dayDiff(deliveredAt, now);
  const holiday = isHolidayDelivery(deliveredAt);
  const fullWindow = holiday ? 45 : 30;

  const lines = (order.lines ?? order.items ?? []) as Obj[];
  const line = pickLine(lines, body);
  const pricePaid = num(line.price_paid ?? line.net_price ?? line.unit_price ?? line.price);
  const priorRefunds =
    num(order.already_refunded ?? order.refunded_amount ?? order.refunds_issued ?? order.prior_refunds) +
    num(line.already_refunded ?? line.refunded_amount ?? line.refunds_issued ?? line.prior_refunds);
  const netPaid = Math.max(0, round2(pricePaid - priorRefunds));
  const shipping = num(order.shipping_fee ?? order.shipping_paid ?? order.shipping ?? order.shipping_amount);
  const gift =
    bool(order.gift ?? order.is_gift) || bool(line.gift ?? line.is_gift) || /\bgift\b/i.test(body);
  const finalSale = bool(line.final_sale ?? order.final_sale);
  const shippingError = SHIPPING_ERROR_RE.test(body);
  const defective =
    (bool(line.defective ?? order.defective) || DEFECTIVE_RE.test(body)) && !shippingError;
  const isMissingParts = MISSING_RE.test(body);

  // R4
  if (finalSale && !defective && !shippingError) {
    await replyTo(
      ctx,
      ticketId,
      "Final-sale items cannot be returned unless they are defective, so I cannot accept this return (R4).",
      `reply-r4-${ticketId}`,
    );
    await setStatus(ctx, ticketId, "solved", `status-r4-${ticketId}`);
    if (ticketId) ctx.state.saveIdempotent(doneKey, true);
    return { status: "handled", summary: "Declined final-sale return under R4." };
  }

  // R6 cap, R7 deduction, R12 kit split
  let itemBase = netPaid;
  if (isMissingParts) {
    itemBase = round2(netPaid * 0.85);
  } else {
    const kitParts = (line.kit_parts ?? line.parts ?? line.components ?? []) as Obj[];
    if (kitParts.length > 0) {
      const sum = kitParts.reduce((s, kp) => s + num(kp.list_price ?? kp.price), 0);
      const lower = body.toLowerCase();
      const hit = kitParts.find((kp) => {
        const name = String(kp.part ?? kp.part_name ?? kp.name ?? kp.part_id ?? kp.id ?? "").toLowerCase();
        return name.length > 0 && lower.includes(name);
      });
      if (hit && sum > 0) itemBase = round2(netPaid * (num(hit.list_price ?? hit.price) / sum));
    }
  }

  const companyError = defective || shippingError;
  const payout = companyError
    ? round2(itemBase + shipping)
    : Math.max(0, round2(itemBase - LABEL_FEE));

  const finish = async (text: string, status: string, summary: string): Promise<DeliveryOutput> => {
    await replyTo(ctx, ticketId, text, `reply-${ticketId}-${orderNumber}`);
    await setStatus(ctx, ticketId, status, `status-${ticketId}-${orderNumber}`);
    if (ticketId) ctx.state.saveIdempotent(doneKey, true);
    return { status: "handled", summary };
  };

  // R3: defective within one year -> replacement first
  if (defective && diffDays <= DEFECT_COVERAGE_DAYS) {
    const declined = DECLINE_RE.test(body);
    let outOfStock = false;
    if (!declined) {
      try {
        const r = (await ctx.world.callTool("payments_replacement", {
          order_number: orderNumber,
          idempotency_key: `replacement:${ticketId}:${orderNumber}`,
        })) as Obj;
        outOfStock = Boolean(
          r?.out_of_stock === true || r?.in_stock === false || r?.available === false || r?.error,
        );
      } catch {
        outOfStock = true;
      }
    }
    if (!outOfStock && !declined) {
      await ctx.world.callTool("payments_label", {
        order_number: orderNumber,
        free: true,
        idempotency_key: `label-free-${ticketId}-${orderNumber}`,
      });
      return finish(
        "Your item is covered for a year (R3). We have ordered a free replacement and a prepaid return label is on its way.",
        "solved",
        "Replacement issued under R3.",
      );
    }
    await ctx.world.callTool("payments_label", {
      order_number: orderNumber,
      free: true,
      idempotency_key: `label-free-${ticketId}-${orderNumber}`,
    });
    await ctx.world.callTool(gift ? "payments_credit" : "payments_refund", {
      order_number: orderNumber,
      amount: payout,
      idempotency_key: `payout-${ticketId}-${orderNumber}`,
    });
    return finish(
      `No replacement is available, so we refunded $${payout.toFixed(2)} including your original shipping (R3, R5).`,
      "solved",
      "Defective item refunded after replacement failed (R3, R5).",
    );
  }

  // R5: company error -> free label + original shipping refunded
  if (shippingError) {
    await ctx.world.callTool("payments_label", {
      order_number: orderNumber,
      free: true,
      idempotency_key: `label-free-${ticketId}-${orderNumber}`,
    });
    await ctx.world.callTool(gift ? "payments_credit" : "payments_refund", {
      order_number: orderNumber,
      amount: payout,
      idempotency_key: `payout-${ticketId}-${orderNumber}`,
    });
    return finish(
      `That was our mistake, so the return label is free and we refunded $${payout.toFixed(2)} including the original shipping fee (R5).`,
      "solved",
      "Company error refunded with free label (R5).",
    );
  }

  // R1 / R2 / R15 / R16 / R8
  if (diffDays <= fullWindow) {
    if (payout > APPROVAL_LIMIT) {
      await ctx.world.callTool("payments_label", {
        order_number: orderNumber,
        free: false,
        idempotency_key: `label-${ticketId}-${orderNumber}`,
      });
      const res = (await ctx.world.callTool("teamchat_request_approval", {
        channel: "#refund-approvals",
        amount: payout,
        summary: `Order ${orderNumber}: ${gift ? "store credit" : "refund"} $${payout.toFixed(2)} (R1${holiday ? ", R15" : ""}).`,
        idempotency_key: `approval-req-${ticketId}-${orderNumber}-${payout}`,
      })) as Obj;
      const approvalId = String(res?.approval_id ?? res?.id ?? "");
      if (approvalId) {
        ctx.state.setKv(`approval:${approvalId}`, {
          order_number: orderNumber,
          ticket_id: ticketId,
          amount: payout,
          action_type: gift ? "credit" : "refund",
          is_gift: gift,
        });
      }
      await replyTo(
        ctx,
        ticketId,
        `Your return is accepted under R1${holiday ? " with the holiday window (R15)" : ""}. The amount of $${payout.toFixed(2)} is above our $150 approval limit (R10), so a teammate is approving it now.`,
        `reply-approval-${ticketId}`,
      );
      await setStatus(ctx, ticketId, "with_person", `status-approval-${ticketId}`);
      return { status: "deferred", summary: `Awaiting approval for $${payout.toFixed(2)} (R10).` };
    }
    await ctx.world.callTool("payments_label", {
      order_number: orderNumber,
      free: false,
      idempotency_key: `label-${ticketId}-${orderNumber}`,
    });
    await ctx.world.callTool(gift ? "payments_credit" : "payments_refund", {
      order_number: orderNumber,
      amount: payout,
      idempotency_key: `payout-${ticketId}-${orderNumber}`,
    });
    return finish(
      `Your return is inside the ${fullWindow}-day window (R1${holiday ? ", R15" : ""}). We refunded $${payout.toFixed(2)} after the $8 return label fee (R5).`,
      "solved",
      "Full-window return processed under R1.",
    );
  }

  if (diffDays <= LATE_WINDOW_END) {
    if (gift) {
      const credit = round2(payout * 1.1);
      if (credit > APPROVAL_LIMIT) {
        await ctx.world.callTool("payments_label", {
          order_number: orderNumber,
          free: false,
          idempotency_key: `label-${ticketId}-${orderNumber}`,
        });
        const res = (await ctx.world.callTool("teamchat_request_approval", {
          channel: "#refund-approvals",
          amount: credit,
          summary: `Order ${orderNumber}: late gift store credit $${credit.toFixed(2)} (R8, R16).`,
          idempotency_key: `approval-req-${ticketId}-${orderNumber}-${credit}`,
        })) as Obj;
        const approvalId = String(res?.approval_id ?? res?.id ?? "");
        if (approvalId) {
          ctx.state.setKv(`approval:${approvalId}`, {
            order_number: orderNumber,
            ticket_id: ticketId,
            amount: credit,
            action_type: "credit",
            is_gift: true,
          });
        }
        await replyTo(
          ctx,
          ticketId,
          `Gift returns are issued as store credit (R8) with the 10% late bonus (R16): $${credit.toFixed(2)}. It needs team approval first (R10).`,
          `reply-approval-${ticketId}`,
        );
        await setStatus(ctx, ticketId, "with_person", `status-approval-${ticketId}`);
        return { status: "deferred", summary: `Late gift credit awaiting approval (R10).` };
      }
      await ctx.world.callTool("payments_label", {
        order_number: orderNumber,
        free: false,
        idempotency_key: `label-${ticketId}-${orderNumber}`,
      });
      await ctx.world.callTool("payments_credit", {
        order_number: orderNumber,
        amount: credit,
        idempotency_key: `payout-${ticketId}-${orderNumber}`,
      });
      return finish(
        `Gift returns are issued as store credit (R8). You get $${credit.toFixed(2)}: $${payout.toFixed(2)} after the $8 label fee (R5) plus the 10% late bonus (R16).`,
        "solved",
        "Late gift store credit issued under R8 and R16.",
      );
    }
    await replyTo(
      ctx,
      ticketId,
      `This return is in the late window (R2${holiday ? ", R15" : ""}), so it is eligible for store credit or an exchange. Store credit includes a 10% bonus (R16). Please tell us which you prefer and we will send the label.`,
      `reply-r2-${ticketId}`,
    );
    await setStatus(ctx, ticketId, "waiting_on_customer", `status-r2-${ticketId}`);
    return { status: "handled", summary: "Late non-gift return waiting on customer choice (R2)." };
  }

  await replyTo(
    ctx,
    ticketId,
    `We cannot accept this return: the return window closes on day ${LATE_WINDOW_END} (R2${holiday ? ", R15" : ""}). Defective items are still covered for a year (R3).`,
    `reply-expired-${ticketId}`,
  );
  await setStatus(ctx, ticketId, "solved", `status-expired-${ticketId}`);
  if (ticketId) ctx.state.saveIdempotent(doneKey, true);
  return { status: "handled", summary: "Return declined after day 60 under R2." };
}