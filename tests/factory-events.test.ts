import test from "node:test";
import assert from "node:assert/strict";
import { eventEvidence } from "../src/pipeline/events.js";
import type { DiscoveryResult } from "../src/pipeline/discover.js";
import { WorldMcpClient } from "../src/world/client.js";
const shop: DiscoveryResult = {
  viewData: { view: {} },
  tools: [{ name: "helpdesk_get_ticket" }, { name: "teamchat_post" }],
  personas: [],
  conversations: [],
  questionsUsed: 0,
  tokensIn: 0,
  tokensOut: 0,
  costUsd: 0,
};
test("contract defaults survive sparse discovery while explicit events take precedence", () => {
  assert.deepEqual(
    [...eventEvidence(shop).keys()],
    ["ticket.created", "schedule.daily_summary"],
  );
  const view = {
    practice_examples: [{ kind: "lot.arrived", payload: { lot_id: "a" } }],
    event_types: ["schedule.close", "submit_order"],
  };
  assert.deepEqual(
    [...eventEvidence({ ...shop, viewData: { view } }).keys()],
    ["lot.arrived", "schedule.close"],
  );
  assert.equal(eventEvidence({ ...shop, tools: [] }).size, 0);
});
test("terminal MCP text errors stop only the affected client and retain the reason", async () => {
  const client = new WorldMcpClient("http://localhost", "test");
  let calls = 0;
  Object.assign(client, {
    session: {
      callTool: async () => {
        calls++;
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                ok: false,
                error: { code: "run_closed" },
              }),
            },
          ],
        };
      },
    },
  });
  await assert.rejects(client.callTool("view"), /view: World run closed/);
  await assert.rejects(client.callTool("view"), /World run closed/);
  assert.equal(calls, 1);
});

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { scaffoldProductRuntime } from "../src/pipeline/product-template.js";
test("runtime preserves minor units and rejects ambiguous amounts", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "factory-money-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  scaffoldProductRuntime(root, "test", "v1");
  const { explicitUsdCents: parse } = await import(
    pathToFileURL(path.join(root, "src/lib/llm.ts")).href
  );
  assert.equal(parse("Order 781 refund $5.25."), 525);
  assert.equal(parse("Refund USD 5"), 500);
  assert.equal(parse("Refund 5 cents"), 5);
  assert.equal(parse("$5.5"), 550);
  assert.equal(parse("Please refund order CKO-1, 10.00."), 1000);
  assert.equal(parse("Refund 5.00 on CKO-2 please."), 500);
  assert.equal(parse("Please refund 10.00 USD"), 1000);
  assert.equal(parse("Please credit 7.50 for damaged item."), 750);
  for (const text of [
    "$3.111",
    "Order #555",
    "$10 or $4",
    "-$10",
    "$0",
    "$1,000",
    "$2 cents",
    "Refund 500",
    "Please refund order 10.00",
    "Refund 10.00 EUR",
    "Order 12.34 arrived",
  ])
    assert.equal(parse(text), null, text);
});

test("runtime normalizes nested service responses and validates required arguments before RPC", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "factory-mcp-norm-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  scaffoldProductRuntime(root, "test", "v1", [
    {
      name: "helpdesk_get_ticket",
      inputSchema: {
        type: "object",
        properties: { ticket_id: { type: "string", minLength: 1 } },
        required: ["ticket_id"],
      },
    },
    {
      name: "payments_get",
      inputSchema: {
        type: "object",
        properties: { order_id: { type: "string", minLength: 1 } },
        required: ["order_id"],
      },
    },
    {
      name: "payments_refund",
      inputSchema: {
        type: "object",
        properties: {
          order_id: { type: "string", minLength: 1 },
          amount: { type: "integer", minimum: 1 },
          reason: { type: "string", minLength: 1 },
          idempotency_key: { type: "string", minLength: 1 },
        },
        required: ["amount", "idempotency_key", "order_id", "reason"],
      },
    },
    {
      name: "teamchat_get_approval",
      inputSchema: {
        type: "object",
        properties: { approval_id: { type: "string", minLength: 1 } },
        required: ["approval_id"],
      },
    },
  ]);

  const { WorldToolClient } = await import(
    pathToFileURL(path.join(root, "src/lib/mcp-client.ts")).href
  );
  const client = new WorldToolClient({ mcpUrl: "https://world.invalid/mcp", token: "tok" });
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  let nextPayload: unknown = {};

  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    const req = JSON.parse(String(init?.body ?? "{}"));
    if (req.method === "initialize") {
      return Response.json({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: "2024-11-05" } });
    }
    rpcCalls.push({ name: req.params.name, args: req.params.arguments });
    return Response.json({
      jsonrpc: "2.0",
      id: req.id,
      result: { content: [{ type: "text", text: JSON.stringify({ ok: true, data: nextPayload }) }] },
    });
  });

  // 1. Nested ticket object (CK-1 shape)
  nextPayload = {
    merged_into: "",
    replies: 0,
    text: "Please refund order CKO-1, 10.00.",
    ticket: {
      id: "CK-1",
      order_id: "CKO-1",
      customer: "cust-cko-1",
      status: "open",
      text: "Please refund order CKO-1, 10.00.",
    },
    ticket_id: "CK-1",
  };
  const ticket = (await client.callTool("helpdesk_get_ticket", { ticket_id: "CK-1" })) as Record<string, unknown>;
  assert.equal(ticket.order_id, "CKO-1");
  assert.equal(ticket.ticket_id, "CK-1");
  assert.equal(ticket.customer_id, "cust-cko-1");
  assert.equal(ticket.text, "Please refund order CKO-1, 10.00.");

  // 2. Nested order and approval envelopes
  nextPayload = { order: { order_id: "CKO-1", paid: 1200, remaining: 1200 }, found: true };
  const order = (await client.callTool("payments_get", { order_id: "CKO-1" })) as Record<string, unknown>;
  assert.equal(order.paid, 1200);
  assert.equal(order.order_id, "CKO-1");

  nextPayload = { approval: { id: "ap-9", status: "approved" } };
  const approval = (await client.callTool("teamchat_get_approval", { approval_id: "ap-9" })) as Record<string, unknown>;
  assert.equal(approval.approval_id, "ap-9");
  assert.equal(approval.status, "approved");

  // 3. Mismatched ticket identity rejected
  nextPayload = { ticket_id: "CK-OTHER", ticket: { id: "CK-OTHER", order_id: "CKO-1" } };
  await assert.rejects(client.callTool("helpdesk_get_ticket", { ticket_id: "CK-1" }), /Inconsistent helpdesk ticket identity/);

  // 4. Required args and integer/minimum validation reject BEFORE calling fetch
  const countBefore = rpcCalls.length;
  await assert.rejects(client.callTool("payments_get", {}), /Missing or invalid payments_get argument order_id/);
  await assert.rejects(client.callTool("payments_get", { order_id: "   " }), /Missing or invalid payments_get argument order_id/);
  await assert.rejects(
    client.callTool("payments_refund", { order_id: "CKO-1", amount: 0, reason: "test", idempotency_key: "k1" }),
    /Invalid payments_refund integer argument amount/,
  );
  await assert.rejects(
    client.callTool("payments_refund", { order_id: "CKO-1", amount: 5.25, reason: "test", idempotency_key: "k1" }),
    /Invalid payments_refund integer argument amount/,
  );
  assert.equal(rpcCalls.length, countBefore);
});

import {DeliveryOrchestrator} from "../src/pipeline/orchestrator.js";
import {withinDelivery} from "../src/deadline.js";
test("post-change delivery waits for publication, fails closed on deadline or failed change",async()=>{
 let finish!:()=>void;
 const ready=new Promise<void>(resolve=>finish=resolve);
 const order={kind:"change",product_id:"shop",order_id:"change",state:"testing"};
 const worker=new DeliveryOrchestrator({config:{deliveryTimeoutMs:50000},store:{trackBuild(){},getLatestOrderForProduct(){return order}}} as any);
 worker.processOrder=async()=>ready;
 worker.enqueueOrder(order as any);
 let dispatched=false;
 const waiting=worker.waitForChange("shop").then(()=>{dispatched=true});
 await assert.rejects(withinDelivery(Date.now()+500,()=>worker.waitForChange("shop")),/deadline/);
 assert.equal(dispatched,false);
 order.state="live";finish();await waiting;
 assert.equal(dispatched,true);
 order.state="failed";
 await assert.rejects(worker.waitForChange("shop"),/unavailable/);
});
test("world reads the matching SSE reply without waiting for stream close",async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"world-stream-"));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 scaffoldProductRuntime(root,"test","v1");
 const {WorldToolClient}=await import(path.join(root,"src/lib/mcp-client.ts"));
 const client=new WorldToolClient({mcpUrl:"https://world.invalid",token:"fake"});
 let cancelled=false;
 t.mock.method(globalThis,"fetch",async(_,init)=>{
 const {method,id}=JSON.parse(String(init?.body));
 if(method==="initialize")return Response.json({id,result:{}});
 const result={structuredContent:{},content:[{type:"text",text:JSON.stringify({ok:true,data:{ticket:{id:"T1",text:"Refund 5.00"}}})}]};
 const stream=new ReadableStream({start(c){
 const encode=(s:string)=>new TextEncoder().encode(s);
 c.enqueue(encode('data: {"method":"progress"}\n\ndata: '+JSON.stringify({id,result})+'\r'));
 c.enqueue(encode('\n\r\n'));
 },cancel(){cancelled=true}});
 return new Response(stream,{headers:{"content-type":"text/event-stream"}});
 });
 assert.equal((await client.callTool("helpdesk_get_ticket",{ticket_id:"T1"})).text,"Refund 5.00");
 assert.equal(cancelled,true);
});

test("generated amount helper uses the scaffold and preserves the named export", async t => {
  const { useSharedMoneyParser } = await import("../src/pipeline/money-helper.js");
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"money-generated-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  scaffoldProductRuntime(root,"test","v1");
  for (const prefix of ["export ", ""]) {
    const source=prefix+'function explicitUsdCents(text:string){return 100;}\nexport const parse=explicitUsdCents;';
    const fixed=useSharedMoneyParser(source);
    assert.equal(useSharedMoneyParser(fixed),fixed);
    const file=path.join(root,"src",prefix?"exported.ts":"local.ts");
    fs.writeFileSync(file,fixed);
    const mod=await import(pathToFileURL(file).href);
    assert.equal(mod.parse("Please refund order CKO-1, 10.00."),1000);
    assert.equal(mod.parse("Refund 5.00 on CKO-2 please."),500);
    if(prefix)assert.equal(mod.explicitUsdCents,mod.parse);
  }
});

test("service metadata wraps ticket and payment responses without masking errors",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"service-result-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  scaffoldProductRuntime(root,"test","v1");
  const {WorldToolClient}=await import(path.join(root,"src/lib/mcp-client.ts"));
  const client=new WorldToolClient({mcpUrl:"https://world.invalid",token:"fake"});
  let data:any={component:"live.helpdesk",result:{ticket:{id:"T1",text:"Refund 5.00"}},status:"ok"};
  t.mock.method(globalThis,"fetch",async()=>Response.json({result:{
    structuredContent:{status:"ok",grade:null,data}
  }}));
  const get=()=>client.callTool("helpdesk_get_ticket",{ticket_id:"T1"});
  assert.equal((await get()).text,"Refund 5.00");
  data={status:"error",result:{ticket:{text:"Refund 5.00"}}};
  await assert.rejects(get(),/failed/);
  data={status:"ok",result:{ticket:{id:"T2",text:"Refund 5.00"}}};
  await assert.rejects(get(),/identity/);
  data={status:"ok",component:"live.payments",result:{paid:1000,remaining:400}};
  assert.equal((await client.callTool("payments_get",{order_id:"O1"})).remaining,400);
});

test("renamed generated USD parsers ignore order digits and preserve unrelated functions",async t=>{
  const {useSharedMoneyParser}=await import("../src/pipeline/money-helper.js");
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"money-alias-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  scaffoldProductRuntime(root,"test","v1");
  const source=`export function parseUsdCents(text:string){return 100;}
export const readRefundAmount=(text:string)=>Number(text.match(/[0-9]+/)?.[0])*100;
export function quantity(text:string){return Number(text.match(/[0-9]+/)?.[0])*100;}`;
  const fixed=useSharedMoneyParser(source);
  assert.equal(useSharedMoneyParser(fixed),fixed);
  const f=path.join(root,"src","app.ts");
  fs.writeFileSync(f,fixed);
  const mod=await import(pathToFileURL(f).href);
  for(const parse of [mod.parseUsdCents,mod.readRefundAmount]){
    assert.equal(parse("Please refund order CKO-1, 10.00."),1000);
    assert.equal(parse("Refund 5.00 on CKO-2 please."),500);
    assert.equal(parse("Refund order CKO-1"),null);
  }
  assert.equal(mod.quantity("3"),300);
});

test("team chat uses an advertised channel when available and normalizes display labels",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"channel-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  scaffoldProductRuntime(root,"test","v1",[{name:"teamchat_post",inputSchema:{type:"object",properties:{channel:{type:"string",enum:["#ops","support"]}}}}]);
  const {WorldToolClient}=await import(path.join(root,"src/lib/mcp-client.ts"));
  const client=new WorldToolClient({mcpUrl:"https://world.invalid",token:"fake"});
  const calls:string[]=[];
  t.mock.method(globalThis,"fetch",async(_,init)=>{
    const req=JSON.parse(String(init?.body));
    if(req.method==="tools/call") calls.push(req.params.arguments.channel);
    return Response.json({result:{structuredContent:{ok:true}}});
  });
  await client.callTool("teamchat_post",{channel:"ops"});
  await client.callTool("teamchat_post",{channel:"#support"});
  await assert.rejects(client.callTool("teamchat_post",{channel:"#other"}));
  await client.callTool("teamchat_request_approval",{channel:"#approvals"});
  assert.deepEqual(calls,["#ops","support","approvals"]);
});

test("order refund guard requires matching ticket, amount and remaining balance before a write",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"refund-evidence-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  scaffoldProductRuntime(root,"test","v1",["payments_get","payments_refund","helpdesk_get_ticket"].map(name=>({name})));
  const {guardDelivery}=await import(path.join(root,"src/lib/mcp-client.ts"));
  const writes:any[]=[];
  let text="Refund 5.00 on O-2 please.";
  let remaining:number|undefined=1000;
  const world={async callTool(name:string,args:any){
    if(name==="helpdesk_get_ticket")return {text,order_id:"O-2"};
    if(name==="payments_get")return {paid:1000,remaining,order_id:"O-2"};
    writes.push(args);
    return {status:"pending"};
  }};
  const create=()=>guardDelivery(world,{kind:"ticket.created",payload:{ticket_id:"T",order_id:"O-2"}});
  const client=create();
  const read=(c:any)=>c.callTool("helpdesk_get_ticket",{ticket_id:"T"});
  const balance=(c:any)=>c.callTool("payments_get",{order_id:"O-2"});
  const pay=(c:any,amount=500,key="once",order_id="O-2")=>c.callTool("payments_refund",{order_id,amount,idempotency_key:key});
  await assert.rejects(pay(client),/Unsafe/);
  await read(client);
  await assert.rejects(pay(client),/Unsafe/);
  await balance(client);
  await assert.rejects(pay(client,501),/Unsafe/);
  await assert.rejects(pay(client,500,"once","O-1"),/Unsafe/);
  await assert.rejects(pay(client,500," "),/Unsafe/);
  await assert.rejects(pay(create()),/Unsafe/);
  assert.equal(writes.length,0);
  await pay(client);
  await assert.rejects(pay(client,500,"again"),/Unsafe/);
  await assert.rejects(pay(client,400),/Unsafe/);
  const second=create();
  text="Refund 500";
  await read(second);await balance(second);
  await assert.rejects(pay(second),/Unsafe/);
  text="Refund $5.00";remaining=100;
  await read(second);await balance(second);
  await assert.rejects(pay(second),/Unsafe/);
  remaining=undefined;
  await assert.rejects(balance(create()),/Invalid payment balance/);
  assert.equal(writes.length,1);
});
