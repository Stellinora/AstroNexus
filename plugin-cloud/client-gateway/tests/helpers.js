/** Test harness: a fake DSH Web upstream and a raw HTTP/WebSocket client. */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { apply as applyGateway } from "../index.js";
import { encodeFrame, GUID, WebSocketFrameParser } from "../lib/ws.js";

export const VALID_LAUNCH_TOKEN = "launch-token-123";
export const OWNER_COOKIE_NAME = "dsh-auth-test";
export const OWNER_COOKIE_VALUE = "owner-cookie";
export const OWNER_COOKIE = `${OWNER_COOKIE_NAME}=${OWNER_COOKIE_VALUE}`;

function bodyOf(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function hasOwnerCookie(header) {
  return typeof header === "string" && header.split(";").some((part) => part.trim() === OWNER_COOKIE);
}

function json(res, status, payload, extra = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    // Deliberately include a Cookie on an ordinary response: the gateway must strip it.
    "set-cookie": `${OWNER_COOKIE_NAME}=leaked; Path=/`,
    ...extra,
  });
  res.end(body);
}

/**
 * Start a small DSH 0.3 Web lookalike.
 * @returns fake upstream handle.
 */
export async function startFakeDsh() {
  const requests = [];
  const wsRequests = [];
  const sockets = new Set();
  let ownerCookieAccepted = true;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://dsh.invalid");
    const body = await bodyOf(req);
    requests.push({
      method: req.method,
      path: url.pathname,
      search: url.search,
      headers: req.headers,
      body,
    });
    if (url.pathname === "/" && url.searchParams.has("token")) {
      if (url.searchParams.get("token") === VALID_LAUNCH_TOKEN) {
        res.writeHead(303, {
          location: "./",
          "set-cookie": `${OWNER_COOKIE_NAME}=${OWNER_COOKIE_VALUE}; Path=/; HttpOnly; Max-Age=3600`,
        });
        res.end();
      } else {
        res.writeHead(401, { "set-cookie": `${OWNER_COOKIE_NAME}=leaked; Path=/` });
        res.end("unauthorized");
      }
      return;
    }
    if (!ownerCookieAccepted || !hasOwnerCookie(req.headers.cookie)) {
      res.writeHead(401, { "set-cookie": `${OWNER_COOKIE_NAME}=leaked; Path=/` });
      res.end("unauthorized");
      return;
    }
    if (url.pathname === "/api/session/list" && req.method === "POST") {
      let parsed;
      try {
        parsed = JSON.parse(body.toString("utf8"));
      } catch {
        json(res, 400, { error: "bad json" });
        return;
      }
      json(res, 200, {
        type: "server-response",
        rpcId: parsed.rpcId,
        result: { ok: true, value: { items: [], method: parsed.method } },
      });
      return;
    }
    if (url.pathname === "/api/session/create" && req.method === "POST") {
      json(res, 200, { type: "server-response", rpcId: "r", result: { ok: true, value: { created: true } } });
      return;
    }
    if (url.pathname === "/api/session/uploadFileBinary" && req.method === "POST") {
      json(res, 200, { ok: true, bytes: body.length });
      return;
    }
    if (url.pathname === "/api/file" && req.method === "GET") {
      const file = Buffer.from("file-bytes");
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": file.length,
        "content-disposition": 'attachment; filename="file.bin"',
        "set-cookie": `${OWNER_COOKIE_NAME}=leaked; Path=/`,
      });
      res.end(file);
      return;
    }
    if (url.pathname === "/_astronexus/sessions/export" && req.method === "GET") {
      json(res, 200, { ok: true, exported: true }, {
        "content-disposition": 'attachment; filename="session.json"',
      });
      return;
    }
    if (url.pathname === "/_astronexus/devices/list" && req.method === "GET") {
      json(res, 200, { ok: true, devices: [] });
      return;
    }
    if (url.pathname === "/_astronexus/devices/stream" && req.method === "GET") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      res.write('event: devices\ndata: {"ok":true,"devices":[]}\n\n');
      req.on("close", () => res.end());
      return;
    }
    if (url.pathname === "/_astronexus/executor/enroll") {
      json(res, 200, { ok: true, shouldNotBeReached: true });
      return;
    }
    if (url.pathname === "/_astronexus/device-token/issue") {
      json(res, 200, { ok: true, shouldNotBeReached: true });
      return;
    }
    json(res, 404, { ok: false });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://dsh.invalid");
    wsRequests.push({ path: url.pathname, headers: req.headers });
    if (url.pathname !== "/api/remote.mux" || !ownerCookieAccepted || !hasOwnerCookie(req.headers.cookie)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    const accept = createHash("sha1").update(`${key}${GUID}`).digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n` +
        "\r\n",
    );
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const parser = new WebSocketFrameParser({ requireMasked: true });
    const onData = (chunk) => {
      for (const frame of parser.push(chunk)) {
        if (frame.opcode !== 1) continue;
        let message;
        try {
          message = JSON.parse(frame.payload.toString("utf8"));
        } catch {
          continue;
        }
        if (message.type === "open") {
          socket.write(
            encodeFrame({
              opcode: 1,
              payload: Buffer.from(
                JSON.stringify({
                  type: "item",
                  streamId: message.streamId,
                  value: { endpoint: message.endpoint, opened: true },
                }),
              ),
            }),
          );
        } else if (message.type === "item" || message.type === "end" || message.type === "cancel") {
          socket.write(
            encodeFrame({
              opcode: 1,
              payload: Buffer.from(
                JSON.stringify({
                  type: "item",
                  streamId: message.streamId,
                  value: { echoed: message.type, value: message.value ?? null },
                }),
              ),
            }),
          );
        }
      }
    };
    socket.on("data", onData);
    if (head.length > 0) onData(head);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    server,
    port: address.port,
    requests,
    wsRequests,
    setOwnerCookieAccepted(value) {
      ownerCookieAccepted = value;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function merge(base, overrides) {
  if (overrides === undefined) return base;
  if (
    base === null ||
    typeof base !== "object" ||
    Array.isArray(base) ||
    overrides === null ||
    typeof overrides !== "object" ||
    Array.isArray(overrides)
  ) {
    return overrides;
  }
  const output = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    output[key] = merge(base[key], value);
  }
  return output;
}

/**
 * Start the gateway with a fake upstream and a minimal Cordis-like context.
 * @param overrides - deep config overrides.
 * @returns harness.
 */
export async function startGatewayHarness(overrides = {}, options = {}) {
  const fake = await startFakeDsh();
  const dir = mkdtempSync(join(tmpdir(), "astronexus-client-gateway-"));
  const config = merge(
    {
      bind: { host: "127.0.0.1", port: 0 },
      upstream: {
        protocol: "http",
        host: "127.0.0.1",
        port: fake.port,
        launchToken: VALID_LAUNCH_TOKEN,
      },
      ownerAuth: { secret: "owner-secret-0123456789", allowLaunchToken: true },
      token: {
        signingSecret: "token-signing-secret-0123456789abcdef",
        accessTtlSeconds: 60,
        refreshTtlSeconds: 3600,
      },
      cookies: { secure: false, sameSite: "Strict" },
      allowedHosts: ["127.0.0.1"],
      allowedOrigins: ["https://client.example"],
      rpcAllowlist: ["session/list", "session/uploadFileBinary", "file", "stream"],
      ownerRouteAllowlist: ["sessions/*", "devices/*", "executor/*"],
      rateLimit: {
        windowMs: 60_000,
        maxRequests: 1000,
        authWindowMs: 60_000,
        authMaxRequests: 1000,
        wsMaxConnections: 32,
      },
      audit: { path: join(dir, "audit.jsonl") },
      state: { path: join(dir, "state.json") },
    },
    overrides,
  );
  if (options.clearLaunchToken === true) config.upstream.launchToken = undefined;
  const disposers = [];
  const handlers = new Map();
  const provided = {};
  const routes = [];
  const services = new Map();
  const ctx = {
    on(event, handler) {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    },
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === "function") disposers.push(dispose);
      return () => {};
    },
    provide(name, service) {
      provided[name] = service;
      return () => {};
    },
    get(name) {
      return services.get(name);
    },
  };
  services.set("webServer", {
    register(registration) {
      routes.push(registration);
      return () => {
        const index = routes.indexOf(registration);
        if (index >= 0) routes.splice(index, 1);
      };
    },
  });
  const applyPromise = applyGateway(ctx, config);
  if (options.emitEntryUrlBeforeReady === true) {
    const handler = handlers.get("webserver/entry-url");
    assert.ok(handler, "gateway did not register an entry-url listener before startup");
    handler("http://127.0.0.1:3080/", [
      { label: "dsh web", url: `http://127.0.0.1:${fake.port}/?token=${VALID_LAUNCH_TOKEN}` },
    ]);
  }
  await applyPromise;
  const gateway = provided.astronexusClientGateway;
  assert.ok(gateway, "gateway service was not provided");
  return {
    fake,
    dir,
    config,
    gateway,
    routes,
    async emitEntryUrl(entries = [{ label: "dsh web", url: `http://127.0.0.1:${fake.port}/?token=${VALID_LAUNCH_TOKEN}` }]) {
      const handler = handlers.get("webserver/entry-url");
      assert.ok(handler, "gateway did not register an entry-url listener");
      handler("http://127.0.0.1:3080/", entries);
    },
    async close() {
      for (const dispose of disposers.reverse()) {
        try {
          await dispose();
        } catch {
          // Keep closing.
        }
      }
      await gateway.close();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** One HTTP request against the gateway. */
export function request({ port, method = "GET", path = "/", headers = {}, body, agent } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path, headers, ...(agent === undefined ? {} : { agent }) },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const buffer = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: buffer,
            text: buffer.toString("utf8"),
            json() {
              return JSON.parse(buffer.toString("utf8"));
            },
          });
        });
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/** Build a Cookie header from a Set-Cookie response. */
export function cookieHeader(response) {
  const values = response.headers["set-cookie"] ?? [];
  return values.map((value) => value.split(";", 1)[0]).join("; ");
}

/** Log in with the configured owner secret and return the parsed body and cookies. */
export async function login(port, secret = "owner-secret-0123456789", headers = {}) {
  const response = await request({
    port,
    method: "POST",
    path: "/client/auth/login",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ ownerSecret: secret }),
  });
  return { response, body: response.status === 200 ? response.json() : undefined };
}

/** Open a WebSocket client using the raw upgrade request. */
export function connectWebSocket({ port, headers = {}, path = "/api/remote.mux" } = {}) {
  return new Promise((resolve, reject) => {
    const key = Buffer.from("0123456789abcdef").toString("base64");
    const req = http.request({
      host: "127.0.0.1",
      port,
      path,
      method: "GET",
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": key,
        ...headers,
      },
    });
    req.on("upgrade", (res, socket, head) => {
      const parser = new WebSocketFrameParser();
      const messages = [];
      const closeFrames = [];
      const waiters = [];
      let closed = false;
      const deliver = () => {
        while (messages.length > 0 && waiters.length > 0) {
          const waiter = waiters.shift();
          const message = messages.shift();
          waiter.resolve(message);
        }
      };
      const onData = (chunk) => {
        for (const frame of parser.push(chunk)) {
          if (frame.opcode === 1) {
            messages.push(JSON.parse(frame.payload.toString("utf8")));
            deliver();
          } else if (frame.opcode === 8) {
            closed = true;
            if (frame.payload.length >= 2) {
              closeFrames.push({
                code: frame.payload.readUInt16BE(0),
                reason: frame.payload.subarray(2).toString("utf8"),
              });
            }
            for (const waiter of waiters.splice(0)) waiter.reject(new Error("WebSocket closed"));
          }
        }
      };
      socket.on("data", onData);
      if (head.length > 0) onData(head);
      socket.on("close", () => {
        closed = true;
        for (const waiter of waiters.splice(0)) waiter.reject(new Error("WebSocket closed"));
      });
      resolve({
        status: res.statusCode,
        headers: res.headers,
        socket,
        closeFrames,
        sendText(text) {
          socket.write(encodeFrame({ opcode: 1, payload: Buffer.from(text), mask: true }));
        },
        nextMessage(timeoutMs = 1000) {
          if (messages.length > 0) return Promise.resolve(messages.shift());
          if (closed) return Promise.reject(new Error("WebSocket closed"));
          return new Promise((resolveMessage, rejectMessage) => {
            const timer = setTimeout(() => rejectMessage(new Error("WebSocket message timed out")), timeoutMs);
            waiters.push({
              resolve(message) {
                clearTimeout(timer);
                resolveMessage(message);
              },
              reject(error) {
                clearTimeout(timer);
                rejectMessage(error);
              },
            });
          });
        },
        close() {
          socket.destroy();
        },
      });
    });
    req.on("response", (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        reject(
          Object.assign(new Error(`WebSocket upgrade rejected with HTTP ${res.statusCode}`), {
            status: res.statusCode,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      });
    });
    req.on("error", reject);
    req.end();
  });
}

/** Open an SSE response and resolve after the first chunk. */
export function openSse({ port, path, headers = {} }) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const waiters = [];
    const text = () => Buffer.concat(chunks).toString("utf8");
    const notify = () => {
      for (const waiter of [...waiters]) {
        if (!waiter.matches(text())) continue;
        waiters.splice(waiters.indexOf(waiter), 1);
        clearTimeout(waiter.timer);
        waiter.resolve(text());
      }
    };
    const req = http.get({ host: "127.0.0.1", port, path, headers }, (res) => {
      let resolved = false;
      res.on("data", (chunk) => {
        chunks.push(chunk);
        notify();
        if (!resolved) {
          resolved = true;
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text,
            waitForText(predicate, timeoutMs = 1000) {
              const matches = typeof predicate === "function" ? predicate : (value) => value.includes(predicate);
              if (matches(text())) return Promise.resolve(text());
              return new Promise((resolveWait, rejectWait) => {
                const waiter = {
                  matches,
                  resolve: resolveWait,
                  timer: setTimeout(() => {
                    const index = waiters.indexOf(waiter);
                    if (index !== -1) waiters.splice(index, 1);
                    rejectWait(new Error(`SSE text timed out; saw: ${text()}`));
                  }, timeoutMs),
                };
                waiters.push(waiter);
              });
            },
            close() {
              req.destroy();
              res.destroy();
            },
          });
        }
      });
      res.on("end", () => {
        if (!resolved) reject(new Error("SSE ended before its first chunk"));
      });
    });
    req.on("error", (error) => {
      if (error.code !== "ECONNRESET") reject(error);
    });
  });
}

/** Read the JSONL audit file. */
export async function auditEntries(harness) {
  const { readFileSync, existsSync } = await import("node:fs");
  if (!existsSync(harness.config.audit.path)) return [];
  return readFileSync(harness.config.audit.path, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
}
