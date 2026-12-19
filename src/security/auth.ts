import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

export function verifySimHoursRequest(params: {
  headers: IncomingHttpHeaders;
  rawBody: Buffer;
  secret: string;
  maxSkewSeconds: number;
  allowNoAuth?: boolean;
  nowUnixSeconds?: number;
}) {
  const { headers, rawBody, secret } = params;
  if (!secret && params.allowNoAuth) return { ok: true } as const;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  if (!key.length) return { ok: false, statusCode: 500, error: "Missing signing key" } as const;
  const id = headers["webhook-id"];
  const ts = headers["webhook-timestamp"];
  const signatures = headers["webhook-signature"];
  const denied = (reason: string) => ({
    ok: false, statusCode: 401, error: "Invalid webhook signature or timestamp", reason,
  } as const);
  if (typeof id !== "string" || !id || typeof ts !== "string" || !/^\d+$/.test(ts)
    || typeof signatures !== "string") return denied("missing or malformed webhook headers");
  const now = params.nowUnixSeconds ?? Math.floor(Date.now() / 1000);
  if (!(Math.abs(now - Number(ts)) <= Math.min(300, params.maxSkewSeconds))) return denied("timestamp outside allowed window");

  // Accept only complete SHA-256 digests. Buffer.from alone silently ignores junk.
  const candidates: Buffer[] = [];
  for (const entry of signatures.split(/\s+/)) {
    if (!/^v1,[A-Za-z0-9+/_-]{43}=?$/.test(entry)) continue;
    const normalized = entry.slice(3).replace(/-/g, "+").replace(/_/g, "/").replace(/=$/, "");
    const bytes = Buffer.from(normalized, "base64");
    if (bytes.toString("base64").slice(0, -1) === normalized) candidates.push(bytes);
  }
  if (!candidates.length) return denied("unexpected v1 signature encoding");
  // Standard Webhooks decodes whsec_. Some senders use the literal secret as HMAC key.
  // Always bind the exact ID, timestamp and unmodified body, regardless of encoding.
  const keys = new Map([["standard", key]]);
  if (/^whsec_[A-Za-z0-9+/]{43}=$/.test(secret)) {
    keys.set("literal", Buffer.from(secret));
    keys.set("base64-text", Buffer.from(secret.slice(6)));
  }
  for (const [encoding, signingKey] of keys) {
    const digest = createHmac("sha256", signingKey).update(id + "." + ts + ".").update(rawBody).digest();
    if (candidates.some(candidate => timingSafeEqual(candidate, digest))) {
      return { ok: true, webhookId: id, encoding } as const;
    }
  }
  return denied("signature mismatch");
}
