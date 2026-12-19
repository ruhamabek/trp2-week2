import { DatabaseSync } from "node:sqlite";

export class AppStateStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS idempotency_keys (
        key TEXT PRIMARY KEY,
        result_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kv_store (
        k TEXT PRIMARY KEY,
        v_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  getIdempotent<T = unknown>(key: string): T | null {
    const row = this.db
      .prepare(`SELECT result_json FROM idempotency_keys WHERE key = ?`)
      .get(key) as { result_json?: string } | undefined;
    if (!row?.result_json) return null;
    return JSON.parse(row.result_json) as T;
  }

  saveIdempotent(key: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO idempotency_keys (key, result_json, created_at) VALUES (?, ?, ?)`,
      )
      .run(key, JSON.stringify(value), new Date().toISOString());
  }

  getKv<T = unknown>(key: string): T | null {
    const row = this.db
      .prepare(`SELECT v_json FROM kv_store WHERE k = ?`)
      .get(key) as { v_json?: string } | undefined;
    if (!row?.v_json) return null;
    return JSON.parse(row.v_json) as T;
  }

  setKv(key: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO kv_store (k, v_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(k) DO UPDATE SET v_json = excluded.v_json, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), new Date().toISOString());
  }

  close(): void {
    this.db.close();
  }
}
