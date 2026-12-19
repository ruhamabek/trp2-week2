import fs from "node:fs";
import path from "node:path";
const base = path.resolve(
  process.argv[2] ??
    process.env.HARNESS_ARTIFACTS_DIR ??
    process.env.SIMHOURS_WORKDIR ??
    ".",
);
const read = (dir) => {
  const p = path.join(base, dir);
  if (!fs.existsSync(p)) return [];
  return fs
    .readdirSync(p)
    .filter((f) => f.endsWith(".jsonl"))
    .sort()
    .flatMap((f) =>
      fs
        .readFileSync(path.join(p, f), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    );
};
const stages = read("ledger"),
  traffic = read("deliveries"),
  modelCalls = read("model-calls");
const lines = [
  "# Recorded results",
  "",
  "Generated from ledger/ and deliveries/ by scripts/evidence.mjs. USD figures are estimates at the rates in src/llm/client.ts. These are model estimates only. Flash Lite IDs use the fallback USD 1 input and USD 4 output per million tokens in estimateCostUsd. Runtime usage is unmeasured. Stage duration excludes gaps between stages. The per-delivery cost allocates recorded build cost across uncached requests and excludes runtime inference.",
  "",
];
const sum = (rows, k) =>
  rows.reduce((v, r) => {
    if (!Number.isFinite(r[k]) || r[k] < 0)
      throw Error("Missing or negative " + k);
    return v + r[k];
  }, 0);
for (const run of [...new Set([...stages, ...traffic].map((r) => r.run_id))]) {
  const rows = stages.filter((r) => r.run_id === run),
    calls = traffic.filter((r) => r.run_id === run && !r.cached_repeat);
  lines.push("## " + run, "");
  if (rows.length) {
    lines.push(
      "|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|",
      "|---|---|---|---|---|---:|---:|",
    );
    for (const r of rows)
      lines.push(
        "|" +
          [
            r.product_id,
            r.version,
            r.stage,
            r.model,
            r.outcome,
            r.duration_ms,
            r.cost_usd.toFixed(7),
          ].join("|") +
          "|",
      );
    lines.push("");
    for (const r of rows.filter(
      (r) => r.stage === "release" && r.outcome === "success",
    )) {
      const order = rows.filter((x) => x.order_id === r.order_id && x.product_id === r.product_id && x.version === r.version);
      lines.push(
        "- " +
          r.product_id +
          " " +
          r.version +
          " (" +
          r.order_id +
          ") took " +
          sum(order, "duration_ms") +
          " recorded ms, estimated $" +
          sum(order, "cost_usd").toFixed(7) +
          ". Commit `" +
          r.commit_sha +
          "`.",
      );
    }
  } else lines.push("Stage ledger unavailable. No build cost inferred.");
  const counts = new Map();
  for (const call of calls) {
    const key = call.served_by_version+" / "+call.status;
    counts.set(key, (counts.get(key) ?? 0)+1);
  }
  if (counts.size) lines.push("",[...counts].map(([k,n])=>k+" × "+n).join(" · ")+".");
  if (calls.length)
    lines.push(
      "",
      calls.length +
        " uncached deliveries, mean " +
        (sum(calls, "duration_ms") / calls.length).toFixed(1) +
        " ms." +
        (rows.length
          ? " Allocated build cost $" +
            (sum(rows, "cost_usd") / calls.length).toFixed(7) +
            " per delivery."
          : ""),
    );
  lines.push("");
}
lines.push("## Routing evidence", "",
  "The Friday profile in `scripts/friday-profile.mjs` assigns discovery to Gemini 2.5 Flash for short interview turns, implementation and repair to Gemini 3.1 Flash Lite for iterative generation, and examination to Gemini 3.5 Flash Lite for independent checks. Mold synthesis also uses the builder model. These are intended roles. Stage records identify configured routes and model-call files identify actual calls.",
  "", "A model switch requires comparable before and after evidence to attribute a speed or cost improvement. The archived rehearsals use the same configured split. They establish observed costs and timings only.", "");

if (stages.length) {
  const byStage = new Map();
  for (const r of stages) {
    if (r.model === "none") continue;
    const key = `${r.stage}\t${r.model}`;
    const prev = byStage.get(key) ?? {
      stage: r.stage,
      model: r.model,
      runs: 0,
      ok: 0,
      ms: 0,
      usd: 0,
    };
    prev.runs += 1;
    if (r.outcome === "success") prev.ok += 1;
    prev.ms += r.duration_ms;
    prev.usd += r.cost_usd;
    byStage.set(key, prev);
  }
  if (byStage.size) {
    lines.push(
      "### Stage routing totals (`ledger/`)",
      "",
      "|Stage|Configured model|Runs|Succeeded|Total ms|Estimated USD|",
      "|---|---|---:|---:|---:|---:|",
    );
    for (const row of byStage.values()) {
      lines.push(
        `|${row.stage}|${row.model}|${row.runs}|${row.ok}|${row.ms}|${row.usd.toFixed(7)}|`,
      );
    }
    lines.push("");
  }
}

if (modelCalls.length) {
  const byRoute = new Map();
  for (const c of modelCalls) {
    const key = `${c.requested}\t${c.actual}`;
    const prev = byRoute.get(key) ?? {
      requested: c.requested,
      actual: c.actual,
      calls: 0,
      tokensIn: 0,
      tokensOut: 0,
      ms: 0,
      usd: 0,
    };
    prev.calls += 1;
    prev.tokensIn += c.tokensIn ?? 0;
    prev.tokensOut += c.tokensOut ?? 0;
    prev.ms += c.durationMs ?? 0;
    prev.usd += c.estimatedUsd ?? 0;
    byRoute.set(key, prev);
  }
  lines.push(
    "### Observed provider calls (`model-calls/`)",
    "",
    "|Requested model|Actual model|Calls|Tokens in|Tokens out|Total ms|Estimated USD|",
    "|---|---|---:|---:|---:|---:|---:|",
  );
  for (const row of byRoute.values()) {
    lines.push(
      `|${row.requested}|${row.actual}|${row.calls}|${row.tokensIn}|${row.tokensOut}|${row.ms}|${row.usd.toFixed(7)}|`,
    );
  }
  lines.push("");
}

if (!stages.length) lines.push("The root stage ledger contains no recorded builds. There is no measured live build or change cost.", "");
const sets=["polar","polar-final","stagecraft","ridgefreight-6f1ace29"];
const archived=sets.filter(id=>fs.existsSync(path.join(base,"verification",id,"ledger/run-e2e.jsonl")));
if(archived.length){
  lines.splice(4,0,"## Reading the records","",
    "The Halden reference run is `01a28029-0f79-715a-9c8f-85d1fb6fc346`. Root entries also include other attempts and diagnostic traffic. A recorded result does not establish grading selection or a correct business outcome. See [limitations](CLAIMS.md). Times below are local durations. Raw [delivery files](deliveries/) retain individual request IDs and timings.","",
    "## Synthetic rehearsals","",
    "Each directory has its own run-e2e ledger. Changes are v2 release orders. Totals include failed stages and repairs recorded in each ledger. The allocation divides the combined stage estimate by uncached deliveries.","",
    "| Evidence | v1 ms | v1 USD | Change ms | Change USD | Total USD | Deliveries | USD per delivery |",
    "|---|---:|---:|---:|---:|---:|---:|---:|",
    ...archived.map(id=>{
      const dir="verification/"+id;
      const stages=read(dir+"/ledger"), traffic=read(dir+"/deliveries").filter(r=>!r.cached_repeat);
      const usd=sum(stages,"cost_usd");
      if(Math.abs(usd-sum(read(dir+"/model-calls"),"estimatedUsd"))>1e-7) throw Error("Unreconciled model costs in "+id);
      const versions=["v1","v2"].flatMap(v=>{
        const rows=stages.filter(r=>r.version===v);
        if(!rows.some(r=>r.stage==="release" && r.outcome==="success")) throw Error("Missing release "+v);
        return [sum(rows,"duration_ms"),sum(rows,"cost_usd").toFixed(7)];
      });
      return "|"+["["+id+"]("+dir+"/RESULTS.md)",...versions,usd.toFixed(7),traffic.length,(usd/traffic.length).toFixed(7)].join("|")+"|";
    }),"","## Root run records","");
}
fs.writeFileSync(path.join(base, "RESULTS.md"), lines.join("\n").trimEnd() + "\n");
