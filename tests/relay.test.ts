import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {dispatchRelay,poll} from "../src/mcp/relay.js";
import {loadConfig} from "../src/config.js";
import {HarnessStore} from "../src/store/db.js";

test("Relay polls, acknowledges and replies with Factory v1, replaying duplicate deliveries",async()=>{
  const root=mkdtempSync(join(tmpdir(),"relay-"));
  const config=loadConfig({HARNESS_ARTIFACTS_DIR:root});
  const store=new HarnessStore(config.workdir,root);
  let calls=0;
  try {
    const dispatch=(item:Record<string,unknown>)=>dispatchRelay(item,config,store,{
      onOrderAccepted:()=>assert.fail(),
      onDeliver:async input=>{
        calls++;
        return {request_id:input.request_id,status:"handled",summary:"ok",served_by_version:"v1"};
      }
    });
    const names:string[]=[];
    await poll(async(name,args)=>{
      names.push(name);
      if(name==="endpoint_inbox_next")return {item:{kind:"health",message_id:"1"}};
      assert.equal(args.message_id,"1");
      if(name==="endpoint_reply")assert.equal((args.output as any).contract_version,"1");
      return {};
    },["message_id","output"],dispatch);
    assert.deepEqual(names,["endpoint_inbox_next","endpoint_inbox_ack","endpoint_reply"]);
    let accepted=0;
    const invoke=(message_id:string,tool:string,args:Record<string,unknown>)=>
      dispatchRelay({kind:"call",message_id,tool,arguments:args},config,store,{
        onOrderAccepted:()=>{accepted++;},
        onDeliver:async()=>assert.fail()
      });
    const order={order_id:"ord",run_id:"run",kind:"new_product",client_name:"Team",
      request_text:"demo",virtual_now:"2026-12-16T00:00:00Z",
      world:{mcp_url:"synthetic",factory_token:"test",app_token:"test"}};
    const original=await invoke("a","submit_order",order);
    assert.equal(original.accepted,true);
    assert.deepEqual(await invoke("b","submit_order",order),original);
    assert.equal(accepted,1);
    const status=await invoke("c","order_status",{order_id:"ord"});
    assert.deepEqual(status,{state:"queued",stage:"queued",note:"Order accepted and queued"});
    const unknown=await invoke("d","order_status",{order_id:"missing"});
    assert.equal(unknown.state,"failed");
    assert.equal("release" in unknown,false);
    const item={message_id:"2",kind:"call",tool:"deliver",arguments:{product_id:"p",kind:"ticket",request_id:"r",payload:{},virtual_now:"2026-12-16T00:00:00Z"}};
    const first=await dispatch(item);
    assert.equal(first.status,"handled");
    assert.deepEqual(await dispatch(item),first);
    assert.equal(calls,1);
  }finally{
    store.close();
    rmSync(root,{recursive:true,force:true});
  }
});

test("Relay resends a dropped reply without dispatching the order twice",async()=>{
  const replies:unknown[]=[];
  let calls=0;
  await poll(async(name,args)=>{
    if(name==="endpoint_inbox_next") return {item:{message_id:"order-1",tool:"submit_order"}};
    if(name==="endpoint_reply"){
      replies.push(structuredClone(args));
      if(replies.length===1) throw new TypeError("fetch failed",{cause:{code:"UND_ERR_SOCKET"}});
    }
    return {};
  },["output"],async()=>{calls++;return {accepted:true};});
  assert.equal(calls,1);
  assert.equal(replies.length,2);
  assert.deepEqual(replies[1],replies[0]);
});

test("Relay does not repeat a rejected protocol reply",async()=>{
  let attempts=0;
  await assert.rejects(poll(async name=>{
    if(name==="endpoint_inbox_next") return {item:{message_id:"order-2",tool:"submit_order"}};
    if(name==="endpoint_reply"){ attempts++; throw Error("invalid response"); }
    return {};
  },["output"],async()=>({accepted:true})),/invalid response/);
  assert.equal(attempts,1);
});

test("progress IDs stay stable on retry and change at release",async()=>{
 const {progressArgs}=await import("../src/mcp/relay.js");
 const send=(stage:string)=>progressArgs(["run_id","webhook_id","type","data"],"run",{order_id:"order",stage});
 assert.ok(send("live").webhook_id);
 assert.deepEqual(send("live"),send("live"));
 assert.notEqual(send("deploying").webhook_id,send("live").webhook_id);
});
