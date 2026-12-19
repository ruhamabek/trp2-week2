import fs from "node:fs";
import path from "node:path";
import type { HarnessConfig } from "../config.js";
import type { ModelGatewayConfig } from "../types.js";

export interface LlmMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LlmCallOptions {
  runId: string;
  model: string;
  messages: LlmMessage[];
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  reasoningEffort?: "low" | "medium" | "high";
  baseUrlOverride?: string;
  apiKeyOverride?: string;
  gateway?: ModelGatewayConfig;
}

export interface LlmCallResult {
  finishReason?: string;
  text: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  durationMs: number;
}

const DEFAULT_PRICING_PER_MTOK: Record<string, { in: number; out: number }> = {
  "gpt-4.1": { in: 2.0, out: 8.0 },
  "gpt-4.1-mini": { in: 0.4, out: 1.6 },
  "gpt-4o": { in: 2.5, out: 10.0 },
  "gpt-4o-mini": { in: 0.15, out: 0.6 },
  "gemini-2.5-pro": { in: 1.25, out: 10.0 },
  "gemini-2.5-flash": { in: 0.3, out: 2.5 },
  "gemini-3.5-flash": { in: 0.3, out: 2.5 },
  "gemini-3.8-flash": { in: 0.3, out: 2.5 },
  "claude-sonnet-4-20250514": { in: 3.0, out: 15.0 },
  "claude-3-5-haiku-latest": { in: 0.8, out: 4.0 },
};

export function estimateCostUsd(model: string, tokensIn: number, tokensOut: number): number {
  const cleanModel = model.replace(/^(openai|anthropic)\//, "");
  const rate = DEFAULT_PRICING_PER_MTOK[cleanModel] ?? { in: 1.0, out: 4.0 };
  return (tokensIn / 1_000_000) * rate.in + (tokensOut / 1_000_000) * rate.out;
}

export class BudgetAndKillSwitch {
  private readonly spendByRun = new Map<string, number>();
  private readonly killedRuns = new Set<string>();
  private readonly defaultBudgetUsd: number;

  constructor(defaultBudgetUsd: number) {
    this.defaultBudgetUsd = defaultBudgetUsd;
  }

  kill(runId: string): void {
    this.killedRuns.add(runId);
  }

  isKilled(runId: string): boolean {
    return this.killedRuns.has(runId);
  }

  getSpend(runId: string): number {
    return this.spendByRun.get(runId) ?? 0;
  }

  recordSpend(runId: string, usd: number): number {
    const next = this.getSpend(runId) + usd;
    this.spendByRun.set(runId, next);
    return next;
  }

  assertCanSpend(runId: string, gateway?: ModelGatewayConfig): void {
    if (this.isKilled(runId)) {
      throw new Error(`Run ${runId} stopped by kill switch`);
    }
    const limit =
      typeof gateway?.budget_usd === "number" && gateway.budget_usd >= 0
        ? Math.min(gateway.budget_usd,this.defaultBudgetUsd)
        : this.defaultBudgetUsd;
    const spent = this.getSpend(runId);
    if (spent >= limit) {
      throw new Error(
        `Run ${runId} exceeded budget guardrail ($${spent.toFixed(4)} >= $${limit.toFixed(4)})`,
      );
    }
  }
}

export class LlmClient {
  private readonly config: HarnessConfig;
  readonly guard: BudgetAndKillSwitch;

  constructor(config: HarnessConfig, guard?: BudgetAndKillSwitch) {
    this.config = config;
    this.guard = guard ?? new BudgetAndKillSwitch(config.budgetUsd);
  }

  async complete(opts: LlmCallOptions): Promise<LlmCallResult> {
    if(fs.existsSync(path.join(this.config.workdir,"STOP-"+encodeURIComponent(opts.runId)))) this.guard.kill(opts.runId);
    this.guard.assertCanSpend(opts.runId, opts.gateway);
    const started = Date.now();

    const apiKey =
      opts.apiKeyOverride ||
      (typeof opts.gateway?.api_key === "string" && opts.gateway.api_key) ||
      this.config.modelApiKey;
    if (!apiKey) {
      throw new Error("No model API key configured (SIMHOURS_MODEL_API_KEY / OPENAI_API_KEY)");
    }

    const gatewayModels = Array.isArray(opts.gateway?.models)
      ? opts.gateway.models.filter((m): m is string => typeof m === "string")
      : [];
    const primaryModel =
      gatewayModels.length > 0 && !gatewayModels.includes(opts.model)
        ? gatewayModels[0]
        : opts.model;

    const primaryUrl = (
      opts.baseUrlOverride ||
      (typeof opts.gateway?.openai_base_url === "string" &&
        opts.gateway.openai_base_url) ||
      this.config.modelOpenAiBaseUrl
    ).replace(/\/+$/, "");

    const sameProviderFilter = (m: string) => {
      if (m === process.env.EXAMINER_MODEL || m === primaryModel || m.startsWith("claude-")) return false;
      if (primaryUrl.includes("googleapis.com")) {
        return m.startsWith("gemini-") || m.startsWith("gemma-");
      }
      return true;
    };

    const candidateModels = opts.baseUrlOverride
      ? [primaryModel]
      : [
          primaryModel,
          ...(gatewayModels.length > 0 ? gatewayModels : this.config.registeredModels).filter(
            sameProviderFilter,
          ),
        ];

    const attempts: Array<{ model: string; baseUrl: string; key: string }> = candidateModels.map(
      (m) => ({ model: m, baseUrl: primaryUrl, key: apiKey }),
    );

    if (
      !opts.gateway &&
      process.env.FALLBACK_OPENAI_BASE_URL &&
      process.env.FALLBACK_OPENAI_API_KEY &&
      process.env.FALLBACK_MODEL && process.env.FALLBACK_MODEL !== process.env.EXAMINER_MODEL
    ) {
      attempts.push({
        model: process.env.FALLBACK_MODEL,
        baseUrl: process.env.FALLBACK_OPENAI_BASE_URL.replace(/\/+$/, ""),
        key: process.env.FALLBACK_OPENAI_API_KEY,
      });
    }

    for (let mIdx = 0; mIdx < attempts.length; mIdx++) {
      const requestedModel = attempts[mIdx].model;
      const attemptBaseUrl = attempts[mIdx].baseUrl;
      const attemptKey = attempts[mIdx].key;
      const isAnthropic =
        requestedModel.startsWith("claude-") || requestedModel.startsWith("anthropic/");

      if (isAnthropic && mIdx === 0) {
        const baseUrl = (
          (typeof opts.gateway?.anthropic_base_url === "string" &&
            opts.gateway.anthropic_base_url) ||
          this.config.modelAnthropicBaseUrl
        ).replace(/\/+$/, "");
        const modelId = requestedModel.replace(/^anthropic\//, "");
        const systemMsg = opts.messages
          .filter((m) => m.role === "system")
          .map((m) => m.content)
          .join("\n\n");
        const nonSystem = opts.messages
          .filter((m) => m.role !== "system")
          .map((m) => ({ role: m.role, content: m.content }));

        const res = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-api-key": attemptKey,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model: modelId,
            max_tokens: opts.maxTokens ?? 4096,
            temperature: opts.temperature ?? 0,
            ...(systemMsg ? { system: systemMsg } : {}),
            messages: nonSystem,
          }),
          signal: AbortSignal.timeout(120_000),
        });

        if (!res.ok) {
          const body = await res.text();
          throw new Error(`Anthropic API error ${res.status}: ${body.slice(0, 500)}`);
        }
        const data = (await res.json()) as {
          stop_reason?: string;
          content?: Array<{ type?: string; text?: string }>;
          usage?: { input_tokens?: number; output_tokens?: number };
        };
        const text = (data.content ?? [])
          .filter((c) => c.type === "text" && typeof c.text === "string")
          .map((c) => c.text)
          .join("");
        const tokensIn = data.usage?.input_tokens ?? 0;
        const tokensOut = data.usage?.output_tokens ?? 0;
        const costUsd = estimateCostUsd(requestedModel, tokensIn, tokensOut);
        this.guard.recordSpend(opts.runId, costUsd);
        const dir=path.join(this.config.artifactsRoot,"model-calls");
        fs.mkdirSync(dir,{recursive:true});
        fs.appendFileSync(path.join(dir,encodeURIComponent(opts.runId)+".jsonl"),JSON.stringify({
          at:new Date().toISOString(),requested:opts.model,actual:requestedModel,finishReason:data.stop_reason,tokensIn,tokensOut,estimatedUsd:costUsd,durationMs:Date.now()-started
        })+"\n");

        return {
          finishReason: data.stop_reason,
          text,
          model: requestedModel,
          tokensIn,
          tokensOut,
          costUsd,
          durationMs: Date.now() - started,
        };
      }

      const modelId = requestedModel.replace(/^openai\//, "");
      const endpoint = attemptBaseUrl.endsWith("/chat/completions")
        ? attemptBaseUrl
        : `${attemptBaseUrl}/chat/completions`;

      let useJsonMode = Boolean(opts.jsonMode);
      let useReasoningEffort =
        opts.reasoningEffort ?? (modelId.startsWith("gemini-3") ? "low" : undefined);
      let data:
        | {
            choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          }
        | undefined;
      let lastStatusError = "";

      for (let attempt = 0; attempt <= 2; attempt++) {
        this.guard.assertCanSpend(opts.runId,opts.gateway);
        const attemptStarted = Date.now();
        let res: Response;
        let body: string;
        try {
          res = await fetch(endpoint, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${attemptKey}`,
            },
            body: JSON.stringify({
              model: modelId,
              temperature: opts.temperature ?? 0,
              max_tokens: opts.maxTokens ?? 4096,
              ...(useJsonMode ? { response_format: { type: "json_object" } } : {}),
              ...(useReasoningEffort ? { reasoning_effort: useReasoningEffort } : {}),
              messages: opts.messages,
            }),
            signal: AbortSignal.timeout(Number(process.env.FACTORY_MODEL_TIMEOUT_MS ?? 240_000)),
          });
          // A connection can drop after the headers arrive.
          body = await res.text();
          if (res.ok) {
            data = JSON.parse(body);
            break;
          }
        } catch (err) {
          const cause = err instanceof Error ? err.cause : undefined;
          const code = cause && typeof cause === "object" && "code" in cause
            ? String(cause.code) : err instanceof Error ? err.name : "UnknownError";
          const elapsed = Date.now() - attemptStarted;
          lastStatusError = `Model request failed for ${requestedModel} (${new URL(endpoint).hostname}, attempt ${attempt + 1}, ${elapsed}ms): ${code}`;
          const transient = /^(EAI_AGAIN|ECONNRESET|ETIMEDOUT|EPIPE|UND_ERR_(CONNECT_TIMEOUT|SOCKET|HEADERS_TIMEOUT|BODY_TIMEOUT)|TimeoutError|SyntaxError|TypeError)$/.test(code);
          if (!transient || attempt === 2) {
            console.warn(lastStatusError);
            break;
          }
          const delay = 1500 * 2 ** attempt;
          console.warn(`${lastStatusError}. Retrying in ${delay}ms`);
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }

        if (res.status === 400 && useJsonMode && /response_format|json_object/i.test(body)) {
          useJsonMode = false;
          continue;
        }
        if (res.status === 400 && useReasoningEffort && /reasoning_effort/i.test(body)) {
          useReasoningEffort = undefined;
          continue;
        }
        lastStatusError = `Model request failed for ${requestedModel} (${new URL(endpoint).hostname}): HTTP ${res.status} ${body.slice(0, 500)}`;
        if ((res.status === 429 || res.status >= 500) && attempt < 2) {
          await new Promise((r) => setTimeout(r, 2500 * (attempt + 1)));
          continue;
        }
        break;
      }

      if (data) {
        const text = data.choices?.[0]?.message?.content ?? "";
        const tokensIn = data.usage?.prompt_tokens ?? 0;
        const tokensOut = data.usage?.completion_tokens ?? 0;
        const costUsd = estimateCostUsd(requestedModel, tokensIn, tokensOut);
        this.guard.recordSpend(opts.runId, costUsd);
        const dir=path.join(this.config.artifactsRoot,"model-calls");
        fs.mkdirSync(dir,{recursive:true});
        fs.appendFileSync(path.join(dir,encodeURIComponent(opts.runId)+".jsonl"),JSON.stringify({
          at:new Date().toISOString(),requested:opts.model,actual:requestedModel,finishReason:data.choices?.[0]?.finish_reason,tokensIn,tokensOut,estimatedUsd:costUsd,durationMs:Date.now()-started
        })+"\n");

        return {
          finishReason: data.choices?.[0]?.finish_reason,
          text,
          model: requestedModel,
          tokensIn,
          tokensOut,
          costUsd,
          durationMs: Date.now() - started,
        };
      }

      if (mIdx === attempts.length - 1) {
        throw new Error(lastStatusError || "OpenAI API failed after model failover");
      }
    }
    throw new Error("No available models succeeded");
  }
}
