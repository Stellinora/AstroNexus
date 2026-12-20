import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

/**
 * The real DSH 0.3 gate: a built-in bash call that asks for a wider sandbox must become a cloud
 * permission request through the plugin's `approval/request` answerer. The allow run executes the
 * command; the deny run does not. This needs an image built from this checkout, so it is opt-in:
 *
 *   ASTRO_DSH03_INTEGRATION=1 pnpm run test -- plugin-client/tests/device-approval.integration.test.js
 *
 * The default `pnpm run check` only reports it as skipped.
 */
const enabled = process.env.ASTRO_DSH03_INTEGRATION === "1";
const image = process.env.ASTRO_DSH03_IMAGE ?? "astronexus/dsh:0.3.0-rc.4";
const repoRoot = new URL("../../", import.meta.url).pathname;
const fixtures = new URL("./fixtures/device-approval/", import.meta.url).pathname;

test(
  "DSH 0.3 built-in bash escalation is gated through the device permission bridge",
  {
    skip: enabled
      ? false
      : "set ASTRO_DSH03_INTEGRATION=1 and build the DSH 0.3 image to run this integration",
    timeout: 300_000,
  },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "astronexus-device-approval-"));
    try {
      chmodSync(dir, 0o777);
      cpSync(fixtures, dir, { recursive: true });
      try {
        execFileSync("docker", ["image", "inspect", image], { stdio: "ignore" });
      } catch {
        throw new Error(`missing Docker image ${image}; build it with infra/docker/compose.yml or set ASTRO_DSH03_IMAGE`);
      }
      execFileSync(
        "docker",
        [
          "run",
          "--rm",
          "--entrypoint",
          "bash",
          "-v",
          `${dir}:/tmp/it`,
          "-v",
          `${repoRoot}:/repo:ro`,
          image,
          "/tmp/it/run.sh",
        ],
        { encoding: "utf8", timeout: 280_000, stdio: ["ignore", "pipe", "pipe"] },
      );

      const allowApproved = readFileSync(join(dir, "allow-approved.txt"), "utf8").trim();
      const denyApproved = readFileSync(join(dir, "deny-approved.txt"), "utf8").trim();
      assert.equal(allowApproved, "yes", "an allowed built-in escalation must execute the command");
      assert.equal(denyApproved, "no", "a denied built-in escalation must not execute the command");
      assert.equal(readFileSync(join(dir, "allow.exit"), "utf8").trim(), "0");
      assert.equal(readFileSync(join(dir, "deny.exit"), "utf8").trim(), "0");

      const allowCalls = readFileSync(join(dir, "bridge-calls-allow.jsonl"), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      const authorize = allowCalls.find((call) => call.action === "permission.authorize");
      assert.ok(authorize, "the built-in bash escalation must authorize through the bridge");
      assert.equal(authorize.authorized, true);
      assert.equal(authorize.body.capability, "bash");
      assert.equal(authorize.body.requested, "single");
      assert.equal(authorize.body.callId, "toolu_it_1");
      assert.deepEqual(authorize.body.scope, { cwd: "/tmp/work" });
      assert.ok(allowCalls.some((call) => call.action === "permission.wait"));

      const allowRequests = readFileSync(join(dir, "model-requests-allow.jsonl"), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      const main = allowRequests.find((request) =>
        Array.isArray(request.tools) && request.tools.some((tool) => tool?.name === "permission_ask"),
      );
      assert.ok(main, "the worker must expose the explicit device permission tools");
      assert.ok(
        main.tools.some((tool) => tool?.name === "permission_end"),
        "the worker must expose permission_end",
      );
      const prompt = JSON.stringify(main.messages ?? []);
      assert.match(prompt, /grant-obligation/, "paragraph obligations must be injected from permission.context");
      assert.match(prompt, /permission_end/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
