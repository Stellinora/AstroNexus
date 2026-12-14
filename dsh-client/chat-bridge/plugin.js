/**
 * The chat shell as a DSH plugin: serve the page, and answer what the page asks.
 *
 * Two routes under one prefix, because the page needs exactly two things — the conversation so
 * far, and "send this". The agent is a command; which command is configuration, so the same shell
 * works with DSH itself, Codex, Claude Code, or a fake for tests.
 *
 * @module @astronexus/dsh-client/chat-bridge/plugin
 */
import { homedir } from "node:os";
import { join } from "node:path";

import { buildAgentInput } from "./context.js";
import { createFileStore } from "./store.js";
import { createTurnRunner } from "./index.js";
import { CHAT_PAGE } from "./page.js";
import { createChatRouter } from "./router.js";

/** Stable Loader identity. */
const name = "astronexus-chat";

/** A web server is all it needs; the store and the agent are its own business. */
const inject = ["webServer"];

/**
 * @param ctx - plugin context with `webServer`.
 * @param config - `{ path?, sessionId?, dbPath?, agent?: {command,args,cwd,timeoutMs} }`.
 */
function apply(ctx, config = {}) {
  const basePath = String(config.path || "/_astronexus/chat").replace(/\/+$/, "");
  const home = process.env.DSH_HOME || join(homedir(), ".dsh");
  const storeRoot = String(config.storeRoot || join(home, "astronexus", "chats"));
  const store = createFileStore({ root: storeRoot, now: () => Date.now() });
  const agent = config.agent ?? {};
  const sessionId = String(config.sessionId ?? "main");

  let router;
  try {
    const runner = createTurnRunner({
      store,
      buildInput: buildAgentInput,
      device: String(config.device ?? "local"),
      agent: {
        command: String(agent.command ?? "dsh"),
        args: Array.isArray(agent.args) ? agent.args.map(String) : ["--profile", "headless"],
        cwd: agent.cwd === undefined ? undefined : String(agent.cwd),
        timeoutMs: agent.timeoutMs === undefined ? undefined : Number(agent.timeoutMs),
      },
    });
    router = createChatRouter({ store, runner, sessionId });
  } catch (error) {
    // 配置缺失（比如没给 agent.command）时也要能起，只是不响应发送；日志里说清楚。
    console.error("[astronexus-chat] not answering turns:", error instanceof Error ? error.message : error);
    router = createChatRouter({
      store,
      runner: {
        runTurn: async () => {
          throw new Error("chat shell has no agent configured");
        },
      },
      sessionId,
    });
  }

  const register = (host) => {
    const webServer = host.webServer;
    if (!webServer || typeof webServer.register !== "function") return;
    host.effect(() =>
      webServer.register({ kind: "prefix", path: basePath, handler: handle }),
    );

  };

  async function handle(req, res) {
    try {
      const url = new URL(String(req.url ?? "/"), "http://localhost");
      const rest = url.pathname.slice(basePath.length).replace(/^\/+/, "");
      // 页面本身
      if (req.method === "GET" && (rest === "" || rest === "index.html")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(CHAT_PAGE);
        return;
      }
      // 对话历史（增量）
      if (req.method === "GET" && rest === "history") {
        const { status, body } = await router.handle("history", {
          sinceCursor: Number(url.searchParams.get("sinceCursor") ?? 0),
          sessionId: url.searchParams.get("sessionId") ?? undefined,
        });
        return sendJson(res, status, body);
      }
      // 发一条
      if (req.method === "POST" && rest === "send") {
        const body = await readJson(req);
        const { status, body: payload } = await router.handle("send", body);
        return sendJson(res, status, payload);
      }
      return sendJson(res, 404, { ok: false, error: { message: "unknown method" } });
    } catch (error) {
      return sendJson(res, 500, { ok: false, error: { message: error instanceof Error ? error.message : String(error) } });
    }
  }

  if (typeof ctx.inject === "function") ctx.inject(["webServer"], register);
  else if (ctx.webServer) register(ctx);
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("invalid json");
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

export { apply, inject, name };
