import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

/**
 * Real DSH 0.3 subagent-seam test for D2.
 *
 * It boots the real `astronexus` cloud profile (base + headless + our bundle) with a fake model
 * overlay and a fake gateway service, then lets DSH itself offer the model tools. The model sees
 * the actual catalog and calls `device_delegate`; the real `tool-subagent-device` row resolves
 * the real `@astronexus/dsh-plugin-device-provider`, whose queued task is completed by the fake
 * gateway. That exercises the native subagent manager/tool registration/provider seam end to end
 * without a browser, Docker, a device, or a real LLM.
 *
 * It is opt-in because it needs a DSH 0.3 CLI on the machine:
 *
 *   ASTRO_DSH03_CLI=/path/to/dsh node --test --experimental-strip-types plugin-cloud/tests/subagent-seam.integration.test.js
 */
const dsh03 = process.env.ASTRO_DSH03_CLI;
const enabled = typeof dsh03 === "string" && dsh03.trim() !== "";
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const fixtures = fileURLToPath(new URL("./fixtures/subagent-seam/", import.meta.url));

const NATIVE_CLOUD_TOOLS = [
  "create_goal",
  "get_goal",
  "job_kill",
  "job_list",
  "job_output",
  "list_agents",
  "send_message",
  "subagent",
  "subagent_fork",
  "update_goal",
  "wait_agent",
  "workflow",
];
const LEGACY_ORCHESTRATION_TOOLS = [
  "agent_cancel",
  "agent_delegate",
  "agent_list",
  "agent_status",
];

function toolName(tool) {
  return typeof tool?.name === "string" ? tool.name : tool?.function?.name;
}

function linkDir(target, link) {
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : undefined;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

/** Link the checkout's plugin packages into a temp profile, mirroring the Docker symlink farm. */
function linkProfilePackages(profileDir) {
  const packages = [
    ["@astronexus/dsh-bundle", "plugin-cloud/bundle"],
    ["@astronexus/dsh-domain", "core/packages/domain"],
    ["@astronexus/dsh-plugin-device-provider", "plugin-cloud/device-provider"],
    ["@astronexus/dsh-plugin-gateway", "plugin-cloud/gateway"],
    ["@astronexus/dsh-plugin-memory", "plugin-cloud/memory"],
    ["@astronexus/dsh-plugin-orchestrate", "plugin-cloud/orchestrate"],
    ["@astronexus/dsh-plugin-permission", "plugin-cloud/permission"],
    ["@astronexus/dsh-plugin-reflect", "plugin-cloud/reflect"],
    ["@astronexus/dsh-plugin-session-ops", "plugin-cloud/session-ops"],
    ["@astronexus/dsh-plugin-temporary-key", "plugin-cloud/temporary-key"],
    ["@astronexus/dsh-plugin-identity", "plugin-cloud/identity"],
    ["@astronexus/dsh-plugin-workspace", "plugin-cloud/workspace"],
  ];
  for (const [name, relative] of packages) {
    linkDir(join(repoRoot, relative), join(profileDir, "node_modules", name));
  }
  linkDir(join(fixtures, "fake-gateway"), join(profileDir, "node_modules", "@astro-test/fake-gateway"));
}

test(
  "DSH 0.3 offers native local delegation and only device_delegate across machines",
  {
    skip: enabled
      ? false
      : "set ASTRO_DSH03_CLI to a DSH 0.3 CLI binary to run this real-subagent-seam integration",
    timeout: 120_000,
  },
  async () => {
    const root = join(tmpdir(), `astronexus-d2-seam-${process.pid}-${Date.now()}`);
    const home = join(root, "home");
    const dshHome = join(home, ".dsh");
    const work = join(root, "work");
    const profile = join(dshHome, "profiles", "astronexus");
    const requestLog = join(root, "model-requests.jsonl");
    const taskLog = join(root, "tasks.jsonl");
    let model;
    try {
      mkdirSync(work, { recursive: true });
      cpSync(join(repoRoot, "core/profiles/astronexus"), profile, { recursive: true });
      linkProfilePackages(profile);

      const port = await freePort();
      const patch = join(root, "d2-seam-patch.yml");
      writeFileSync(
        patch,
        [
          "# D2 seam probe: real cloud profile, local fake gateway and fake Anthropic-Messages model.",
          "- id: astronexus-gateway",
          "  disabled: true",
          "- insert:",
          "    - id: astro-test-fake-gateway",
          "      name: '@astro-test/fake-gateway'",
          "    - id: astro-test-device-provider",
          "      name: '@astronexus/dsh-plugin-device-provider'",
          "      config:",
          "        agentId: client1",
          "        providerName: device",
          "        timeoutMs: 5000",
          "        pollMs: 5",
          "        offlineWaitMs: 0",
          "- id: llm-pi-ai",
          "  config:",
          "    providers:",
          "      fake-anthropic:",
          "        displayName: Fake Anthropic",
          "        apiKeyEnv: FAKE_API_KEY",
          "        api: anthropic-messages",
          `        baseURL: http://127.0.0.1:${port}`,
          "        models:",
          "          - id: fake-model",
          "            name: Fake Model",
          "            contextWindow: 100000",
          "            maxTokens: 4096",
          "- id: agent-default-model",
          "  config:",
          "    provider: fake-anthropic",
          "    model: fake-model",
          "",
        ].join("\n"),
      );

      model = spawn(process.execPath, [join(fixtures, "fake-model.mjs")], {
        env: {
          ...process.env,
          FAKE_MODEL_PORT: String(port),
          REQUEST_LOG: requestLog,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let modelStderr = "";
      await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`fake model did not start: ${modelStderr}`)),
          10_000,
        );
        model.stderr.setEncoding("utf8");
        model.stderr.on("data", (chunk) => {
          modelStderr += chunk;
          if (modelStderr.includes("listening")) {
            clearTimeout(timer);
            resolve();
          }
        });
        model.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        model.once("exit", (code) => {
          if (!modelStderr.includes("listening")) {
            clearTimeout(timer);
            reject(new Error(`fake model exited ${code}: ${modelStderr}`));
          }
        });
      });

      const result = spawnSync(
        dsh03,
        ["--profile", "astronexus", "--patch", patch, "--json", "delegate probe"],
        {
          cwd: work,
          env: {
            ...process.env,
            PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`,
            HOME: home,
            DSH_HOME: dshHome,
            FAKE_API_KEY: "test-key",
            SEAM_TASK_LOG: taskLog,
          },
          encoding: "utf8",
          timeout: 90_000,
        },
      );
      assert.equal(
        result.status,
        0,
        `DSH 0.3 headless probe failed (status ${result.status}):\n${result.stderr}\n${result.stdout}`,
      );

      const events = result.stdout
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line));
      const toolCall = events.find((event) => event.type === "tool_call");
      assert.equal(toolCall?.tool, "device_delegate", "the model must be offered the one device tool");
      const toolResult = events.find((event) => event.type === "tool_result");
      assert.equal(toolResult?.status, "completed");
      assert.match(String(toolResult?.result), /started subagent/);
      const final = events.find((event) => event.type === "final");
      assert.equal(final?.reason?.kind, "completed");
      assert.equal(final?.text, "d2-seam-complete");

      const requests = readFileSync(requestLog, "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line));
      assert.ok(requests.length > 0, "the fake model must have been called");
      const tools = new Set(
        requests.flatMap((request) =>
          (Array.isArray(request.tools) ? request.tools : []).map(toolName),
        ),
      );
      for (const tool of NATIVE_CLOUD_TOOLS) {
        assert.equal(tools.has(tool), true, `native cloud tool ${tool} must be in the model catalog`);
      }
      assert.equal(tools.has("device_delegate"), true, "cross-machine delegation stays device_delegate");
      for (const tool of LEGACY_ORCHESTRATION_TOOLS) {
        assert.equal(tools.has(tool), false, `retired ${tool} must not be in the model catalog`);
      }
      assert.deepEqual(
        [...tools].filter((tool) => typeof tool === "string" && tool.startsWith("agent_")),
        [],
        "no legacy agent_* tool may remain in the cloud model catalog",
      );
      assert.deepEqual(
        [...tools].filter(
          (tool) => typeof tool === "string" && tool.startsWith("device_") && tool !== "device_delegate",
        ),
        [],
        "no cloud-side direct device_* tool may be exposed",
      );

      // The real provider's settled result must travel back through the native subagent seam.
      assert.match(JSON.stringify(requests.map((request) => request.messages ?? [])), /seam-ok/);

      const submitted = readFileSync(taskLog, "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line));
      assert.equal(submitted.length, 1, "one model call must queue exactly one task");
      assert.equal(submitted[0].agentId, "client1");
      assert.equal(submitted[0].originSessionId, final.sessionId);
      assert.equal("cwd" in submitted[0], false, "the cloud cwd must not be forwarded to a device");
    } finally {
      if (model !== undefined) model.kill();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
