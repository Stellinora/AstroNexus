import assert from "node:assert/strict";
import { test } from "node:test";

import {
  knownToolNames,
  toolOwnership,
  unclassifiedToolNames,
} from "../policy/tool-ownership.ts";

test("tool ownership separates workspace, identity, both and shared tools", () => {
  assert.equal(toolOwnership("bash"), "workspace");
  assert.equal(toolOwnership("read"), "workspace");
  assert.equal(toolOwnership("device_delegate"), "workspace");
  assert.equal(toolOwnership("workspace_create"), "workspace");
  assert.equal(toolOwnership("client_update"), "workspace");
  assert.equal(toolOwnership("memory_search"), "identity");
  assert.equal(toolOwnership("experience_remember"), "identity");
  assert.equal(toolOwnership("episode_forget"), "identity");
  assert.equal(toolOwnership("domain_session_create"), "identity");
  assert.equal(toolOwnership("schedule_create"), "both");
  assert.equal(toolOwnership("schedule_view"), "both");
  assert.equal(toolOwnership("ask_user_question"), "shared");
  assert.equal(toolOwnership("model_select"), "shared");
  assert.equal(toolOwnership("skill"), "shared");
  assert.equal(toolOwnership("plan"), "shared");
  assert.equal(toolOwnership("cua_run_code"), "workspace");
  assert.equal(toolOwnership("enter_worktree"), "workspace");
  assert.equal(toolOwnership("device_delegate_wsl"), "workspace");
  assert.equal(toolOwnership("device_delegate_device_10638a58_57fa_4e7c_979d_614f37ff3bc5"), "workspace");
});

test("unknown, empty and non-string tools are unclassified and fail closed", () => {
  assert.equal(toolOwnership("future_tool"), undefined);
  assert.equal(toolOwnership(""), undefined);
  assert.equal(toolOwnership("   "), undefined);
  assert.equal(toolOwnership(undefined), undefined);
  assert.equal(toolOwnership(null), undefined);
  assert.equal(toolOwnership(42), undefined);
});

test("unclassified names are deduplicated and sorted for startup audits", () => {
  assert.deepEqual(
    unclassifiedToolNames([
      "bash",
      "zeta_new",
      "memory_search",
      "alpha_new",
      "zeta_new",
      "schedule_create",
    ]),
    ["alpha_new", "zeta_new"],
  );
  assert.equal(new Set(knownToolNames()).size, knownToolNames().length);
  assert.equal(knownToolNames().includes("bash"), true);
  assert.equal(knownToolNames().includes("memory_search"), true);
  assert.equal(knownToolNames().includes("schedule_create"), true);
  assert.equal(knownToolNames().includes("ask_user_question"), true);
});
