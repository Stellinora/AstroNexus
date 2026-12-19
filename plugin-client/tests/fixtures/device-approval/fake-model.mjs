/**
 * Anthropic-Messages-compatible fake model for the DSH 0.3 device-approval integration test.
 *
 * On the first main-agent request it emits one built-in `bash` call that asks for a wider
 * sandbox. A request with no bash tool (session titles, for example) gets plain text instead.
 * Every request body is appended to REQUEST_LOG so the test can inspect what the worker saw.
 */
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";

const port = Number(process.env.FAKE_MODEL_PORT ?? 18081);
const host = process.env.FAKE_MODEL_HOST ?? "127.0.0.1";
const requestLog = process.env.REQUEST_LOG ?? "/tmp/it/model-requests.jsonl";

function sendEvent(res, event, data) {
  res.write("event: " + event + "\n");
  res.write("data: " + JSON.stringify(data) + "\n\n");
}

const server = createServer(async (req, res) => {
  if (req.method !== "POST" || !String(req.url ?? "").includes("/messages")) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "error", error: { type: "not_found", message: "POST /messages only" } }));
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  let body = {};
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    body = {};
  }
  try {
    appendFileSync(requestLog, JSON.stringify(body) + "\n");
  } catch {
    // The request log is evidence for the test only.
  }
  const model = typeof body.model === "string" ? body.model : "fake-model";
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const hasBash = tools.some((tool) => tool?.name === "bash" || tool?.function?.name === "bash");
  const ranTool = JSON.stringify(body.messages ?? []).includes('"tool_result"');
  const useTool = hasBash && !ranTool;

  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  sendEvent(res, "message_start", {
    type: "message_start",
    message: {
      id: "msg_fake",
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 16, output_tokens: 0 },
    },
  });
  if (useTool) {
    const input = {
      description: "escalation integration probe",
      command: "printf 'approved\\n' > APPROVED.txt",
      sandbox_permissions: "danger-full-access",
      justification: "the integration probe needs a wider sandbox",
    };
    sendEvent(res, "content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "toolu_it_1", name: "bash", input: {} },
    });
    sendEvent(res, "content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
    });
    sendEvent(res, "content_block_stop", { type: "content_block_stop", index: 0 });
    sendEvent(res, "message_delta", {
      type: "message_delta",
      delta: { stop_reason: "tool_use", stop_sequence: null },
      usage: { output_tokens: 32 },
    });
  } else {
    sendEvent(res, "content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    });
    sendEvent(res, "content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "fake-model finished" },
    });
    sendEvent(res, "content_block_stop", { type: "content_block_stop", index: 0 });
    sendEvent(res, "message_delta", {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 24 },
    });
  }
  sendEvent(res, "message_stop", { type: "message_stop" });
  res.end();
});

server.listen(port, host, () => {
  process.stderr.write("[fake-model] listening on http://" + host + ":" + port + "\n");
});
