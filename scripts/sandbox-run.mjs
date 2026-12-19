import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import fs from "node:fs";
import { randomBytes } from "node:crypto";
const profiles = {
  normal: ["2", "2g", "5g", 1, 1800],
  restricted: ["1", "1g", "2g", 0.5, 900],
  stress: ["0.5", "512m", "1g", 0.2, 600],
};
const profile = process.argv[2] || "restricted";
const [cpu, ram, disk, budget, seconds] = profiles[profile];
const dir = fs.mkdtempSync("/tmp/orchard-"),
  image = "factory-sandbox:check";
console.log(dir, profile);
const docker = (...a) =>
  execFileSync("docker", a, { encoding: "utf8", timeout: 45000 });
const url = process.env.SIMHOURS_MODEL_OPENAI_BASE_URL + "/chat/completions";
if (
  !url.startsWith("https://generativelanguage.googleapis.com/") ||
  !process.env.SIMHOURS_MODEL_API_KEY
)
  throw Error("Expected configured Gemini endpoint");
const env = {
  FAST_MODEL: "gemini-3.1-flash-lite",
  SIMHOURS_WORKDIR: "/work",
  PORT: "9187",
  FACTORY_LOCAL_TEST: "1",
  SIMHOURS_MODEL_API_KEY: "simulation",
  SIMHOURS_MODEL_OPENAI_BASE_URL: "http://127.0.0.1:9199",
  SIMHOURS_MODEL_ANTHROPIC_BASE_URL: "http://127.0.0.1:9199",
  SIMHOURS_SIGNING_SECRET: "whsec_" + randomBytes(32).toString("base64"),
  SIMHOURS_BUDGET_USD: budget,
  SIMHOURS_GIT_REMOTE: "http://test:temporary@127.0.0.1:9199/remote.git",
  FACTORY_MODEL_TIMEOUT_MS: 90000,
  TMPDIR: "/work",
};
const start = Date.now();
const id = docker(
  "run",
  "-d",
  "--network",
  "none",
  "--read-only",
  "--cpus",
  cpu,
  "--memory",
  ram,
  "--memory-swap",
  ram,
  "--tmpfs",
  "/work:size=" + disk + ",uid=1000,gid=1000",
  "--cap-drop=ALL",
  "--security-opt=no-new-privileges",
  "-v",
  process.cwd() + "/scripts/sandbox-world.mjs:/app/world.mjs:ro",
  ...Object.entries(env).flatMap(([k, v]) => ["-e", k + "=" + v]),
  image,
  "sh",
  "-ec",
  "until test -f /work/ready;do sleep .1; done; exec node dist/index.js",
).trim();
console.log("container", id);
const c = spawn("docker", ["exec", "-i", id, "node", "world.mjs"], {
  stdio: ["pipe", "pipe", "inherit"],
});
const timer = setTimeout(() => c.kill(), seconds * 1000);
c.stdin.on("error", () => {});
createInterface({ input: c.stdout }).on("line", async (line) => {
  if (!line.startsWith("{")) return;
  const { id, body } = JSON.parse(line);
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: {
        authorization: "Bearer " + process.env.SIMHOURS_MODEL_API_KEY,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(85000),
    });
    const raw=await r.text();
    const choice=r.ok ? JSON.parse(raw).choices?.[0] : undefined;
    console.log("model", body.model, r.status,choice?.finish_reason??"",choice?.message?.content?.length??0);
    c.stdin.write(
      JSON.stringify({ id, status: r.status, body: raw }) + "\n",
    );
  } catch {
    c.stdin.write(JSON.stringify({ id, status: 503, body: "{}" }) + "\n");
  }
});
const result = await new Promise((r) => c.on("exit", r));
clearTimeout(timer);
try {
  console.log("status", result, "seconds", (Date.now() - start) / 1000);
  fs.writeFileSync(
    dir + "/image.json",
    JSON.stringify({
      profile,
      cpu,
      ram,
      disk,
      budget,
      seconds,
      elapsedSeconds: (Date.now() - start) / 1000,
      result,
      digest: docker("inspect", id, "--format", "{{.Image}}").trim(),
    }),
  );
  for (const file of [
    "ledger",
    "model-calls",
    "deliveries",
    "conversations",
    "RELEASES.md",
    "sandbox-spend.jsonl",
    "report.json",
    "product.bundle",
    "holdouts",
  ]) {
    if (file === "holdouts") fs.mkdirSync(dir + "/workdir");
    if (
      docker(
        "exec",
        id,
        "sh",
        "-c",
        "test ! -e /work/" + file + " || echo yes",
      ).trim()
    )
      execFileSync(
        "tar",
        ["xf", "-", "-C", dir + (file === "holdouts" ? "/workdir/" : "/")],
        {
          input: execFileSync(
            "docker",
            ["exec", id, "tar", "cf", "-", "-C", "/work", file],
            { maxBuffer: 20000000 },
          ),
        },
      );
  }
  if (result !== 0) process.exitCode = 1;
  else
    execFileSync(process.execPath, ["scripts/sandbox-report.mjs", dir], {
      stdio: "inherit",
    });
} finally {
  docker("rm", "-f", id);
}
