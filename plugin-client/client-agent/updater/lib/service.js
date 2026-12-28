/**
 * systemd user service template rendering.
 *
 * The helper only renders local unit files. It does not run systemctl during rendering, so
 * bootstrap and tests never require a live systemd user manager.
 */
import { chmod, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { updaterError } from "./errors.js";

export function renderServiceTemplate(template, variables, sourceName = "service template") {
  let rendered = String(template);
  for (const [key, value] of Object.entries(variables)) {
    rendered = rendered.replaceAll(`@${key}@`, String(value));
  }
  const unresolved = [...new Set(rendered.match(/@[A-Z][A-Z0-9_]*@/g) ?? [])];
  if (unresolved.length > 0) {
    throw updaterError(
      "service-template-invalid",
      `${sourceName} has unresolved placeholders: ${unresolved.join(", ")}`,
    );
  }
  return rendered;
}

export function defaultServiceOutputDir(env = process.env) {
  const configHome =
    typeof env.XDG_CONFIG_HOME === "string" && isAbsolute(env.XDG_CONFIG_HOME)
      ? env.XDG_CONFIG_HOME
      : join(homedir(), ".config");
  return join(configHome, "systemd", "user");
}

export function serviceTemplateVariables({ nodeBin, helperEntry, configPath, stateDir }) {
  for (const [name, value] of Object.entries({ nodeBin, helperEntry, configPath, stateDir })) {
    if (typeof value !== "string" || value === "" || !isAbsolute(value)) {
      throw updaterError("service-template-invalid", `${name} must be an absolute path`);
    }
  }
  return {
    NODE_BIN: nodeBin,
    HELPER_ENTRY: helperEntry,
    CONFIG_PATH: configPath,
    STATE_DIR: stateDir,
  };
}

/**
 * Write a rendered unit file. Returns its path; it never invokes systemctl.
 */
export async function writeServiceUnit({
  templatePath,
  outputDir,
  unitName = "astronexus-updater.service",
  variables,
  readFile: readTemplate = readFile,
}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.@-]*\.service$/.test(unitName)) {
    throw updaterError("unit-invalid", "service unit name is invalid");
  }
  const template = await readTemplate(templatePath, "utf8");
  const rendered = renderServiceTemplate(template, variables, templatePath);
  await mkdir(outputDir, { recursive: true, mode: 0o755 });
  const info = await lstat(outputDir);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw updaterError("service-invalid", "service output directory must be a real directory");
  }
  const target = join(outputDir, unitName);
  await writeFile(target, rendered, { mode: 0o644 });
  await chmod(target, 0o644).catch(() => {});
  return target;
}
