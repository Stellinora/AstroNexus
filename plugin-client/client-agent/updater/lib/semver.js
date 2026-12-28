/**
 * Small semver subset used by the helper.
 *
 * The helper must remain dependency-free so it can run before the plugin is installed.
 * It supports strict versions and the comparator forms used by DSH/client release metadata:
 * exact, =, >, >=, <, <=, ^, ~ and `||` alternatives.
 */
const STRICT = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/**
 * @param {string} text
 * @returns {{ major: number, minor: number, patch: number, prerelease: string[], raw: string } | null}
 */
export function parseVersion(text) {
  if (typeof text !== "string") return null;
  const match = STRICT.exec(text.trim());
  if (match === null) return null;
  const prerelease = match[4] === undefined ? [] : match[4].split(".");
  for (const part of prerelease) {
    if (/^\d+$/.test(part) && part.length > 1 && part.startsWith("0")) return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
    raw: text.trim(),
  };
}

export function isStrictVersion(text) {
  return parseVersion(text) !== null;
}

export function isStableVersion(text) {
  const version = parseVersion(text);
  return version !== null && version.prerelease.length === 0;
}

function compareIdentifiers(left, right) {
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) return Number(left) - Number(right);
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * @param {string} left
 * @param {string} right
 * @returns {number} negative, zero or positive
 */
export function compareVersions(left, right) {
  const a = typeof left === "string" ? parseVersion(left) : left;
  const b = typeof right === "string" ? parseVersion(right) : right;
  if (a === null || b === null) throw new Error("invalid semver version");
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] - b[key];
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = a.prerelease[index];
    const rightPart = b.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    const compared = compareIdentifiers(leftPart, rightPart);
    if (compared !== 0) return compared;
  }
  return 0;
}

export function isNewerVersion(candidate, current) {
  return compareVersions(candidate, current) > 0;
}

function comparatorSatisfied(version, operator, bound) {
  const compared = compareVersions(version, bound);
  switch (operator) {
    case ">":
      return compared > 0;
    case ">=":
      return compared >= 0;
    case "<":
      return compared < 0;
    case "<=":
      return compared <= 0;
    case "=":
      return compared === 0;
    default:
      return false;
  }
}

function nextUpperFromCaret(base) {
  if (base.major > 0) return `${base.major + 1}.0.0-0`;
  if (base.minor > 0) return `0.${base.minor + 1}.0-0`;
  return `0.0.${base.patch + 1}-0`;
}

function nextUpperFromTilde(base) {
  return `${base.major}.${base.minor + 1}.0-0`;
}

function expandComparator(token) {
  const text = token.trim();
  if (text === "" || text === "*" || text.toLowerCase() === "x") return [];
  if (text.startsWith("^")) {
    const base = parseVersion(text.slice(1));
    if (base === null) throw new Error(`invalid semver range token: ${text}`);
    return [
      { operator: ">=", version: base.raw },
      { operator: "<", version: nextUpperFromCaret(base) },
    ];
  }
  if (text.startsWith("~")) {
    const base = parseVersion(text.slice(1));
    if (base === null) throw new Error(`invalid semver range token: ${text}`);
    return [
      { operator: ">=", version: base.raw },
      { operator: "<", version: nextUpperFromTilde(base) },
    ];
  }
  const match = /^(>=|<=|>|<|=)?\s*(.+)$/.exec(text);
  if (match === null) throw new Error(`invalid semver range token: ${text}`);
  const base = parseVersion(match[2]);
  if (base === null) throw new Error(`invalid semver range token: ${text}`);
  return [{ operator: match[1] ?? "=", version: base.raw }];
}

/**
 * @param {string} version - concrete version.
 * @param {string} range - comparator range, e.g. `^0.3.0-rc.2`.
 * @returns {boolean}
 */
export function satisfies(version, range) {
  const parsed = parseVersion(version);
  if (parsed === null) return false;
  if (typeof range !== "string" || range.trim() === "") return false;
  for (const alternative of range.split("||")) {
    const clause = alternative.trim();
    if (clause === "" || clause === "*" || clause.toLowerCase() === "x") return true;
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(clause);
    if (hyphen !== null) {
      const lower = parseVersion(hyphen[1]);
      const upper = parseVersion(hyphen[2]);
      if (lower === null || upper === null) continue;
      if (compareVersions(parsed, lower) >= 0 && compareVersions(parsed, upper) <= 0) return true;
      continue;
    }
    const comparators = [];
    for (const token of clause.split(/\s+/)) {
      comparators.push(...expandComparator(token));
    }
    if (comparators.length === 0) return true;
    if (comparators.every((comparator) => comparatorSatisfied(parsed, comparator.operator, comparator.version))) {
      return true;
    }
  }
  return false;
}
