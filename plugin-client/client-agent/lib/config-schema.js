/**
 * 插件 Config 的字段定义。
 *
 * 只接收 z（@deepseek-ai/schemastery）作为参数，不在模块顶层 import 它，
 * 这样测试可以用假 schema 构造器检查字段元数据，而不需要先安装依赖。
 */
export const CONFIG_DEFAULTS = Object.freeze({
  cloudBaseUrl: "",
  pairingCode: "",
  allowedRoots: [],
  workingDirectory: "",
  agentPreset: "",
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
        "Absolute directories this host may execute tasks in. A task cwd outside them is refused. Directories must already exist; tasks fail closed when both allowedRoots and workingDirectory are empty.",
      )
      .volatile(),
    workingDirectory: z
      .string()
      .default("")
      .description(
        "Absolute default task directory that already exists. It must be inside allowedRoots when those are set.",
      )
      .volatile(),
    agentPreset: z
      .string()
      .default("")
      .description("Agent preset id for cloud tasks. Empty uses the deployment default.")
      .volatile(),
    declaredCapabilities: z
      .array(z.string())
      .default([])
      .description("Capability names announced to the cloud at enroll and hello.")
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
