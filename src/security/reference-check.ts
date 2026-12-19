import { spawnSync } from "node:child_process";
import type { IncomingHttpHeaders } from "node:http";

const checker = `
import json, sys, base64
from standardwebhooks.webhooks import Webhook, WebhookVerificationError
data = json.load(sys.stdin)
try:
    Webhook(data["secret"]).verify(base64.b64decode(data["body"]), data["headers"], json_parse=False)
except WebhookVerificationError:
    sys.exit(2)
`;

// Diagnostic only: this result never authorizes a request.
export function referenceCheck(headers: IncomingHttpHeaders, rawBody: Buffer, secret: string) {
  const selected = Object.fromEntries(["webhook-id", "webhook-timestamp", "webhook-signature"]
    .map(name => [name, headers[name]]));
  const result = spawnSync(".workdir/checker/bin/python", ["-I", "-c", checker], {
    input: JSON.stringify({headers: selected, body: rawBody.toString("base64"), secret}),
    env: {}, timeout: 2000, stdio: ["pipe", "ignore", "ignore"],
  });
  return result.status === 0 ? "accepted" : result.status === 2 ? "rejected" : "unavailable";
}
