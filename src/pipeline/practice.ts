import { spawn } from "node:child_process";
import type { WorldMcpClient } from "../world/client.js";
import type { Mold, OrderRecord } from "../types.js";

// The child receives an IPC bridge, never a factory credential.
const probe = `
import {handleDelivery} from "./src/app.ts";
import {AppStateStore} from "./src/lib/state.ts";
const pending=new Map();
let sequence=0;
process.on("message",async m=>{
 if(m.reply){
   const cb=pending.get(m.reply);
   if(cb) {pending.delete(m.reply);m.failed?cb.reject(Error("practice service failed")):cb.resolve(m.value)}
   return;
 }
 const world={callTool:(name,args={})=>new Promise((resolve,reject)=>{
   const id=++sequence; pending.set(id,{resolve,reject}); process.send({id,name,args})
 })};
 const state=new AppStateStore(":memory:");
 try{
   const result=await handleDelivery(m.input,{state,world,productId:m.input.product_id,version:m.version,llmConfig:{}});
   process.send({done:true,status:result.status});
 }catch{process.send({done:true,status:"error"})}
});
`;

function normalizePracticeResponse(raw: unknown): unknown {
  let data: any = raw && typeof raw === "object" && !Array.isArray(raw) && "data" in raw ? (raw as any).data : raw;
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const entityKeys = ["ticket", "order", "approval", "payment", "invoice", "shipment", "claim", "record", "item"];
  const present = entityKeys.filter((k) => data[k] && typeof data[k] === "object" && !Array.isArray(data[k]));
  if (present.length === 1) {
    const k = present[0];
    const nested = data[k] as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
    const merged: Record<string, unknown> = { ...nested, ...data };
    if (k === "ticket") {
      merged.order_id = str(data.order_id) ?? str(nested.order_id) ?? str(nested.order_number) ?? merged.order_id;
      merged.ticket_id = str(data.ticket_id) ?? str(nested.ticket_id) ?? str(nested.id) ?? merged.ticket_id;
      merged.text = str(data.text) ?? str(nested.text) ?? str(nested.body) ?? merged.text;
    } else if (k === "order") {
      merged.order_id = str(data.order_id) ?? str(nested.order_id) ?? str(nested.id) ?? merged.order_id;
    } else if (k === "approval") {
      merged.approval_id = str(data.approval_id) ?? str(nested.approval_id) ?? str(nested.id) ?? merged.approval_id;
    }
    return merged;
  }
  return data;
}

export async function practiceCheck(
  world: WorldMcpClient,
  order: OrderRecord,
  mold: Mold,
  repoDir: string,
  examples: unknown,
) {
  if (
    order.kind !== "new_product" ||
    !Array.isArray(examples) ||
    !examples.length ||
    !mold.available_tools.some((t) => t.name === "practice_reset")
  )
    return 0;
  const services = new Set(
    mold.available_tools
      .map((t) => t.name)
      .filter(
        (n) =>
          ![
            "mark_build_complete",
            "report_change_live",
            "record_artifact",
            "practice_reset",
            "ask_person",
            "view",
          ].includes(n),
      ),
  );
  let passed = 0;
  for (const example of examples.slice(0, 3)) {
    if (
      !mold.delivery_kinds.some((k) => k.kind === example?.kind) ||
      !example.payload ||
      typeof example.payload !== "object"
    )
      continue;
    const child = spawn(
      process.execPath,
      [
        "--permission",
        "--allow-fs-read=" + repoDir,
        "--input-type=module",
        "-e",
        probe,
      ],
      {
        cwd: repoDir,
        env: { PATH: process.env.PATH },
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      },
    );
    let timer: NodeJS.Timeout | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        let count = 0;
        timer = setTimeout(
          () => reject(Error("Practice deadline exceeded")),
          30000,
        );
        child.once("error", reject);
        child.once("exit", () => reject(Error("Practice process exited")));
        child.on("message", async (m: any) => {
          if (m.done) {
            if (m.status !== (example.expected_status ?? "handled") || !count)
              reject(Error("Practice outcome mismatch"));
            else resolve();
            return;
          }
          if (!services.has(m.name) || ++count > 20) {
            reject(Error("Invalid practice service"));
            return;
          }
          try {
            const value: any = await world.callTool(m.name, m.args);
            if (child.connected)
              child.send({
                reply: m.id,
                value: normalizePracticeResponse(value),
                failed: value?.ok === false,
              });
          } catch {
            if (child.connected) child.send({ reply: m.id, failed: true });
          }
        });
        child.send({
          input: {
            kind: example.kind,
            payload: example.payload,
            request_id: "practice-" + passed,
            virtual_now: order.virtual_now,
            product_id: order.product_id,
          },
          version: mold.version,
        });
      });
      passed++;
    } finally {
      clearTimeout(timer);
      child.kill();
      const result: any = await world.practiceReset();
      if (result?.ok === false) throw Error("Practice reset failed");
    }
  }
  return passed;
}
