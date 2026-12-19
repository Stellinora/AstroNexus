/**
 * Fake per-task permission bridge for the DSH 0.3 device-approval integration test.
 *
 * It enforces the same bearer secret the runner uses, returns a standing paragraph grant on
 * `permission.context`, and answers `permission.wait` from a mode file. The mode file lets one
 * test run exercise both an approval and a denial.
 */
import { createServer } from "node:http";
import { appendFileSync, readFileSync } from "node:fs";

const port = Number(process.env.FAKE_BRIDGE_PORT ?? 18080);
const host = "127.0.0.1";
const secret = process.env.FAKE_BRIDGE_SECRET ?? "test-secret";
const callLog = process.env.BRIDGE_LOG ?? "/tmp/it/bridge-calls.jsonl";
const modeFile = process.env.BRIDGE_MODE_FILE ?? "/tmp/it/bridge-mode";

function send(res, status, body) {
  const text = JSON.stringify(body ?? {});
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  res.end(text);
}

const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  let body = {};
  try {
    body = chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    body = {};
  }
  const action = String(req.url ?? "").split("?")[0].replace(/^\/+/, "");
  const authorized = req.headers.authorization === "Bearer " + secret;
  appendFileSync(callLog, JSON.stringify({ action, body, authorized }) + "\n");
  if (req.method !== "POST" || !authorized) {
    send(res, 401, { error: { message: "bridge secret required" } });
    return;
  }
  let mode = "allow";
  try {
    mode = readFileSync(modeFile, "utf8").trim();
  } catch {
    // default allow
  }
  if (action === "permission.context") {
    send(res, 200, {
      grants: [
        {
          grantId: "grant-obligation",
          capability: "net.fetch",
          scope: { host: "example.test" },
          stopWhen: "the download finishes",
          intent: { what: "fetch the fixture", why: "the task needs it", fallback: "skip" },
        },
      ],
    });
    return;
  }
  if (action === "permission.authorize") {
    send(res, 200, { status: "pending", requestId: "req-auto", expiresAt: Date.now() + 60_000 });
    return;
  }
  if (action === "permission.wait") {
    if (mode === "deny") send(res, 200, { status: "denied", requestId: "req-auto" });
    else send(res, 200, { status: "granted", requestId: "req-auto", kind: "single", grantId: "grant-auto" });
    return;
  }
  if (action === "permission.end") {
    send(res, 200, { ok: true, revokedAt: Date.now() });
    return;
  }
  if (action === "permission.cancel") {
    send(res, 200, { ok: true });
    return;
  }
  send(res, 404, { error: { message: "unknown action" } });
});

server.listen(port, host, () => {
  process.stderr.write("[fake-bridge] listening on http://" + host + ":" + port + "\n");
});
