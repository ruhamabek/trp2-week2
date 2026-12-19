import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { scaffoldProductRuntime } from "../src/pipeline/product-template.js";

test("pending review cannot block terminal payment or replace request reply", async t => {
  const dir = mkdtempSync(join(tmpdir(),"review-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  scaffoldProductRuntime(dir,"review","1.0.0");
  const { AppStateStore } = await import(pathToFileURL(join(dir,"src/lib/state.ts")).href);
  const db = new AppStateStore(":memory:");
  try {
    for (const key of ["paid:c", "approval_done:a"]) {
      for (const status of ["pending", "deferred"]) {
        assert.throws(() => db.saveIdempotent(key, {status}), /Pending review/);
        assert.equal(db.getIdempotent(key), null);
      }
    }
    db.saveIdempotent("request:r", {status:"deferred"});
    db.setKv("review:a", {status:"pending", amount:720});
    const review = db.getKv("review:a");
    db.saveIdempotent("paid:c", {amount:review.amount});
    db.setKv("review:a", {...review, status:"paid"});
    db.saveIdempotent("paid:c", {amount:999});
    db.saveIdempotent("request:r", {status:"handled"});
    assert.equal(db.getIdempotent("paid:c").amount,720);
    assert.equal(db.getIdempotent("request:r").status,"deferred");
    assert.equal(db.getKv("review:a").status,"paid");
  } finally { db.close(); }
});
