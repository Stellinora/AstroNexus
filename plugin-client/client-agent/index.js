/**
 * @astronexus/dsh-client-agent 的 Host 入口。
 *
 * 这个包是 DSH NEXT 的 Host 插件，并附带一个最小的 Client 配置文件入口：
 * - Host 用原生 Schemastery Config 声明全部可写字段（均 volatile）；
 * - Client 只注册 plugins.row.config，用来填写云端地址、配对码与本地执行目录（allowedRoots/
 *   workingDirectory）及可选的 declaredCapabilities/agentPreset、清除配对码和查看状态。
 */
import z from "@deepseek-ai/schemastery";

import { createConfigSchema } from "./lib/config-schema.js";
import { apply as applyClientAgent } from "./lib/plugin.js";

/** 稳定的 Host 插件名，也是凭据记录 key 的 owner 段。 */
export const name = "astronexus-client-agent";

/** device token 必须写进 credentials，所以先等 credentials 服务可用。 */
export const inject = ["credentials"];

/** 字段全部是 volatile：Client 配置页通过 settings 表单原地修改，不重启插件。 */
export const Config = createConfigSchema(z);

export function apply(ctx, config) {
  applyClientAgent(ctx, config);
}
