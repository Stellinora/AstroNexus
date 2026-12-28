/**
 * Local DSH profile inspection, backup and restore.
 *
 * Only `package.json` and lockfiles are copied. DSH credentials, sessions and provider keys
 * are never touched or included in a backup.
 */
import { chmod, copyFile, lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PACKAGE_NAME } from "./constants.js";
import { updaterError } from "./errors.js";
import { isStrictVersion } from "./semver.js";
import { validateProfileName } from "./process.js";

const LOCKFILES = ["pnpm-lock.yaml", "package-lock.json"];

export function profileDir({ dshHome, profile }) {
  validateProfileName(profile);
  if (typeof dshHome !== "string" || !isAbsolute(dshHome)) {
    throw updaterError("config-invalid", "dshHome must be absolute");
  }
  return join(dshHome, "profiles", profile);
}

export function profilePaths(config) {
  const dir = profileDir(config);
  return {
    dir,
    packageJson: join(dir, "package.json"),
    installedPackageJson: join(dir, "node_modules", "@astronexus", "dsh-client-agent", "package.json"),
  };
}

async function readJsonFile(path, { optional = false } = {}) {
  try {
    return JSON.parse((await readFile(path)).toString("utf8"));
  } catch (error) {
    if (optional && error?.code === "ENOENT") return undefined;
    throw updaterError("profile-invalid", `could not read ${basename(path)}`, error);
  }
}

/**
 * Read the currently installed client-agent version from the local profile.
 * No cloud-reported version is trusted for the downgrade decision.
 */
export async function readInstalledVersion(config) {
  const paths = profilePaths(config);
  const installed = await readJsonFile(paths.installedPackageJson, { optional: true });
  if (
    installed?.name === PACKAGE_NAME
    && typeof installed.version === "string"
    && isStrictVersion(installed.version)
  ) {
    return installed.version;
  }
  const profilePackage = await readJsonFile(paths.packageJson, { optional: true });
  const spec = profilePackage?.dependencies?.[PACKAGE_NAME];
  if (typeof spec === "string") {
    if (isStrictVersion(spec)) return spec;
    const match = /astronexus-client-([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)\.tgz$/.exec(spec);
    if (match !== null && isStrictVersion(match[1])) return match[1];
  }
  throw updaterError("installed-version-unavailable", "installed client-agent version could not be read locally");
}

/**
 * Find the tarball referenced by the profile's current file: dependency, if any.
 * Rollback uses this to reinstall the previous release after restoring profile files.
 */
export async function readInstalledTarballPath(config) {
  const paths = profilePaths(config);
  const profilePackage = await readJsonFile(paths.packageJson, { optional: true });
  const spec = profilePackage?.dependencies?.[PACKAGE_NAME];
  if (typeof spec !== "string" || !spec.startsWith("file:")) return null;
  const raw = spec.slice("file:".length);
  let path;
  if (raw.startsWith("//")) {
    try {
      path = fileURLToPath(`file:${raw}`);
    } catch {
      return null;
    }
  } else if (isAbsolute(raw)) {
    path = raw;
  } else {
    path = resolve(paths.dir, raw);
  }
  try {
    const info = await lstat(path);
    if (!info.isFile()) return null;
  } catch {
    return null;
  }
  return path;
}

async function ensurePrivateDirectory(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw updaterError("backup-invalid", "backup directory must be a real directory");
  }
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
    throw updaterError("backup-invalid", "backup directory must be private");
  }
}

async function copyPrivate(source, target) {
  await copyFile(source, target);
  await chmod(target, 0o600).catch(() => {});
}

/**
 * Back up the profile package metadata before a plugin install. The backup is private and
 * contains no credentials.
 */
export async function backupProfile({ config, jobId, backupDir }) {
  const paths = profilePaths(config);
  let info;
  try {
    info = await lstat(paths.dir);
  } catch (error) {
    throw updaterError("profile-missing", "local DSH profile directory does not exist", error);
  }
  if (!info.isDirectory()) {
    throw updaterError("profile-missing", "local DSH profile path is not a directory");
  }
  const oldVersion = await readInstalledVersion(config);
  const oldTarballPath = await readInstalledTarballPath(config);
  await ensurePrivateDirectory(backupDir);
  const files = [];
  try {
    await copyPrivate(paths.packageJson, join(backupDir, "package.json"));
    files.push("package.json");
  } catch (error) {
    throw updaterError("backup-failed", "profile package.json could not be backed up", error);
  }
  for (const name of LOCKFILES) {
    try {
      await copyPrivate(join(paths.dir, name), join(backupDir, name));
      files.push(name);
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw updaterError("backup-failed", `profile ${name} could not be backed up`, error);
      }
    }
  }
  await writeFile(
    join(backupDir, "backup.json"),
    `${JSON.stringify({
      schemaVersion: 1,
      jobId,
      profile: config.profile,
      oldVersion,
      oldTarballPath,
      files,
      createdAt: Date.now(),
    })}\n`,
    { mode: 0o600, flag: "wx" },
  );
  return { backupDir, oldVersion, oldTarballPath, files };
}

/**
 * Restore the profile metadata copied by backupProfile. The caller decides whether to
 * reinstall the previous tarball and restart the host.
 */
export async function restoreProfile({ config, backupDir }) {
  const paths = profilePaths(config);
  const meta = await readJsonFile(join(backupDir, "backup.json"));
  if (meta?.schemaVersion !== 1 || meta.profile !== config.profile) {
    throw updaterError("backup-invalid", "backup metadata does not match this profile");
  }
  if (!Array.isArray(meta.files)) {
    throw updaterError("backup-invalid", "backup metadata is missing its file list");
  }
  await mkdir(paths.dir, { recursive: true });
  for (const name of meta.files) {
    if (name !== "package.json" && !LOCKFILES.includes(name)) {
      throw updaterError("backup-invalid", "backup contains an unexpected file");
    }
    const source = join(backupDir, name);
    const target = join(paths.dir, name);
    const temp = `${target}.${process.pid}.restore.tmp`;
    await copyFile(source, temp);
    await chmod(temp, 0o644).catch(() => {});
    await rename(temp, target);
  }
  return {
    oldVersion: typeof meta.oldVersion === "string" ? meta.oldVersion : null,
    oldTarballPath: typeof meta.oldTarballPath === "string" ? meta.oldTarballPath : null,
  };
}
