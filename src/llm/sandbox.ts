import http from "node:http";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { HarnessConfig } from "../config.js";
import { estimateCostUsd } from "./client.js";

// A sandbox runs one assignment. Debit before forwarding, including concurrent
// requests. A lost response or process restart retains the full reservation.
export async function sandboxMeter(c: HarnessConfig) {
  const key = c.modelApiKey,
    token = randomUUID(),
    open = c.modelOpenAiBaseUrl.replace(/\/+$/, ""),
    anthropic = c.modelAnthropicBaseUrl.replace(/\/+$/, "");
  const file = path.join(c.workdir, "sandbox-spend.jsonl");
  fs.mkdirSync(c.workdir, { recursive: true });
  let spent = fs.existsSync(file)
    ? fs
        .readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .reduce((n, s) => n + JSON.parse(s).delta, 0)
    : 0;
  if (
    !Number.isFinite(spent) ||
    spent < 0 ||
    !Number.isFinite(c.budgetUsd) ||
    c.budgetUsd < 0
  )
    throw Error("Invalid sandbox budget");
  let limit = c.budgetUsd;
  const rates = JSON.parse(process.env.FACTORY_PRICES_PER_MILLION || "{}");
  function price(model: string, i: number, o: number) {
    const rate = rates[model];
    if (!rate) return estimateCostUsd(model, i, o);
    if (![rate.input, rate.output].every((x) => Number.isFinite(x) && x > 0))
      throw Error("Invalid prices");
    return (i * rate.input + o * rate.output) / 1e6;
  }
  const debit = (delta: number, model: string, event: string, id: string) => {
    fs.appendFileSync(
      file,
      JSON.stringify({ id, model, event, delta, elapsedAt: Date.now() }) + "\n",
      { flush: true },
    );
    spent += delta;
  };
  const server = http.createServer(async (req, res) => {
    const fail = (n: number) => {
      res.writeHead(n);
      res.end(JSON.stringify({ error: "Sandbox gateway rejected request" }));
    };
    try {
      const claude = req.url === "/v1/messages";
      if (req.method !== "POST" || (!claude && req.url !== "/chat/completions"))
        return fail(404);
      if (
        (claude ? req.headers["x-api-key"] : req.headers.authorization) !==
        (claude ? token : "Bearer " + token)
      )
        return fail(401);
      let raw = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 2000000) return fail(413);
      }
      const b = JSON.parse(raw),
        model = b.model;
      if (
        !c.registeredModels.some(
          (x) => x.replace(/^(anthropic|openai)\//, "") === model,
        ) ||
        !Number.isSafeInteger(b.max_tokens) ||
        b.max_tokens <= 0 ||
        b.stream ||
        (b.n ?? 1) !== 1 ||
        !Array.isArray(b.messages) ||
        b.messages.some((m: any) => typeof m.content !== "string")
      )
        return fail(400);
      const input = Buffer.byteLength(raw) + 128;
      const remaining = limit - spent - price(model, input, 0);
      b.max_tokens = Math.min(
        b.max_tokens,
        12288,
        Math.floor(remaining / price(model, 0, 1)),
      );
      if (b.max_tokens < 1) return fail(402);
      const reserve = price(model, input, b.max_tokens),
        id = randomUUID();
      if (spent + reserve > limit + 1e-12) return fail(402);
      debit(reserve, model, "reserve", id);
      const headers: Record<string, string> = claude
        ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
        : { authorization: "Bearer " + key };
      const r = await fetch(
        claude
          ? anthropic + "/v1/messages"
          : open.endsWith("/chat/completions")
            ? open
            : open + "/chat/completions",
        {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify(b),
          redirect: "error",
          signal: AbortSignal.timeout(120000),
        },
      );
      const body = await r.text();
      if (r.ok) {
        const u = JSON.parse(body).usage,
          i = u?.prompt_tokens ?? u?.input_tokens,
          o = u?.completion_tokens ?? u?.output_tokens;
        if (
          Number.isSafeInteger(i) &&
          i >= 0 &&
          Number.isSafeInteger(o) &&
          o >= 0 &&
          i + o > 0
        )
          debit(price(model, i, o) - reserve, model, "settle", id);
      } else if ([400, 401, 403, 404, 429].includes(r.status))
        debit(-reserve, model, "refused", id);
      else if (r.status === 503 && process.env.FACTORY_LOCAL_TEST === "1") {
        // The simulation charges only completed inference. A transport timeout,
        // ambiguous error or a response with usage keeps the full reservation.
        const rejection = JSON.parse(body);
        if (rejection.error?.status === "UNAVAILABLE" && !rejection.usage && !rejection.choices)
          debit(-reserve, model, "simulation_provider_unavailable", id);
      }
      res.writeHead(r.status, { "content-type": "application/json" });
      res.end(body);
    } catch {
      fail(502);
    }
  });
  await new Promise<void>((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Missing meter address");
  c.modelApiKey = token;
  c.modelOpenAiBaseUrl = c.modelAnthropicBaseUrl =
    "http://127.0.0.1:" + address.port;
  return {
    server,
    spent: () => spent,
    restrict: (n: number) => {
      if (Number.isFinite(n) && n >= 0) limit = Math.min(limit, n);
    },
    async discover() {
      try {
        const r = await fetch(open + "/models", {
          headers: { authorization: "Bearer " + key },
          redirect: "error",
          signal: AbortSignal.timeout(4000),
        });
        if (!r.ok) return;
        const { data } = (await r.json()) as any;
        const ids: string[] = data
          .map((m: any) => m.id)
          .filter(
            (x: any) =>
              typeof x === "string" &&
              x &&
              !/embed|audio|image|moderation|tts|whisper/i.test(x),
          );
        if (ids.length)
          c.registeredModels = [
            ...new Set([
              ...c.registeredModels.filter((x) => ids.includes(x)),
              ...ids,
            ]),
          ];
      } catch {
        console.warn("Model listing unavailable, using configured model names");
      }
    },
  };
}
