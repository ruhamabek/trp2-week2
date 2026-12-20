import { BotRepository } from "./github.js";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { HarnessConfig } from "../config.js";

const execFileAsync = promisify(execFile);

export class ProductGitHome {
  private bot?: BotRepository;
  readonly repoDir: string;
  readonly productId: string;
  private readonly config: HarnessConfig;

  constructor(config: HarnessConfig, productId: string) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(productId)) throw Error("Unsafe product ID");
    this.config = config;
    if (!config.gitRemote && process.env.FACTORY_BOT_LOGIN)
      this.bot=new BotRepository(process.env.FACTORY_BOT_LOGIN,productId,process.env.FACTORY_BOT_TOKEN ?? "");
    this.productId = productId;
    this.repoDir = path.join(config.workdir, "products", productId);
  }

  private async git(args: string[]): Promise<{ stdout: string; stderr: string }> {
    return execFileAsync("git", args, {
      cwd: this.repoDir,
      env: {
        PATH:process.env.PATH, HOME:process.env.HOME,
        ...(args[0]==="push" ? this.bot?.gitEnv() : {}),
        GIT_TERMINAL_PROMPT: "0",
      },
    });
  }

  async ensureInitialized(): Promise<void> {
    fs.mkdirSync(this.repoDir, { recursive: true });
    fs.mkdirSync(path.join(this.repoDir, ".issues"), { recursive: true });
    if (!fs.existsSync(path.join(this.repoDir, ".git"))) {
      await this.git(["init", "-b", "main"]);
      await this.git(["config", "user.name", this.config.gitAuthorName]);
      await this.git(["config", "user.email", this.config.gitAuthorEmail]);
      fs.writeFileSync(
        path.join(this.repoDir, ".gitignore"),
        "node_modules/\ndist/\n*.db\n*.db-shm\n*.db-wal\n",
        "utf8",
      );
    }
  }

  async createIssue(params: {
    runId: string;
    orderId: string;
    title: string;
    body: string;
    labels?: string[];
  }): Promise<string> {
    if(this.bot){
      await this.bot.provision();
      return this.bot.issue(params.title, "Run "+params.runId+" / "+params.orderId+"\n\n"+params.body);
    }
    const issuesDir = path.join(this.repoDir, ".issues");
    fs.mkdirSync(issuesDir, { recursive: true });
    const existing = fs
      .readdirSync(issuesDir)
      .filter((f) => /^ISSUE-\d+\.md$/.test(f))
      .sort();
    const nextNum = existing.length + 1;
    const issueId = `ISSUE-${String(nextNum).padStart(3, "0")}`;
    const content = [
      `# ${issueId}: ${params.title}`,
      ``,
      `- **Product:** ${this.productId}`,
      `- **Run ID:** ${params.runId}`,
      `- **Order ID:** ${params.orderId}`,
      `- **Labels:** ${(params.labels ?? ["factory"]).join(", ")}`,
      `- **Created At:** ${new Date().toISOString()}`,
      ``,
      params.body,
      ``,
    ].join("\n");
    fs.writeFileSync(path.join(issuesDir, `${issueId}.md`), content, "utf8");
    return issueId;
  }

  async commitAndPush(params: {
    runId: string;
    issueId: string;
    message: string;
    tag?: string;
  }): Promise<{ commitSha: string; repoUrl: string; pushed: boolean; pushNote: string }> {
    await this.ensureInitialized();
    await this.git(["add", "-A"]);

    const status = await this.git(["status", "--porcelain"]);
    if (status.stdout.trim().length > 0) {
      const fullMessage = `[${params.runId}] #${params.issueId}: ${params.message}`;
      await this.git(["commit", "-m", fullMessage]);
    }

    const head = await this.git(["rev-parse", "HEAD"]);
    const commitSha = head.stdout.trim();

    if (params.tag) {
      await this.git(["tag", "-f", params.tag, commitSha]);
    }

    let pushed = false;
    let pushNote = "No SIMHOURS_GIT_REMOTE configured; committed locally";
    const remoteUrl = this.bot?.url ?? this.config.gitRemote.trim();

    const publicUrl = remoteUrl.replace(/(https?:\/\/)[^/]+@/, "$1").split("?")[0];
    if (remoteUrl) {
      try {
        const remotes = await this.git(["remote"]);
        if (remotes.stdout.split(/\s+/).includes("origin")) {
          await this.git(["remote", "set-url", "origin", remoteUrl]);
        } else {
          await this.git(["remote", "add", "origin", remoteUrl]);
        }

        // Push to main (and tag if present) in one round-trip, falling back to product branch if main is rejected
        const mainRefs = params.tag ? ["HEAD:refs/heads/main", params.tag] : ["HEAD:refs/heads/main"];
        await this.git(["push", "-u", "origin", ...mainRefs]).catch(
          async () => {
            const productRefs = params.tag
              ? [`HEAD:refs/heads/${this.productId}`, params.tag]
              : [`HEAD:refs/heads/${this.productId}`];
            await this.git(["push", "origin", ...productRefs]);
          },
        );
        pushed = true;
        pushNote = `Pushed ${commitSha} to ${publicUrl}`;
      } catch (error) {
        throw Error("Git push failed. Release blocked before deployment.");
      }
    }

    return {
      commitSha,
      repoUrl: publicUrl || this.repoDir,
      pushed,
      pushNote,
    };
  }
}
