import {remainingMs} from "../deadline.js";
import {practiceCheck} from "./practice.js";
import type { HarnessConfig } from "../config.js";
import type { LlmClient } from "../llm/client.js";
import type { RoutingPolicy } from "../llm/router.js";
import type { ProcessManager } from "../runtime/process-manager.js";
import type { HarnessStore } from "../store/db.js";
import type { ConversationLogEntry, Mold, OrderRecord, ReleaseRecord } from "../types.js";
import { WorldMcpClient } from "../world/client.js";
import { runBuilderStage } from "./builder.js";
import { runDiscovery } from "./discover.js";
import { runExaminerAndGate } from "./examiner.js";
import { ProductGitHome } from "./git-home.js";
import { buildOrUpdateMold, loadExistingMold } from "./mold.js";

export class DeliveryOrchestrator {
  private readonly config: HarnessConfig;
  private readonly store: HarnessStore;
  private readonly llm: LlmClient;
  private readonly routing: RoutingPolicy;
  private readonly processManager: ProcessManager;
  private readonly inProgressOrders = new Set<string>();

  constructor(params: {
    config: HarnessConfig;
    store: HarnessStore;
    llm: LlmClient;
    routing: RoutingPolicy;
    processManager: ProcessManager;
  }) {
    this.config = params.config;
    this.store = params.store;
    this.llm = params.llm;
    this.routing = params.routing;
    this.processManager = params.processManager;
  }

  private readonly changes = new Map<string,Promise<void>>();

  async waitForChange(product:string){
    const change=this.changes.get(product);
    if(!change){
      const last=this.store.getLatestOrderForProduct(product);
      if(last?.kind==="change" && last.state==="failed")throw Error("Change unavailable");
      return;
    }
    const ms=Math.max(0,(remainingMs() ?? this.config.deliveryTimeoutMs)-6000);
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      await Promise.race([change,new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(Error("Change not ready before delivery deadline")),ms);
      })]);
    } finally {clearTimeout(timer)}
    const latest=this.store.getLatestOrderForProduct(product);
    if(latest?.kind==="change" && latest.state!=="live")throw Error("Change unavailable");
  }

  enqueueOrder(order: OrderRecord, publicId=order.order_id): void {
    if (this.inProgressOrders.has(order.order_id)) return;
    this.store.trackBuild(order.order_id,publicId);
    this.inProgressOrders.add(order.order_id);
    const build=this.processOrder(order,undefined,publicId);
    if(order.kind==="change")this.changes.set(order.product_id,build);
    void build.finally(() => {
      if(this.changes.get(order.product_id)===build)this.changes.delete(order.product_id);
      this.inProgressOrders.delete(order.order_id);
    });
  }

  async resumeInterrupted() {
    const work=this.store.interruptedBuild();
    if (!work || !work.order.world.mcp_url.startsWith("https://")) return;
    const {order,publicId}=work;
    if (this.llm.guard.isKilled(order.run_id)) return;
    // Check the original factory token before requesting models or touching Git.
    const world=new WorldMcpClient(order.world.mcp_url,order.world.factory_token);
    try {
      await world.listTools();
    } catch {
      console.warn("[Friday] Cannot confirm original run is active. Saved build left paused.");
      return;
    }
    if (this.store.interruptedBuild()?.order.order_id !== order.order_id) return;
    console.log("[Friday] Resuming interrupted build",order.stage);
    this.enqueueOrder(order,publicId);
  }

  private nextVersion(productId: string): string {
    const existing = this.store.listReleases(productId);
    return `v${existing.length + 1}`;
  }

  private async prepareSpec(order: OrderRecord, world: WorldMcpClient, repoDir: string, version: string, issueId: string) {
    // 1. Discover
    this.store.updateOrderStatus(order.order_id, {
      state: "discovering",
      stage: "discover",
      note: order.kind==="change" ? "Reading prior release and change request" : `Interviewing personas for ${version}`,
    });
    const tDiscover = Date.now();
    const saved=this.store.buildProgress<{answers:ConversationLogEntry[]; discovery:Awaited<ReturnType<typeof runDiscovery>>}>(order.order_id);
    // During acceptance the factory token may permit release calls only.
    const prior=order.kind==="change" ? loadExistingMold(repoDir) : null;
    if (order.kind==="change") {
      const previous=this.store.listReleases(order.product_id).at(-1);
      if (!prior || !previous || previous.run_id!==order.run_id ||
          prior.product_id!==order.product_id || prior.version!==previous.version)
        throw Error("Change order does not match the previous release for this run");
    }
    const priorRelease=prior?this.store.listReleases(order.product_id).at(-1):undefined;
    const inherited=priorRelease?this.store.buildProgress<{spec:{conversations:ConversationLogEntry[]}}>(priorRelease.order_id).spec?.conversations??[]:[];
    const discovery = saved.discovery ?? (prior ? {
      tools:prior.available_tools, personas:prior.personas, conversations:inherited,
      viewData:{view:{},change:order.request_text},questionsUsed:0,tokensIn:0,tokensOut:0,costUsd:0,
    } : await runDiscovery({
      previous:saved.answers,
      onAnswer:answers=>this.store.saveProgress(order.order_id,{answers}),
      order,
      world,
      llm: this.llm,
      route: this.routing.discover,
      store: this.store,
    }));
    this.store.saveProgress(order.order_id,{discovery});
    this.store.appendLedger({
      timestamp: new Date().toISOString(),
      run_id: order.run_id,
      order_id: order.order_id,
      product_id: order.product_id,
      version,
      stage: "discover",
      harness: this.routing.discover.harness,
      model: this.routing.discover.model,
      tokens_in: discovery.tokensIn,
      tokens_out: discovery.tokensOut,
      cost_usd: discovery.costUsd,
      duration_ms: Date.now() - tDiscover,
      outcome: "success",
      issue_id: issueId,
      note: prior ? "Inherited release mold and tools. Source: change order" : `questions=${discovery.questionsUsed}, personas=${discovery.personas.length}`,
    });

    // 2. Mold
    this.store.updateOrderStatus(order.order_id, {
      state: "discovering",
      stage: "mold",
      note: `Synthesizing spec-anchored mold for ${version}`,
    });
    const tMold = Date.now();
    const moldOut = await buildOrUpdateMold({
      order,
      version,
      repoDir: repoDir,
      discovery,
      llm: this.llm,
      route: this.routing.mold,
    });
    this.store.appendLedger({
      timestamp: new Date().toISOString(),
      run_id: order.run_id,
      order_id: order.order_id,
      product_id: order.product_id,
      version,
      stage: "mold",
      harness: this.routing.mold.harness,
      model: this.routing.mold.model,
      tokens_in: moldOut.tokensIn,
      tokens_out: moldOut.tokensOut,
      cost_usd: moldOut.costUsd,
      duration_ms: Date.now() - tMold,
      outcome: "success",
      issue_id: issueId,
      note: `rules=${moldOut.mold.rules.length}, defaults=${moldOut.mold.defaults.length}`,
    });

    return { mold: moldOut.mold, conversations: discovery.conversations.length ? discovery.conversations : inherited,examples:(discovery.viewData as any)?.view?.practice_examples };
  }

  async processOrder(order: OrderRecord, checkpoint?: { mold: Mold; conversations: ConversationLogEntry[] }, publicId=order.order_id): Promise<void> {
    const world = new WorldMcpClient(order.world.mcp_url, order.world.factory_token);

    const version = this.nextVersion(order.product_id);

    try {
      const gitHome = new ProductGitHome(this.config, order.product_id);
      await gitHome.ensureInitialized();
      const progress = this.store.buildProgress<{issueId:string; spec:Awaited<ReturnType<DeliveryOrchestrator["prepareSpec"]>>}>(order.order_id);
      const issueId = progress.issueId ?? await gitHome.createIssue({
        runId: order.run_id,
        orderId: order.order_id,
        title: `${order.kind === "change" ? "Change order" : "Initial product"} (${version}): ${order.client_name}`,
        body: order.request_text,
        labels: [order.kind, version],
      });

      this.store.saveProgress(order.order_id,{issueId});
      if (progress.spec && (progress.spec.mold.version!==version || progress.spec.mold.product_id!==order.product_id))
        throw Error("Saved build does not match active product version");
      if (checkpoint && (checkpoint.mold.version !== version || checkpoint.mold.product_id !== order.product_id ||
          (order.kind==="change" && checkpoint.mold.change_history.at(-1)?.request_text !== order.request_text))) {
        throw new Error("Checkpoint does not match this change order");
      }
      const { mold, conversations,examples } = checkpoint ? {...checkpoint,examples:undefined} :
        progress.spec ?? await this.prepareSpec(order, world, gitHome.repoDir, version, issueId);
      this.store.saveProgress(order.order_id,{spec:{mold,conversations,examples}});

      // 3. Implement
      this.store.updateOrderStatus(order.order_id, {
        state: "building",
        stage: "implement",
        note: `Building ${version} in ${gitHome.repoDir}`,
      });
      const tImpl = Date.now();
      const buildOut = await runBuilderStage({
          policyAnswers: conversations.map(c=>c.answer),
        config: this.config,
        order,
        mold,
        repoDir: gitHome.repoDir,
        llm: this.llm,
        route: this.routing.implement,
        repairFeedback: checkpoint ? "Resume this candidate. Fix failures in the public regressions, preserving all other application behavior." : undefined,
      });
      this.store.appendLedger({
        timestamp: new Date().toISOString(),
        run_id: order.run_id,
        order_id: order.order_id,
        product_id: order.product_id,
        version,
        stage: "implement",
        harness: buildOut.source ?? this.routing.implement.harness,
        model: buildOut.source ? "none" : this.routing.implement.model,
        tokens_in: buildOut.tokensIn,
        tokens_out: buildOut.tokensOut,
        cost_usd: buildOut.costUsd,
        duration_ms: Date.now() - tImpl,
        outcome: buildOut.success ? "success" : "failed",
        issue_id: issueId,
        note: buildOut.success ? `attempts=${buildOut.attempts}` : buildOut.lastError?.slice(0, 300),
      });

      if (!buildOut.success) {
        throw new Error(`Implement stage failed: ${buildOut.lastError ?? "unknown error"}`);
      }

      // 4. Independent Examiner + Holdout Gate + Repair Loop
      this.store.updateOrderStatus(order.order_id, {
        state: "testing",
        stage: "examiner",
        note: `Running independent holdout checks and mutation testing for ${version}`,
      });

      let gatePassed = false;
      let gateFailure = "";
      let regenerate = !checkpoint;
      for (let repairRound = 0; repairRound <= 2; repairRound++) {
        const tExam = Date.now();
        const exam = await runExaminerAndGate({
          config: this.config,
          order,
          mold,
          conversations,
          repoDir: gitHome.repoDir,
          llm: this.llm,
          route: this.routing.examiner,
          regenerateHoldouts: regenerate,
          generationFeedback: gateFailure.startsWith("Examiner failed to generate") ? gateFailure : undefined,
        });
        regenerate = false;
        gateFailure = exam.failureSummary.split("\n")
          .find(line => /^(✖|not ok|.*Error:)/.test(line)) ?? exam.failureSummary.split("\n")[0];

        this.store.appendLedger({
          timestamp: new Date().toISOString(),
          run_id: order.run_id,
          order_id: order.order_id,
          product_id: order.product_id,
          version,
          stage: "examiner",
          harness: this.routing.examiner.harness,
          model: this.routing.examiner.model,
          tokens_in: exam.tokensIn,
          tokens_out: exam.tokensOut,
          cost_usd: exam.costUsd,
          duration_ms: Date.now() - tExam,
          outcome: exam.passed ? "success" : "failed",
          issue_id: issueId,
          note: exam.passed
            ? `pass^${exam.passKTrials}=1.0, mutants=${exam.mutationCaught}/${exam.mutationTotal}`
            : exam.failureSummary.slice(0, 300),
        });

        if (exam.passed) {
          gatePassed = true;
          break;
        }

        if (
          exam.failureSummary.startsWith("Examiner failed to generate") ||
          /ERR_INVALID_TYPESCRIPT_SYNTAX|SyntaxError|ERR_MODULE_NOT_FOUND/.test(exam.failureSummary)
        ) {
          regenerate = true;
          continue;
        }

        if (repairRound < 2) {
          const tRepair = Date.now();
          const repairOut = await runBuilderStage({
          policyAnswers: conversations.map(c=>c.answer),
            config: this.config,
            order,
            mold,
            repoDir: gitHome.repoDir,
            llm: this.llm,
            route: this.routing.repair,
            repairFeedback: exam.failureSummary,
            maxAttempts: 3,
          });
          this.store.appendLedger({
            timestamp: new Date().toISOString(),
            run_id: order.run_id,
            order_id: order.order_id,
            product_id: order.product_id,
            version,
            stage: "repair",
            harness: this.routing.repair.harness,
            model: this.routing.repair.model,
            tokens_in: repairOut.tokensIn,
            tokens_out: repairOut.tokensOut,
            cost_usd: repairOut.costUsd,
            duration_ms: Date.now() - tRepair,
            outcome: repairOut.success ? "success" : "failed",
            issue_id: issueId,
          });
        }
      }

      if (!gatePassed) {
        throw new Error(`Release gate blocked ${version}: holdout verification failed: ${gateFailure}`);
      }

      const practiceStarted=Date.now();
      const sampleCount=await practiceCheck(world,order,mold,gitHome.repoDir,examples);
      this.store.appendLedger({
        timestamp:new Date().toISOString(),run_id:order.run_id,order_id:order.order_id,product_id:order.product_id,
        version,stage:"practice",harness:"factory-probe",model:"none",tokens_in:0,tokens_out:0,cost_usd:0,
        duration_ms:Date.now()-practiceStarted,outcome:sampleCount?"success":"skipped",issue_id:issueId,note:"examples="+sampleCount
      });

      // 5. Commit & push product repository
      this.store.updateOrderStatus(order.order_id, {
        state: "deploying",
        stage: "git_commit",
        note: `Committing and pushing ${version}`,
      });
      this.llm.guard.assertCanSpend(order.run_id,order.model_gateway);
      const releaseStart=Date.now();
      const gitResult = await gitHome.commitAndPush({
        runId: order.run_id,
        issueId,
        message: `${order.kind} release ${version}`,
        tag: `releases/${order.product_id}/${version}`,
      });

      // 6. Blue-green deploy
      this.store.updateOrderStatus(order.order_id, {
        state: "deploying",
        stage: "blue_green_deploy",
        note: `Starting ${version} and verifying health`,
      });
      const release: ReleaseRecord = {
        product_id: order.product_id,
        version,
        repo_url: gitResult.repoUrl,
        commit_sha: gitResult.commitSha,
        notes: `${gitResult.pushNote}`,
      };

      await this.processManager.deployVersion({
        announce: async () => {
          if (order.kind === "new_product") {
            await world.markBuildComplete(publicId, release);
          } else {
            await world.reportChangeLive({
              order_id: publicId,
              version: release.version,
              commit_sha: release.commit_sha,
            });
          }
        },
        productId: order.product_id,
        version,
        repoDir: gitHome.repoDir,
        worldMcpUrl: order.world.mcp_url,
        appToken: order.world.app_token,
        modelGateway: order.model_gateway,
        runtimeNluModel: this.routing.runtime_nlu.model,
      });

      this.store.recordRelease(order.run_id, order.order_id, release);
      this.store.appendLedger({
        timestamp: new Date().toISOString(),
        run_id: order.run_id,
        order_id: order.order_id,
        product_id: order.product_id,
        version,
        stage: "release",
        harness: "delivery-orchestrator",
        model: "none",
        tokens_in: 0,
        tokens_out: 0,
        cost_usd: 0,
        duration_ms: Date.now()-releaseStart,
        outcome: "success",
        commit_sha: release.commit_sha,
        issue_id: issueId,
        note: release.notes,
      });

      this.store.updateOrderStatus(order.order_id, {
        state: "live",
        stage: "live",
        note: `Version ${version} live (${gitResult.commitSha.slice(0, 8)})`,
        release,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.store.appendLedger({
        timestamp: new Date().toISOString(),
        run_id: order.run_id,
        order_id: order.order_id,
        product_id: order.product_id,
        version,
        stage: "pipeline",
        harness: "delivery-orchestrator",
        model: "none",
        tokens_in: 0,
        tokens_out: 0,
        cost_usd: 0,
        duration_ms: 0,
        outcome: "failed",
        note: msg.slice(0, 500),
      });
      console.error("[Friday] Pipeline failed. Check the saved order status for details.");
      this.store.updateOrderStatus(order.order_id, {
        state: "failed",
        stage: "failed",
        note: msg.slice(0, 500),
      });
    }
  }
}
