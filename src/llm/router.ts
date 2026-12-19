import fs from "node:fs";
import path from "node:path";
import type { HarnessConfig } from "../config.js";

export type PipelineStage =
  | "discover"
  | "mold"
  | "architect"
  | "implement"
  | "examiner"
  | "repair"
  | "runtime_nlu";

export interface StageRoute {
  harness: string;
  model: string;
  reason: string;
}

export type RoutingPolicy = Record<PipelineStage, StageRoute>;

export function loadRoutingPolicy(config: HarnessConfig): RoutingPolicy {
  const defaultBuilderModel =
    process.env.BUILDER_MODEL ?? config.registeredModels[0] ?? "gpt-4.1";
  const defaultFastModel =
    process.env.FAST_MODEL ?? config.registeredModels[1] ?? defaultBuilderModel;
  const defaultExaminerModel =
    process.env.EXAMINER_MODEL ??
    config.registeredModels.find((m) => m !== defaultBuilderModel) ??
    defaultBuilderModel;

  const fallback: RoutingPolicy = {
    discover: {
      harness: "ts-structured-synth",
      model: defaultFastModel,
      reason: "Targeted Q&A planning benefits from low latency and low token cost",
    },
    mold: {
      harness: "ts-structured-synth",
      model: defaultBuilderModel,
      reason: "Synthesizing accurate spec-anchored rules and defaults requires strong reasoning",
    },
    architect: {
      harness: "ts-structured-synth",
      model: defaultBuilderModel,
      reason: "Separating deterministic rules from NLU requires strong architectural reasoning",
    },
    implement: {
      harness: "ts-agentic-loop",
      model: defaultBuilderModel,
      reason: "Iterative code generation and unit testing uses the primary builder model",
    },
    examiner: {
      harness: "ts-structured-synth",
      model: defaultExaminerModel,
      reason: "Zero-trust verification uses a separate model from the builder for independent opinion",
    },
    repair: {
      harness: "ts-agentic-loop",
      model: defaultBuilderModel,
      reason: "Fixing holdout failures without seeing holdout test code",
    },
    runtime_nlu: {
      harness: "ts-structured-synth",
      model: defaultFastModel,
      reason: "Runtime customer text extraction needs low latency and low cost per delivery",
    },
  };

  const policyPath = path.join(config.artifactsRoot, "routing-policy.json");
  if (fs.existsSync(policyPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(policyPath, "utf8")) as Partial<RoutingPolicy>;
      return { ...fallback, ...parsed };
    } catch {
      return fallback;
    }
  }
  return fallback;
}
