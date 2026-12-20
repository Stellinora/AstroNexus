import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const docker = (name: string) => readFileSync(new URL(`../docker/${name}`, import.meta.url), "utf8");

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
