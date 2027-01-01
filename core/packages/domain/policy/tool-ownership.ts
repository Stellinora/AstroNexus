/**
 * Tool ownership across the two immutable session boundaries.
 *
 * A tool belongs to the big workspace when it touches the local/device environment (files,
 * processes, devices, network, session execution), to the identity domain when it accesses
 * memory, conversation history or identity-bound accounts/tools, or to both when the operation
 * changes both axes. Tools that touch neither boundary are shared. Anything not listed here is
 * unclassified and callers must deny it: a new DSH tool must not silently bypass either axis.
 */

export type ToolOwnership = "workspace" | "identity" | "both" | "shared";

/**
 * Workspace-owned tools: local files, shells, execution, device delegation, network, session
 * control and the big-workspace trust-root tools. Some are not mounted in every profile; keeping
 * the complete known set lets the guard distinguish "known but not present" from a new DSH tool.
 */
const WORKSPACE_TOOLS: readonly string[] = [
  // Files and search.
  "apply_patch",
  "bash",
  "edit",
  "glob",
  "grep",
  "pwsh",
  "read",
  "read_image",
  "str_replace_editor",
  "write",
  // Execution and terminals.
  "run_code",
  "terminal_close",
  "terminal_list",
  "terminal_open",
  "terminal_read",
  "terminal_send",
  "terminal_signal",
  // Network.
  "web_fetch",
  "web_search",
  // Delegation and session execution.
  "device_delegate",
  "subagent",
  "subagent_fork",
  "workflow",
  "enter_worktree",
  "exit_worktree",
  "list_agents",
  "list_subagent_models",
  "send_message",
  "wait_agent",
  "interrupt_agent",
  "create_goal",
  "get_goal",
  "update_goal",
  "job_list",
  "job_output",
  "job_kill",
  "ralph",
  "team_task_create",
  "team_task_get",
  "team_task_list",
  "team_task_update",
  // Document and dependency work on the local filesystem.
  "document_convert",
  "document_recalculate",
  "document_render",
  "load_workspace_dependencies",
  "list_host",
  // Desktop computer-use / browser-use capabilities, when mounted.
  "cua",
  "cua_get_api_reference",
  "cua_reset",
  "cua_run_code",
  // MCP resources read the external environment.
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
  // Big-workspace and local permission operations.
  "workspace_create",
  "workspace_delete",
  "workspace_list",
  "workspace_resolve",
  "workspace_root_add",
  "workspace_root_remove",
  "workspace_roots",
  "workspace_task_grant",
  "permission_ask",
  "permission_cancel",
  "permission_end",
  "permission_usage_list",
  "permission_wait",
  // Device client maintenance.
  "client_release_list",
  "client_update",
  "client_update_audit",
  "client_update_cancel",
  "client_update_status",
  // Plugin/runtime maintenance.
  "plugin_manager",
  "plugin_market",
  // Session/team inspection and control. Raw DSH session logs are intentionally not isolated by
  // identity domain, but they are still a capability of the session's workspace.
  "session_event_read",
  "session_event_search",
  "session_event_trace",
  "session_search",
  "session_send_message",
  "session_trace",
  "sync_sessions",
];

/**
 * Identity-owned tools: memory, experience, stored episodes and identity-domain/account tools.
 * `domain_*` controls the identity boundary itself; future GitHub/account tools belong here.
 */
const IDENTITY_TOOLS: readonly string[] = [
  "domain_list",
  "domain_resolve",
  "domain_session_create",
  "episode_forget",
  "experience_export",
  "experience_feedback",
  "experience_forget",
  "experience_list",
  "experience_remember",
  "experience_search",
  "memory_correct",
  "memory_export",
  "memory_forget",
  "memory_list",
  "memory_remember",
  "memory_search",
  "memory_stats",
];

/**
 * An operation that changes both boundaries: a schedule carries both the identity that will run
 * it and the workspace it will run in, so both axes must permit the call.
 */
const BOTH_TOOLS: readonly string[] = [
  "schedule_create",
  "schedule_edit",
  "schedule_list",
  "schedule_view",
];

/** Tools that touch neither boundary and only pass through mode/DSH policy. */
const SHARED_TOOLS: readonly string[] = [
  "ask_user_question",
  "cordis_inspect",
  "exit_plan_mode",
  "model_list",
  "model_select",
  "plan",
  "present",
  "skill",
  "todo_write",
];

const OWNERSHIP = new Map<string, ToolOwnership>();
for (const name of WORKSPACE_TOOLS) OWNERSHIP.set(name, "workspace");
for (const name of IDENTITY_TOOLS) OWNERSHIP.set(name, "identity");
for (const name of BOTH_TOOLS) OWNERSHIP.set(name, "both");
for (const name of SHARED_TOOLS) OWNERSHIP.set(name, "shared");

/**
 * Resolve one tool's owner. Unknown/empty names return undefined; the guard treats undefined as
 * fail-closed rather than guessing an axis.
 */
export function toolOwnership(name: unknown): ToolOwnership | undefined {
  if (typeof name !== "string") return undefined;
  const trimmed = name.trim();
  if (trimmed === "") return undefined;
  // Device delegation tools are named per device/provider (`device_delegate_wsl`,
  // `device_delegate_<agentId>`), so classify the family rather than enumerating
  // every configured device. They are local/device capabilities, never identity tools.
  if (trimmed === "device_delegate" || trimmed.startsWith("device_delegate_")) return "workspace";
  return OWNERSHIP.get(trimmed);
}

/** Names in the static classification; useful for startup audits and composition tests. */
export function knownToolNames(): readonly string[] {
  return [...OWNERSHIP.keys()];
}

/** The tools in an arbitrary registry that the ownership policy does not know and would deny. */
export function unclassifiedToolNames(names: Iterable<string>): string[] {
  const unknown = new Set<string>();
  for (const name of names) {
    if (toolOwnership(name) === undefined) unknown.add(name);
  }
  return [...unknown].sort();
}
