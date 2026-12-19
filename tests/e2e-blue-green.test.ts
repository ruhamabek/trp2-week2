import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.js";
import { scaffoldProductRuntime } from "../src/pipeline/product-template.js";
import { ProcessManager } from "../src/runtime/process-manager.js";

test("ProcessManager deploys v1 and blue-green upgrades to v2 with shared state and zero drops", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trp2-bluegreen-"));
  const config = loadConfig({
    SIMHOURS_WORKDIR: path.join(tmpDir, "workdir"),
    HARNESS_ARTIFACTS_DIR: tmpDir,
  });
  const repoDir = path.join(config.workdir, "products", "demo-app");
  const manager = new ProcessManager(config);

  try {
    scaffoldProductRuntime(repoDir, "demo-app", "v1");
    fs.writeFileSync(
      path.join(repoDir, "src", "app.ts"),
      `
export async function handleDelivery(
  input: { request_id: string; kind: string; virtual_now: string; payload: Record<string, unknown> },
  ctx: { version: string; state: { getKv: (k: string) => unknown; setKv: (k: string, v: unknown) => void } },
) {
  const count = Number(ctx.state.getKv("count") ?? 0) + 1;
  ctx.state.setKv("count", count);
  return { status: "handled" as const, summary: \`\${ctx.version} count=\${count}\` };
}
`,
      "utf8",
    );

    await manager.deployVersion({
      productId: "demo-app",
      version: "v1",
      repoDir,
      worldMcpUrl: "http://127.0.0.1:9999/mcp",
      appToken: "tok",
      runtimeNluModel: "gpt-4.1-mini",
    });

    const r1 = await manager.deliver({
      product_id: "demo-app",
      request_id: "r1",
      kind: "ticket.created",
      virtual_now: "2026-12-14T10:00:00Z",
      payload: {},
    });
    assert.equal(r1.served_by_version, "v1");
    assert.equal(r1.summary, "v1 count=1");

    // Deploy v2 while v1 is active (shared SQLite state)
    await manager.deployVersion({
      productId: "demo-app",
      version: "v2",
      repoDir,
      worldMcpUrl: "http://127.0.0.1:9999/mcp",
      appToken: "tok",
      runtimeNluModel: "gpt-4.1-mini",
    });

    const r2 = await manager.deliver({
      product_id: "demo-app",
      request_id: "r2",
      kind: "ticket.created",
      virtual_now: "2026-12-14T10:05:00Z",
      payload: {},
    });
    assert.equal(r2.served_by_version, "v2");
    assert.equal(r2.summary, "v2 count=2");
  } finally {
    await manager.stopAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
