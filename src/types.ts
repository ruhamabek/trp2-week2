export type OrderKind = "new_product" | "change";

export type OrderState =
  | "queued"
  | "discovering"
  | "building"
  | "testing"
  | "deploying"
  | "live"
  | "failed";

export type DeliveryStatus = "handled" | "deferred" | "rejected";

export interface WorldConnection {
  mcp_url: string;
  factory_token: string;
  app_token: string;
  expires_at?: string;
}

export interface ModelGatewayConfig {
  openai_base_url?: string;
  anthropic_base_url?: string;
  api_key?: string;
  budget_usd?: number;
  [key: string]: unknown;
}

export interface SubmitOrderInput {
  order_id: string;
  run_id: string;
  kind: OrderKind;
  product_id?: string;
  client_name: string;
  request_text: string;
  world: WorldConnection;
  virtual_now: string;
  model_gateway?: ModelGatewayConfig;
}

export interface ReleaseRecord {
  product_id: string;
  version: string;
  repo_url: string;
  commit_sha: string;
  image_digest?: string;
  notes?: string;
}

export interface OrderRecord {
  order_id: string;
  run_id: string;
  kind: OrderKind;
  product_id: string;
  client_name: string;
  request_text: string;
  world: WorldConnection;
  virtual_now: string;
  model_gateway?: ModelGatewayConfig;
  state: OrderState;
  stage: string;
  note: string;
  release: ReleaseRecord | Pick<ReleaseRecord,"version"|"product_id"> | null;
  created_at: string;
  updated_at: string;
}

export interface DeliverInput {
  product_id: string;
  request_id: string;
  kind: string;
  virtual_now: string;
  payload: Record<string, unknown>;
}

export interface DeliverResult {
  request_id: string;
  status: DeliveryStatus;
  served_by_version: string;
  summary: string;
}

export interface LedgerEntry {
  timestamp: string;
  run_id: string;
  order_id: string;
  product_id: string;
  version?: string;
  stage: string;
  harness: string;
  model: string;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  duration_ms: number;
  outcome: "success" | "failed" | "skipped";
  commit_sha?: string;
  issue_id?: string;
  note?: string;
}

export interface ConversationLogEntry {
  timestamp: string;
  run_id: string;
  order_id: string;
  product_id: string;
  persona_id: string;
  question: string;
  answer: string;
  turn: number;
}

export interface DeliveryLogEntry {
  timestamp: string;
  run_id: string;
  product_id: string;
  request_id: string;
  kind: string;
  virtual_now: string;
  served_by_version: string;
  status: DeliveryStatus;
  duration_ms: number;
  cached_repeat: boolean;
  summary: string;
}

export interface MoldRule {
  id: string;
  category: string;
  statement: string;
  source: string;
  is_default: boolean;
  reason: string;
  deterministic: boolean;
  testable_assertion: string;
}

export interface Mold {
  schema_version: "1";
  product_id: string;
  version: string;
  client_name: string;
  spec_level: "spec-anchored";
  request_text: string;
  personas: Array<{ id: string; name?: string; role?: string }>;
  available_tools: Array<{ name: string; description?: string; inputSchema?: unknown }>;
  delivery_kinds: Array<{ kind: string; identity_fields?:string[]; description: string; source: string }>;
  rules: MoldRule[];
  defaults: Array<{ key: string; value: string; reason: string }>;
  open_questions: string[];
  change_history: Array<{
    order_id: string;
    version: string;
    virtual_now: string;
    request_text: string;
    summary: string;
  }>;
  updated_at: string;
}
