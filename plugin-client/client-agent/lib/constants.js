/**
 * 这个插件对外固定的身份、路由与默认值。
 *
 * Host 插件、Client 配置页和测试都依赖这些字符串；Client 模块是独立浏览器脚本，
 * 不能 import 本文件，因此 client.js 内保留了同名的常量副本，改动时需一起改。
 */

/** npm 包名，同时也是 browser 模块加载器的注册 id。 */
export const PLUGIN_NAME = "@astronexus/dsh-client-agent";
/** 产品版本，随 package.json 的 version 一起更新。 */
export const PLUGIN_VERSION = "0.2.0";
/** bundle patch 里插入的 Loader 行 id。 */
export const PLUGIN_ROW_ID = "astronexus-client-agent";
/** DSH credentials 里的记录 key：<owner>/<id>。 */
export const CREDENTIAL_KEY = "astronexus-client-agent/device";
/** Client 配置页在 plugins.row.config 槽位上的 key：<package>#<rowId>。 */
export const ROW_CONFIG_KEY = `${PLUGIN_NAME}#${PLUGIN_ROW_ID}`;
/** Host 在 /api 共享通道上注册的精确 GET 路由。 */
export const STATUS_ROUTE = "/api/astronexus-client-agent/status";
/** Client 从 document.baseURI 解析状态路由时使用的相对写法。 */
export const STATUS_ROUTE_RELATIVE = "api/astronexus-client-agent/status";
/** 云端任务默认把需要审批的工具调用交给云端 owner；没有云端答案时失败关闭。 */
export const DEFAULT_APPROVAL_POLICY = "ask";
/** 云端设备协议认可的审批策略。 */
export const APPROVAL_POLICIES = ["ask", "never"];
/** 等待云端 owner 回答一条工具审批请求的默认上限；超时后工具调用失败关闭，pending 留给云端 TTL。 */
export const DEFAULT_APPROVAL_WAIT_MS = 60_000;
/**
 * 云端任务默认使用的 DSH permission preset：sandbox=workspace-write。
 * 任务工作区与平台临时区可写，工作区外的写在 DSH 沙箱处升级并通过
 * approval/request 走云端 owner 审批（权限模型 2026-12-31：工作区外默认申请）。
 * 审批策略仍由 approvalPolicy 显式设置，不跟随预设的 approval 旋钮。
 */
export const DEFAULT_PERMISSION_PRESET = "workspace-write";
/**
 * Protocol support flag for task-scoped temporary directory grants. The client
 * advertises it automatically after this version implements the grant path;
 * the cloud still requires an owner approval for each grant.
 */
export const TASK_GRANT_SUPPORT_CAPABILITY = "x-astronexus-task-grant";
