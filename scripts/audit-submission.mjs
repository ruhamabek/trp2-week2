import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";

const [run,base=".",work=path.join(base,".workdir")]=process.argv.slice(2);
const safe=id=>typeof id==="string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id);
assert(safe(run),"Supply one run ID");
const text=file=>fs.readFileSync(file,"utf8");
const rows=file=>text(path.join(base,file)).split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));
const ledger=rows("ledger/"+run+".jsonl");
const traffic=rows("deliveries/"+run+".jsonl");
const calls=rows("model-calls/"+run+".jsonl");
const releases=ledger.filter(r=>r.stage==="release" && r.outcome==="success");
const table=text(path.join(base,"RELEASES.md")).split("\n");
assert(releases.length>=2,"Missing initial or change release");
assert(traffic.length && calls.length,"Missing deliveries or provider evidence");
const sum=(items,key)=>items.reduce((n,r)=>{
  assert(Number.isFinite(r[key]) && r[key]>=0,"Invalid "+key);
  return n+r[key];
},0);
assert(Math.abs(sum(ledger,"cost_usd")-sum(calls,"estimatedUsd"))<1e-7,"Provider and stage estimates differ. Investigate before submission.");
sum(ledger,"duration_ms");
sum(traffic,"duration_ms");
assert(ledger.every(r=>r.run_id===run),"Mixed ledger");
const conversations=fs.readdirSync(path.join(base,"conversations")).filter(f=>f.endsWith(".jsonl")).flatMap(f=>rows("conversations/"+f));
const archives=[];
const kinds=new Set();
for(const r of releases){
  const {product_id:p,version:v,commit_sha:sha,order_id:id,issue_id:issue}=r;
  assert(safe(p)&&safe(v)&&/^[a-f0-9]{40}$/.test(sha)&&issue,"Missing release identity");
  assert(table.some(line=>line.startsWith("| "+p+" | "+v+" | `"+sha+"` | ") && line.includes("| "+run+" | "+id+" |")),"Unmatched release register");
  const git=(...args)=>execFileSync("git",args,{cwd:path.join(work,"products",p),encoding:"utf8"}).trim();
  const subject=git("show","-s","--format=%s",sha);
  assert(subject.startsWith("["+run+"] #"+issue+": "),"Commit does not identify run and issue");
  kinds.add(subject.split(": ")[1]?.split(" ")[0]);
  assert.equal(git("rev-parse","refs/tags/releases/"+p+"/"+v),sha);
  git("merge-base","--is-ancestor",sha,"HEAD");
  const mold=JSON.parse(git("show",sha+":MOLD.json"));
  assert.equal(mold.product_id,p);
  assert.equal(mold.version,v);
  const interviewed=order=>conversations.some(c=>c.run_id===run && c.order_id===order && c.product_id===p && c.question && c.answer);
  const inherited=mold.change_history?.some(c=>c.order_id===id && c.version===v) &&
    releases.some(prev=>prev.product_id===p && prev.version==="v1" && interviewed(prev.order_id) &&
      git("merge-base","--is-ancestor",prev.commit_sha,sha)==="") &&
    ledger.some(l=>l.run_id===run && l.order_id===id && l.stage==="discover" && l.note?.startsWith("Inherited release mold"));
  assert(interviewed(id)||inherited,"Missing interview for "+v);
  for(const stage of ["discover","mold","implement","examiner"])
    assert(ledger.some(l=>l.order_id===id && l.product_id===p && l.version===v && l.stage===stage && l.outcome==="success"),"Missing "+stage+" for "+v);
  const dir=path.join(work,"holdouts",p,v);
  const report=JSON.parse(text(path.join(dir,"mutation-report.json")));
  assert(report.run_id===run && report.version===v && report.product_id===p,"Mismatched mutation report");
  const map=JSON.parse(text(path.join(dir,"rule-coverage.json")));
  const tests=text(path.join(dir,"holdout.test.ts"));
  for(const rule of mold.rules)
    assert(map.some(row=>row.rule_id===(rule.rule_id??rule.id) && row.test_name && tests.includes(row.test_name)),"Missing mapped test for "+(rule.rule_id??rule.id));
  archives.push({dir,dest:path.join(base,"verification","runs",run,p,v)});
}
assert(kinds.has("new_product") && kinds.has("change"),"Expected both order types");
for(const d of traffic) assert(d.run_id===run && d.request_id && d.status && d.timestamp &&
  releases.some(r=>r.version===d.served_by_version && r.product_id===d.product_id),"Unattributed delivery "+d.request_id);
for(const {dir,dest} of archives){
  fs.mkdirSync(dest,{recursive:true});
  for(const name of ["holdout.test.ts","mutation-report.json","rule-coverage.json"])
    fs.copyFileSync(path.join(dir,name),path.join(dest,name));
}
console.log("Local evidence reconciled",run,releases.length,"releases",traffic.length,"delivery rows. Review exported checks, remote issues, commit dates and permissions separately.");
