/**
 * 插件 Config 的字段定义。
 *
 * 只接收 z（@deepseek-ai/schemastery）作为参数，不在模块顶层 import 它，
 * 这样测试可以用假 schema 构造器检查字段元数据，而不需要先安装依赖。
 */
import { DEFAULT_PERMISSION_PRESET } from "./constants.js";

export const CONFIG_DEFAULTS = Object.freeze({
  cloudBaseUrl: "",
  pairingCode: "",
  allowedRoots: [],
  workingDirectory: "",
  agentPreset: "",
  permissionPreset: DEFAULT_PERMISSION_PRESET,
  declaredCapabilities: [],
  approvalPolicy: "ask",
  approvalWaitMs: 60_000,
});

/**
 * @param z - @deepseek-ai/schemastery 的默认导出。
 * @returns 所有字段都可 volatile 的 Config schema；配置页因此可以原地改值。
 */
export function createConfigSchema(z) {
  return z.object({
    cloudBaseUrl: z
      .string()
      .default("")
      .description("Device protocol base URL, for example https://cloud.example/_astronexus/executor. Leave empty to stay unpaired.")
      .volatile(),
    pairingCode: z
      .string()
      .role("secret")
      .default("")
      .description("One-time pairing code from the cloud owner. It is consumed once and cleared after enrollment.")
      .volatile(),
    allowedRoots: z
      .array(z.string())
      .default([])
      .description(
        "Optional fallback absolute directories for tasks without a cloud-approved workspace target. Tasks carrying an owner-approved workspace target use that target instead, after local existence/realpath/directory validation. Plain tasks still fail closed when both allowedRoots and workingDirectory are empty.",
      )
      .volatile(),
    workingDirectory: z
      .string()
      .default("")
      .description(
        "Optional fallback default directory for tasks without a cloud-approved workspace target. It must already exist and, when allowedRoots is set, be inside one of those roots. Cloud workspace targets do not require this field.",
      )
      .volatile(),
    agentPreset: z
      .string()
      .default("")
      .description("Agent preset id for cloud tasks. Empty uses the deployment default.")
      .volatile(),
    permissionPreset: z
      .string()
      .default(DEFAULT_PERMISSION_PRESET)
      .description(
        "DSH permission preset applied to every cloud-created local agent. Defaults to workspace-write so task writes stay in the workspace and wider writes escalate to the cloud owner; set another configured preset name to change it, or leave empty to keep the deployment default.",
      )
      .volatile(),
    declaredCapabilities: z
      .array(z.string())
      .default([])
      .description(
        "Additional capability names announced to the cloud at enroll and hello. The built-in x-astronexus-task-grant support flag is always announced automatically.",
      )
      .volatile(),
    approvalPolicy: z
      .union(["ask", "never"])
      .default("ask")
      .description("Approval policy for cloud-created agents. ask forwards tool approvals to the cloud owner through the client-agent bridge and fails closed without an answer; never rejects every approval without asking.")
      .volatile(),
    approvalWaitMs: z
      .number()
      .default(60_000)
      .description("Maximum time in milliseconds a task waits for the cloud owner to answer one tool approval; after that the tool call fails closed and the pending request is left to its cloud TTL.")
      .volatile(),
  });
}
