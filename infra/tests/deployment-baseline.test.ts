import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const docker = (name: string) => readFileSync(new URL(`../docker/${name}`, import.meta.url), "utf8");
const redactorPath = fileURLToPath(new URL("../docker/log-redactor.mjs", import.meta.url));
const supervisorPath = fileURLToPath(new URL("../docker/log-supervisor.mjs", import.meta.url));

/**
 * B6/B7 deployment baseline. These files are the only tracked deployment templates; the
 * production path must not silently fall back to a local build, a mutable tag, an inline
 * provider key, or an all-interfaces port. The checks are intentionally about presence of the
 * fail-closed shape, not about documenting a particular live host.
 */
test("production compose requires an explicit immutable image and exposes no credential literal", () => {
  const compose = docker("compose.prod.yml");
  assert.match(compose, /image: \$\{ASTRO_IMAGE:\?/);
  assert.equal(/\bbuild:\s/.test(compose), false, "production compose must not build a local image");
  assert.equal(/OPENCODE_API_KEY\s*:/.test(compose), false, "provider key belongs in env_file, not compose");
  assert.equal(/DEEPSEEK_API_KEY/.test(compose), false, "the old DeepSeek key is not part of the default route");
  assert.match(compose, /DSH_BIND_ADDR:-127\.0\.0\.1/);
  assert.match(compose, /\/home\/dsh\/\.dsh/);
  assert.match(compose, /read_only: true/);
  assert.match(compose, /max-size:/);
  assert.match(compose, /max-file:/);
  assert.match(compose, /healthcheck:/);
});

test("the public env example points at GHCR and contains placeholders only", () => {
  const env = docker(".env.example");
  assert.match(env, /ASTRO_IMAGE=ghcr\.io\/stellinora\/astronexus-dsh:/);
  assert.equal(/ASTRO_IMAGE=[^\n]*:latest\b/.test(env), false, "formal images are immutable tags, not latest");
  assert.equal(/\bsk-[A-Za-z0-9]{8,}/.test(env), false);
  assert.match(env, /DSH_BIND_ADDR=127\.0\.0\.1/);
});

test("the provider-key example is cloud-only and placeholder-only", () => {
  const dshEnv = docker("dsh.env.example");
  assert.match(dshEnv, /OPENCODE_API_KEY=REPLACE_WITH_CLOUD_PROVIDER_KEY/);
  assert.equal(/DEEPSEEK_API_KEY\s*=/.test(dshEnv), false);
  assert.equal(/\bsk-[A-Za-z0-9]{8,}/.test(dshEnv), false);
  assert.match(dshEnv, /^OPENCODE_API_KEY=REPLACE_WITH_CLOUD_PROVIDER_KEY$/m);
});

test("the cloud workspace plugin stores trust metadata in the mounted DSH_HOME", () => {
  const patch = readFileSync(
    new URL("../../plugin-cloud/workspace/cordis.patch.yml", import.meta.url),
    "utf8",
  );
  assert.match(patch, /storeRoot:\s*\/home\/dsh\/\.dsh\/workspaces/);
  assert.equal(/storeRoot:\s*\/workspaces\s*$/m.test(patch), false);
});

test("the frozen DSH cwd pass-through patch is registered for device delegation", () => {
  const patch = readFileSync(
    new URL("../../core/patches/0001-tool-subagent-cwd.patch", import.meta.url),
    "utf8",
  );
  const registry = readFileSync(
    new URL("../../core/patches/README.md", import.meta.url),
    "utf8",
  );
  assert.match(registry, /0001-tool-subagent-cwd\.patch/);
  assert.match(patch, /capabilities\.cwd === true/);
  assert.match(patch, /cwd === undefined \? \{\} : \{ cwd \}/);
  const provider = readFileSync(
    new URL("../../plugin-cloud/device-provider/index.js", import.meta.url),
    "utf8",
  );
  assert.match(provider, /capabilities:\s*\{[\s\S]*\bcwd:\s*true\b/);
});

test("the frozen permission-preset lock closes the user switch entry points", () => {
  const patch = readFileSync(
    new URL("../../core/patches/0010-lock-permission-presets.patch", import.meta.url),
    "utf8",
  );
  const registry = readFileSync(
    new URL("../../core/patches/README.md", import.meta.url),
    "utf8",
  );
  assert.match(registry, /\| `0010-lock-permission-presets\.patch` \| `0\.3\.0-rc\.4` \|/);
  assert.match(patch, /permission presets are managed by this deployment/);
  assert.match(patch, /setPreset\(_request: PermissionPresetSetRequest\)/);
  assert.match(patch, /b\/node_modules\/@deepseek-ai\/dsh-permission-presets\/lib\/index\.js/);
  assert.match(patch, /throw new RemoteError\('gateway\/bad-request', 'permission presets are managed by this deployment', \{\}\)/);
  assert.match(patch, /-\s+ctx\.inject\(\['commands'\], \(commandCtx\) => \{/);
  assert.match(patch, /-\s+commandCtx\.commands\.register\(\{/);
});

test("the frozen permission-preset switch leaves approval policy untouched", () => {
  const patch = readFileSync(
    new URL("../../core/patches/0005-decouple-approval-from-preset.patch", import.meta.url),
    "utf8",
  );
  const registry = readFileSync(
    new URL("../../core/patches/README.md", import.meta.url),
    "utf8",
  );
  assert.match(registry, /0005-decouple-approval-from-preset\.patch/);
  assert.match(patch, /b\/node_modules\/@deepseek-ai\/dsh-permission-presets\/lib\/index\.js/);
  const added = patch
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .join("\n");
  const removed = patch
    .split("\n")
    .filter((line) => line.startsWith("-") && !line.startsWith("---"))
    .join("\n");
  // The interactive switch drops every approval write; initial seeding keeps its two-knob write.
  assert.match(removed, /setApproval\(spec\.approval\)/);
  assert.match(removed, /this\.ctx\.approval\.setPolicy\(agent, policy\)/);
  assert.match(removed, /setApprovalPolicy\(session, policy\)/);
  assert.equal(/setApprovalPolicy/.test(added), false);
  assert.match(added, /this\.apply\(agent\.session, name\);/);
  assert.match(added, /this\.apply\(session, request\.preset\);/);
  assert.equal(/setApproval\(/.test(added), false);
});

test("the frozen session-delete patch implements delete on the command controller it calls", () => {
  const patch = readFileSync(
    new URL("../../core/patches/0003-session-delete.patch", import.meta.url),
    "utf8",
  );
  // The outer SessionController calls `this.commands.delete` in both the compiled lib and
  // src hunks. The implementation must live in SessionCommandController (whose cancel method
  // returns `{ accepted: true }`), not in ApiSessionAgentController, which has no command
  // delete method and previously caused `this.commands.delete is not a function` at runtime.
  const delegations = patch
    .split("\n")
    .filter((line) => /return this\.(agents|commands)\.delete\(request, signal\)/.test(line));
  assert.equal(delegations.length, 2);
  for (const line of delegations) assert.match(line, /return this\.commands\.delete\(request, signal\)/);
  assert.equal(/return this\.agents\.delete\(request, signal\)/.test(patch), false);
  assert.match(patch, /async delete\(request, signal\) \{/);
  const libSection = patch.slice(0, patch.indexOf("\n--- a/", 1));
  const cancelIndex = libSection.indexOf('agent.cancel({ kind: "user" }, { keepInbox: true });');
  const deleteIndex = libSection.indexOf("async delete(request, signal) {");
  assert.ok(cancelIndex >= 0 && deleteIndex > cancelIndex, "compiled delete must follow the command controller's cancel");
});

test("the Web UI closeout patch and UI plugin keep the composer native and move custom UI to the session panel", () => {
  const patch = readFileSync(
    new URL("../../core/patches/0006-webui-advanced-title.patch", import.meta.url),
    "utf8",
  );
  const registry = readFileSync(
    new URL("../../core/patches/README.md", import.meta.url),
    "utf8",
  );
  const client = readFileSync(
    new URL("../../plugin-cloud/ui/lib/client.js", import.meta.url),
    "utf8",
  );
  assert.match(registry, /0006-webui-advanced-title\.patch/);
  assert.match(patch, /conversation\.views/);
  assert.match(patch, /target:"sessionHeader"/);
  assert.match(patch, /conversationInstance\.actions\.setView/);
  assert.match(patch, /hasEntryActions=false/);
  assert.match(patch, /visibleTabs\.length>1/);
  assert.match(patch, /SessionTitleEditor/);
  assert.match(patch, /sessions\.using\(sessionId/);
  assert.match(patch, /agent-bridge/);
  assert.equal(patch.includes('region!=="conversation"'), false);
  assert.equal(patch.includes('session.moreViews":`高级`'), false);
  assert.equal(client.includes('name: "conversation.composer.dock"'), false);
  assert.equal(client.includes('sidebar.brand.mark'), false);
  assert.match(client, /name: "conversation\.session\.panel\.section"/);
  assert.match(client, /id: "astronexus-permissions"/);
  assert.match(client, /order: 300/);
  assert.match(client, /astronexus-perm-root--panel/);
});

test("runtime brand config exposes configurable icons through anonymous routes", () => {
  const brand = JSON.parse(
    readFileSync(new URL("../../core/brand/brand.json", import.meta.url), "utf8"),
  );
  for (const key of [
    "name",
    "title",
    "notificationTitle",
    "mark",
    "markDark",
    "favicon",
    "faviconDark",
    "appleTouchIcon",
    "manifest",
  ]) {
    assert.equal(typeof brand[key], "string", `brand.json.${key} must be a string`);
  }
  const host = readFileSync(
    new URL("../../plugin-cloud/theme/lib/index.js", import.meta.url),
    "utf8",
  );
  assert.match(host, /\/_astronexus\/brand/);
  assert.match(host, /ASTRONEXUS_BRAND_DIR/);
  assert.match(host, /createBrandHandler/);
  assert.match(host, /createBrandRedirectHandler/);
  assert.match(host, /auth: "anonymous"/);
  const client = readFileSync(
    new URL("../../plugin-cloud/theme/lib/client.js", import.meta.url),
    "utf8",
  );
  assert.match(client, /BRAND_DEFAULTS/);
  assert.match(client, /loadBrand/);
  assert.match(client, /astronexus-brand-mark/);
  const ui = readFileSync(
    new URL("../../plugin-cloud/ui/lib/client.js", import.meta.url),
    "utf8",
  );
  assert.match(ui, /permissionNotificationTitle/);
  assert.match(ui, /loadPermissionNotificationTitle/);
});

test("0007 registers the astronexus mode session event for durable mode state", () => {
  const patch = readFileSync(
    new URL("../../core/patches/0007-session-mode-event.patch", import.meta.url),
    "utf8",
  );
  const registry = readFileSync(
    new URL("../../core/patches/README.md", import.meta.url),
    "utf8",
  );
  assert.match(registry, /0007-session-mode-event\.patch/);
  assert.match(patch, /astronexus\/mode/);
  assert.match(patch, /dsh-session\/src\/known-event-types\.ts/);
  assert.match(patch, /dsh-session\/lib\/index\.js/);
  assert.match(patch, /KNOWN_SESSION_EVENT_TYPES/);
});

/**
 * Locate an installed DSH 0.3.0-rc.4 tree for the real patch dry-run. The repository only
 * vendors the `dsh` launcher tarball, while these patches touch its dependency packages; CI
 * can point `DSH_FROZEN_TREE` at a clean global install (the directory holding `node_modules`).
 */
function findFrozenRc4Tree(): string | undefined {
  const candidates = [process.env.DSH_FROZEN_TREE, process.env.DSH_RC4_TREE].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  for (const candidate of candidates) {
    for (const root of [candidate, join(candidate, "..")]) {
      const manifest = join(root, "node_modules", "@deepseek-ai", "dsh-schedule", "package.json");
      if (!existsSync(manifest)) continue;
      const version = (JSON.parse(readFileSync(manifest, "utf8")) as { version?: string }).version;
      if (version === "0.3.0-rc.4") return root;
    }
  }
  return undefined;
}

const frozenRc4Tree = findFrozenRc4Tree();

test("0008 pre-binds ordinary fork children to the source session's identity domain", () => {
  const patch = readFileSync(
    new URL("../../core/patches/0008-session-fork-domain.patch", import.meta.url),
    "utf8",
  );
  const registry = readFileSync(
    new URL("../../core/patches/README.md", import.meta.url),
    "utf8",
  );
  assert.match(registry, /\| `0008-session-fork-domain\.patch` \| `0\.3\.0-rc\.4` \|/);
  assert.match(patch, /dsh-api-session-controller\/src\/commands\.ts/);
  assert.match(patch, /dsh-api-session-controller\/lib\/index\.js/);
  const added = patch
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .join("\n");
  // Both the TypeScript source and the compiled lib call the optional domain service.
  assert.match(added, /this\.ctx\.get\('astronexusDomains'\)\?\.inheritFork\(childId, request\.sessionId\)/);
  assert.match(added, /this\.ctx\.get\("astronexusDomains"\)\?\.inheritFork\(childId, request\.sessionId\)/);
  // Ordinary forks omit `parentSession`; the seam must not be limited to side conversations.
  assert.equal(/request\.origin === ['"]side['"]/.test(added), false);
  // The service stays optional: no new hard inject and no dependency on an existing binding.
  assert.equal(/inject\s*=/.test(added), false);
  const sourceHunk = patch.slice(
    0,
    patch.indexOf("--- a/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js"),
  );
  assert.ok(
    sourceHunk.indexOf("inheritFork(childId, request.sessionId)") <
      sourceHunk.indexOf("source.data.fork(childId"),
    "the child must be pre-bound before the fork creates it",
  );
});

test("0009 binds schedule tasks and pre-binds schedule-created sessions by domain", () => {
  const patch = readFileSync(
    new URL("../../core/patches/0009-schedule-domain.patch", import.meta.url),
    "utf8",
  );
  const registry = readFileSync(
    new URL("../../core/patches/README.md", import.meta.url),
    "utf8",
  );
  assert.match(registry, /\| `0009-schedule-domain\.patch` \| `0\.3\.0-rc\.4` \|/);
  for (const path of [
    "dsh-schedule/src/index.ts",
    "dsh-schedule/src/runtime.ts",
    "dsh-schedule/lib/index.js",
    "dsh-schedule/lib/types/index.d.ts",
  ]) {
    assert.match(patch, new RegExp(path.replaceAll("/", "\\/")));
  }
  const added = patch
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .join("\n");
  // Create and edit both capture the task's domain through the optional service.
  assert.match(added, /domains\.bindSchedule\(scheduleId, actorSessionId, domainId\)/);
  assert.match(added, /this\.bindTaskDomain\(id, actorSessionId, target\)/);
  assert.match(added, /this\.bindTaskDomain\(request\.id, actorSessionId, effectiveTarget\)/);
  assert.match(added, /typeof domains\.bindSchedule !== ['"]function['"]/);
  assert.match(added, /if \(domains === undefined\) return/);
  // `new`/`new_once` creation pre-binds through the schedule seam and fails closed when missing.
  assert.match(added, /domains\.inheritSchedule\(sessionId, task\.record\.id\)/);
  assert.match(added, /typeof domains\.inheritSchedule !== ['"]function['"]/);
  assert.match(added, /if \(domains !== undefined\)/);
  // The patched service advertises the capability for the identity plugin's schedule guard.
  assert.match(added, /supportsSessionDomainInheritance/);
  assert.match(patch, /readonly supportsSessionDomainInheritance: boolean;/);
  assert.match(patch, /supportsSessionDomainInheritance = true/);
  const sourceRuntime = patch.slice(
    patch.indexOf("--- a/node_modules/@deepseek-ai/dsh-schedule/src/runtime.ts"),
    patch.indexOf("--- a/node_modules/@deepseek-ai/dsh-schedule/lib/index.js"),
  );
  assert.ok(
    sourceRuntime.indexOf("inheritSchedule(sessionId, task.record.id)") <
      sourceRuntime.indexOf("agent ??= await this.createAgent(sessionId, target.create)"),
    "the Session must be pre-bound before the schedule creates it",
  );
  const addedRuntime = sourceRuntime
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .join("\n");
  assert.equal(
    /target\.kind === ['"]session['"]/.test(addedRuntime),
    false,
    "a session target must keep using that target session's binding",
  );
});

test("the frozen permission-preset lock applies after 0005 to a DSH 0.3.0-rc.4 tree when one is available", { skip: frozenRc4Tree === undefined ? "set DSH_FROZEN_TREE to an installed DSH 0.3.0-rc.4 tree" : false }, () => {
  if (spawnSync("patch", ["--version"], { stdio: "ignore" }).status !== 0) return;
  const tmp = mkdtempSync(join(tmpdir(), "astro-dsh-preset-lock-"));
  try {
    const patchRoot = frozenRc4Tree as string;
    for (const name of ["0005-decouple-approval-from-preset.patch", "0010-lock-permission-presets.patch"]) {
      const patchPath = fileURLToPath(new URL(`../../core/patches/${name}`, import.meta.url));
      const patch = readFileSync(patchPath, "utf8");
      for (const match of patch.matchAll(/^--- a\/(.+)$/gm)) {
        const relative = match[1];
        if (relative === undefined) continue;
        const source = join(patchRoot, relative);
        assert.ok(existsSync(source), `${relative} must exist in the frozen tree`);
        const target = join(tmp, relative);
        // The second patch edits the same files the first patch already changed; never
        // overwrite an earlier patch's result with the pristine frozen copy.
        if (existsSync(target)) continue;
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, readFileSync(source));
      }
      const result = spawnSync("patch", ["-p1", "-i", patchPath], { cwd: tmp, encoding: "utf8" });
      assert.equal(result.status, 0, `${name} must apply cleanly: ${result.stdout}${result.stderr}`);
    }
    const lib = readFileSync(
      join(tmp, "node_modules/@deepseek-ai/dsh-permission-presets/lib/index.js"),
      "utf8",
    );
    assert.equal(lib.includes("commandCtx.commands.register"), false, "/permission must not be registered");
    assert.match(lib, /permission presets are managed by this deployment/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test(
  "the 0008 and 0009 patches apply cleanly to a DSH 0.3.0-rc.4 tree when one is available",
  { skip: frozenRc4Tree === undefined ? "set DSH_FROZEN_TREE to an installed DSH 0.3.0-rc.4 tree" : false },
  (t) => {
    if (spawnSync("patch", ["--version"], { stdio: "ignore" }).status !== 0) {
      t.skip("the patch command is not installed");
      return;
    }
    const tmp = mkdtempSync(join(tmpdir(), "astro-dsh-patch-"));
    try {
      const patchRoot = frozenRc4Tree as string;
      for (const name of ["0008-session-fork-domain.patch", "0009-schedule-domain.patch"]) {
        const patchPath = fileURLToPath(
          new URL(`../../core/patches/${name}`, import.meta.url),
        );
        const patch = readFileSync(patchPath, "utf8");
        for (const match of patch.matchAll(/^--- a\/(.+)$/gm)) {
          const relative = match[1];
          if (relative === undefined) continue;
          const source = join(patchRoot, relative);
          assert.ok(existsSync(source), `${relative} must exist in the frozen tree`);
          const target = join(tmp, relative);
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, readFileSync(source));
        }
        const result = spawnSync("patch", ["-p1", "--dry-run", "-i", patchPath], {
          cwd: tmp,
          encoding: "utf8",
        });
        assert.equal(result.status, 0, `${name} must apply cleanly: ${result.stdout}${result.stderr}`);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  },
);

test("private deployment files are ignored while examples stay visible", () => {
  const ignore = readFileSync(new URL("../../.gitignore", import.meta.url), "utf8");
  for (const path of ["infra/docker/dsh.env", "infra/docker/cordis.patch.yml", "infra/docker/backups/"]) {
    assert.ok(ignore.includes(path), `${path} must stay out of git`);
  }
  assert.equal(ignore.includes("infra/docker/.env.example"), false);
  assert.equal(ignore.includes("infra/docker/dsh.env.example"), false);
});

test("backup/restore scripts enforce the credential and overwrite boundaries", () => {
  const backup = docker("backup.sh");
  const restore = docker("restore.sh");
  for (const excluded of ["cordis.patch.yml", ".credentials", "*.key", "*.pem"]) {
    assert.ok(backup.includes(excluded), `backup must exclude ${excluded}`);
  }
  assert.match(backup, /read-only/, "the source volume is mounted read-only");
  assert.match(restore, /目标卷.*非空|非空/, "restore must refuse a non-empty target");
  assert.match(restore, /\.credentials|\.key|\.pem/, "restore must refuse credential files in an archive");
  assert.match(backup, /umask 077/);
  assert.match(restore, /umask 077/);

  // M1: DSH's own $DSH_HOME/.env (API key/proxy settings) and profile-level cordis.patch.yml
  // are not in the old top-level-only lists. Only the volume root is treated as DSH's env file,
  // so ordinary profile config (cordis.yml), sessions, memory.db and note-like env files stay.
  // The root .env.* rule intentionally also skips a root .env.example (an example, not runtime
  // config); host/repo compose examples are outside the volume and unaffected.
  assert.match(backup, /--exclude="cordis\.patch\.yml"/);
  assert.match(backup, /--exclude=\.\/\.env(?:\s|\\)/);
  assert.match(backup, /--exclude="\.\/\.env\.\*"/);
  assert.equal(/--exclude[^\n]*cordis\.yml/.test(backup), false, "profile cordis.yml is not a secret");
  // The credential regex runs on the normalized member list (repeated leading ./ and
  // duplicate slashes removed); the N1 behavior test below uses a valid manifest.
  assert.match(restore, /NORMALIZED="\$\(mktemp\)"/);
  assert.match(restore, /while \(substr\(p,1,2\) == "\.\/"\) p=substr\(p,3\)/);
  const restorePattern = restore.match(/grep -Eq '([^']+)' "\$NORMALIZED"/)?.[1];
  assert.ok(restorePattern, "restore must keep a normalized archive-member check");
  const restoreCheck = new RegExp(restorePattern);
  for (const member of [
    "profiles/astronexus/cordis.yml",
    "profiles/astronexus/.env",
    "sessions/example.bin",
    "memory/memory.db",
    "notes.env",
    "dsh.env",
  ]) {
    assert.equal(restoreCheck.test(member), false, `${member} is ordinary data and must remain restorable`);
  }
  for (const member of [
    ".env",
    ".env.local",
    "cordis.patch.yml",
    "profiles/astronexus/cordis.patch.yml",
    ".credentials.yaml",
  ]) {
    assert.equal(restoreCheck.test(member), true, `${member} must be rejected by restore`);
  }
  // The host-side compose .env/dsh.env files are not volume members: only the DSH-written
  // $DSH_HOME/.env is excluded, and neither compose template bind-mounts it into DSH_HOME.
  const compose = docker("compose.prod.yml");
  assert.match(compose, /path: \$\{DSH_ENV_FILE:-\.\/dsh\.env\}/);
  assert.equal(/target:\s*\/home\/dsh\/\.dsh\/\.env\b/.test(compose), false);
});

const canRunPosixScripts =
  process.platform !== "win32" &&
  spawnSync("bash", ["-c", "command -v tar >/dev/null"], { stdio: "ignore" }).status === 0;

const backupScript = fileURLToPath(new URL("../docker/backup.sh", import.meta.url));
const restoreScript = fileURLToPath(new URL("../docker/restore.sh", import.meta.url));

function fakeDocker(dir: string, body: string): string {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const docker = join(bin, "docker");
  writeFileSync(docker, `#!/bin/sh\n${body}\n`);
  chmodSync(docker, 0o755);
  return bin;
}

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/**
 * A Docker stand-in for running the embedded helper scripts on the test host.
 *
 * It records every invocation, pretends the named volume exists and is idle, and for
 * `docker run` rewrites the container's /source, /out, /target and /backup paths to
 * test-owned directories before executing the `-c` script with the local shell. That lets
 * the tests exercise the real backup/restore script bodies without a Docker daemon; the
 * source tree is made read-only with chmod to model the read-only volume mount.
 */
function containerDocker(dir: string): { bin: string; log: string } {
  const bin = join(dir, "container-bin");
  mkdirSync(bin, { recursive: true });
  const log = join(dir, "docker.log");
  const implementation = join(dir, "fake-container-docker.mjs");
  writeFileSync(
    implementation,
    [
      'import { appendFileSync } from "node:fs";',
      'import { spawnSync } from "node:child_process";',
      "const args = process.argv.slice(2);",
      'appendFileSync(process.env.FAKE_DOCKER_LOG, `docker ${args.join(" ")}\\n`);',
      'if (args[0] === "volume" || args[0] === "ps") process.exit(0);',
      'if (args[0] !== "run") process.exit(0);',
      "let script = null;",
      "const env = { ...process.env };",
      "for (let index = 1; index < args.length; index += 1) {",
      "  const arg = args[index];",
      '  if (arg === "--rm") continue;',
      '  if (arg === "--user" || arg === "--entrypoint") { index += 1; continue; }',
      '  if (arg === "-e") {',
      "    const raw = args[++index];",
      "    const eq = raw.indexOf(\"=\");",
      '    if (eq === -1) env[raw] = "";',
      "    else env[raw.slice(0, eq)] = raw.slice(eq + 1);",
      "    continue;",
      "  }",
      '  if (arg === "-v") { index += 1; continue; }',
      '  if (arg === "-c") { script = args[++index]; continue; }',
      "}",
      "if (!script) process.exit(2);",
      'if (process.env.FAKE_SKIP_CHOWN === "1") {',
      '  script = script.split("chown -R 10001:10001 /target").join(":");',
      "}",
      "const replacements = [",
      '  ["/source", process.env.FAKE_BACKUP_SOURCE_DIR],',
      '  ["/out", process.env.FAKE_BACKUP_OUT_DIR],',
      '  ["/target", process.env.FAKE_RESTORE_TARGET_DIR],',
      '  ["/backup", process.env.FAKE_RESTORE_ARCHIVE_DIR],',
      '  ["/tmp/astronexus-backup", process.env.FAKE_BACKUP_WORK_DIR],',
      "];",
      "for (const [from, to] of replacements) {",
      "  if (to) script = script.split(from).join(to);",
      "}",
      'const result = spawnSync("sh", ["-c", script], { env, stdio: "inherit" });',
      "process.exit(result.status ?? 1);",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(bin, "docker"),
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(implementation)} "$@"\n`,
  );
  chmodSync(join(bin, "docker"), 0o755);
  return { bin, log };
}

function setTreeMode(root: string, fileMode: number, directoryMode: number): void {
  const walk = (path: string) => {
    if (statSync(path).isDirectory()) {
      for (const entry of readdirSync(path)) walk(join(path, entry));
      chmodSync(path, directoryMode);
    } else {
      chmodSync(path, fileMode);
    }
  };
  walk(root);
}

function seedWalVolume(volume: string): void {
  mkdirSync(join(volume, "memory"), { recursive: true });
  mkdirSync(join(volume, "sessions"), { recursive: true });
  mkdirSync(join(volume, "profiles", "astronexus"), { recursive: true });
  writeFileSync(join(volume, "sessions", "conversation.jsonl"), '{"role":"user"}\n');
  writeFileSync(join(volume, "profiles", "astronexus", ".env"), "PROFILE_SETTING=keep\n");
  writeFileSync(join(volume, "profiles", "astronexus", "cordis.yml"), "[]\n");
  writeFileSync(join(volume, ".env"), "DEEPSEEK_API_KEY=must-not-backup\n");
  writeFileSync(join(volume, ".env.local"), "LOCAL=must-not-backup\n");
  writeFileSync(join(volume, "cordis.patch.yml"), "[]\n");
  writeFileSync(join(volume, "profiles", "astronexus", "cordis.patch.yml"), "[]\n");
  writeFileSync(join(volume, ".credentials.yaml"), "secret\n");
  writeFileSync(join(volume, "server.key"), "secret\n");
  writeFileSync(join(volume, "cert.pem"), "secret\n");
  // The infra tests may not import node:sqlite directly (dependency guard keeps SQLite in the
  // domain layer), so seed the fixture in a child process. Kill it without closing the DB so
  // rows committed only to the WAL remain uncheckpointed, like a stopped WAL-mode volume.
  const seeded = spawnSync(
    process.execPath,
    [
      "-e",
      [
        'const { DatabaseSync } = require("node:sqlite");',
        "const db = new DatabaseSync(process.argv[1]);",
        'db.exec("PRAGMA journal_mode = WAL;");',
        'db.exec("PRAGMA wal_autocheckpoint = 0;");',
        'db.exec("CREATE TABLE snapshot_probe (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);");',
        'const insert = db.prepare("INSERT INTO snapshot_probe (id, payload) VALUES (?, ?)");',
        'for (let index = 0; index < 25; index += 1) insert.run(index, `row-${index}`);',
        'process.kill(process.pid, "SIGKILL");',
      ].join("\n"),
      join(volume, "memory", "memory.db"),
    ],
    { encoding: "utf8" },
  );
  assert.equal(seeded.signal, "SIGKILL", `WAL fixture seeding failed: ${seeded.stderr}`);
}

function sqliteReport(dbPath: string, sql: string): { integrity: string[]; rows: Array<Record<string, unknown>> } {
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      [
        'const { DatabaseSync } = require("node:sqlite");',
        "const db = new DatabaseSync(process.argv[1]);",
        'const integrity = db.prepare("PRAGMA integrity_check").all().map((row) => row.integrity_check);',
        "const rows = db.prepare(process.argv[2]).all();",
        "db.close();",
        "process.stdout.write(JSON.stringify({ integrity, rows }));",
      ].join("\n"),
      dbPath,
      sql,
    ],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, `SQLite probe failed: ${result.stderr}`);
  return JSON.parse(result.stdout) as { integrity: string[]; rows: Array<Record<string, unknown>> };
}

test("M1 restore refuses .env and profile-level cordis.patch.yml without invoking Docker", { skip: !canRunPosixScripts }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-m1-restore-"));
  try {
    const bin = fakeDocker(tmp, "exit 0");
    for (const [label, member, content] of [
      ["root-env", "./.env", "API_KEY=placeholder\n"],
      ["profile-patch", "./profiles/astronexus/cordis.patch.yml", "[]\n"],
    ] as const) {
      const src = join(tmp, label);
      mkdirSync(join(src, "profiles", "astronexus"), { recursive: true });
      writeFileSync(join(src, member), content);
      const archive = join(tmp, `${label}.tar.gz`);
      const tar = spawnSync("tar", ["-C", src, "-czf", archive, member], { encoding: "utf8" });
      assert.equal(tar.status, 0, tar.stderr);
      const run = spawnSync("bash", [restoreScript, archive], {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          ASTRO_IMAGE: "unused",
          DSH_HOME_VOLUME: "unused",
        },
        encoding: "utf8",
      });
      assert.notEqual(run.status, 0, `${label} must be refused before Docker runs`);
      assert.match(run.stderr, /拒绝恢复/);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("M1 restore rejects repeated ./ root .env names even with a valid manifest", { skip: !canRunPosixScripts }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-m1-restore-normalized-"));
  try {
    const log = join(tmp, "docker.log");
    const bin = fakeDocker(
      tmp,
      [
        'printf "%s\\n" "$*" >> "$FAKE_DOCKER_LOG"',
        "exit 0",
      ].join("\n"),
    );
    for (const [label, member] of [
      ["root-env-repeated-dot", "././.env"],
      ["root-env-double-slash", ".//.env"],
      ["root-env-local-repeated-dot", "././.env.local"],
      ["root-env-local-double-slash", ".//.env.local"],
    ] as const) {
      const src = join(tmp, `${label}-src`);
      mkdirSync(src, { recursive: true });
      writeFileSync(join(src, "MANIFEST"), "format=astronexus-dsh-home-backup-v1\n");
      writeFileSync(join(src, member), "API_KEY=placeholder\n");
      const archive = join(tmp, `${label}.tar.gz`);
      const tar = spawnSync("tar", ["-C", src, "-czf", archive, "./MANIFEST", member], { encoding: "utf8" });
      assert.equal(tar.status, 0, tar.stderr);
      const run = spawnSync("bash", [restoreScript, archive], {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          ASTRO_IMAGE: "unused",
          DSH_HOME_VOLUME: "unused",
          FAKE_DOCKER_LOG: log,
        },
        encoding: "utf8",
      });
      assert.notEqual(run.status, 0, `${label} must be refused before Docker runs`);
      assert.match(run.stderr, /拒绝恢复/);
      assert.equal(existsSync(log), false, `${label} must not invoke Docker`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("M2 backup refuses an in-use DSH_HOME volume and never starts a helper or stops the writer", { skip: !canRunPosixScripts }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-m2-backup-"));
  try {
    const log = join(tmp, "docker.log");
    const bin = fakeDocker(
      tmp,
      [
        'printf "%s\\n" "$*" >> "$FAKE_DOCKER_LOG"',
        'case "$1" in',
        '  volume) exit 0 ;;',
        '  ps) printf "fake-dsh-container\\n"; exit 0 ;;',
        "  *) exit 0 ;;",
        "esac",
      ].join("\n"),
    );
    const out = join(tmp, "out");
    const run = spawnSync("bash", [backupScript, out], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        ASTRO_IMAGE: "unused",
        DSH_HOME_VOLUME: "fake-volume",
        FAKE_DOCKER_LOG: log,
      },
      encoding: "utf8",
    });
    assert.notEqual(run.status, 0, "a volume used by a running container must fail closed");
    assert.match(run.stderr, /fake-dsh-container/);
    assert.match(run.stderr, /sessions\//);
    assert.match(run.stderr, /不会替你停/);
    const calls = readFileSync(log, "utf8");
    assert.equal(/^run\b/m.test(calls), false, "no helper container may start for an in-use volume");
    assert.equal(existsSync(out), false, "no backup output may be created for an in-use volume");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("WAL backup snapshots a read-only source through a writable staging copy and keeps the credential boundary", { skip: !canRunPosixScripts }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-wal-backup-"));
  const volume = join(tmp, "volume");
  try {
    mkdirSync(volume);
    seedWalVolume(volume);
    const dbPath = join(volume, "memory", "memory.db");
    const walPath = `${dbPath}-wal`;
    const shmPath = `${dbPath}-shm`;
    assert.ok(existsSync(walPath) && statSync(walPath).size > 0, "fixture must have uncheckpointed WAL content");
    assert.ok(existsSync(shmPath), "fixture must have the WAL SHM file");
    const dbBefore = readFileSync(dbPath);
    const walBefore = readFileSync(walPath);

    const { bin, log } = containerDocker(tmp);
    const out = join(tmp, "backups");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      ASTRO_IMAGE: "unused",
      DSH_HOME_VOLUME: "fake-volume",
      FAKE_DOCKER_LOG: log,
      FAKE_BACKUP_SOURCE_DIR: volume,
      FAKE_BACKUP_OUT_DIR: out,
      FAKE_BACKUP_WORK_DIR: join(tmp, "work"),
    };
    setTreeMode(volume, 0o444, 0o555);
    // The real helper runs as root; keep the test-owned volume root writable so tar can
    // reproduce its mode on the staging directory while memory/ stays read-only for SQLite.
    chmodSync(volume, 0o755);
    const run = spawnSync("bash", [backupScript, out], { env, encoding: "utf8" });
    assert.equal(run.status, 0, `WAL backup failed: ${run.stderr}`);
    assert.ok(readFileSync(log, "utf8").includes("fake-volume:/source:ro"), "source volume must stay read-only");

    // The source volume is never written to: same bytes, no new journal/sidecar files.
    assert.deepEqual(readFileSync(dbPath), dbBefore);
    assert.deepEqual(readFileSync(walPath), walBefore);
    assert.equal(existsSync(`${dbPath}-journal`), false, "backup must not create a journal on the read-only source");

    const archives = readdirSync(out).filter((name) => /^dsh-home-.*\.tar\.gz$/.test(name));
    assert.equal(archives.length, 1, "exactly one backup archive must be produced");
    const archivePath = join(out, archives[0]!);
    assert.equal(statSync(archivePath).mode & 0o777, 0o600);

    const listing = spawnSync("tar", ["-tzf", archivePath], { encoding: "utf8" });
    assert.equal(listing.status, 0, listing.stderr);
    const members = new Set(
      listing.stdout
        .split("\n")
        .map((line) => line.replace(/^\.\//, "").replace(/\/$/, ""))
        .filter(Boolean),
    );
    for (const expected of [
      "MANIFEST",
      "memory/memory.db",
      "sessions/conversation.jsonl",
      "profiles/astronexus/.env",
      "profiles/astronexus/cordis.yml",
    ]) {
      assert.ok(members.has(expected), `${expected} must be in the backup`);
    }
    for (const excluded of [
      ".env",
      ".env.local",
      "cordis.patch.yml",
      "profiles/astronexus/cordis.patch.yml",
      ".credentials.yaml",
      "server.key",
      "cert.pem",
    ]) {
      assert.equal(members.has(excluded), false, `${excluded} must stay out of the backup`);
    }
    assert.equal(
      [...members].some((member) => member.startsWith("memory/memory.db-")),
      false,
      "the tar tree must not add the source WAL/SHM files beside the snapshotted DB",
    );

    const extracted = join(tmp, "extracted");
    mkdirSync(extracted);
    const untar = spawnSync("tar", ["-xzf", archivePath, "-C", extracted], { encoding: "utf8" });
    assert.equal(untar.status, 0, untar.stderr);
    assert.match(readFileSync(join(extracted, "MANIFEST"), "utf8"), /^format=astronexus-dsh-home-backup-v1$/m);
    assert.equal(existsSync(join(extracted, "memory", "memory.db-wal")), false, "snapshot must be a single self-contained DB file");
    // The chmod-based read-only simulation also archived the 0555 directory mode; a real
    // read-only mount would not change the volume's modes. Make the checked-out copy writable
    // so the test can open the WAL-mode snapshot.
    setTreeMode(extracted, 0o644, 0o755);
    const report = sqliteReport(
      join(extracted, "memory", "memory.db"),
      "SELECT id, payload FROM snapshot_probe ORDER BY id",
    );
    assert.deepEqual(report.integrity, ["ok"]);
    assert.equal(report.rows.length, 25, "rows committed only in the source WAL must be in the snapshot");
    assert.equal(report.rows[0]?.payload, "row-0");
    assert.equal(report.rows[24]?.payload, "row-24");
  } finally {
    try {
      setTreeMode(volume, 0o644, 0o755);
    } catch {
      // The fixture may not exist if setup failed before seeding.
    }
    try {
      setTreeMode(tmp, 0o644, 0o755);
    } catch {
      // Best-effort: only needed when the fixture or an extracted archive copied a 0555 mode.
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("WAL backup aborts without writing an archive when the source DB cannot be opened", { skip: !canRunPosixScripts }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-wal-backup-fail-"));
  try {
    const volume = join(tmp, "volume");
    mkdirSync(join(volume, "memory"), { recursive: true });
    writeFileSync(join(volume, "memory", "memory.db"), "this is not a sqlite database\n");
    writeFileSync(join(volume, "memory", "memory.db-wal"), "also not a wal\n");
    const { bin, log } = containerDocker(tmp);
    const out = join(tmp, "backups");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      ASTRO_IMAGE: "unused",
      DSH_HOME_VOLUME: "fake-volume",
      FAKE_DOCKER_LOG: log,
      FAKE_BACKUP_SOURCE_DIR: volume,
      FAKE_BACKUP_OUT_DIR: out,
      FAKE_BACKUP_WORK_DIR: join(tmp, "work"),
    };
    setTreeMode(volume, 0o444, 0o555);
    chmodSync(volume, 0o755);
    const run = spawnSync("bash", [backupScript, out], { env, encoding: "utf8" });
    assert.notEqual(run.status, 0, "an unreadable/corrupt memory DB must fail the backup");
    assert.deepEqual(
      readdirSync(out).filter((name) => name.endsWith(".tar.gz")),
      [],
      "a failed backup must not leave an archive behind",
    );
  } finally {
    try {
      setTreeMode(join(tmp, "volume"), 0o644, 0o755);
    } catch {
      // Nothing to restore if the fixture was not created.
    }
    try {
      setTreeMode(tmp, 0o644, 0o755);
    } catch {
      // Best-effort: only needed when the fixture copied a 0555 mode.
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("restore validates a WAL snapshot on a temporary copy and leaves no sidecar files in the target", { skip: !canRunPosixScripts }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-wal-restore-"));
  try {
    const source = join(tmp, "archive-src");
    mkdirSync(join(source, "memory"), { recursive: true });
    const created = spawnSync(
      process.execPath,
      [
        "-e",
        [
          'const { DatabaseSync } = require("node:sqlite");',
          "const db = new DatabaseSync(process.argv[1]);",
          'db.exec("PRAGMA journal_mode = WAL;");',
          'db.exec("CREATE TABLE restore_probe (id INTEGER PRIMARY KEY);");',
          'db.exec("INSERT INTO restore_probe VALUES (7);");',
          "db.close();",
        ].join("\n"),
        join(source, "memory", "memory.db"),
      ],
      { encoding: "utf8" },
    );
    assert.equal(created.status, 0, created.stderr);
    assert.equal(existsSync(join(source, "memory", "memory.db-wal")), false, "fixture should carry only the single DB file");
    writeFileSync(join(source, "MANIFEST"), "format=astronexus-dsh-home-backup-v1\n");
    const archive = join(tmp, "dsh-home-test.tar.gz");
    const tar = spawnSync("tar", ["-C", source, "-czf", archive, "./MANIFEST", "./memory/memory.db"], {
      encoding: "utf8",
    });
    assert.equal(tar.status, 0, tar.stderr);

    const target = join(tmp, "target");
    mkdirSync(target);
    const { bin, log } = containerDocker(tmp);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      ASTRO_IMAGE: "unused",
      DSH_HOME_VOLUME: "fake-volume",
      FAKE_DOCKER_LOG: log,
      FAKE_RESTORE_TARGET_DIR: target,
      FAKE_RESTORE_ARCHIVE_DIR: tmp,
      // The test runs unprivileged; ownership is restored by root in the real helper.
      FAKE_SKIP_CHOWN: "1",
    };
    const run = spawnSync("bash", [restoreScript, archive], { env, encoding: "utf8" });
    assert.equal(run.status, 0, `restore failed: ${run.stderr}`);
    assert.ok(existsSync(join(target, "memory", "memory.db")));
    assert.equal(
      existsSync(join(target, "memory", "memory.db-wal")),
      false,
      "validation must not leave a root-owned -wal in the target volume",
    );
    assert.equal(
      existsSync(join(target, "memory", "memory.db-shm")),
      false,
      "validation must not leave a root-owned -shm in the target volume",
    );
    const restored = sqliteReport(join(target, "memory", "memory.db"), "SELECT id FROM restore_probe");
    assert.deepEqual(restored.integrity, ["ok"]);
    assert.deepEqual(
      restored.rows.map((row) => row.id),
      [7],
    );
  } finally {
    try {
      setTreeMode(tmp, 0o644, 0o755);
    } catch {
      // Best-effort cleanup for any read-only directories left by archive extraction.
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("M2 docs require stopping the cloud service before a strict-consistency backup", () => {
  const readme = docker("README.md");
  assert.match(readme, /docker compose -f compose\.prod\.yml stop dsh/);
  assert.match(readme, /不会\s*\n?替你停止或重启任何容器|不会.*停止.*重启/);
  assert.match(readme, /同一时点的恢复级快照/);
});

test("the B6/B7 backup keeps the DSH-native session tree and shared memory DB", () => {
  const backup = docker("backup.sh");
  // Sessions are DSH-native files under $DSH_HOME/sessions (JSONL or the SQLite provider's
  // .segments directory). B3 must not start excluding them as "artifacts": they are the cloud
  // conversation authority, and the B6/B7 archive is what makes them restorable.
  assert.equal(/--exclude[^\n]*sessions/.test(backup), false, "sessions must stay in the backup");
  assert.match(backup, /memory\/memory\.db/, "the shared DB (audit/device/permission/memory) is snapshotted");
  assert.match(backup, /backup\(source,/, "the shared DB uses SQLite's online backup API");
  // Restore keeps the same exclusion boundary; it must not need to understand session formats.
  const restore = docker("restore.sh");
  assert.equal(/\bDROP TABLE\b|DELETE FROM|session_head|session_turn/.test(restore), false);
});

test("the official entrypoint manages device routes as a patch overlay without enabling devices", () => {
  const entrypoint = docker("docker-entrypoint.sh");
  assert.match(entrypoint, /device-routes\.patch\.yml/);
  assert.match(entrypoint, /gateway\/cli\.mjs render/);
  assert.match(entrypoint, /args\+=\(--patch "\$route_overlay"\)/);
  assert.match(
    entrypoint,
    /profile" != "worker"/,
    "the worker profile must not load cloud device providers",
  );
  assert.match(
    entrypoint,
    /legacy_route_rows/,
    "a hand-edited legacy route overlay must keep precedence instead of being duplicated",
  );

  // The default path is still explicit authorization: docs must not promise automatic enablement.
  const readme = docker("README.md");
  assert.match(readme, /device-routes\.patch\.yml/);
  assert.match(readme, /route <agent-id> --enable/);
  assert.match(readme, /cli\.mjs doctor/);
  assert.match(readme, /C8/);

  // Fresh deployments and upgrades verify the resulting route state after start.
  for (const relative of ["../../release/cloud/deploy.sh", "../../release/cloud/upgrade.sh"]) {
    const script = readFileSync(new URL(relative, import.meta.url), "utf8");
    assert.match(script, /cli\.mjs doctor/, `${relative} must run the post-start device-route doctor`);
  }
});

test("provider preservation: the profile patch is user-owned and managed Web rows live in a bundle", () => {
  const entrypoint = docker("docker-entrypoint.sh");
  assert.match(
    entrypoint,
    /\[\[ -f "\$image_profile\/\$file" && ! -f "\$user_profile\/\$file" \]\]/,
    "the entrypoint must only seed a missing profile patch, never overwrite a user-owned one",
  );
  assert.match(entrypoint, /profile-migrate\.mjs/);
  assert.match(entrypoint, /web-bundle\/cordis\.patch\.yml/);
  assert.match(entrypoint, /@astronexus\/dsh-web-bundle/);
  assert.match(entrypoint, /\.astronexus-managed-web\.patch\.yml/);

  const dockerfile = docker("Dockerfile");
  assert.match(dockerfile, /COPY plugin-cloud\/client-gateway \.\/client-gateway/);
  assert.match(dockerfile, /dsh plugin --profile astronexus-web add \/opt\/astronexus\/client-gateway/);
  assert.match(
    docker("docker-entrypoint.sh"),
    /for bundle in \/opt\/astronexus\/theme \/opt\/astronexus\/ui \/opt\/astronexus\/client-gateway \/opt\/astronexus\/web-bundle/,
  );
  assert.match(dockerfile, /COPY plugin-cloud\/web-bundle \.\/web-bundle/);
  assert.match(dockerfile, /COPY infra\/docker\/profile-migrate\.mjs \/opt\/astronexus\/profile-migrate\.mjs/);
  assert.match(dockerfile, /dsh plugin --profile astronexus-web add \/opt\/astronexus\/web-bundle/);
  assert.match(dockerfile, /node_modules\/yaml/);

  const userPatch = readFileSync(
    new URL("../../core/profiles/astronexus-web/cordis.patch.yml", import.meta.url),
    "utf8",
  );
  assert.match(userPatch, /\n\[\]\s*$/, "the Web profile patch must be the empty user layer");
  assert.doesNotMatch(userPatch, /- id: preset-standard/);

  const webBundle = readFileSync(
    new URL("../../plugin-cloud/web-bundle/cordis.patch.yml", import.meta.url),
    "utf8",
  );
  assert.match(webBundle, /- id: preset-standard/);
  assert.match(webBundle, /- id: astronexus-theme/);
  assert.match(webBundle, /- id: astronexus-client-gateway/);

  const profile = JSON.parse(readFileSync(
    new URL("../../core/profiles/astronexus-web/package.json", import.meta.url),
    "utf8",
  ));
  assert.ok(profile.dsh.profile.bundles.includes("@astronexus/dsh-web-bundle"));
});

test("worker provider preservation: the worker profile patch is user-owned and managed rows live in a bundle", () => {
  const entrypoint = docker("docker-entrypoint.sh");
  const workerStart = entrypoint.indexOf('if [[ "$profile" == "worker" ]]; then');
  const workerEnd = entrypoint.indexOf("\nelse\n", workerStart);
  assert.ok(workerStart >= 0 && workerEnd > workerStart, "the worker profile branch was not found");
  const workerBranch = entrypoint.slice(workerStart, workerEnd);
  assert.match(
    workerBranch,
    /\[\[ -f "\$image_profile\/\$file" && ! -f "\$user_profile\/\$file" \]\]/,
    "the worker branch must only seed a missing profile patch, never overwrite a user-owned one",
  );
  assert.doesNotMatch(
    workerBranch,
    /\[\[ -f "\$image_profile\/\$file" \]\] && cp/,
    "the worker branch must not copy the image patch over an existing user patch",
  );
  assert.match(workerBranch, /profile-migrate\.mjs/);
  assert.match(workerBranch, /worker-bundle\/cordis\.patch\.yml/);
  assert.match(workerBranch, /@astronexus\/dsh-worker-bundle/);
  assert.match(workerBranch, /\.astronexus-managed-worker\.patch\.yml/);
  assert.match(workerBranch, /node_modules\/@astronexus\/dsh-worker-bundle\/package\.json/);

  const dockerfile = docker("Dockerfile");
  assert.match(dockerfile, /COPY plugin-client\/worker-bundle \.\/worker-bundle/);
  assert.match(dockerfile, /dsh plugin --profile worker add \/opt\/astronexus\/worker-bundle/);
  assert.match(
    dockerfile,
    /ln -sfn \/opt\/astronexus\/worker-bundle \/opt\/astronexus\/profile-worker\/node_modules\/@astronexus\/dsh-worker-bundle/,
  );
  assert.match(dockerfile, /'@astronexus\/dsh-worker-bundle':'link:\/opt\/astronexus\/worker-bundle'/);
  assert.match(dockerfile, /grep -q 'execution worker' \/opt\/astronexus\/composed-worker\.yml/);

  const userPatch = readFileSync(
    new URL("../../plugin-client/profile-worker/cordis.patch.yml", import.meta.url),
    "utf8",
  );
  assert.match(userPatch, /\n\[\]\s*$/, "the worker profile patch must be the empty user layer");
  assert.doesNotMatch(userPatch, /- id:/, "managed rows must not be copied back into the user layer");

  const workerBundle = readFileSync(
    new URL("../../plugin-client/worker-bundle/cordis.patch.yml", import.meta.url),
    "utf8",
  );
  assert.match(workerBundle, /- id: system-prompt/);
  assert.match(workerBundle, /- id: astronexus-device-permission/);
  assert.match(workerBundle, /- id: session-log-deepseek\n\s+disabled: true/);
  assert.match(workerBundle, /- id: agent-default-model/);
  assert.match(workerBundle, /- id: llm-pi-ai/);

  const profile = JSON.parse(readFileSync(
    new URL("../../plugin-client/profile-worker/package.json", import.meta.url),
    "utf8",
  ));
  assert.ok(profile.dsh.profile.bundles.includes("@astronexus/dsh-worker-bundle"));
  assert.equal(profile.dsh.profile.bundles.includes("@astronexus/dsh-bundle"), false);
});

test("B6: the entrypoint preloads the log redactor for the official DSH process", () => {
  const entrypoint = docker("docker-entrypoint.sh");
  assert.match(entrypoint, /log-redactor\.mjs/);
  assert.match(entrypoint, /--import=file:\/\/\/opt\/astronexus\/log-redactor\.mjs/);
  assert.match(entrypoint, /exec dsh "\$\{args\[@\]\}" "\$@"/);
  const dockerfile = readFileSync(new URL("../docker/Dockerfile", import.meta.url), "utf8");
  assert.match(dockerfile, /COPY infra\/docker\/log-redaction-core\.mjs \/opt\/astronexus\/log-redaction-core\.mjs/);
  assert.match(dockerfile, /COPY infra\/docker\/log-redactor\.mjs \/opt\/astronexus\/log-redactor\.mjs/);
  assert.match(dockerfile, /COPY infra\/docker\/log-supervisor\.mjs \/opt\/astronexus\/log-supervisor\.mjs/);
  assert.match(
    dockerfile,
    /ENTRYPOINT \["\/opt\/astronexus\/log-supervisor\.mjs"\]/,
    "the container entrypoint must be the process-agnostic redaction supervisor",
  );
});

test("B6: the log redactor hides owner bootstrap tokens from logs and keeps them in a 0600 file", () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-log-redactor-"));
  try {
    const redactor = fileURLToPath(new URL("../docker/log-redactor.mjs", import.meta.url));
    const bootstrapFile = join(tmp, "owner-bootstrap-url");
    writeFileSync(bootstrapFile, "", { mode: 0o600 });
    const token = "owner-secret-token-123";
    const nodeOptions = `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(redactor).href}`.trim();
    const run = spawnSync(
      process.execPath,
      [
        "-e",
        `console.log("starting server"); console.log("owner login: http://127.0.0.1:3080/?token=${token}&mode=login"); console.error("stderr token=https://example.test/?token=${token}");`,
      ],
      {
        env: {
          ...process.env,
          DSH_OWNER_BOOTSTRAP_FILE: bootstrapFile,
          NODE_OPTIONS: nodeOptions,
        },
        encoding: "utf8",
      },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.includes(token), false, "the bootstrap token must not reach stdout logs");
    assert.equal(run.stderr.includes(token), false, "the bootstrap token must not reach stderr logs");
    assert.match(run.stdout, /token=<redacted>&mode=login/);
    assert.match(run.stderr, /token=<redacted>/);
    assert.match(run.stderr, /owner-bootstrap-url/);
    assert.match(run.stdout, /starting server/);
    assert.equal(statSync(bootstrapFile).mode & 0o777, 0o600, "only the container user may read the full URL");
    const captured = readFileSync(bootstrapFile, "utf8");
    assert.match(captured, new RegExp(`\\?token=${token}&mode=login`));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("B6: the log redactor covers URL, JSON, Bearer, key=value and provider-key formats", () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-log-redactor-matrix-"));
  try {
    const redactor = fileURLToPath(new URL("../docker/log-redactor.mjs", import.meta.url));
    const bootstrapFile = join(tmp, "owner-bootstrap-url");
    const script = join(tmp, "emit.mjs");
    const secret = (label: string) => `SECRET-${label}-abc123`;
    writeFileSync(
      script,
      [
        "const lines = [",
        `  "url ?token=${secret("U1")}&mode=login",`,
        `  "fragment #token=${secret("U2")}",`,
        `  "query access_token=${secret("U3")}&x=1",`,
        `  JSON.stringify({ token: "${secret("J1")}", access_token: "${secret("J2")}", deviceToken: "${secret("J3")}", api_key: "${secret("J4")}", secret: "${secret("J5")}", note: "kept" }),`,
        `  "Authorization: Bearer ${secret("B1")}",`,
        `  "plain api_key=${secret("P1")} secret=${secret("P2")} password=${secret("P3")}",`,
        `  "keys sk-${secret("S1")} ghp_${secret("G1")} xoxb-${secret("X1")}",`,
        '  "safe tokenCount=42 status=200 path=/health",',
        "];",
        "console.log(lines.join(\"\\n\"));",
        `console.error("stderr Bearer ${secret("B2")} token=${secret("E1")}");`,
      ].join("\n"),
    );
    const nodeOptions = `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(redactor).href}`.trim();
    const run = spawnSync(process.execPath, [script], {
      env: {
        ...process.env,
        DSH_OWNER_BOOTSTRAP_FILE: bootstrapFile,
        NODE_OPTIONS: nodeOptions,
      },
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    const combined = `${run.stdout}\n${run.stderr}`;
    const labels = ["U1", "U2", "U3", "J1", "J2", "J3", "J4", "J5", "B1", "B2", "P1", "P2", "P3", "S1", "G1", "X1", "E1"];
    for (const label of labels) {
      assert.equal(combined.includes(secret(label)), false, `${label} must not reach the logs`);
    }
    assert.match(run.stdout, /\?token=<redacted>&mode=login/);
    assert.match(run.stdout, /#token=<redacted>/);
    assert.match(run.stdout, /access_token=<redacted>&x=1/);
    assert.match(run.stdout, /"token":"<redacted>"/);
    assert.match(run.stdout, /"deviceToken":"<redacted>"/);
    assert.match(run.stdout, /"api_key":"<redacted>"/);
    assert.match(run.stdout, /"note":"kept"/, "unrelated JSON fields stay readable");
    assert.match(run.stdout, /Bearer <redacted>/);
    assert.match(run.stdout, /api_key=<redacted> secret=<redacted> password=<redacted>/);
    assert.match(run.stdout, /keys sk-<redacted> ghp_<redacted> xoxb-<redacted>/);
    assert.match(run.stdout, /safe tokenCount=42 status=200 path=\/health/, "non-secret fields are not over-redacted");
    assert.match(run.stderr, /Bearer <redacted> token=<redacted>/);
    assert.equal(statSync(bootstrapFile).mode & 0o777, 0o600, "the capture file is owner-only");
    const captured = readFileSync(bootstrapFile, "utf8");
    assert.match(captured, new RegExp(`\\?token=${secret("U1")}&mode=login`));
    assert.match(captured, new RegExp(`stderr Bearer ${secret("B2")}`));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("B6: the entrypoint preloads the redactor before any early dsh/plugin/cli command", () => {
  const entrypoint = docker("docker-entrypoint.sh");
  const preload = entrypoint.indexOf("--import=file:///opt/astronexus/log-redactor.mjs");
  assert.ok(preload !== -1, "the preload export must exist");
  assert.ok(
    entrypoint.indexOf("[[ ! -r /opt/astronexus/log-redactor.mjs ]]") !== -1 &&
      entrypoint.indexOf("[[ ! -r /opt/astronexus/log-redactor.mjs ]]") < preload,
    "the redactor file check must run before the export",
  );
  for (const marker of ["dsh plugin", "gateway/cli.mjs render", "exec dsh"]) {
    const first = entrypoint.indexOf(marker);
    assert.ok(first !== -1, `${marker} must exist`);
    assert.ok(preload < first, `redactor preload must precede first ${marker}`);
  }
  const captureReset = entrypoint.indexOf("install -m 600 /dev/null");
  assert.ok(captureReset !== -1, "the entrypoint must reset the raw capture file at startup");
  assert.ok(captureReset < preload, "the capture reset must precede the Node preload");
  assert.match(entrypoint, /DSH_OWNER_BOOTSTRAP_FILE/);
  assert.equal(
    entrypoint.includes("unset DSH_LOG_REDACTOR_READY"),
    false,
    "truncation is owned by the supervisor/entrypoint, not by an env flag that DSH child scrubbing removes",
  );
});

test("B6: the Node preload appends to the raw capture instead of truncating it", () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-log-redactor-append-"));
  try {
    const bootstrapFile = join(tmp, "owner-bootstrap-url");
    writeFileSync(bootstrapFile, "previous-start-token\n", { mode: 0o600 });
    const token = "append-only-secret-token-123";
    const nodeOptions = `--import=${pathToFileURL(redactorPath).href}`;
    const run = spawnSync(process.execPath, ["-e", `console.log("url ?token=${token}&mode=login")`], {
      env: {
        ...process.env,
        DSH_OWNER_BOOTSTRAP_FILE: bootstrapFile,
        NODE_OPTIONS: nodeOptions,
      },
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.includes(token), false);
    const captured = readFileSync(bootstrapFile, "utf8");
    assert.match(captured, /previous-start-token/, "the preload must not wipe an earlier capture");
    assert.match(captured, new RegExp(`\\?token=${token}&mode=login`));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("B6: the container supervisor redacts non-Node child stdout/stderr and resets the 0600 raw capture", () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-log-supervisor-nonnode-"));
  try {
    const captureFile = join(tmp, "owner-bootstrap-url");
    writeFileSync(captureFile, "stale-token-from-previous-start\n", { mode: 0o644 });
    const token = "nonnode-secret-token-123";
    const child = join(tmp, "child.sh");
    writeFileSync(
      child,
      [
        "#!/bin/sh",
        `printf 'child stdout token=%s\\n' '${token}'`,
        `printf 'child stderr token=%s\\n' '${token}' >&2`,
        `printf 'child partial token=%s' '${token}'`,
      ].join("\n") + "\n",
      { mode: 0o755 },
    );
    const run = spawnSync(process.execPath, [supervisorPath], {
      env: {
        ...process.env,
        NODE_OPTIONS: "",
        DSH_LOG_SUPERVISOR_CHILD: child,
        DSH_OWNER_BOOTSTRAP_FILE: captureFile,
      },
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    const combined = `${run.stdout}\n${run.stderr}`;
    assert.equal(combined.includes(token), false, "non-Node output must not reach Docker logs");
    assert.match(run.stdout, /token=<redacted>/);
    assert.match(run.stderr, /token=<redacted>/);
    assert.match(run.stdout, /child partial token=<redacted>/, "a final line without a newline must still be redacted");
    assert.equal(statSync(captureFile).mode & 0o777, 0o600, "the raw capture must be owner-only");
    const captured = readFileSync(captureFile, "utf8");
    assert.equal(captured.includes("stale-token-from-previous-start"), false, "a restart replaces the old token");
    assert.match(captured, new RegExp(`child stdout token=${token}`));
    assert.match(captured, new RegExp(`child stderr token=${token}`));
    assert.match(captured, new RegExp(`child partial token=${token}`));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("B6: the container supervisor redacts Node child output without relying on the preload", () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-log-supervisor-node-"));
  try {
    const captureFile = join(tmp, "owner-bootstrap-url");
    const token = "node-child-secret-token-123";
    const child = join(tmp, "node-child.sh");
    writeFileSync(
      child,
      [
        "#!/bin/sh",
        `exec node -e 'console.log("node ?token=${token}&mode=login"); console.error("node stderr token=${token}")'`,
      ].join("\n") + "\n",
      { mode: 0o755 },
    );
    const run = spawnSync(process.execPath, [supervisorPath], {
      env: {
        ...process.env,
        NODE_OPTIONS: "",
        DSH_LOG_SUPERVISOR_CHILD: child,
        DSH_OWNER_BOOTSTRAP_FILE: captureFile,
      },
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    const combined = `${run.stdout}\n${run.stderr}`;
    assert.equal(combined.includes(token), false, "Node child output must not reach Docker logs");
    assert.match(run.stdout, /\?token=<redacted>&mode=login/);
    assert.match(run.stderr, /node stderr token=<redacted>/);
    const captured = readFileSync(captureFile, "utf8");
    assert.match(captured, new RegExp(`\\?token=${token}&mode=login`));
    assert.match(captured, new RegExp(`node stderr token=${token}`));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("B6: the container supervisor and Node preload share one raw capture without duplicates", () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-log-supervisor-preload-"));
  try {
    const captureFile = join(tmp, "owner-bootstrap-url");
    const token = "preloaded-child-secret-token-123";
    const child = join(tmp, "preloaded-child.sh");
    writeFileSync(
      child,
      [
        "#!/bin/sh",
        `exec node -e 'console.log("node ?token=${token}&mode=login"); console.log("(token=${token})")'`,
      ].join("\n") + "\n",
      { mode: 0o755 },
    );
    const run = spawnSync(process.execPath, [supervisorPath], {
      env: {
        ...process.env,
        NODE_OPTIONS: `--import=${pathToFileURL(redactorPath).href}`,
        DSH_LOG_SUPERVISOR_CHILD: child,
        DSH_OWNER_BOOTSTRAP_FILE: captureFile,
      },
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(`${run.stdout}\n${run.stderr}`.includes(token), false);
    assert.match(
      run.stdout,
      /\(token=<redacted>/,
      "the preload's redacted output must pass through the supervisor unchanged",
    );
    const captured = readFileSync(captureFile, "utf8");
    assert.equal(
      captured.split(token).length - 1,
      2,
      "each raw line must be captured exactly once",
    );
    assert.equal(
      captured.includes("<redacted>"),
      false,
      "a line redacted by the Node preload must not be captured again by the supervisor",
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("B6: the container supervisor forwards command arguments and child exit codes", () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-log-supervisor-exit-"));
  try {
    const child = join(tmp, "exit.sh");
    writeFileSync(
      child,
      ["#!/bin/sh", "printf 'args:%s\\n' \"$*\"", "exit 42"].join("\n") + "\n",
      { mode: 0o755 },
    );
    const run = spawnSync(process.execPath, [supervisorPath, "--trusted-host", "127.0.0.1"], {
      env: {
        ...process.env,
        NODE_OPTIONS: "",
        DSH_LOG_SUPERVISOR_CHILD: child,
        DSH_OWNER_BOOTSTRAP_FILE: join(tmp, "owner-bootstrap-url"),
      },
      encoding: "utf8",
    });
    assert.equal(run.status, 42, "the supervisor must preserve the child exit code");
    assert.match(run.stdout, /args:--trusted-host 127\.0\.0\.1/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("B6: the container supervisor fails closed on a missing entrypoint or unwritable raw capture", () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-log-supervisor-startup-"));
  try {
    const missingRun = spawnSync(process.execPath, [supervisorPath], {
      env: {
        ...process.env,
        NODE_OPTIONS: "",
        DSH_LOG_SUPERVISOR_CHILD: join(tmp, "missing-entrypoint.sh"),
        DSH_OWNER_BOOTSTRAP_FILE: join(tmp, "owner-bootstrap-url"),
      },
      encoding: "utf8",
    });
    assert.equal(missingRun.status, 127, "a missing entrypoint must fail closed");
    assert.match(missingRun.stderr, /log-redactor/);

    const marker = join(tmp, "child-started");
    const child = join(tmp, "marker.sh");
    writeFileSync(child, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    const blocker = join(tmp, "blocker");
    writeFileSync(blocker, "not a directory\n");
    const blockedRun = spawnSync(process.execPath, [supervisorPath], {
      env: {
        ...process.env,
        NODE_OPTIONS: "",
        DSH_LOG_SUPERVISOR_CHILD: child,
        DSH_OWNER_BOOTSTRAP_FILE: join(blocker, "owner-bootstrap-url"),
      },
      encoding: "utf8",
    });
    assert.equal(blockedRun.status, 1, "an unwritable raw capture must fail closed");
    assert.match(blockedRun.stderr, /无法准备原始日志捕获文件/);
    assert.equal(existsSync(marker), false, "the child must not start without a raw capture file");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("B6: the container supervisor forwards SIGTERM to the child process group", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-log-supervisor-signal-"));
  const pidFile = join(tmp, "child.pid");
  const child = join(tmp, "child.sh");
  writeFileSync(
    child,
    [
      "#!/bin/sh",
      "trap 'exit 7' TERM",
      `echo $$ > '${pidFile}'`,
      "echo ready",
      "while :; do sleep 1; done",
    ].join("\n") + "\n",
    { mode: 0o755 },
  );
  const supervisor = spawn(process.execPath, [supervisorPath], {
    env: {
      ...process.env,
      NODE_OPTIONS: "",
      DSH_LOG_SUPERVISOR_CHILD: child,
      DSH_OWNER_BOOTSTRAP_FILE: join(tmp, "owner-bootstrap-url"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  supervisor.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  supervisor.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  try {
    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      let signaled = false;
      const timer = setTimeout(() => {
        supervisor.kill("SIGKILL");
        reject(new Error(`supervisor did not exit in time; stdout=${stdout} stderr=${stderr}`));
      }, 10000);
      supervisor.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      supervisor.on("close", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
      supervisor.stdout.on("data", () => {
        if (!signaled && stdout.includes("ready")) {
          signaled = true;
          supervisor.kill("SIGTERM");
        }
      });
    });
    assert.equal(result.code, 7, "the child's signal-handler exit code must be preserved");
    assert.equal(result.signal, null);
  } finally {
    if (supervisor.exitCode === null && supervisor.signalCode === null) supervisor.kill("SIGKILL");
    if (existsSync(pidFile)) {
      try {
        process.kill(-Number(readFileSync(pidFile, "utf8").trim()), "SIGKILL");
      } catch {
        // 子进程已经退出。
      }
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("B6: production compose does not override the image entrypoint and keeps json-file logs", () => {
  const compose = docker("compose.prod.yml");
  assert.equal(/^\s*entrypoint\s*:/m.test(compose), false, "compose must not override the image entrypoint");
  assert.match(compose, /^\s*command\s*:/m, "compose only appends the trusted-host argument");
  assert.match(compose, /logging:\s*\n\s*driver:\s*json-file/);
  assert.match(compose, /max-size:/);
  assert.match(compose, /max-file:/);
});
