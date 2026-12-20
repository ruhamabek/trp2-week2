import { remainingMs } from "../deadline.js";
import { Decisions,businessKey,type Identities } from "./decisions.js";
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { HarnessConfig } from "../config.js";
import type { DeliverInput, DeliverResult, ModelGatewayConfig } from "../types.js";

export interface RunningAppInstance {
  productId: string;
  version: string;
  port: number;
  proc: ChildProcess;
  inFlight: number;
  identities: Identities;
  startedAt: string;
}

export class ProcessManager {
  private readonly decisions: Decisions;
  private readonly config: HarnessConfig;
  private readonly activeByProduct = new Map<string, RunningAppInstance>();
  private readonly versionsByProduct = new Map<string, Map<string, RunningAppInstance>>();

  constructor(config: HarnessConfig) {
    this.config = config;
    fs.mkdirSync(config.workdir,{recursive:true});
    this.decisions=new Decisions(path.join(config.workdir,"business-decisions.db"));
  }

  getActiveVersion(productId: string): string | null {
    return this.activeByProduct.get(productId)?.version ?? null;
  }

  getActiveSummary(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of this.activeByProduct.entries()) {
      out[k] = v.version;
    }
    return out;
  }

  async deployVersion(params: {
    productId: string;
    version: string;
    repoDir: string;
    worldMcpUrl: string;
    appToken: string;
    modelGateway?: ModelGatewayConfig;
    runtimeNluModel: string;
    announce?: () => Promise<void>;
  }): Promise<RunningAppInstance> {
    const identities:Identities=new Map(this.activeByProduct.get(params.productId)?.identities);
    const moldFile=path.join(params.repoDir,"MOLD.json");
    if(fs.existsSync(moldFile)){
      for(const event of JSON.parse(fs.readFileSync(moldFile,"utf8")).delivery_kinds ?? []){
        if(!identities.has(event.kind) && Array.isArray(event.identity_fields) && event.identity_fields.length)
          identities.set(event.kind,[...event.identity_fields].sort());
      }
    }
    const stateDir = path.join(this.config.workdir, "state",params.productId);
    fs.mkdirSync(stateDir, { recursive: true });
    const stateDbPath = path.join(stateDir, `${params.productId}.db`);

    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      SIMHOURS_MODEL_API_KEY: this.config.modelApiKey,
      SIMHOURS_MODEL_OPENAI_BASE_URL: this.config.modelOpenAiBaseUrl,
      SIMHOURS_MODEL_ANTHROPIC_BASE_URL: this.config.modelAnthropicBaseUrl,
      PORT: "0",
      PRODUCT_ID: params.productId,
      APP_VERSION: params.version,
      WORLD_MCP_URL: params.worldMcpUrl,
      WORLD_APP_TOKEN: params.appToken,
      PRODUCT_STATE_DB: stateDbPath,
      CAPTURE_TICKET_MCP: process.env.CAPTURE_TICKET_MCP === "1" ? "1" : "0",
      RUNTIME_NLU_MODEL: params.runtimeNluModel,
    };

    if (typeof params.modelGateway?.openai_base_url === "string") {
      env.SIMHOURS_MODEL_OPENAI_BASE_URL = params.modelGateway.openai_base_url;
    }
    if (typeof params.modelGateway?.anthropic_base_url === "string") {
      env.SIMHOURS_MODEL_ANTHROPIC_BASE_URL = params.modelGateway.anthropic_base_url;
    }
    if (typeof params.modelGateway?.api_key === "string") {
      env.SIMHOURS_MODEL_API_KEY = params.modelGateway.api_key;
    }

    const serverEntry = path.join(params.repoDir, "src", "lib", "server.ts");
    const proc = spawn(process.execPath, ["--permission","--allow-fs-read="+params.repoDir,"--allow-fs-read="+stateDir,"--allow-fs-write="+stateDir,serverEntry], {
      cwd: params.repoDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderrBuf = "";
    proc.stderr?.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
    });

    const port = await new Promise<number>((resolve, reject) => {
      const timeout = setTimeout(() => {
        proc.kill();
        reject(new Error(`Timed out waiting for ${params.productId} ${params.version} to listen. stderr=${stderrBuf}`));
      }, 15_000);

      let stdoutBuf = "";
      proc.stdout?.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf8");
        const match = stdoutBuf.match(/READY port=(\d+)/);
        if (match) {
          clearTimeout(timeout);
          resolve(Number(match[1]));
        }
      });

      proc.once("exit", (code) => {
        clearTimeout(timeout);
        reject(
          new Error(
            `${params.productId} ${params.version} exited prematurely with code ${code}. stderr=${stderrBuf}`,
          ),
        );
      });
    });

    try { await this.waitForHealth(port); } catch(error){ proc.kill(); throw error; }

    const nextInstance: RunningAppInstance = {
      productId: params.productId,
      version: params.version,
      port,
      proc,
      identities, inFlight: 0,
      startedAt: new Date().toISOString(),
    };

    // Keep the previous process ready until the world accepts the new release.
    const previous = this.activeByProduct.get(params.productId);
    this.activeByProduct.set(params.productId, nextInstance);

    try {
      await params.announce?.();
    } catch (error) {
      if(previous) this.activeByProduct.set(params.productId,previous);
      else this.activeByProduct.delete(params.productId);
      void this.drainAndStop(nextInstance);
      throw error;
    }
    let versionMap = this.versionsByProduct.get(params.productId);
    if (!versionMap) {
      versionMap = new Map();
      this.versionsByProduct.set(params.productId, versionMap);
    }
    versionMap.set(params.version, nextInstance);

    if (previous && previous.version !== params.version) {
      void this.drainAndStop(previous);
    }

    return nextInstance;
  }

  private async waitForHealth(port: number): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`, {
          signal: AbortSignal.timeout(1500),
        });
        if (res.ok) {
          const data = (await res.json()) as { ok?: boolean };
          if (data.ok) return;
        }
      } catch {
        // retry until deadline
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Health check failed on port ${port}`);
  }

  private async drainAndStop(instance: RunningAppInstance): Promise<void> {
    const deadline = Date.now() + this.config.deliveryTimeoutMs + 1000;
    while (instance.inFlight > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    if (!instance.proc.killed) {
      instance.proc.kill("SIGTERM");
    }
  }

  async deliver(input: DeliverInput): Promise<DeliverResult> {
    const active = this.activeByProduct.get(input.product_id);
    if (!active) {
      return {
        request_id: input.request_id,
        status: "rejected",
        served_by_version: "none",
        summary: `No live version deployed for product ${input.product_id}`,
      };
    }

    const key=businessKey(input,active.identities);
    if(key) return this.decisions.once(key,input.request_id,()=>this.forward(active,input));
    return this.forward(active,input);
  }

  private async forward(active:RunningAppInstance,input:DeliverInput):Promise<DeliverResult>{
    active.inFlight += 1;
    try {
      const timeout=Math.min(remainingMs() ?? Infinity,this.config.deliveryTimeoutMs);
      const res = await fetch(`http://127.0.0.1:${active.port}/deliver`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-delivery-end": String(Date.now()+timeout) },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(timeout),
      });

      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        return {
          request_id: input.request_id,
          status: "rejected",
          served_by_version: active.version,
          summary: `App worker HTTP ${res.status}: ${txt.slice(0, 300)}`,
        };
      }

      const data = (await res.json()) as DeliverResult;
      return {
        request_id: input.request_id,
        status: data.status,
        served_by_version: data.served_by_version ?? active.version,
        summary: data.summary ?? "Handled",
      };
    } finally {
      active.inFlight -= 1;
    }
  }

  async stopAll(): Promise<void> {
    for (const versionMap of this.versionsByProduct.values()) {
      for (const inst of versionMap.values()) {
        if (!inst.proc.killed) {
          inst.proc.kill("SIGTERM");
        }
      }
    }
    this.decisions.close();
    this.activeByProduct.clear();
    this.versionsByProduct.clear();
  }
}
