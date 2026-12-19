import { loadFrames, replay } from "./replay.js";
import { loadConfig } from "../config.js";
import { readdirSync } from "node:fs";
import { join } from "node:path";
const run = process.argv[2];
const root = loadConfig().workdir;
if (!run || run === "--list") {
  const files = readdirSyncSafe();
  console.log(
    "npm run replay:halden -- <run-id>\n" +
      (files.join("\n") || "No Wednesday recordings yet."),
  );
} else {
  try {
    const rows = await replay(run, loadFrames(root, run));
    for (const row of rows) {
      const label = row.changed ? "CHANGED" : "same";
      console.log(
        label,
        row.version,
        row.kind,
        row.request,
        row.before,
        row.changed ? "=> " + row.after : "",
        row.issues.join(", "),
      );
    }
    const changed = rows.filter((r) => r.changed).length;
    const flagged = rows.filter((r) => r.issues.length).length;
    console.log(
      rows.length,
      "deliveries,",
      changed,
      "changed,",
      flagged,
      "flagged. Amounts in cents. Offline comparison only.",
    );
    if (changed || flagged) process.exitCode = 1;
  } catch {
    console.error(
      "Cannot replay this run. Check the ID, work directory and recording format.",
    );
    process.exitCode = 2;
  }
}
function readdirSyncSafe() {
  try {
    return readdirSync(join(root, "replays"))
      .filter((x) => x.endsWith(".jsonl"))
      .map((x) => x.slice(0, -6));
  } catch {
    return [];
  }
}
