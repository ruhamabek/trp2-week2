import {logEvent} from "../trace.js";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ConversationLogEntry,
  DeliverResult,
  DeliveryLogEntry,
  LedgerEntry,
  OrderRecord,
  OrderState,
  ReleaseRecord,
} from "../types.js";

export class HarnessStore {
  private readonly db: DatabaseSync;
  private readonly artifactsRoot: string;

  private readonly pendingWebhooks = new Map<string, Promise<Record<string, unknown>>>();

  async runWebhookOnce(id: string, action: () => Promise<Record<string, unknown>>) {
    const pending = this.pendingWebhooks.get(id);
    if (pending) {logEvent("duplicate","pending");return pending;}
    const row = this.db.prepare("SELECT result FROM webhook_results WHERE id = ?").get(id);
    if (row) {logEvent("duplicate",id.startsWith("relay:")?"message":"action");return JSON.parse(String(row.result)) as Record<string, unknown>;}
    const task = Promise.resolve().then(action).then(result => {
      this.db.prepare("INSERT INTO webhook_results VALUES (?, ?)").run(id, JSON.stringify(result));
      return result;
    });
    this.pendingWebhooks.set(id, task);
    try {
      return await task;
    } finally {
      this.pendingWebhooks.delete(id);
    }
  }

  constructor(readonly workdir: string, artifactsRoot: string) {
    this.artifactsRoot = artifactsRoot;
    fs.mkdirSync(workdir, { recursive: true });
    fs.mkdirSync(path.join(artifactsRoot, "ledger"), { recursive: true });
    fs.mkdirSync(path.join(artifactsRoot, "conversations"), { recursive: true });
    fs.mkdirSync(path.join(artifactsRoot, "deliveries"), { recursive: true });

    const dbPath = path.join(workdir, "harness.db");
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS friday_builds(
        order_id TEXT PRIMARY KEY, public_id TEXT NOT NULL, progress TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE IF NOT EXISTS relay_events(
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, body TEXT NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT 0
      );
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS webhook_results (
        id TEXT PRIMARY KEY,
        result TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS orders (
        order_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        product_id TEXT NOT NULL,
        client_name TEXT NOT NULL,
        request_text TEXT NOT NULL,
        world_json TEXT NOT NULL,
        virtual_now TEXT NOT NULL,
        model_gateway_json TEXT,
        state TEXT NOT NULL,
        stage TEXT NOT NULL,
        note TEXT NOT NULL,
        release_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS order_aliases (
        external_id TEXT NOT NULL, run_id TEXT NOT NULL, local_id TEXT UNIQUE NOT NULL,
        PRIMARY KEY(external_id,run_id)
      );

      CREATE TABLE IF NOT EXISTS deliveries (
        request_id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        virtual_now TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS releases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        order_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        version TEXT NOT NULL,
        repo_url TEXT NOT NULL,
        commit_sha TEXT NOT NULL,
        image_digest TEXT,
        notes TEXT,
        created_at TEXT NOT NULL
      );
    `);
  }

  // Sim Hours may reuse a public order ID in another shift. Keep earlier rows intact.
  trackBuild(id:string, publicId:string) {
    this.db.prepare("INSERT OR IGNORE INTO friday_builds(order_id,public_id) VALUES(?,?)").run(id,publicId);
  }

  buildProgress<T>(id:string):Partial<T> {
    const row=this.db.prepare("SELECT progress FROM friday_builds WHERE order_id=?").get(id);
    return row ? JSON.parse(String(row.progress)) : {};
  }

  saveProgress(id:string, patch:Record<string,unknown>) {
    const data={...this.buildProgress(id),...patch};
    this.db.prepare("UPDATE friday_builds SET progress=? WHERE order_id=?").run(JSON.stringify(data),id);
  }

  interruptedBuild() {
    const row=this.db.prepare(`SELECT o.order_id, b.public_id FROM orders o
      JOIN friday_builds b USING(order_id)
      WHERE o.state IN ('queued','discovering','building','testing')
      AND o.rowid=(SELECT MAX(rowid) FROM orders)`).get();
    if (!row) return;
    return {order:this.getOrder(String(row.order_id))!,publicId:String(row.public_id)};
  }

  localOrderId(external:string,run?:string):string {
    const row=this.db.prepare("SELECT local_id FROM order_aliases WHERE external_id=? AND (? IS NULL OR run_id=?) ORDER BY rowid DESC LIMIT 1").get(external,run??null,run??null);
    if(row)return String(row.local_id);
    const previous=this.getOrder(external);
    if(!run||!previous||previous.run_id===run)return external;
    const local=JSON.stringify(["Wednesday",run,external]);
    this.db.prepare("INSERT INTO order_aliases (external_id,run_id,local_id) VALUES (?,?,?)").run(external,run,local);
    return local;
  }

  upsertOrder(order: OrderRecord): { inserted: boolean; record: OrderRecord } {
    const existing = this.getOrder(order.order_id);
    if (existing) {
      return { inserted: false, record: existing };
    }
    this.db
      .prepare(
        `INSERT INTO orders (
          order_id, run_id, kind, product_id, client_name, request_text,
          world_json, virtual_now, model_gateway_json, state, stage, note,
          release_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        order.order_id,
        order.run_id,
        order.kind,
        order.product_id,
        order.client_name,
        order.request_text,
        JSON.stringify(order.world),
        order.virtual_now,
        order.model_gateway ? JSON.stringify(order.model_gateway) : null,
        order.state,
        order.stage,
        order.note,
        order.release ? JSON.stringify(order.release) : null,
        order.created_at,
        order.updated_at,
      );
    return { inserted: true, record: order };
  }

  getOrder(orderId: string): OrderRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM orders WHERE order_id = ?`)
      .get(orderId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      order_id: String(row.order_id),
      run_id: String(row.run_id),
      kind: row.kind as OrderRecord["kind"],
      product_id: String(row.product_id),
      client_name: String(row.client_name),
      request_text: String(row.request_text),
      world: JSON.parse(String(row.world_json)),
      virtual_now: String(row.virtual_now),
      model_gateway: row.model_gateway_json
        ? JSON.parse(String(row.model_gateway_json))
        : undefined,
      state: row.state as OrderState,
      stage: String(row.stage),
      note: String(row.note),
      release: row.release_json ? JSON.parse(String(row.release_json)) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  liveOrder(product?: string, run?: string): OrderRecord | null {
    const rows = this.db.prepare(`SELECT order_id, product_id FROM orders WHERE state='live'
      AND (? IS NULL OR product_id=?) AND (? IS NULL OR run_id=?)
      ORDER BY updated_at DESC, rowid DESC`).all(product??null,product??null,run??null,run??null);
    if (!rows.length || (!product && new Set(rows.map(r=>r.product_id)).size !== 1)) return null;
    return this.getOrder(String(rows[0].order_id));
  }

  savedResult(id: string): Record<string,unknown> | undefined {
    const row = this.db.prepare("SELECT result FROM webhook_results WHERE id=?").get(id);
    return row && JSON.parse(String(row.result));
  }

  getLatestOrderForProduct(productId: string): OrderRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM orders WHERE product_id = ? ORDER BY created_at DESC,rowid DESC LIMIT 1`)
      .get(productId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.getOrder(String(row.order_id));
  }

  updateOrderStatus(
    orderId: string,
    patch: { state?: OrderState; stage?: string; note?: string; release?: OrderRecord["release"] },
  ): void {
    const current = this.getOrder(orderId);
    if (!current) return;
    const nextState = patch.state ?? current.state;
    const nextStage = patch.stage ?? current.stage;
    const nextNote = patch.note ?? current.note;
    const nextRelease = patch.release !== undefined ? patch.release : current.release;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE orders SET state = ?, stage = ?, note = ?, release_json = ?, updated_at = ? WHERE order_id = ?`,
      )
      .run(
        nextState,
        nextStage,
        nextNote,
        nextRelease ? JSON.stringify(nextRelease) : null,
        now,
        orderId,
      );
  }

  getCachedDelivery(requestId: string,product:string,run:string): DeliverResult | null {
    const row = this.db
      .prepare(`SELECT result_json FROM deliveries WHERE request_id IN (?,?) AND product_id=? AND run_id=?`)
      .get(JSON.stringify([run,product,requestId]),requestId,product,run) as { result_json?: string } | undefined;
    if (!row?.result_json) return null;
    return JSON.parse(row.result_json) as DeliverResult;
  }

  saveDelivery(params: {
    run_id: string;
    product_id: string;
    request_id: string;
    kind: string;
    virtual_now: string;
    result: DeliverResult;
    duration_ms: number;
  }): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO deliveries (request_id, product_id, run_id, kind, virtual_now, result_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        JSON.stringify([params.run_id,params.product_id,params.request_id]),
        params.product_id,
        params.run_id,
        params.kind,
        params.virtual_now,
        JSON.stringify(params.result),
        now,
      );

    this.appendDeliveryLog({
      timestamp: now,
      run_id: params.run_id,
      product_id: params.product_id,
      request_id: params.request_id,
      kind: params.kind,
      virtual_now: params.virtual_now,
      served_by_version: params.result.served_by_version,
      status: params.result.status,
      duration_ms: params.duration_ms,
      cached_repeat: false,
      summary: params.result.summary,
    });
  }

  appendDeliveryLog(entry: DeliveryLogEntry): void {
    const safeRun = entry.run_id.replace(/[^a-zA-Z0-9._-]/g, "_");
    const file = path.join(this.artifactsRoot, "deliveries", `${safeRun}.jsonl`);
    fs.appendFileSync(file, JSON.stringify(entry) + "\n", "utf8");
  }

  appendLedger(entry: LedgerEntry): void {
    const safeRun = entry.run_id.replace(/[^a-zA-Z0-9._-]/g, "_");
    const file = path.join(this.artifactsRoot, "ledger", `${safeRun}.jsonl`);
    fs.appendFileSync(file, JSON.stringify(entry) + "\n", "utf8");
  }

  appendConversation(entry: ConversationLogEntry): void {
    const safeProduct = entry.product_id.replace(/[^a-zA-Z0-9._-]/g, "_");
    const safeOrder = entry.order_id.replace(/[^a-zA-Z0-9._-]/g, "_");
    const file = path.join(
      this.artifactsRoot,
      "conversations",
      `${safeProduct}-${safeOrder}.jsonl`,
    );
    fs.appendFileSync(file, JSON.stringify(entry) + "\n", "utf8");
  }

  recordRelease(runId: string, orderId: string, release: ReleaseRecord): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO releases (run_id, order_id, product_id, version, repo_url, commit_sha, image_digest, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runId,
        orderId,
        release.product_id,
        release.version,
        release.repo_url,
        release.commit_sha,
        release.image_digest ?? null,
        release.notes ?? null,
        now,
      );

    const releasesMd = path.join(this.artifactsRoot, "RELEASES.md");
    if (!fs.existsSync(releasesMd)) {
      fs.writeFileSync(
        releasesMd,
        "# Releases\n\n| Product | Version | Commit | Time (UTC) | Sim Hours Run | Order | Notes |\n|---|---|---|---|---|---|---|\n",
        "utf8",
      );
    }
    const notesCell = (release.notes ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
    fs.appendFileSync(
      releasesMd,
      `| ${release.product_id} | ${release.version} | \`${release.commit_sha}\` | ${now} | ${runId} | ${orderId} | ${notesCell} |\n`,
      "utf8",
    );
  }

  listReleases(productId?: string): Array<ReleaseRecord & { run_id: string; order_id: string; created_at: string }> {
    const rows = productId
      ? (this.db
          .prepare(`SELECT * FROM releases WHERE product_id = ? ORDER BY id ASC`)
          .all(productId) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(`SELECT * FROM releases ORDER BY id ASC`)
          .all() as Array<Record<string, unknown>>);
    return rows.map((r) => ({
      run_id: String(r.run_id),
      order_id: String(r.order_id),
      product_id: String(r.product_id),
      version: String(r.version),
      repo_url: String(r.repo_url),
      commit_sha: String(r.commit_sha),
      image_digest: r.image_digest ? String(r.image_digest) : undefined,
      notes: r.notes ? String(r.notes) : undefined,
      created_at: String(r.created_at),
    }));
  }

  enqueueEvent(key:string,run:string,input:unknown){
    this.db.prepare("INSERT OR IGNORE INTO relay_events(id,run_id,body) VALUES(?,?,?)").run(key,run,JSON.stringify(input));
  }
  dueEvents(prefix=""){
    if(prefix==="change:")return this.db.prepare(`SELECT e.* FROM relay_events e
      JOIN orders o ON o.order_id=json_extract(e.body,'$.order') AND o.run_id=e.run_id
      WHERE e.id LIKE 'change:%' AND o.state='live' AND e.due<=? AND e.attempt<8
      ORDER BY e.due,e.rowid LIMIT 12`).all(Date.now());
    return this.db.prepare("SELECT * FROM relay_events WHERE due<=? AND attempt<8 AND (CASE WHEN ?='' THEN id NOT LIKE 'change:%' ELSE id LIKE ? END) ORDER BY due,rowid LIMIT 12").all(Date.now(),prefix,prefix+"%");
  }
  completeEvent(key:string){
    this.db.prepare("DELETE FROM relay_events WHERE id=?").run(key);
  }
  retryEvent(key:string,attempt:number){
    this.db.prepare("UPDATE relay_events SET attempt=?,due=? WHERE id=?").run(attempt,Date.now()+Math.min(30000,500*2**attempt),key);
  }
  close(): void {
    this.db.close();
  }
}
