// Ask one subject at a time. Skip follow-ups already covered in an earlier answer.
const topics: Record<string, [RegExp, string][]> = {
  rosa: [
    [
      /duplicate.{0,80}merge/i,
      "How do we merge duplicate tickets across channels without paying twice?",
    ],
    [
      /routine tickets.*%/i,
      "What measurable outcomes define success for this returns desk?",
    ],
    [
      /injur.*legal|legal.*injur/i,
      "Which safety, injury or legal complaints must be escalated without a payment?",
    ],
    [
      /dispute|chargeback/i,
      "What should happen to a return with an open payment dispute?",
    ],
    [
      /returns.{0,50}90 days/i,
      "What repeat-return count and lookback period require a person?",
    ],
    [
      /sign.off|signature/i,
      "How should we sign customer replies and which ticket statuses should we use?",
    ],
  ],
  tomas: [
    [
      /approval.{0,50}\$/i,
      "What refund or credit approval threshold applies, including equality, and who approves?",
    ],
    [
      /label.{0,80}shipping|shipping.{0,80}label/i,
      "How are shipping refunds and return label fees calculated when the fault is ours or the customer's?",
    ],
    [
      /prior refund|already refunded|remaining paid/i,
      "How do prior refunds and remaining paid amounts cap each line's payout?",
    ],
    [
      /gift/i,
      "For a gift return, who receives the credit and how do we identify them?",
    ],
    [/kit|prorat/i, "How should a partial kit refund be prorated and rounded?"],
  ],
  ivy: [
    [
      /gift.{0,100}credit/i,
      "How should gift returns be handled and who receives the store credit?",
    ],
    [
      /kit.{0,100}prorat/i,
      "How is the price of one part of a kit prorated and rounded?",
    ],
    [
      /missing order|cannot identify/i,
      "What do we do when a customer gives no order number and we cannot identify the order?",
    ],
    [
      /day 0|30 days/i,
      "How do we count the return window from delivery and what condition is required?",
    ],
    [
      /exchange.*credit|credit.*exchange/i,
      "After the usual window, when should we offer a credit or exchange and when do we refuse?",
    ],
    [
      /out.of.stock|unavailable replacement/i,
      "For a defect after use, when do we replace, and what if a replacement is declined or out of stock?",
    ],
    [
      /final.sale|clearance/i,
      "Which final sale or clearance exceptions apply to defective items?",
    ],
    [
      /missing (parts|accessories)/i,
      "How should missing accessories or incomplete returns affect the amount?",
    ],
    [
      /order (id|number).*email/i,
      "What lookup or clarification is required if the order number or email is missing?",
    ],
  ],
  sam: [
    [/refund.settled/i, "What should happen on a refund.settled notification?"],
    [
      /retry.{0,70}key/i,
      "How should we reuse idempotency keys after a timeout?",
    ],
    [/test mode/i, "Which systems and test mode must we use?"],
    [
      /approval.decided|approvals channel/i,
      "Which approval channel and decision event should the app use before paying?",
    ],
    [
      /idempoten|duplicate/i,
      "How do we identify duplicate tickets and webhook retries and prevent double payment?",
    ],
    [
      /503|outage/i,
      "What recovery procedure applies during a helpdesk 503 outage?",
    ],
  ],
};
export function questions(
  id: string,
  suggestions: string[],
  evidence: string[],
) {
  const planned = topics[id.toLowerCase()] ?? [];
  return [
    ...new Set([
      ...suggestions.slice(0, 3),
      ...planned
        .filter(([pattern]) => !evidence.some((a) => pattern.test(a)))
        .map(([, q]) => q),
    ]),
  ];
}
