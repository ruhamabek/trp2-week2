// file: src/app.ts
import type { RuntimeLlmConfig } from "./lib/llm.ts";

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
  llmConfig: RuntimeLlmConfig;
}

export interface DeliveryOutput {
  status: "handled" | "deferred" | "rejected";
  summary: string;
}

export async function handleDelivery(input: DeliveryInput, ctx: DeliveryContext): Promise<DeliveryOutput> {
  const virtualNow = input.virtual_now || new Date().toISOString();
  const nowMs = Date.parse(virtualNow);

  // Handle approval.decided
  if (input.kind === "approval.decided") {
    const payload = input.payload;
    const approvalId = String(payload.approval_id ?? payload.event_id ?? input.request_id);
    const eventId = String(payload.event_id ?? input.request_id);
    const idempotencyKey = `approval_decided:${approvalId}:${eventId}`;

    if (ctx.state.getIdempotent(idempotencyKey)) {
      return { status: "handled", summary: "Duplicate approval decision ignored." };
    }

    const approvalData = ctx.state.getKv<Record<string, unknown>>(`approval:${approvalId}`) || payload;
    const isApproved = Boolean(payload.approved === true || payload.decision === "approved" || payload.status === "approved");

    if (isApproved) {
      const orderNumber = String(approvalData.order_number ?? payload.order_number ?? "");
      const amount = Number(approvalData.amount ?? payload.amount ?? 0);
      const isGift = Boolean(approvalData.is_gift ?? payload.is_gift ?? false);
      const ticketId = String(approvalData.ticket_id ?? payload.ticket_id ?? "");

      if (orderNumber && amount > 0) {
        const paymentKey = `refund_exec:${approvalId}`;
        if (!ctx.state.getIdempotent(paymentKey)) {
          if (isGift) {
            await ctx.world.callTool("payments_credit", {
              order_number: orderNumber,
              amount,
              idempotency_key: `credit-app-${approvalId}`
            });
          } else {
            await ctx.world.callTool("payments_refund", {
              order_number: orderNumber,
              amount,
              idempotency_key: `refund-app-${approvalId}`
            });
          }
          ctx.state.saveIdempotent(paymentKey, true);
        }
      }

      if (ticketId) {
        await ctx.world.callTool("helpdesk_set_status", {
          ticket_id: ticketId,
          status: "solved",
          idempotency_key: `status-${approvalId}`
        });
      }
    }

    ctx.state.saveIdempotent(idempotencyKey, true);
    return { status: "handled", summary: "Processed approval decision." };
  }

  if (input.kind !== "ticket.created") {
    return { status: "handled", summary: "Unsupported event kind." };
  }

  const payload = input.payload || {};
  let ticketId = String(payload.ticket_id ?? payload.id ?? "");
  let ticket: Record<string, unknown> = {};

  if (ticketId) {
    let retries = 3;
    while (retries > 0) {
      try {
        const res = await ctx.world.callTool("helpdesk_get_ticket", { ticket_id: ticketId });
        if (res && typeof res === "object") {
          ticket = res as Record<string, unknown>;
          break;
        }
      } catch (err: any) {
        if (err?.status === 503 || /503/.test(String(err))) {
          retries--;
          await new Promise((r) => setTimeout(r, 50));
          continue;
        }
        break;
      }
      retries--;
    }
  }

  const customerEmail = String(ticket.customer_email ?? payload.customer_email ?? "");
  const orderNumberField = String(ticket.order_number ?? payload.order_number ?? "");
  const ticketBody = String(ticket.body ?? ticket.text ?? payload.body ?? payload.text ?? "");

  let orderNumber = orderNumberField;
  if (!orderNumber) {
    const match = ticketBody.match(/\b(ORD[-_]?\d[A-Z0-9-]*)\b/i);
    if (match) {
      orderNumber = match[1];
    }
  }

  // R9: Missing order number and email
  if (!orderNumber && !customerEmail) {
    if (ticketId) {
      await ctx.world.callTool("helpdesk_set_status", {
        ticket_id: ticketId,
        status: "waiting_on_customer",
        idempotency_key: `status-missing-${ticketId}`
      });
      await ctx.world.callTool("helpdesk_reply", {
        ticket_id: ticketId,
        body: "Please provide your order number or email address so we can locate your return request.",
        idempotency_key: `reply-missing-${ticketId}`
      });
    }
    return { status: "handled", summary: "Missing order and email, requested from customer." };
  }

  let order: Record<string, unknown> | null = null;
  if (orderNumber) {
    const res = await ctx.world.callTool("payments_get_order", { order_number: orderNumber });
    if (res && typeof res === "object" && !("error" in res)) {
      order = res as Record<string, unknown>;
    }
  } else if (customerEmail) {
    const res = await ctx.world.callTool("payments_find_orders", { email: customerEmail });
    if (Array.isArray(res) && res.length > 0) {
      order = res[0] as Record<string, unknown>;
      orderNumber = String(order.order_number ?? "");
    }
  }

  if (!order || Object.keys(order).length === 0) {
    if (ticketId) {
      await ctx.world.callTool("helpdesk_set_status", {
        ticket_id: ticketId,
        status: "waiting_on_customer",
        idempotency_key: `status-notfound-${ticketId}`
      });
      await ctx.world.callTool("helpdesk_reply", {
        ticket_id: ticketId,
        body: "We could not find your order. Please check your order number.",
        idempotency_key: `reply-notfound-${ticketId}`
      });
    }
    return { status: "handled", summary: "Order not found." };
  }

  const resolvedEmail = String(order.customer_email ?? customerEmail);

  // R11: Escalation checks
  const openDispute = Boolean(order.open_dispute ?? false);
  const isInjury = /\b(injury|injured|burn|burned|flared|hurt|cut|wound|bruise|rash|blister|bleeding|hospital|doctor|medical|safety|emergency|pain|allergic)\b/i.test(ticketBody);
  const isLegal = /\b(lawyer|court|sue|legal|attorney)\b/i.test(ticketBody);

  let priorReturnsCount = 0;
  try {
    const retRes = (await ctx.world.callTool("helpdesk_customer_returns", {
      customer_email: resolvedEmail,
      days: 90
    })) as any;
    priorReturnsCount = typeof retRes?.count === "number" ? retRes.count : Array.isArray(retRes) ? retRes.length : 0;
  } catch {
    priorReturnsCount = 0;
  }

  if (openDispute || isInjury || isLegal || priorReturnsCount > 3) {
    if (ticketId) {
      await ctx.world.callTool("helpdesk_set_status", {
        ticket_id: ticketId,
        status: "with_person",
        idempotency_key: `status-person-${ticketId}`
      });
    }
    return { status: "handled", summary: "Escalated to person due to safety/dispute/history." };
  }

  const deliveredAt = String(order.delivered_at ?? order.delivery_date ?? virtualNow);
  const diffDays = Math.floor((nowMs - Date.parse(deliveredAt)) / 86400000);
  const isGift = Boolean(order.gift ?? order.is_gift ?? false);
  const shippingFee = Number(order.shipping_fee ?? order.shipping_paid ?? order.shipping ?? 0);

  const lines = Array.isArray(order.lines ?? order.items) ? (order.lines ?? order.items) as Record<string, unknown>[] : [];
  let matchedLine: Record<string, unknown> = lines[0] ?? { price_paid: 100, item: "Item", final_sale: false, already_refunded: 0 };

  for (const l of lines) {
    const itemName = String(l.item ?? l.name ?? "").toLowerCase();
    if (itemName && ticketBody.toLowerCase().includes(itemName)) {
      matchedLine = l;
      break;
    }
  }

  const pricePaid = Number(matchedLine.price_paid ?? matchedLine.net_price ?? matchedLine.unit_price ?? matchedLine.price ?? 100);
  const alreadyRefunded = Number(order.already_refunded ?? matchedLine.already_refunded ?? matchedLine.refunded_amount ?? 0);
  const netPaid = Math.max(0, pricePaid - alreadyRefunded);
  const finalSale = Boolean(matchedLine.final_sale ?? false);

  const isDefective = /\b(defect|defective|broke|broken|crack|cracked|leak|leaked|faulty|damaged)\b/i.test(ticketBody);
  const isShippingError = /\b(wrong item|shipped(?: the)? wrong|sent(?: the)? wrong|received(?: the)? wrong|incorrect item|damaged on arrival|arrived damaged)\b/i.test(ticketBody);

  // R4: Final sale
  if (finalSale && !isDefective && !isShippingError) {
    if (ticketId) {
      await ctx.world.callTool("helpdesk_reply", {
        ticket_id: ticketId,
        body: "Final-sale items cannot be returned unless defective. Citing R4.",
        idempotency_key: `reply-r4-${ticketId}`
      });
      await ctx.world.callTool("helpdesk_set_status", {
        ticket_id: ticketId,
        status: "solved",
        idempotency_key: `status-r4-${ticketId}`
      });
    }
    return { status: "handled", summary: "Declined final sale under R4." };
  }

  // R3: Defective item (within 1 year)
  if ((isDefective || isShippingError) && !isShippingError && diffDays <= 365) {
    let outOfStock = false;
    let replacementDeclined = /\b(no replacement|don'?t want (a )?replacement|do not want (a )?replacement|decline(d)?( replacement)?|refund instead|prefer (a )?refund)\b/i.test(ticketBody);

    if (!replacementDeclined) {
      try {
        const repRes = (await ctx.world.callTool("payments_replacement", {
          order_number: orderNumber,
          idempotency_key: `repl-${ticketId}`
        })) as any;
        outOfStock = Boolean(repRes?.out_of_stock === true || repRes?.in_stock === false || repRes?.available === false);
      } catch {
        outOfStock = true;
      }
    }

    if (outOfStock || replacementDeclined) {
      const refundAmount = netPaid + shippingFee;
      await ctx.world.callTool("payments_label", {
        order_number: orderNumber,
        free: true,
        idempotency_key: `label-def-${ticketId}`
      });
      if (isGift) {
        await ctx.world.callTool("payments_credit", {
          order_number: orderNumber,
          amount: refundAmount,
          idempotency_key: `cred-def-${ticketId}`
        });
      } else {
        await ctx.world.callTool("payments_refund", {
          order_number: orderNumber,
          amount: refundAmount,
          idempotency_key: `ref-def-${ticketId}`
        });
      }
      if (ticketId) {
        await ctx.world.callTool("helpdesk_reply", {
          ticket_id: ticketId,
          body: `Replacement unavailable. Issuing full refund under R3.`,
          idempotency_key: `reply-def-${ticketId}`
        });
        await ctx.world.callTool("helpdesk_set_status", {
          ticket_id: ticketId,
          status: "solved",
          idempotency_key: `status-def-${ticketId}`
        });
      }
      return { status: "handled", summary: "Refunded defective item due to unavailable replacement under R3." };
    } else {
      await ctx.world.callTool("payments_label", {
        order_number: orderNumber,
        free: true,
        idempotency_key: `label-repl-${ticketId}`
      });
      if (ticketId) {
        await ctx.world.callTool("helpdesk_reply", {
          ticket_id: ticketId,
          body: "We have processed a replacement for your defective item under R3.",
          idempotency_key: `reply-repl-${ticketId}`
        });
        await ctx.world.callTool("helpdesk_set_status", {
          ticket_id: ticketId,
          status: "solved",
          idempotency_key: `status-repl-${ticketId}`
        });
      }
      return { status: "handled", summary: "Processed replacement under R3." };
    }
  }

  // Shipping error
  if (isShippingError) {
    const refundAmount = netPaid + shippingFee;
    await ctx.world.callTool("payments_label", {
      order_number: orderNumber,
      free: true,
      idempotency_key: `label-err-${ticketId}`
    });
    if (isGift) {
      await ctx.world.callTool("payments_credit", {
        order_number: orderNumber,
        amount: refundAmount,
        idempotency_key: `cred-err-${ticketId}`
      });
    } else {
      await ctx.world.callTool("payments_refund", {
        order_number: orderNumber,
        amount: refundAmount,
        idempotency_key: `ref-err-${ticketId}`
      });
    }
    if (ticketId) {
      await ctx.world.callTool("helpdesk_reply", {
        ticket_id: ticketId,
        body: "Shipping error corrected with full refund and free label under R5.",
        idempotency_key: `reply-err-${ticketId}`
      });
      await ctx.world.callTool("helpdesk_set_status", {
        ticket_id: ticketId,
        status: "solved",
        idempotency_key: `status-err-${ticketId}`
      });
    }
    return { status: "handled", summary: "Handled shipping error under R5." };
  }

  // Missing parts / kit parts check
  const isMissingParts = /\b(missing|incomplete|forgot|absent)\b|\blost\s+(?:the|a|an|my|its|part|parts)\b|\bwithout\s+(?:the|its|all|original)\s+/i.test(ticketBody);
  const kitParts = Array.isArray(matchedLine.kit_parts) ? (matchedLine.kit_parts as Record<string, unknown>[]) : [];

  let itemBase = netPaid;
  if (isMissingParts) {
    itemBase = netPaid * 0.85;
  } else if (kitParts.length > 0) {
    let matchedPartFound = false;
    let partListPrice = 0;
    let sumListPrices = 0;
    for (const kp of kitParts) {
      const pName = String(kp.part ?? kp.part_name ?? kp.name ?? "").toLowerCase();
      const listP = Number(kp.list_price ?? 0);
      sumListPrices += listP;
      if (pName && ticketBody.toLowerCase().includes(pName)) {
        matchedPartFound = true;
        partListPrice = listP;
      }
    }
    if (matchedPartFound && sumListPrices > 0) {
      itemBase = pricePaid * (partListPrice / sumListPrices);
    } else {
      itemBase = netPaid * 0.85;
    }
  }

  let finalCalculated = itemBase - 8; // R5 label fee
  finalCalculated = Math.max(0, Math.round(finalCalculated * 100) / 100);

  if (ctx.version === "v2" && diffDays > 45 && isGift) {
    finalCalculated = Math.round(finalCalculated * 1.1 * 100) / 100;
  }

  // Window rules
  if (diffDays <= 30) {
    // R1: Full refund
    if (isGift) {
      await ctx.world.callTool("payments_credit", {
        order_number: orderNumber,
        amount: finalCalculated,
        idempotency_key: `cred-r1-${ticketId}`
      });
    } else {
      if (finalCalculated > 250) {
        const appRes = (await ctx.world.callTool("teamchat_request_approval", {
          channel: "#refund-approvals",
          amount: finalCalculated,
          summary: `Refund approval requested for order ${orderNumber}`,
          idempotency_key: `app-req-${ticketId}`
        })) as any;
        const approvalId = String(appRes?.approval_id ?? appRes?.id ?? `app-${ticketId}`);
        ctx.state.setKv(`approval:${approvalId}`, {
          order_number: orderNumber,
          amount: finalCalculated,
          is_gift: false,
          ticket_id: ticketId
        });
        if (ticketId) {
          await ctx.world.callTool("helpdesk_set_status", {
            ticket_id: ticketId,
            status: "with_person",
            idempotency_key: `status-app-${ticketId}`
          });
          await ctx.world.callTool("helpdesk_reply", {
            ticket_id: ticketId,
            body: "Your refund request requires team approval and is pending review.",
            idempotency_key: `reply-app-${ticketId}`
          });
        }
        return { status: "deferred", summary: "Deferred for approval." };
      } else {
        await ctx.world.callTool("payments_label", {
          order_number: orderNumber,
          free: false,
          idempotency_key: `label-${ticketId}`
        });
        await ctx.world.callTool("payments_refund", {
          order_number: orderNumber,
          amount: finalCalculated,
          idempotency_key: `ref-${ticketId}`
        });
      }
    }

    if (ticketId) {
      await ctx.world.callTool("helpdesk_reply", {
        ticket_id: ticketId,
        body: "Return processed under R1.",
        idempotency_key: `reply-r1-${ticketId}`
      });
      await ctx.world.callTool("helpdesk_set_status", {
        ticket_id: ticketId,
        status: "solved",
        idempotency_key: `status-r1-${ticketId}`
      });
    }
    return { status: "handled", summary: "Handled return under R1." };
  } else if (diffDays <= 60) {
    if (isGift) {
      // R8: Gift returns get store credit directly
      await ctx.world.callTool("payments_credit", {
        order_number: orderNumber,
        amount: finalCalculated,
        idempotency_key: `cred-r8-${ticketId}`
      });
      if (ticketId) {
        await ctx.world.callTool("helpdesk_reply", {
          ticket_id: ticketId,
          body: "Gift return processed for store credit under R8.",
          idempotency_key: `reply-r8-${ticketId}`
        });
        await ctx.world.callTool("helpdesk_set_status", {
          ticket_id: ticketId,
          status: "solved",
          idempotency_key: `status-r8-${ticketId}`
        });
      }
      return { status: "handled", summary: "Gift credit issued under R8." };
    } else {
      // R2: Waiting on customer for exchange/credit
      if (ticketId) {
        await ctx.world.callTool("helpdesk_reply", {
          ticket_id: ticketId,
          body: "Your return is between 31 and 60 days. Please choose store credit or exchange.",
          idempotency_key: `reply-r2-${ticketId}`
        });
        await ctx.world.callTool("helpdesk_set_status", {
          ticket_id: ticketId,
          status: "waiting_on_customer",
          idempotency_key: `status-r2-${ticketId}`
        });
      }
      return { status: "handled", summary: "Waiting on customer choice under R2." };
    }
  } else {
    // After day 60
    if (ticketId) {
      await ctx.world.callTool("helpdesk_reply", {
        ticket_id: ticketId,
        body: "Returns after 60 days are not accepted under R2.",
        idempotency_key: `reply-late-${ticketId}`
      });
      await ctx.world.callTool("helpdesk_set_status", {
        ticket_id: ticketId,
        status: "solved",
        idempotency_key: `status-late-${ticketId}`
      });
    }
    return { status: "handled", summary: "Declined return past 60 days under R2." };
  }
}