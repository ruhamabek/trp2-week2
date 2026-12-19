import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { loadConfig } from "../src/config.js";
import { ProductGitHome } from "../src/pipeline/git-home.js";

let stage = "configuration";
async function main() {
  const { FACTORY_BOT_LOGIN: login, FACTORY_BOT_TOKEN: token, SIMHOURS_GIT_REMOTE } = process.env;
  if (SIMHOURS_GIT_REMOTE) throw Error("Unset SIMHOURS_GIT_REMOTE because it overrides bot mode");
  if (!login || !token) throw Error("Set FACTORY_BOT_LOGIN and FACTORY_BOT_TOKEN in .env");
  const args = process.argv.slice(2);
  if (args.length && args.join(" ") !== "--publish-test") throw Error("Use no arguments or --publish-test");
  async function read(path: string) {
    const response = await fetch("https://api.github.com" + path, {
      headers: { Authorization: "Bearer " + token },
      redirect: "error", signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error("GitHub HTTP " + response.status);
    return await response.json() as { login?: string; object?: { sha: string }; user?: { login: string } };
  }
  stage = "GitHub identity";
  const user = await read("/user");
  if (user.login !== login) throw Error("Token owner does not match FACTORY_BOT_LOGIN");
  console.log("Verified GitHub login:", login);
  if (!args.length) return console.log("Read-only check passed. Write permissions untested.");
  const id = "preflight-" + randomUUID().slice(0,12);
  const root = mkdtempSync(join(tmpdir(),"factory-bot-"));
  try {
    // Only synthetic files from a new temporary directory can be staged.
    const home = new ProductGitHome({...loadConfig(), workdir:root}, id);
    const repo = "/repos/" + login + "/factory-" + id;
    console.log("Private test repository: https://github.com/" + login + "/factory-" + id);
    await home.ensureInitialized();
    for (const tag of ["v1","v2"]) {
      stage = tag + " repository and issue";
      const issueId = await home.createIssue({runId:id,orderId:tag,title:"Preflight " + tag,body:"Synthetic GitHub integration check."});
      if ((await read(repo + "/issues/" + issueId)).user?.login !== login) throw Error("Wrong issue owner");
      stage = tag + " push";
      writeFileSync(join(home.repoDir,"README.md"),"# Synthetic preflight " + tag + "\n");
      const release = await home.commitAndPush({runId:id, issueId, message:"Preflight " + tag, tag});
      stage = tag + " remote verification";
      for (const ref of ["heads/main","tags/" + tag]) {
        if ((await read(repo + "/git/ref/" + ref)).object?.sha !== release.commitSha) throw Error("Remote SHA mismatch");
      }
      console.log(tag, "verified issue #" + issueId, "main and tag", release.commitSha);
    }
    console.log("Bot write check passed. Private test repository retained.");
  } finally {
    rmSync(root,{recursive:true,force:true});
  }
}
main().catch(error => {
  console.error("Failed at " + stage, stage === "configuration" || /^(GitHub HTTP \d+|Token owner does not match FACTORY_BOT_LOGIN|GitHub bot API failed HTTP \d+)$/.test(error.message) ? error.message : "Check network, Git and bot permissions.");
  process.exitCode = 1;
});
