import { existsSync } from "node:fs";
import path from "node:path";
import { wednesday } from "./wednesday/harness.js";
import { loadConfig } from "./config.js";
import { LlmClient } from "./llm/client.js";
import { loadRoutingPolicy } from "./llm/router.js";
import { startRelay } from "./mcp/relay.js";
import {
  startFrontDoorServer,
  type FrontDoorHandlers,
} from "./mcp/front-door.js";
import { DeliveryOrchestrator } from "./pipeline/orchestrator.js";
import { ProcessManager } from "./runtime/process-manager.js";
import { HarnessStore } from "./store/db.js";

import { sandboxMeter } from "./llm/sandbox.js";
const config = loadConfig();
const store = new HarnessStore(config.workdir, config.artifactsRoot);
const sandbox =
  process.env.SIMHOURS_BUDGET_USD !== undefined &&
  !process.argv.includes("--relay");
if (
  sandbox &&
  (!process.env.SIMHOURS_BUDGET_USD?.trim() ||
    Number(process.env.SIMHOURS_BUDGET_USD) < 0 ||
    !Number.isFinite(Number(process.env.SIMHOURS_BUDGET_USD)))
)
  throw Error("Invalid budget");
const meter = sandbox ? await sandboxMeter(config) : undefined;
if (meter) {
  for (const name of [
    "EXAMINER_OPENAI_BASE_URL",
    "EXAMINER_API_KEY",
    "FALLBACK_OPENAI_BASE_URL",
    "FALLBACK_OPENAI_API_KEY",
    "SIMHOURS_MODEL_API_KEY",
  ])
    delete process.env[name];
  await meter.discover();
}
const llm = new LlmClient(config);
const routing = loadRoutingPolicy(config);
const processManager = new ProcessManager(config);
const orchestrator = new DeliveryOrchestrator({
  config,
  store,
  llm,
  routing,
  processManager,
});

const interim = process.argv.includes("--wednesday");
if (interim) config.registeredHarnesses = ["halden-wednesday"];
const handlers: FrontDoorHandlers = interim
  ? wednesday(store, undefined, process.argv.includes("--relay"))
  : {
      scopeOrders: true,
      onOrderAccepted: (order, publicId) => {
        // Contract checks supply a synthetic world without a live HTTPS service.
        if (meter) {
          const n = order.model_gateway?.budget_usd;
          if (typeof n === "number") meter.restrict(n);
          order.model_gateway = {
            models: config.registeredModels,
            budget_usd: n,
          };
        }
        if (
          order.world.mcp_url.startsWith("https://") ||
          (process.env.FACTORY_LOCAL_TEST === "1" &&
            /^http:\/\/127\.0\.0\.1:\d+\//.test(order.world.mcp_url))
        )
          orchestrator.enqueueOrder(order, publicId);
      },
      onDeliver: async (input) => {
        const run = store.getLatestOrderForProduct(input.product_id)?.run_id;
        if (
          run &&
          (llm.guard.isKilled(run) ||
            existsSync(
              path.join(config.workdir, "STOP-" + encodeURIComponent(run)),
            ))
        )
          throw Error("Run stopped by operator");
        return processManager.deliver(input);
      },
      getHealthInfo: () => ({
        active_products: processManager.getActiveSummary(),
      }),
    };
const frontDoor:
  ReturnType<typeof startFrontDoorServer> | ReturnType<typeof startRelay> =
  process.argv.includes("--relay")
    ? startRelay(config, store, handlers)
    : startFrontDoorServer(config, store, handlers);

if ("server" in frontDoor)
  frontDoor.server.once("listening", () =>
    console.log(
      `[${config.harnessName}] listening on http://${config.host}:${config.port} (workdir=${config.workdir})`,
    ),
  );

if (!interim && process.argv.includes("--relay")) {
  const work = store.interruptedBuild();
  if (work && !existsSync(path.join(config.workdir,"STOP-"+encodeURIComponent(work.order.run_id)))) {
    void orchestrator.resumeInterrupted().catch(()=>console.error("[Friday] Resume failed"));
  }
}

async function shutdown(signal: string): Promise<void> {
  console.log(`Received ${signal}, shutting down...`);
  await processManager.stopAll();
  await frontDoor.close();
  meter?.server.close();
  store.close();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
