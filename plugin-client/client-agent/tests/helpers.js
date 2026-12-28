import { createServer } from "node:http";

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 轮询等待一个条件成立；测试里用来等假云端收到请求或运行时状态变化。
 */
export async function waitFor(predicate, { timeoutMs = 3000, intervalMs = 10, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (predicate()) return;
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await delay(intervalMs);
  }
}

/**
 * 假云端 HTTP 服务：记录每个请求（method/url/headers/body），handler 返回 { status, body }。
 * 只用于测试；没有真实云端逻辑，也不要求请求体形状。
 */
export async function startFakeCloud(handler) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body;
      try {
        body = raw === "" ? {} : JSON.parse(raw);
      } catch {
        body = undefined;
      }
      const record = { method: req.method, url: req.url, headers: req.headers, body, raw, at: Date.now() };
      requests.push(record);
      void Promise.resolve()
        .then(() => handler(record, requests, req))
        .then((result) => {
          if (res.writableEnded || res.destroyed) return;
          const status = typeof result?.status === "number" ? result.status : 200;
          const payload = result?.body;
          const text = typeof payload === "string" ? payload : JSON.stringify(payload ?? {});
          res.writeHead(status, { "content-type": "application/json", ...(result?.headers ?? {}) });
          res.end(text);
        })
        .catch((error) => {
          if (res.writableEnded || res.destroyed) return;
          res.writeHead(500, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              ok: false,
              error: { message: error instanceof Error ? error.message : String(error) },
            }),
          );
        });
    });
    req.on("error", () => {});
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}`;
  return {
    url,
    requests,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
