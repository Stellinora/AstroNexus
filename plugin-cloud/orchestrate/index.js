/**
 * Retired legacy orchestration plugin (D2).
 *
 * The four agent_* tools, their approval gate, and the model-facing executor roster were the
 * old way to delegate. Keeping them alongside DSH's native delegation is exactly the D1 bug:
 * both an old and a new delegation entry were exposed, and the model picked the wrong one.
 * Cloud-local work now stays on DSH's native subagent/subagent_fork/workflow/goal/schedule/jobs
 * tools, and the only cross-machine entry is whole-task `device_delegate` through
 * `@astronexus/dsh-plugin-device-provider`. The queue, leases, registry and device directory
 * remain in the gateway plugin.
 *
 * This package stays as an inert compatibility row: existing profiles and deployment patches may
 * still contain `- id: astronexus-orchestrate`, and dropping the row would turn those into
 * "patch: entry ... not found" failures. It registers no tools, services, prompt rows or effects.
 * New behavior belongs in the plugin that owns it; nothing may depend on this module.
 *
 * @module @astronexus/dsh-plugin-orchestrate
 */

/** Stable Loader identity kept for existing composed profiles. */
export const name = "astronexus-orchestrate";

/** No gateway or any other service is consumed any more. */
export const inject = [];

/** Intentionally empty: the legacy tool/roster/approval surface is retired. */
export function apply() {}
