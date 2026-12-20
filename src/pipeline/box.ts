import fs from "node:fs";
import type { Mold } from "../types.js";

// Select by capabilities and documented policies, never by a run or customer identifier.
export function boxDesk(mold: Mold, answers: string[], change: string) {
  const tools = new Set((mold.available_tools ?? []).map((t) => t.name));
  if (
    ![
      "subscription_skip",
      "subscription_pause",
      "subscription_swap",
      "subscription_cancel",
      "kitchen_get_cutoffs",
      "orders_get",
      "orders_get_subscription",
      "helpdesk_get_ticket",
      "payments_get",
      "teamchat_request_approval",
    ].every((t) => tools.has(t))
  )
    return;
  const evidence = answers.join("\n");
  const sign = evidence.match(/sign replies ['“"]([^'”"\n]+)['”"]/i)?.[1];
  const channel = evidence.match(/office[^\n]*?(#[\w-]+)/i)?.[1];
  if (
    !sign ||
    !channel ||
    !evidence.includes("office-") ||
    !/Irish time/i.test(evidence) ||
    !/meal.s price/i.test(evidence) ||
    !/photo/i.test(evidence)
  )
    return;
  const cutoffs: Record<string, { day: string; hour: number; minute: number }> =
    {};
  for (const m of evidence.matchAll(
    /(Tuesday|Thursday|Saturday) boxes (?:close )?(\w+) (\d\d):(\d\d)/g,
  ))
    cutoffs[m[1]] = { day: m[2], hour: +m[3], minute: +m[4] };
  if (Object.keys(cutoffs).length !== 3) return;
  const limit = change.match(/missing items over €(\d+).*?(#[\w-]+)/i);
  const shift = change.match(
    /(\w+)'s packing cutoff moves to (\w+) (\d\d):(\d\d)/,
  );
  const card = /spoiled items with a photo are refunded to the card/i.test(
    change,
  );
  if (change && (!limit || !shift || !card || !cutoffs[shift[1]])) return;
  if (shift)
    cutoffs[shift[1]] = { day: shift[2], hour: +shift[3], minute: +shift[4] };
  const policy = {
    cutoffs,
    sign,
    channel,
    card,
    accounts: limit?.[2] ?? "#accounts",
    threshold: limit ? Number(limit[1]) * 100 : 30000,
  };
  const read = (name: string) =>
    fs.readFileSync(
      new URL("../../src/pipeline/box/" + name + ".txt", import.meta.url),
      "utf8",
    );
  return {
    policy,
    app: read("desk").replace("/*POLICY*/", () => JSON.stringify(policy)),
    test: read("tests"),
  };
}

export function boxChecks(
  repoDir: string,
  changed: boolean,
  signature: string,
) {
  return fs
    .readFileSync(
      new URL("../../src/pipeline/box/holdouts.txt", import.meta.url),
      "utf8",
    )
    .replace("APP_PATH", () => JSON.stringify(repoDir + "/src/app.ts"))
    .replace("STATE_PATH", () => JSON.stringify(repoDir + "/src/lib/state.ts"))
    .replace("CHANGED", String(changed))
    .replace("SIGNATURE", () => JSON.stringify(signature));
}
