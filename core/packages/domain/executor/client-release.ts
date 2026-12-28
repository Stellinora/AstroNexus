/**
 * Verified client-release manifests.
 *
 * The cloud catalog and the client updater helper both consume the same release manifest. This
 * module is the pure half of that contract: it verifies an Ed25519 detached signature over the
 * exact manifest bytes, validates that every URL/source points at the fixed official repository,
 * and checks the tarball's SHA-256/size when those are supplied. Nothing here trusts a URL,
 * command, profile, or manifest field before the signature over the exact bytes has passed.
 *
 * Release signing keys are pinned by the caller (cloud config or client helper); there are no
 * built-in keys, so a missing key map fails closed. Tests generate ephemeral Ed25519 keys.
 *
 * @module @astronexus/dsh-domain/executor/client-release
 */
import { createHash, createPublicKey, KeyObject, verify as cryptoVerify } from "node:crypto";

/** The only repository from which a client release may originate. */
export const OFFICIAL_CLIENT_REPOSITORY = "Stellinora/AstroNexus";
/** Only the stable channel may be offered by the update downlink. */
export const CLIENT_RELEASE_CHANNEL = "stable";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SAFE_ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const STABLE_CLIENT_TAG = /^client-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export type ClientReleaseErrorCode =
  | "invalid-manifest"
  | "invalid-signature"
  | "signature-malformed"
  | "unknown-signing-key"
  | "unsupported-algorithm"
  | "official-source-mismatch"
  | "tarball-mismatch"
  | "invalid-key";

/** Safe failure: messages name the field or reason, never secret bytes. */
export class ClientReleaseError extends Error {
  readonly code: ClientReleaseErrorCode;

  constructor(code: ClientReleaseErrorCode, message: string) {
    super(message);
    this.name = "ClientReleaseError";
    this.code = code;
  }
}

/** A parsed SemVer version. Build metadata is accepted but ignored for ordering. */
export interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (string | number)[];
  readonly raw: string;
}

/**
 * Parse an exact SemVer. Leading-zero numeric prerelease identifiers are rejected, matching the
 * SemVer spec closely enough that two verifiers never disagree about a version.
 * @param value - candidate version.
 * @returns the parsed version, or undefined when malformed.
 */
export function parseSemver(value: string): ParsedSemver | undefined {
  if (typeof value !== "string") return undefined;
  const match = SEMVER_RE.exec(value);
  if (!match) return undefined;
  const prerelease: (string | number)[] = [];
  const prereleaseText = match[4];
  if (prereleaseText !== undefined) {
    for (const identifier of prereleaseText.split(".")) {
      if (identifier === "") return undefined;
      if (/^\d+$/.test(identifier)) {
        if (identifier.length > 1 && identifier.startsWith("0")) return undefined;
        prerelease.push(Number(identifier));
      } else {
        prerelease.push(identifier);
      }
    }
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
    raw: value,
  };
}

/** Whether the value is a stable SemVer (no prerelease suffix). */
export function isStableSemver(value: string): boolean {
  const parsed = parseSemver(value);
  return parsed !== undefined && parsed.prerelease.length === 0;
}

/** Compare two parsed versions per SemVer precedence. */
export function compareParsedSemver(left: ParsedSemver, right: ParsedSemver): number {
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;
  const a = left.prerelease;
  const b = right.prerelease;
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = a[index];
    const rightPart = b[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    const leftNumeric = typeof leftPart === "number";
    const rightNumeric = typeof rightPart === "number";
    if (leftNumeric && rightNumeric) return leftPart < rightPart ? -1 : 1;
    if (leftNumeric) return -1;
    if (rightNumeric) return 1;
    return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}

/**
 * Compare two SemVer strings. Returns undefined when either side is not exact SemVer.
 * @param left - version.
 * @param right - version.
 * @returns negative/zero/positive, or undefined.
 */
export function compareSemver(left: string, right: string): number | undefined {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (a === undefined || b === undefined) return undefined;
  return compareParsedSemver(a, b);
}

/**
 * Minimal SemVer range matching for `dsh.compatibility` (`^`, `~`, comparators, `||`, `*`).
 * It intentionally rejects malformed ranges rather than treating them as "matches everything".
 * @param version - exact device DSH version.
 * @param range - manifest compatibility range.
 * @returns true only when the range is valid and the version satisfies it.
 */
export function dshVersionSatisfies(version: string, range: string): boolean {
  const parsed = parseSemver(version);
  if (parsed === undefined || typeof range !== "string") return false;
  const trimmed = range.trim();
  if (trimmed === "") return false;
  return trimmed.split("||").some((clause) => clauseMatches(parsed, clause.trim()));
}

function clauseMatches(version: ParsedSemver, clause: string): boolean {
  if (clause === "") return false;
  if (clause === "*" || clause.toLowerCase() === "x") return true;
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(clause);
  if (hyphen) {
    const lower = parseSemver(hyphen[1]!);
    const upper = parseSemver(hyphen[2]!);
    if (lower === undefined || upper === undefined) return false;
    return compareParsedSemver(version, lower) >= 0 && compareParsedSemver(version, upper) <= 0;
  }
  for (const token of clause.split(/\s+/)) {
    if (token === "") continue;
    if (!tokenMatches(version, token)) return false;
  }
  return true;
}

function tokenMatches(version: ParsedSemver, token: string): boolean {
  if (token === "*" || token.toLowerCase() === "x") return true;
  if (token.startsWith("^")) return within(version, caretBounds(token.slice(1)));
  if (token.startsWith("~")) return within(version, tildeBounds(token.slice(1)));
  const comparator = /^(>=|<=|>|<|=)?(.+)$/.exec(token);
  if (!comparator) return false;
  const operator = comparator[1] ?? "=";
  const base = parseSemver(comparator[2]!);
  if (base === undefined) return false;
  const order = compareParsedSemver(version, base);
  switch (operator) {
    case ">=":
      return order >= 0;
    case "<=":
      return order <= 0;
    case ">":
      return order > 0;
    case "<":
      return order < 0;
    default:
      return order === 0;
  }
}

function within(
  version: ParsedSemver,
  bounds: { readonly lower: ParsedSemver; readonly upper: ParsedSemver } | undefined,
): boolean {
  if (bounds === undefined) return false;
  return (
    compareParsedSemver(version, bounds.lower) >= 0 &&
    compareParsedSemver(version, bounds.upper) < 0
  );
}

function caretBounds(text: string): { lower: ParsedSemver; upper: ParsedSemver } | undefined {
  const base = parseSemver(text);
  if (base === undefined) return undefined;
  let upper: ParsedSemver;
  if (base.major > 0) {
    upper = synthetic(base.major + 1, 0, 0);
  } else if (base.minor > 0) {
    upper = synthetic(0, base.minor + 1, 0);
  } else {
    upper = synthetic(0, 0, base.patch + 1);
  }
  return { lower: base, upper };
}

function tildeBounds(text: string): { lower: ParsedSemver; upper: ParsedSemver } | undefined {
  const base = parseSemver(text);
  if (base === undefined) return undefined;
  return { lower: base, upper: synthetic(base.major, base.minor + 1, 0) };
}

/** Upper bounds use `-0` so the next minor/major's prereleases are excluded too. */
function synthetic(major: number, minor: number, patch: number): ParsedSemver {
  return { major, minor, patch, prerelease: [0], raw: `${major}.${minor}.${patch}-0` };
}

/** A public key pinned by keyId. Inputs may be PEM, raw base64/hex, Buffer, or a KeyObject. */
export interface ClientReleaseSigningKey {
  readonly keyId: string;
  readonly publicKey: unknown;
}

export type SigningKeyInput =
  | readonly ClientReleaseSigningKey[]
  | Readonly<Record<string, unknown>>
  | ReadonlyMap<string, KeyObject>
  | { readonly keys: readonly ClientReleaseSigningKey[] }
  | undefined
  | null;

/**
 * Normalize every supported pinned-key configuration into `keyId -> Ed25519 KeyObject`.
 * Any malformed entry is an error: a half-configured key ring must not silently drop a key.
 * @param input - array/map/`{keys}` config, or an already-normalized Map.
 * @returns the key map (possibly empty; callers fail closed on empty).
 */
export function normalizeSigningKeys(input: SigningKeyInput): Map<string, KeyObject> {
  const result = new Map<string, KeyObject>();
  if (input === undefined || input === null) return result;
  if (input instanceof Map) {
    for (const [keyId, key] of input) {
      result.set(requireKeyId(keyId), requireEd25519(key));
    }
    return result;
  }
  const entries: readonly unknown[] = Array.isArray(input)
    ? input
    : isRecord(input) && Array.isArray(input.keys)
      ? input.keys
      : isRecord(input)
        ? Object.entries(input).map(([keyId, publicKey]) => ({ keyId, publicKey }))
        : [];
  for (const entry of entries) {
    if (!isRecord(entry)) {
      throw new ClientReleaseError("invalid-key", "signing key entry must be an object");
    }
    const keyId = requireKeyId(entry.keyId);
    const publicKey = entry.publicKey ?? entry.key ?? entry.publicKeyPem;
    result.set(keyId, normalizePublicKey(publicKey));
  }
  return result;
}

/**
 * Convert one pinned public key into an Ed25519 KeyObject.
 * Canonical encoding is base64 of the raw 32-byte key; SPKI PEM and raw hex are also accepted.
 * @param input - public key in a supported encoding.
 * @returns the Ed25519 public key object.
 */
export function normalizePublicKey(input: unknown): KeyObject {
  if (input instanceof KeyObject) return requireEd25519(input);
  if (Buffer.isBuffer(input)) {
    if (input.length === 32) return keyFromRaw(input);
    return publicKeyFromText(input.toString("utf8").trim());
  }
  if (typeof input === "string") return publicKeyFromText(input.trim());
  if (isRecord(input) && typeof input.publicKey === "string") {
    return publicKeyFromText(input.publicKey.trim());
  }
  throw new ClientReleaseError("invalid-key", "public key must be PEM, base64, hex, Buffer, or KeyObject");
}

function publicKeyFromText(text: string): KeyObject {
  if (text.startsWith("-----BEGIN")) {
    try {
      return requireEd25519(createPublicKey(text));
    } catch (error) {
      if (error instanceof ClientReleaseError) throw error;
      throw new ClientReleaseError("invalid-key", "public key PEM is not valid");
    }
  }
  const compact = text.replace(/\s+/g, "");
  if (/^[0-9a-fA-F]{64}$/.test(compact)) return keyFromRaw(Buffer.from(compact, "hex"));
  const base64 = compact.replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new ClientReleaseError("invalid-key", "public key is not valid base64, hex, or PEM");
  }
  let padded = base64;
  while (padded.length % 4 !== 0) padded += "=";
  let decoded: Buffer;
  try {
    decoded = Buffer.from(padded, "base64");
  } catch {
    throw new ClientReleaseError("invalid-key", "public key is not valid base64");
  }
  if (decoded.length === 32) return keyFromRaw(decoded);
  if (decoded.length === 44 && decoded.subarray(0, 12).equals(ED25519_SPKI_PREFIX)) {
    try {
      return requireEd25519(createPublicKey({ key: decoded, format: "der", type: "spki" }));
    } catch {
      throw new ClientReleaseError("invalid-key", "public key SPKI is not valid");
    }
  }
  throw new ClientReleaseError("invalid-key", "public key must be a raw 32-byte Ed25519 key");
}

function keyFromRaw(raw: Buffer): KeyObject {
  try {
    return requireEd25519(
      createPublicKey({
        key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
        format: "der",
        type: "spki",
      }),
    );
  } catch (error) {
    if (error instanceof ClientReleaseError) throw error;
    throw new ClientReleaseError("invalid-key", "public key is not a valid Ed25519 key");
  }
}

function requireEd25519(key: KeyObject): KeyObject {
  if (key.asymmetricKeyType !== "ed25519") {
    throw new ClientReleaseError("invalid-key", "public key must be Ed25519");
  }
  return key;
}

function requireKeyId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ClientReleaseError("invalid-key", "signing key needs a non-empty keyId");
  }
  return value;
}

/**
 * Decode the detached signature asset. Canonical is base64 text (optional trailing newline);
 * a raw 64-byte file or 128-char hex is accepted for operational flexibility.
 * @param bytes - signature file bytes.
 * @returns the 64-byte Ed25519 signature.
 */
export function decodeClientReleaseSignature(bytes: Uint8Array): Buffer {
  const buffer = Buffer.from(bytes);
  if (buffer.length === 64) return buffer;
  const text = buffer.toString("utf8").trim();
  if (/^[0-9a-fA-F]{128}$/.test(text)) return Buffer.from(text, "hex");
  const compact = text.replace(/\s+/g, "");
  const base64 = compact.replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new ClientReleaseError("signature-malformed", "signature is not base64, hex, or raw bytes");
  }
  let padded = base64;
  while (padded.length % 4 !== 0) padded += "=";
  const decoded = Buffer.from(padded, "base64");
  if (decoded.length !== 64) {
    throw new ClientReleaseError("signature-malformed", "signature must be 64 bytes");
  }
  return decoded;
}

/** The exact official asset URL for one release asset. No caller-supplied host or path. */
export function officialReleaseAssetUrl(
  tag: string,
  asset: string,
  repository: string = OFFICIAL_CLIENT_REPOSITORY,
): string {
  if (!STABLE_CLIENT_TAG.test(tag)) {
    throw new ClientReleaseError("official-source-mismatch", "tag is not a stable client release tag");
  }
  requireAssetName(asset);
  return `https://github.com/${repository}/releases/download/${tag}/${asset}`;
}

/** Canonical asset names and official URLs for one stable client version. */
export function clientReleaseAssetNames(
  version: string,
  repository: string = OFFICIAL_CLIENT_REPOSITORY,
): {
  readonly tag: string;
  readonly tarball: string;
  readonly manifest: string;
  readonly signature: string;
  readonly tarballUrl: string;
  readonly manifestUrl: string;
  readonly signatureUrl: string;
} {
  if (!isStableSemver(version)) {
    throw new ClientReleaseError("invalid-manifest", "version must be a stable SemVer");
  }
  const tag = `client-v${version}`;
  const tarball = `astronexus-client-${version}.tgz`;
  const manifest = `astronexus-client-${version}.manifest.json`;
  const signature = `${manifest}.sig`;
  return {
    tag,
    tarball,
    manifest,
    signature,
    tarballUrl: officialReleaseAssetUrl(tag, tarball, repository),
    manifestUrl: officialReleaseAssetUrl(tag, manifest, repository),
    signatureUrl: officialReleaseAssetUrl(tag, signature, repository),
  };
}

/** SHA-256 hex of raw bytes. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A manifest that passed signature and field validation. */
export interface VerifiedClientRelease {
  readonly version: string;
  readonly tag: string;
  readonly channel: "stable";
  readonly product: string;
  readonly manifestText: string;
  readonly manifestSha256: string;
  readonly packageName: string;
  readonly packageUrl: string;
  readonly packageTarball: string;
  readonly packageSha256: string;
  readonly packageSize: number;
  readonly dshCompatibility: string;
  readonly dshValidated: string | null;
  readonly dshNode: string | null;
  readonly minimumClientVersion: string;
  readonly requiresUpdater: boolean;
  readonly sourceRepository: string;
  readonly sourceCommit: string;
  readonly sourceRef: string;
  readonly signingKeyId: string;
  readonly distribution: string | null;
  readonly generatedAt: string | null;
}

export interface VerifyClientReleaseInput {
  readonly manifestBytes: Uint8Array;
  readonly signatureBytes: Uint8Array;
  /** Pinned keys. Empty/unknown keyId fails closed. */
  readonly keys: SigningKeyInput;
  /** Test seam; production callers always use the official repository. */
  readonly repository?: string;
  /** Computed SHA-256 of the downloaded tarball, when available. */
  readonly tarballSha256?: string;
  /** Computed size of the downloaded tarball, when available. */
  readonly tarballSize?: number;
}

/**
 * Verify one release manifest.
 *
 * Order matters: parse just enough to pick a pinned key, verify the signature over the exact
 * bytes, then validate every field. A malformed manifest, an unknown keyId, a missing signature,
 * a non-official URL/source, or a tarball hash/size mismatch all fail closed.
 * @param input - manifest bytes, detached signature bytes, keys, and optional tarball digest.
 * @returns the validated release record.
 */
export function verifyClientReleaseManifest(input: VerifyClientReleaseInput): VerifiedClientRelease {
  const manifestBuffer = Buffer.from(input.manifestBytes);
  if (manifestBuffer.length === 0) {
    throw new ClientReleaseError("invalid-manifest", "manifest is empty");
  }
  const manifestText = manifestBuffer.toString("utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifestText);
  } catch {
    throw new ClientReleaseError("invalid-manifest", "manifest is not valid JSON");
  }
  if (!isRecord(parsed)) {
    throw new ClientReleaseError("invalid-manifest", "manifest must be a JSON object");
  }
  const signing = isRecord(parsed.signing) ? parsed.signing : undefined;
  const keyId = firstString(signing?.keyId, parsed.signingKeyId);
  if (keyId === undefined) {
    throw new ClientReleaseError("invalid-manifest", "manifest is missing signing.keyId");
  }
  const algorithm = firstString(signing?.algorithm);
  if (algorithm !== undefined && algorithm !== "ed25519") {
    throw new ClientReleaseError("unsupported-algorithm", "signing algorithm must be ed25519");
  }
  const keys = normalizeSigningKeys(input.keys);
  const key = keys.get(keyId);
  if (key === undefined) {
    throw new ClientReleaseError("unknown-signing-key", "manifest signing keyId is not pinned");
  }
  const signature = decodeClientReleaseSignature(input.signatureBytes);
  if (!cryptoVerify(null, manifestBuffer, key, signature)) {
    throw new ClientReleaseError("invalid-signature", "manifest signature does not match pinned key");
  }

  const repository = input.repository ?? OFFICIAL_CLIENT_REPOSITORY;
  if (parsed.schemaVersion !== 2) {
    throw new ClientReleaseError("invalid-manifest", "manifest schemaVersion must be 2");
  }
  if (parsed.line !== "client") {
    throw new ClientReleaseError("invalid-manifest", "manifest line must be client");
  }
  const version = requireStableVersion(parsed.version, "version");
  const tag = requireString(parsed.tag, "tag");
  if (tag !== `client-v${version}`) {
    throw new ClientReleaseError("invalid-manifest", "tag must be client-v<version>");
  }
  if (parsed.channel !== CLIENT_RELEASE_CHANNEL) {
    throw new ClientReleaseError("invalid-manifest", "only the stable channel is allowed");
  }
  if (parsed.prerelease !== false) {
    throw new ClientReleaseError("invalid-manifest", "stable releases must not be prereleases");
  }
  const distribution = optionalString(parsed.distribution);
  if (distribution !== undefined && distribution !== "github-release") {
    throw new ClientReleaseError("invalid-manifest", "distribution must be github-release");
  }
  const product = requireString(parsed.product, "product");

  const pkg = requireRecord(parsed.package, "package");
  const packageName = requireString(pkg.name, "package.name");
  const packageVersion = optionalString(pkg.version);
  if (packageVersion !== undefined && packageVersion !== version) {
    throw new ClientReleaseError("invalid-manifest", "package.version must equal version");
  }
  const packageUrlField = optionalString(pkg.url);
  const packageTarballField = optionalString(pkg.tarball);
  let packageTarball: string;
  if (packageUrlField !== undefined) {
    const prefix = `https://github.com/${repository}/releases/download/${tag}/`;
    if (!packageUrlField.startsWith(prefix)) {
      throw new ClientReleaseError("official-source-mismatch", "package.url is not the official release URL");
    }
    packageTarball = packageUrlField.slice(prefix.length);
    requireAssetName(packageTarball);
    if (packageTarballField !== undefined && packageTarballField !== packageTarball) {
      throw new ClientReleaseError("invalid-manifest", "package.tarball must match package.url");
    }
  } else if (packageTarballField !== undefined) {
    requireAssetName(packageTarballField);
    packageTarball = packageTarballField;
  } else {
    throw new ClientReleaseError("invalid-manifest", "package.url or package.tarball is required");
  }
  const packageUrl = officialReleaseAssetUrl(tag, packageTarball, repository);
  if (packageUrlField !== undefined && packageUrlField !== packageUrl) {
    throw new ClientReleaseError("official-source-mismatch", "package.url is not canonical");
  }
  const packageSha256 = requireSha256(
    firstString(pkg.sha256, parsed.packageSha256),
    "package.sha256",
  );
  const packageSize = requirePositiveInteger(
    pkg.size ?? parsed.packageSize,
    "package.size",
  );

  const dsh = requireRecord(parsed.dsh, "dsh");
  const dshCompatibility = requireString(dsh.compatibility, "dsh.compatibility");
  const dshValidated = optionalString(dsh.validated);
  if (dshValidated !== undefined && parseSemver(dshValidated) === undefined) {
    throw new ClientReleaseError("invalid-manifest", "dsh.validated must be an exact SemVer");
  }
  const dshNode = optionalString(dsh.node);

  const minimumClientVersion = requireStableVersion(
    parsed.minimumClientVersion,
    "minimumClientVersion",
  );
  if (compareSemver(minimumClientVersion, version)! > 0) {
    throw new ClientReleaseError(
      "invalid-manifest",
      "minimumClientVersion must not exceed the release version",
    );
  }
  if (typeof parsed.requiresUpdater !== "boolean") {
    throw new ClientReleaseError("invalid-manifest", "requiresUpdater must be a boolean");
  }

  const source = requireRecord(parsed.source, "source");
  const sourceRepository = requireString(source.repository, "source.repository");
  if (sourceRepository !== repository) {
    throw new ClientReleaseError("official-source-mismatch", "source.repository is not official");
  }
  const sourceCommit = requireString(source.commit, "source.commit");
  if (!/^[0-9a-f]{40}$/.test(sourceCommit)) {
    throw new ClientReleaseError("invalid-manifest", "source.commit must be a 40-hex commit");
  }
  const sourceRef = requireString(source.ref, "source.ref");
  if (sourceRef !== `refs/tags/${tag}`) {
    throw new ClientReleaseError("invalid-manifest", "source.ref must be refs/tags/<tag>");
  }

  if (input.tarballSha256 !== undefined) {
    const computed = input.tarballSha256.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(computed) || computed !== packageSha256) {
      throw new ClientReleaseError("tarball-mismatch", "tarball SHA-256 does not match manifest");
    }
  }
  if (input.tarballSize !== undefined) {
    if (!Number.isSafeInteger(input.tarballSize) || input.tarballSize !== packageSize) {
      throw new ClientReleaseError("tarball-mismatch", "tarball size does not match manifest");
    }
  }

  return {
    version,
    tag,
    channel: "stable",
    product,
    manifestText,
    manifestSha256: sha256Hex(manifestBuffer),
    packageName,
    packageUrl,
    packageTarball,
    packageSha256,
    packageSize,
    dshCompatibility,
    dshValidated: dshValidated ?? null,
    dshNode: dshNode ?? null,
    minimumClientVersion,
    requiresUpdater: parsed.requiresUpdater,
    sourceRepository,
    sourceCommit,
    sourceRef,
    signingKeyId: keyId,
    distribution: distribution ?? null,
    generatedAt: optionalString(parsed.generatedAt) ?? null,
  };
}

function requireAssetName(value: string): void {
  if (!SAFE_ASSET_NAME.test(value) || value.includes("..")) {
    throw new ClientReleaseError("invalid-manifest", "release asset name is not safe");
  }
}

function requireStableVersion(value: unknown, field: string): string {
  const text = requireString(value, field);
  if (!isStableSemver(text)) {
    throw new ClientReleaseError("invalid-manifest", `${field} must be a stable SemVer`);
  }
  return text;
}

function requireSha256(value: string | undefined, field: string): string {
  if (value === undefined || !/^[0-9a-fA-F]{64}$/.test(value)) {
    throw new ClientReleaseError("invalid-manifest", `${field} must be 64 hex characters`);
  }
  return value.toLowerCase();
}

function requirePositiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new ClientReleaseError("invalid-manifest", `${field} must be a positive integer`);
  }
  return value;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ClientReleaseError("invalid-manifest", `${field} must be a non-empty string`);
  }
  return value;
}

function optionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new ClientReleaseError("invalid-manifest", "optional string field is malformed");
  }
  return value;
}

function firstString(...values: readonly unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return undefined;
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new ClientReleaseError("invalid-manifest", `${field} must be an object`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
