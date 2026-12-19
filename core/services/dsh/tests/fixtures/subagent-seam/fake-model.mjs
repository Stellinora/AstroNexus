/**
 * Anthropic-Messages-compatible fake model for the D2 real-subagent-seam integration test.
 *
 * It inspects the tools DSH actually offered. On the first main-agent request that includes
 * `device_delegate` it emits one tool_use for that tool; later requests get a final text answer.
 * Every request body is appended to REQUEST_LOG so the test can assert the exact tool catalog
 * (native subagent/subagent_fork/workflow/goal/job/message/wait tools present, no agent_* and no
 * cloud-side direct device_* tools) and that the device result comes back through the native
 * subagent seam. Requests without the device tool (session titles, for example) get plain text.
 */
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";

const port = Number(process.env.FAKE_MODEL_PORT ?? 18091);
const host = process.env.FAKE_MODEL_HOST ?? "127.0.0.1";
const requestLog = process.env.REQUEST_LOG ?? "/tmp/astro-d2-seam-model-requests.jsonl";
let delegated = false;

function sendEvent(res, event, data) {
  res.write("event: " + event + "\n");
  res.write("data: " + JSON.stringify(data) + "\n\n");
}

function toolName(tool) {
  return typeof tool?.name === "string" ? tool.name : tool?.function?.name;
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
  const names = tools.map(toolName);
  const useDelegation = names.includes("device_delegate") && !delegated;
  if (useDelegation) delegated = true;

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
  if (useDelegation) {
    const input = { description: "delegation seam probe", prompt: "在设备上完成探针任务" };
    sendEvent(res, "content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "toolu_d2_1", name: "device_delegate", input: {} },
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
      delta: { type: "text_delta", text: "d2-seam-complete" },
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
  process.stderr.write("[fake-model] listening http://" + host + ":" + port + "\n");
});
