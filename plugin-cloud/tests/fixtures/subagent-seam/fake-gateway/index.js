/**
 * Minimal astro-test gateway stand-in for the D2 real-subagent-seam probe.
 *
 * The probe boots the real DSH 0.3 headless cloud profile with the real bundle patch, the real
 * `tool-subagent-device` row and the real `@astronexus/dsh-plugin-device-provider` package. Only
 * the gateway's task-store transport is replaced, so the test needs no inbound HTTP server or
 * device. It supplies exactly the task methods device-provider reads and completes the one task
 * with a fixed result. The DSH subagent manager, provider seam, tool registration, model request
 * shape, and parent-session attribution are all real.
 *
 * The submitted task is appended to `SEAM_TASK_LOG` (when set) so the test can assert that the
 * cloud cwd was not forwarded and that the parent cloud session was taken from DSH's Agent.
 */
import { appendFileSync } from "node:fs";

export const name = "astro-test-fake-gateway";
export const inject = [];

export function apply(ctx) {
  let sequence = 0;
  const tasks = new Map();
  const taskLog = process.env.SEAM_TASK_LOG;
  const service = {
    tasks: {
      async submit(input) {
        if (typeof taskLog === "string" && taskLog !== "") {
          appendFileSync(taskLog, JSON.stringify(input) + "\n");
        }
        sequence += 1;
        const taskId = `seam-task-${sequence}`;
        tasks.set(taskId, { taskId, state: "pending", outcome: null, agentId: input.agentId });
        return {
          taskId,
          agentId: input.agentId,
          state: "pending",
          requires: Array.isArray(input.requires) ? input.requires : [],
        };
      },
      async get(taskId) {
        const task = tasks.get(taskId);
        if (task === undefined) return undefined;
        if (task.state === "pending") {
          task.state = "done";
          task.outcome = { kind: "done", summary: "seam-ok", value: { seam: true } };
        }
        return task;
      },
      async cancel(taskId, reason) {
        const task = tasks.get(taskId);
        if (task === undefined) return undefined;
        if (task.state !== "done") {
          task.state = "cancelled";
          task.outcome = { kind: "cancelled", reason };
        }
        return task;
      },
    },
  };
  ctx.effect(() => ctx.provide("astronexusGateway", service));
}
