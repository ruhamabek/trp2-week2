// Tests use in-memory state and mock World calls. Fail even if an app catches
// an accidental outbound request and tries to continue.
import net from "node:net";
import { syncBuiltinESMExports } from "node:module";

function blockNetwork() {
  process.exitCode = 1;
  throw new Error("Offline Halden verification attempted network access");
}
globalThis.fetch = blockNetwork;
net.Socket.prototype.connect = blockNetwork;
syncBuiltinESMExports();
