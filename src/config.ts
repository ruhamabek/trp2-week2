import path from "node:path";

export interface HarnessConfig {
  port: number;
  host: string;
  harnessName: string;
  harnessVersion: string;
  repoUrl: string;
  registrationSecret: string;
  signatureMaxSkewSeconds: number;
  allowInsecureLocalNoAuth: boolean;
  workdir: string;
  artifactsRoot: string;
  gitRemote: string;
  gitAuthorName: string;
  gitAuthorEmail: string;
  modelOpenAiBaseUrl: string;
  modelAnthropicBaseUrl: string;
  modelApiKey: string;
  reviewHoldouts?: boolean;
  haldenRetryFixtureUrl?: string;
  budgetUsd: number;
  deliveryTimeoutMs: number;
  registeredHarnesses: string[];
  registeredModels: string[];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): HarnessConfig {
  const artifactsRoot = path.resolve(env.HARNESS_ARTIFACTS_DIR ?? env.SIMHOURS_WORKDIR ?? process.cwd());
  const workdir = path.resolve(env.SIMHOURS_WORKDIR ?? path.join(artifactsRoot, ".workdir"));

  const registrationSecret =
    env.SIMHOURS_SIGNING_SECRET ??
    env.SIMHOURS_REGISTRATION_SECRET ??
    env.SIMHOURS_SECRET ??
    env.REGISTRATION_SECRET ??
    "";

  const modelOpenAiBaseUrl =
    env.SIMHOURS_MODEL_OPENAI_BASE_URL ??
    env.OPENAI_BASE_URL ??
    "https://api.openai.com/v1";

  const modelAnthropicBaseUrl =
    env.SIMHOURS_MODEL_ANTHROPIC_BASE_URL ??
    env.ANTHROPIC_BASE_URL ??
    "https://api.anthropic.com";

  const modelApiKey =
    env.SIMHOURS_MODEL_API_KEY ??
    env.OPENAI_API_KEY ??
    env.ANTHROPIC_API_KEY ??
    "";

  const parsedBudget = Number(env.SIMHOURS_BUDGET_USD ?? "10");

  return {
    port: Number(env.PORT ?? "8080"),
    host: env.HOST ?? "0.0.0.0",
    harnessName: env.HARNESS_NAME ?? "sapphire-verified-factory",
    harnessVersion: env.HARNESS_VERSION ?? "0.1.0",
    repoUrl: env.HARNESS_REPO_URL ?? "https://github.com/local/trp2-week-2",
    registrationSecret,
    signatureMaxSkewSeconds: Number(env.SIMHOURS_SIG_MAX_SKEW_SEC ?? "300"),
    allowInsecureLocalNoAuth: env.SIMHOURS_ALLOW_NO_AUTH === "1",
    workdir,
    artifactsRoot,
    gitRemote: env.SIMHOURS_GIT_REMOTE ?? "",
    gitAuthorName: env.GIT_AUTHOR_NAME ?? "Verified Delivery Harness",
    gitAuthorEmail: env.GIT_AUTHOR_EMAIL ?? "harness@local.invalid",
    modelOpenAiBaseUrl,
    modelAnthropicBaseUrl,
    modelApiKey,
    budgetUsd: Number.isFinite(parsedBudget) && parsedBudget >= 0 ? parsedBudget : 10,
    deliveryTimeoutMs: Number(env.DELIVERY_TIMEOUT_MS ?? "50000"),
    registeredHarnesses: ["ts-structured-synth", "ts-agentic-loop"],
    registeredModels: (
      env.REGISTERED_MODELS ??
      "gpt-4.1,gpt-4.1-mini,claude-sonnet-4-20250514"
    )
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  };
}
