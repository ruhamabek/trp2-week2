import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {retryDelay,expired,transient} from "../src/retry.js";
import {Decisions} from "../src/runtime/decisions.js";
import {HarnessStore} from "../src/store/db.js";
import {scaffoldProductRuntime} from "../src/pipeline/product-template.js";
import {WorldMcpClient} from "../src/world/client.js";
import {DeliveryOrchestrator} from "../src/pipeline/orchestrator.js";

test("backoff grows with jitter and honors numeric and HTTP date Retry-After",()=>{
  for(const i of [0,1,2,3]) {
    const delay=retryDelay(i);
    assert.ok(delay>=1000*2**i && delay<=1200*2**i);
  }
  assert.equal(retryDelay(10),30000);
  assert.equal(retryDelay(2,"60"),60000);
  assert.equal(retryDelay(1,new Date(70000).toUTCString(),10000),60000);
  assert.ok(transient(Error("HTTP 502")));
  assert.ok(expired(Error("run_closed")));
  assert.ok(!transient(Error("token expired 503")));
});

test("deferred business decision advances once and concurrent follow-ups share completion",async()=>{
  const cache=new Decisions(":memory:");
  try {
    const out={request_id:"a",served_by_version:"v1",summary:"review"};
    await cache.once("ticket","a",async()=>({...out,status:"deferred"}));
    let actions=0;
    const results=await Promise.all(["b","c","d"].map(id=>cache.once("ticket",id,async()=>{
      actions++;return {...out,status:"handled"};
    })));
    assert.equal(actions,1);
    assert.ok(results.every(r=>r.status==="handled"));
    assert.equal((await cache.once("ticket","e",async()=>assert.fail())).status,"handled");
  } finally {cache.close()}
});

test("worker restart restores original order, answers and issue, excludes deployment and finished runs",async t=>{
  const root=mkdtempSync(join(tmpdir(),"restart-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  let store=new HarnessStore(root,root);
  const at=new Date().toISOString();
  store.upsertOrder({order_id:"local",run_id:"run",kind:"new_product",product_id:"p",client_name:"client",
    request_text:"work",world:{mcp_url:"https://world.invalid",factory_token:"fake",app_token:"fake"},
    virtual_now:at,state:"building",stage:"implement",note:"",release:null,created_at:at,updated_at:at});
  store.trackBuild("local","external");
  store.saveProgress("local",{issueId:"9",answers:["saved"]});
  store.close();
  store=new HarnessStore(root,root);
  t.after(()=>store.close());
  const worker=new DeliveryOrchestrator({store,llm:{guard:{isKilled:()=>false}}} as any);
  const calls:string[]=[];
  worker.enqueueOrder=(o,id)=>{calls.push(o.order_id+"/"+id)};
  const probe=t.mock.method(WorldMcpClient.prototype,"listTools",async()=>{throw Error("HTTP 401")});
  await worker.resumeInterrupted();
  assert.deepEqual(calls,[]);
  probe.mock.mockImplementation(async()=>[]);
  await worker.resumeInterrupted();
  assert.deepEqual(calls,["local/external"]);
  assert.deepEqual(store.buildProgress("local"),{issueId:"9",answers:["saved"]});
  for(const state of ["deploying","live","failed"] as const){
    store.updateOrderStatus("local",{state});
    assert.equal(store.interruptedBuild(),undefined);
  }
});

test("generated world client respects deadline, avoids unsafe retries and stops on 401",async t=>{
  const root=mkdtempSync(join(tmpdir(),"mcp-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  scaffoldProductRuntime(root,"p","v1");
  const {WorldToolClient,deadlines}=await import(join(root,"src/lib/mcp-client.ts"));
  const client=new WorldToolClient({mcpUrl:"https://world.invalid",token:"fake"});
  let calls=0,status=503;
  t.mock.method(globalThis,"fetch",async()=>{
    calls++;
    return calls===1 ? Response.json({result:{}}) : new Response("",{status});
  });
  await assert.rejects(client.callTool("charge",{}),/503/);
  assert.equal(calls,2);
  await assert.rejects(deadlines.run(Date.now()+700,()=>client.callTool("charge",{idempotency_key:"k"})),/deadline/);
  assert.equal(calls,3);
  status=401;
  await assert.rejects(client.callTool("view"),/expired/);
  await assert.rejects(client.callTool("view"),/expired/);
  assert.equal(calls,4);
});

test("real MCP transport backs off on 503 and stops after HTTP 401", async t => {
  const {createServer}=await import("node:http");
  const requests:number[]=[];
  const server=createServer((req,res)=>{
    req.resume();
    requests.push(Date.now());
    res.writeHead(requests.length===1?503:401,{"Retry-After":"2"});
    res.end();
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>{server.closeAllConnections();server.close()});
  const addr=server.address();
  assert.ok(addr && typeof addr==="object");
  const world=new WorldMcpClient("http://127.0.0.1:"+addr.port+"/mcp","test");
  await assert.rejects(world.listTools());
  await assert.rejects(world.listTools(),/expired/);
  assert.equal(requests.length,2);
  assert.ok(requests[1]-requests[0]>=1950);
});
