import {execFileSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import test from "node:test";

test("submission audit checks real archived tags and rejects an altered release register",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"evidence-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const source="verification/stagecraft";
  fs.cpSync(source,dir,{recursive:true});
  const work=path.join(dir,"workdir");
  execFileSync("git",["clone","-q",path.join(dir,"product.bundle"),path.join(work,"products","stagecraft-66e7b31e")]);
  const audit=()=>execFileSync(process.execPath,["scripts/audit-submission.mjs","run-e2e",dir,work],{stdio:"pipe"});
  audit();
  assert.ok(fs.existsSync(path.join(dir,"verification/runs/run-e2e/stagecraft-66e7b31e/v2/rule-coverage.json")));
  fs.writeFileSync(path.join(dir,"RELEASES.md"),"");
  assert.throws(audit,/Unmatched release register/);
});
