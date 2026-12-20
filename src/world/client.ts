import {retryDelay, transient, expired} from "../retry.js";
import {setTimeout as delay} from "node:timers/promises";
import {remainingMs} from "../deadline.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ReleaseRecord } from "../types.js";

export interface WorldToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

function terminalReason(reason: unknown) {
  return /run[ _-](closed|ended)/i.test(String(reason)) ? "World run closed" :
    /401|unauthorized/i.test(String(reason)) ? "World HTTP 401 (token rejected or expired)" : "World token expired";
}

function checked(name: string, result: unknown) {
  const value = result as {ok?:boolean; error?:unknown} | undefined;
  const reason = JSON.stringify(value?.error);
  if (value?.ok === false && expired(reason)) throw Error(name + ": " + terminalReason(reason));
  return result;
}

export class WorldMcpClient {
  private readonly url: string;
  private readonly token: string;
  private session?: Client;
  private keep = false;
  private stopped = "";
  private retryAt = 0;

  private async request<T>(fn: (client: Client) => Promise<T>, safe = true): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      if (this.stopped) throw Error(this.stopped);
      try {
        return await this.withClient(fn);
      } catch (err) {
        if (expired(err)) this.stopped ||= terminalReason(err);
        if (this.stopped || !safe || !transient(err) || attempt >= 2) throw err;
        const wait = Math.max(this.retryAt-Date.now(), retryDelay(attempt));
        if (wait >= (remainingMs() ?? Infinity)) throw err;
        await delay(wait);
      }
    }
  }

  async open() {
    this.keep = true;
    await this.request(async () => undefined);
  }

  async close() {
    const client = this.session;
    this.session = undefined;
    await client?.close().catch(() => {});
  }

  constructor(url: string, token: string) {
    this.url = url;
    this.token = token;
  }

  private async withClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
    if (this.session) return fn(this.session);
    const client = new Client({
      name: "verified-delivery-harness",
      version: "0.1.0",
    });
    const transport = new StreamableHTTPClientTransport(new URL(this.url), {
      fetch: async (url, init) => {
        if (this.stopped) throw Error(this.stopped);
        const res = await fetch(url, init);
        if (res.status === 401) this.stopped = "World HTTP 401 (token rejected or expired)";
        if (!res.ok && res.headers.has("retry-after"))
          this.retryAt = Date.now()+retryDelay(0,res.headers.get("retry-after"));
        return res;
      },
      requestInit: {
        redirect: "error",
        headers: {
          Authorization: `Bearer ${this.token}`,
        },
      },
    });
    try {
      await client.connect(transport, {timeout: Math.min(12000, remainingMs() ?? 12000)});
      if (this.keep) this.session = client;
      return await fn(client);
    } finally {
      if (!this.session) await client.close().catch(() => {});
    }
  }

  async listTools(): Promise<WorldToolDescriptor[]> {
    return this.request(async (client) => {
      const res = await client.listTools(undefined, {timeout: Math.min(12000, remainingMs() ?? 12000)});
      return res.tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      }));
    });
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    return this.request(async (client) => {
      const ms=remainingMs();
      const res = await client.callTool({ name, arguments: args }, undefined, {timeout:Math.min(ms ?? 30000, 30000)});
      const structured = res.structuredContent as {ok?:boolean; error?:unknown} | undefined;
      checked(name, structured);
      if (res.isError) {
        const errText = Array.isArray(res.content)
          ? res.content
              .map((c) => ("text" in c && typeof c.text === "string" ? c.text : JSON.stringify(c)))
              .join("\n")
          : JSON.stringify(res);
        if (expired(errText)) throw Error(name + ": " + terminalReason(errText));
        if(name==="payments_replacement"){
          let detail:unknown;
          try { detail=JSON.parse(errText) } catch {detail=errText.trim()}
          return {ok:false,error:detail,data:res.structuredContent};
        }
        throw new Error(`World tool ${name} failed: ${errText}`);
      }
      if ("structuredContent" in res && res.structuredContent && Object.keys(res.structuredContent).length) {
        return res.structuredContent;
      }
      if (Array.isArray(res.content)) {
        const textParts = res.content
          .filter((c): c is { type: "text"; text: string } => c.type === "text" && typeof c.text === "string")
          .map((c) => c.text);
        if (textParts.length === 1) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(textParts[0]);
          } catch {
            return textParts[0];
          }
          return checked(name, parsed);
        }
        if (textParts.length > 1) return textParts.join("\n");
      }
      return res.structuredContent ?? res;
    }, Boolean(args.idempotency_key) || ["view","mark_build_complete","report_change_live"].includes(name) || /_(get|list|search)_/.test(name));
  }

  async view(): Promise<unknown> {
    const v:any = await this.callTool("view", {});
    return v?.data?.view ?? v?.data ?? v?.view ?? v;
  }

  async askPerson(personaId: string, question: string): Promise<string> {
    const trimmed = question.slice(0, 500);
    const res = await this.callTool("ask_person", {
      persona_id: personaId,
      question: trimmed,
    });
    if (typeof res === "string") return res;
    if (res && typeof res === "object") {
      const obj = ((res as any).data ?? res) as Record<string, unknown>;
      if (typeof obj.answer === "string") return obj.answer;
      if (typeof obj.response === "string") return obj.response;
      if (typeof obj.reply === "string") return obj.reply;
      return JSON.stringify(res);
    }
    return String(res);
  }

  async practiceReset(): Promise<unknown> {
    return this.callTool("practice_reset", {});
  }

  async markBuildComplete(orderId: string, release: ReleaseRecord): Promise<unknown> {
    const result:any=await this.callTool("mark_build_complete", {
      order_id: orderId,
      release,
    });
    if(result?.ok===false) throw Error("Build announcement rejected");
    return result;
  }

  async reportChangeLive(params: {
    order_id: string;
    version: string;
    commit_sha: string;
  }): Promise<unknown> {
    const result:any=await this.callTool("report_change_live", params);
    if(result?.ok===false) throw Error("Change announcement rejected");
    return result;
  }
}
