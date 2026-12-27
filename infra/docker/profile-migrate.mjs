/**
 * Move legacy image-managed profile rows out of the user profile patch.
 *
 * The managed Web rows now live in @astronexus/dsh-web-bundle and the worker rows in
 * @astronexus/dsh-worker-bundle. Older volumes still
 * have those rows in their profile cordis.patch.yml (because the entrypoint used to
 * copy the image file over it), together with any user/Web-UI settings. This script
 * removes rows that match the current managed bundle patch or the previously stored
 * managed baseline, while keeping user-modified rows and user-only rows (such as
 * model providers). It then stores the managed patch as the baseline for the next
 * image update.
 *
 * The pure text transform is exported for tests; the CLI writes atomically.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

/**
 * Resolve the YAML parser from the caller's environment or the bundled DSH install.
 * The cloud image has /opt/astronexus/node_modules/yaml next to this script; device
 * payloads have no top-level yaml package, so callers point us at the DSH package.json.
 */
function loadYaml() {
  const anchors = [];
  if (process.env.ASTRONEXUS_DSH_PACKAGE_JSON) anchors.push(process.env.ASTRONEXUS_DSH_PACKAGE_JSON);
  anchors.push(import.meta.url);
  for (const anchor of anchors) {
    try {
      return createRequire(anchor)("yaml");
    } catch {
      // Try the next anchor.
    }
  }
  throw new Error("cannot resolve the yaml parser; set ASTRONEXUS_DSH_PACKAGE_JSON to the bundled DSH package.json");
}

const { isMap, isSeq, parseDocument } = loadYaml();

const CUSTOM_TAGS = [{ tag: "tag:yaml.org,2002:js", resolve: (value) => value }];

function parsePatch(text, label) {
  const document = parseDocument(text, { customTags: CUSTOM_TAGS });
  if (document.errors.length > 0) {
    throw new Error(`${label} is not valid YAML: ${document.errors[0].message}`);
  }
  if (!isSeq(document.contents)) {
    throw new Error(`${label} must be a YAML sequence`);
  }
  return document;
}

function rowId(node) {
  if (!isMap(node) || !node.has("id")) return undefined;
  const id = node.get("id");
  return typeof id === "string" && id !== "" ? id : undefined;
}

function collectRows(document) {
  const rows = new Map();
  for (const item of document.contents.items) {
    if (isMap(item) && item.has("id")) {
      const id = rowId(item);
      if (id !== undefined) rows.set(id, item.toJSON());
    } else if (isMap(item) && item.has("insert") && isSeq(item.get("insert"))) {
      for (const row of item.get("insert").items) {
        const id = rowId(row);
        if (id !== undefined) rows.set(id, row.toJSON());
      }
    }
  }
  return rows;
}

function isManagedRow(node, managed, baseline) {
  const id = rowId(node);
  if (id === undefined) return false;
  const value = node.toJSON();
  const current = managed.get(id);
  if (current !== undefined && isDeepStrictEqual(value, current)) return true;
  const previous = baseline === undefined ? undefined : baseline.get(id);
  return previous !== undefined && isDeepStrictEqual(value, previous);
}

/**
 * Transform profile patch text without touching the filesystem.
 * @param {{userText: string, managedText: string, baselineText?: string}} input
 * @returns {{userText: string, baselineText: string, removed: string[], changed: boolean}}
 */
export function migrateProfilePatchText(input) {
  const userDocument = parsePatch(input.userText, "profile patch");
  const managedDocument = parsePatch(input.managedText, "managed patch");
  const baselineDocument = input.baselineText === undefined || input.baselineText === null
    ? undefined
    : parsePatch(input.baselineText, "managed baseline");
  const managed = collectRows(managedDocument);
  const baseline = baselineDocument === undefined ? undefined : collectRows(baselineDocument);
  const removed = [];
  const items = userDocument.contents.items;

  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (isMap(item) && item.has("id")) {
      if (isManagedRow(item, managed, baseline)) {
        removed.push(rowId(item));
        items.splice(index, 1);
      }
      continue;
    }
    if (!isMap(item) || !item.has("insert") || !isSeq(item.get("insert"))) continue;
    const insert = item.get("insert");
    for (let rowIndex = insert.items.length - 1; rowIndex >= 0; rowIndex -= 1) {
      const row = insert.items[rowIndex];
      if (isManagedRow(row, managed, baseline)) {
        removed.push(rowId(row));
        insert.items.splice(rowIndex, 1);
      }
    }
    if (insert.items.length === 0) items.splice(index, 1);
  }

  const changed = removed.length > 0;
  let userText = input.userText;
  if (changed) {
    userText = items.length === 0 ? "[]\n" : String(userDocument);
  }
  return {
    userText,
    baselineText: input.managedText,
    removed,
    changed,
  };
}

function writeAtomic(path, text, mode) {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode });
  renameSync(temporary, path);
}

async function main() {
  const [userPath, managedPath, baselinePath] = process.argv.slice(2);
  if (userPath === undefined || managedPath === undefined || baselinePath === undefined) {
    throw new Error("Usage: profile-migrate.mjs <profile-patch> <managed-patch> <baseline>");
  }
  if (!existsSync(userPath)) {
    process.stderr.write(`[profile-migrate] profile patch not found: ${userPath}; nothing to migrate\n`);
    return;
  }
  if (!existsSync(managedPath)) {
    throw new Error(`managed patch not found: ${managedPath}`);
  }
  const userText = readFileSync(userPath, "utf8");
  const managedText = readFileSync(managedPath, "utf8");
  const baselineText = existsSync(baselinePath) ? readFileSync(baselinePath, "utf8") : undefined;
  const result = migrateProfilePatchText({ userText, managedText, baselineText });
  if (result.changed) {
    const mode = statSync(userPath).mode & 0o777;
    writeAtomic(userPath, result.userText, mode);
    process.stderr.write(
      `[profile-migrate] removed ${result.removed.length} managed row(s) from ${userPath}; user rows kept\n`,
    );
  }
  if (baselineText !== result.baselineText) {
    writeAtomic(baselinePath, result.baselineText, 0o600);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`[profile-migrate] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
