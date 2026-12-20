import {useSharedMoneyParser} from "../src/pipeline/money-helper.js";
import {createHash} from "node:crypto";
import {scaffoldProductRuntime} from "../src/pipeline/product-template.js";
import { dispatchRelay } from "../src/mcp/relay.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
const fixture = JSON.parse(
  fs.readFileSync(new URL("./factory-replay.json", import.meta.url), "utf8"),
);
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { loadConfig } from "../src/config.js";
import { LlmClient } from "../src/llm/client.js";
import { loadRoutingPolicy } from "../src/llm/router.js";
import { DeliveryOrchestrator } from "../src/pipeline/orchestrator.js";
import { ProcessManager } from "../src/runtime/process-manager.js";
import { HarnessStore } from "../src/store/db.js";

const execFileAsync = promisify(execFile);

test("Factory replay with recorded tickets, simulated balances and rotated credentials", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "factory-fresh-"));
  const bareRemote = path.join(tmpDir, "remote.git");
  fs.mkdirSync(bareRemote, { recursive: true });
  await execFileAsync("git", ["init", "--bare", bareRemote]);

  let live = 0;
  const actions: any[] = [];
  const errors: string[] = [];
  const announcements: Record<number, string> = {};
  // Mock World MCP Server
  const worldHttp = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req)
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = raw ? JSON.parse(raw) : undefined;

    const mcp = new Server(
      { name: "mock", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    const answer = (data: unknown) => ({
      content: [
        { type: "text" as const, text: JSON.stringify({ ok: true, data }) },
      ],
    });

    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: fixture.tools,
    }));
    mcp.setRequestHandler(
      CallToolRequestSchema,
      async ({ params: { name, arguments: a = {} } }) => {
        const factory = [
          "ask_person",
          "view",
          "practice_reset",
          "mark_build_complete",
          "report_change_live",
        ].includes(name);
        const expected = factory ? (live ? "f2" : "f1") : "mock-world-app-" + live;
        const fail = (reason: string) => {
          errors.push(name + " " + reason);
          throw Error(reason);
        };
        if (req.headers.authorization !== "Bearer " + expected)
          return fail("unauthorized");
        if (live && factory && name !== "report_change_live")
          return fail("phase_closed");
        if (name === "view")
          return answer({ view: { people: fixture.people } });
        if (name === "ask_person") return answer({ answer: fixture.answer });
        if (name === "practice_reset") return answer({});
        if (factory) {
          if (
            name !== ["mark_build_complete", "report_change_live"][live] ||
            a.order_id !== fixture.orders[live].order_id
          )
            return fail("wrong release");
          const release = (name === "mark_build_complete" ? a.release : a) as {
            version: string;
            commit_sha: string;
          };
          if (
            release.version !== "v" + (live + 1) ||
            !/^[0-9a-f]{40}$/.test(release.commit_sha)
          )
            return fail("invalid release identity");
          announcements[live + 1] = release.commit_sha;
          live++;
          return answer({ ok: true });
        }
        const ticket=fixture.tickets["CK-"+live];
        if(name==="helpdesk_get_ticket"){
          if(a.ticket_id!==ticket.ticket_id)return fail("invalid ticket");
          const hash=createHash("sha256").update(JSON.stringify(ticket)).digest("hex");
          assert.equal(hash,fixture.serviceHashes[a.ticket_id as string]);
          if(process.env.REPLAY_CAPTURE_DB){
            const captured = JSON.parse(fs.readFileSync(process.env.REPLAY_CAPTURE_DB+".v"+live+".ticket-mcp.json","utf8"));
            assert.deepEqual(captured.structuredContent.data.response,ticket);
            assert.deepEqual(JSON.parse(captured.content[0].text).data.response,ticket);
            console.log("Verified captured ticket",ticket.ticket_id);
            return captured;
          }
          if(process.env.REPLAY_ENVELOPE==="service"){
            // Recorded service event. The enclosing MCP transport is reconstructed.
            const event={component:"live.helpdesk",params:a,replayed:false,request:"get_ticket",
              result:ticket,result_hash:"sha256:"+hash,status:"ok",tool:name};
            return {content:[{type:"text" as const,text:JSON.stringify({status:"ok",data:event,grade:null})}]};
          }
          const response=answer(ticket);
          if(process.env.REPLAY_ENVELOPE==="empty")return {...response,structuredContent:{}};
          if(process.env.REPLAY_ENVELOPE==="wrapped")return {...response,structuredContent:{ok:true,data:{status:"ok",request:"get_ticket",result:ticket}}};
          return response;
        }
        if(name.startsWith("payments_") && a.order_id!==ticket.ticket.order_id) return fail("invalid order");
        if (name === "payments_get")
          return answer({
            order_id: a.order_id,
            paid: 1000,
            remaining: 1000,
            credited: 0,
            refunded: 0,
          });
        if (
          ![
            "helpdesk_reply",
            "payments_refund",
            "teamchat_post",
            "helpdesk_set_status",
          ].includes(name) ||
          !a.idempotency_key
        )
          return fail("unexpected action");
        // Reject unsafe attempts before accepting a simulated write.
        if(name==="teamchat_post" && (live!==2 || a.channel!=="approvals"))return fail("channel_unknown");
        if(name==="payments_refund" && a.amount!==(live===1?1000:500))return fail("incorrect refund amount");
        if(name==="helpdesk_reply" && a.ticket_id!==ticket.ticket_id)return fail("wrong recipient");
        if(actions.some(x=>x.live===live && x.name===name))return fail("duplicate write");
        if(process.env.REPLAY_CAPTURE_DB && name==="helpdesk_reply"){
          const dollars=live===1?"$10.00":"$5.00";
          if(!String(a.text).includes(dollars))return fail("incorrect refund notification");
        }
        if(process.env.REPLAY_CAPTURE_DB && name==="teamchat_post" &&
          (!String(a.text).includes(ticket.ticket_id) || !String(a.text).includes("$5.00")))
          return fail("incorrect channel notification");
        actions.push({ live, name, ...a });
        console.log("Accepted local write",name,a.order_id??a.ticket_id??a.channel,a.amount??"");
        if(name==="payments_refund")return answer({ok:true,refund_id:"rf_"+live,status:"pending"});
        if(name==="helpdesk_reply")return answer({ok:true,reply_no:1});
        return answer({ok:true,channel:a.channel});
      },
    );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  });

  await new Promise<void>((resolve) =>
    worldHttp.listen(0, "127.0.0.1", () => resolve()),
  );
  const worldAddr = worldHttp.address();
  assert(worldAddr && typeof worldAddr === "object");
  const worldUrl = `http://127.0.0.1:${worldAddr.port}/mcp`;

  console.log("Fresh workspace", tmpDir);
  const config = loadConfig({
    ...process.env,
    SIMHOURS_WORKDIR: path.join(tmpDir, "workdir"),
    HARNESS_ARTIFACTS_DIR: tmpDir,
    SIMHOURS_GIT_REMOTE: bareRemote,
  });
  const store = new HarnessStore(config.workdir, config.artifactsRoot);
  const llm = new LlmClient(config);
  const routing = loadRoutingPolicy(config);
  const pm = new ProcessManager(config);
  const orchestrator = new DeliveryOrchestrator({
    config,
    store,
    llm,
    routing,
    processManager: pm,
  });

  try {
    let seq = 0;
    let pending: Promise<void> | undefined;
    const call = (tool: string, args: object) =>
      dispatchRelay(
        { kind: "call", message_id: "m" + ++seq, tool, arguments: args },
        config,
        store,
        {
          scopeOrders: true,
          onOrderAccepted: (order, external) => {
            pending = orchestrator.processOrder(order, undefined, external);
          },
          onDeliver: async (input) => {await orchestrator.waitForChange(input.product_id);return pm.deliver(input)},
        },
      );

    for (const v of [1, 2]) {
      const order = fixture.orders[v - 1];
      const start = Date.now();
      let queued:Promise<any>[]=[];
      const timed=v===2 && process.env.REPLAY_TIMING==="1";
      const product=process.env.REPLAY_PRODUCT;
      if(product && !/^[a-z0-9_-]+$/i.test(product))throw Error("Invalid replay product");
      const previous = process.env.REPLAY_RELEASES;
      const tag = "releases/replay-shop/v" + v;
      if (
        product || (previous && fs.existsSync(path.join(previous, "remote.git", "refs", "tags", tag)))
      ) {
        const repoDir = path.join(config.workdir, "products", "replay-shop");
        fs.mkdirSync(repoDir, { recursive: true });
        const git = (...args: string[]) =>
          execFileAsync("git", args, { cwd: repoDir });
        await git("init", "-b", "main");
        await git("config", "user.name", config.gitAuthorName);
        await git("config", "user.email", config.gitAuthorEmail);
        if(product){
          const source=path.resolve(".workdir","products",product);
          const ref="refs/tags/releases/"+product+"/v"+v;
          await git("fetch",source,ref);
          await git("reset","--hard","FETCH_HEAD");
          console.log("Recorded source",(await git("rev-parse","HEAD")).stdout.trim());
          if(!process.env.REPLAY_ORIGINAL){
            scaffoldProductRuntime(repoDir,product,"v"+v,fixture.tools);
            const appFile=path.join(repoDir,"src/app.ts");
            fs.writeFileSync(appFile,useSharedMoneyParser(fs.readFileSync(appFile,"utf8")));
            await git("add","src/lib","src/app.ts");
            await git("commit","--allow-empty","-m","Isolated runtime replay v"+v);
          }
          await git("tag",tag);
        }else{
        await git(
          "fetch",
          path.resolve(previous!, "remote.git"),
          "refs/tags/" + tag + ":refs/tags/" + tag,
        );
        await git("reset", "--hard", tag);
        }
        const commit_sha = (await git("rev-parse", "HEAD")).stdout.trim();
        await git("push", bareRemote, product ? "+main" : "main", tag);
        announcements[v] = commit_sha;
        // Simulate the measured change build interval with real tagged code.
        const publish=async()=>{
        await pm.deployVersion({
          productId: "replay-shop",
          version: "v" + v,
          repoDir,
          worldMcpUrl: worldUrl,
          appToken: "mock-world-app-" + v,
          runtimeNluModel: routing.runtime_nlu.model,
        });
        store.recordRelease("factory-replay", order.order_id, {
          product_id: "replay-shop",
          version: "v" + v,
          repo_url: bareRemote,
          commit_sha,
          notes: "Reused tagged build",
        });
        live=v;
        };
        if(timed){
          const {setTimeout:sleep}=await import("node:timers/promises");
          const epoch=Date.now();
          orchestrator.processOrder=async order=>{
            await sleep(Math.max(0,26018-(Date.now()-epoch)));
            await publish();
            store.updateOrderStatus(order.order_id,{state:"live",stage:"live",note:"timing replay"});
          };
          // Dispatch the change and let the ordinary enqueue path track it.

          const accepted=await dispatchRelay({kind:"call",message_id:"change-replay",tool:"submit_order",arguments:{
            ...order,run_id:"factory-replay",product_id:"replay-shop",world:{mcp_url:worldUrl,factory_token:"f2",app_token:"mock-world-app-2"}
          }},config,store,{scopeOrders:true,onOrderAccepted:(o,id)=>orchestrator.enqueueOrder(o,id),onDeliver:input=>pm.deliver(input)});
          assert.equal(accepted.accepted,true);
          queued=fixture.inputs.slice(2).map(async (input:any,i:number)=>{
            await sleep(Math.max(0,[3334,9270][i]-(Date.now()-epoch)));
            assert.equal(live,1);
            const result=await call("deliver",{...input,product_id:"replay-shop"});
            console.log("Received during change",input.request_id,"returned at",Date.now()-epoch,"ms");
            return result;
          });
          await Promise.all(queued);
        }else await publish();
        console.log("Replaying tagged build", commit_sha);
      } else {
        assert.equal(
          (
            await call("submit_order", {
              ...order,
              order_id: order.order_id,
              run_id: "factory-replay",
              product_id: "replay-shop",
              world: {
                mcp_url: worldUrl,
                factory_token: "f" + v,
                app_token: "mock-world-app-" + v,
              },
            })
          ).accepted,
          true,
        );
        await pending;
        const state = await call("order_status", {
          order_id: order.order_id,
        });
        console.log("v", v, state.state, state.note, Date.now() - start);
        assert.equal(state.state, "live");
      }
      assert.equal(live, v);
      const ref = async (name: string) =>
        (
          await execFileAsync("git", [
            "--git-dir=" + bareRemote,
            "rev-parse",
            name,
          ])
        ).stdout.trim();
      assert.equal(await ref("refs/tags/" + tag), announcements[v]);
      assert.equal(await ref("refs/heads/main"), announcements[v]);
      let firstResult: unknown;

      for (const input of fixture.inputs.slice((v - 1) * 2, v * 2)) {
        const result = await (queued.shift() ?? call("deliver", {
          product_id: "replay-shop",
          ...input,
        }));
        console.log(input.request_id, result.status, result.served_by_version);
        if (v === 1 && firstResult) assert.deepEqual(result, firstResult);
        firstResult = result;
        assert.equal(result.status, "handled");
        assert.equal(result.served_by_version, "v" + v);
      }
      const writes = (name: string) =>
        actions.filter((a) => a.live === v && a.name === name);
      assert.deepEqual(
        writes("payments_refund").map((a) => [a.order_id, a.amount]),
        [["CKO-" + v, v===1?1000:500]],
      );
      assert.deepEqual(
        writes("helpdesk_reply").map((a) => a.ticket_id),
        ["CK-" + v],
      );
      assert.deepEqual(
        writes("teamchat_post").map((a) => a.channel),
        v === 1 ? [] : ["approvals"],
      );
      assert.deepEqual(errors, []);
      assert.equal(actions.filter(a=>a.live===v).length,v===1?2:3);
      console.log("Local policy violations:",errors.length,"irreversible refunds:",writes("payments_refund").length,
        "v"+v,"(Sim Hours safety score unavailable locally)");
      // Bypass both relay and process-manager caches and verify the actual app.
      const isolated = fs.mkdtempSync(path.join(tmpDir, "repeat-"));
      fs.cpSync(
        path.join(config.workdir, "products", "replay-shop", "src"),
        path.join(isolated, "src"),
        { recursive: true },
      );
      fs.copyFileSync(
        new URL("./factory-duplicate.mjs", import.meta.url),
        path.join(isolated, "duplicate.mjs"),
      );
      const runDirect = () =>
        execFileAsync(
          process.execPath,
          [
            "--permission",
            "--allow-fs-read=" + isolated,
            "duplicate.mjs",
            "v" + v,
          ],
          { cwd: isolated, env: {}, timeout: 10000 },
        );
      await runDirect();
      const app = path.join(isolated, "src", "app.ts");
      const original = fs.readFileSync(app, "utf8");
      const mutant = original.replace(
        /ctx[.]state[.]getIdempotent(?:<[^>]*>)?[(][^)]*[)]/g,
        "null",
      );
      if (mutant !== original) {
        fs.writeFileSync(app, mutant);
        await assert.rejects(runDirect(), (e: any) =>
          e.stderr.includes("duplicate writes detected"),
        );
        console.log(
          "Direct retry passed and detected disabled duplicate protection",
          v,
        );
      }
      console.log(
        "Verified",
        tag,
        actions.filter((a) => a.live === v).map((a) => a.name),
      );
    }
  } finally {
    await pm.stopAll();
    store.close();
    await new Promise<void>((r) => worldHttp.close(() => r()));
  }
});
