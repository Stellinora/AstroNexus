/**
 * Host 插件入口的接线：启动运行时、监听 volatile 配置更新、注册只给 owner 的状态 GET 路由，
 * 并告诉 DSH 的 settings 服务这个插件自带配置页（不做 schema 自动生成表单）。
 */
import { STATUS_ROUTE } from "./constants.js";
import { createClientAgentRuntime } from "./runtime.js";

function jsonResponse(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

/**
 * 在 /api 共享通道上注册精确 GET 路由。connection 的精确 Fetch 路由只允许 owner Peer 访问，
 * 响应只含 getStatus() 的非秘密字段。
 * @param ctx - Host 插件上下文。
 * @param runtime - createClientAgentRuntime(...) 的返回值。
 */
export function registerStatusRoute(ctx, runtime) {
  if (typeof ctx.inject !== "function") return;
  ctx.inject(["connection"], (scope) => {
    scope.effect(
      () =>
        scope.connection.fetch.register({
          path: STATUS_ROUTE,
          methods: ["GET"],
          requestBody: "buffered",
          fetch: async () => jsonResponse(runtime.getStatus()),
        }),
      `astronexus client-agent: ${STATUS_ROUTE}`,
    );
  });
}

/**
 * @param ctx - Host 插件上下文。
 * @param config - Loader 行的 Config（volatile 字段是带 get() 的引用）。
 * @param options - 仅测试注入的 deps；正式加载只传前两个参数。
 */
export function apply(ctx, config, options = {}) {
  const runtime = createClientAgentRuntime({ ctx, config, ...options });

  // 设备侧 DSH 的 llm-pi-ai 0002 补丁在解析模型 key 时查询这个服务；未打补丁的
  // DSH 会忽略它。服务只暴露每个任务 session 的内存临时 key 解析。
  if (typeof ctx.provide === "function") {
    ctx.effect(
      () => ctx.provide("astronexusGateway", runtime.astronexusGateway),
      "astronexus client-agent: temporary model keys",
    );
  }

  ctx.effect(() => {
    runtime.start();
    return () => runtime.stop();
  }, "astronexus client-agent: connection");

  ctx.effect(
    () => ctx.on("loader/volatile-update", () => runtime.wake()),
    "astronexus client-agent: configuration",
  );

  // 自带配置页：告诉 settings 服务不要为该 entry 自动生成表单。
  ctx.inject(["settings"], (scope) => {
    if (ctx.fiber === undefined) return;
    scope.effect(
      () => scope.settings.configure({ auto: false }, ctx.fiber),
      "astronexus client-agent: own configuration page",
    );
  });

  registerStatusRoute(ctx, runtime);
}
