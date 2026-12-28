/**
 * Client release manifest v2 verification.
 *
 * Security invariant: the detached Ed25519 signature is checked against the EXACT manifest
 * bytes with locally pinned keys BEFORE any field is parsed or trusted. Release URLs are
 * constructed from the fixed repository/tag/asset convention; a manifest may only repeat that
 * exact URL, never redirect the helper elsewhere.
 */
import { createPublicKey, verify as verifySignature } from "node:crypto";
import {
  ALLOWED_CHANNEL,
  ALLOWED_DISTRIBUTION,
  MANIFEST_SCHEMA_VERSION,
  OFFICIAL_REPOSITORY,
  PACKAGE_NAME,
  RELEASE_TAG_PREFIX,
  TARBALL_PREFIX,
  TRUSTED_KEYS_SCHEMA_VERSION,
} from "./constants.js";
import { updaterError } from "./errors.js";
import { compareVersions, isStableVersion, isStrictVersion, satisfies } from "./semver.js";

const KEY_ID = /^\S{1,128}$/;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const HEX_64 = /^[0-9a-fA-F]{64}$/;
const HEX_128 = /^[0-9a-fA-F]{128}$/;
const HEX_40 = /^[0-9a-f]{40}$/;

export function releaseTag(version) {
  return `${RELEASE_TAG_PREFIX}${version}`;
}

export function officialAssetNames(version) {
  const stem = `${TARBALL_PREFIX}${version}`;
  return {
    tarball: `${stem}.tgz`,
    manifest: `${stem}.manifest.json`,
    signature: `${stem}.manifest.json.sig`,
  };
}

export function officialReleaseBaseUrl(version, repository = OFFICIAL_REPOSITORY) {
  return `https://github.com/${repository}/releases/download/${releaseTag(version)}`;
}

export function officialTarballUrl(version, repository = OFFICIAL_REPOSITORY) {
  return `${officialReleaseBaseUrl(version, repository)}/${officialAssetNames(version).tarball}`;
}

function publicKeyFromRaw(raw) {
  return createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") },
    format: "jwk",
  });
}

function normalizePublicKey(value) {
  if (value !== null && typeof value === "object" && typeof value.export === "function") {
    if (value.asymmetricKeyType !== undefined && value.asymmetricKeyType !== "ed25519") {
      throw updaterError("key-invalid", "trusted key is not an Ed25519 public key");
    }
    return value;
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const raw = Buffer.from(value);
    if (raw.length === 32) return publicKeyFromRaw(raw);
    return normalizePublicKey(raw.toString("utf8").trim());
  }
  if (typeof value !== "string") {
    throw updaterError("key-invalid", "trusted public key must be a string, buffer or KeyObject");
  }
  const text = value.trim();
  if (text.startsWith("-----BEGIN")) {
    let key;
    try {
      key = createPublicKey({ key: text, format: "pem" });
    } catch (error) {
      throw updaterError("key-invalid", "trusted PEM public key could not be parsed", error);
    }
    if (key.asymmetricKeyType !== "ed25519") {
      throw updaterError("key-invalid", "trusted key is not an Ed25519 public key");
    }
    return key;
  }
  const compact = text.replace(/\s+/g, "");
  if (HEX_64.test(compact)) return publicKeyFromRaw(Buffer.from(compact, "hex"));
  const base64 = compact.replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw updaterError("key-invalid", "trusted public key is not valid base64, hex or PEM");
  }
  let padded = base64;
  while (padded.length % 4 !== 0) padded += "=";
  const decoded = Buffer.from(padded, "base64");
  if (decoded.length === 32) return publicKeyFromRaw(decoded);
  if (decoded.length === 44 && decoded.subarray(0, 12).equals(ED25519_SPKI_PREFIX)) {
    let key;
    try {
      key = createPublicKey({ key: decoded, format: "der", type: "spki" });
    } catch (error) {
      throw updaterError("key-invalid", "trusted SPKI public key could not be parsed", error);
    }
    if (key.asymmetricKeyType !== "ed25519") {
      throw updaterError("key-invalid", "trusted key is not an Ed25519 public key");
    }
    return key;
  }
  throw updaterError("key-invalid", "trusted Ed25519 public key must be raw 32 bytes");
}

/**
 * Parse the shared pinned-key JSON (or an array/map already in memory).
 * @returns {Map<string, import("node:crypto").KeyObject>}
 */
export function parseTrustedKeys(input) {
  if (input instanceof Map) {
    const result = new Map();
    for (const [keyId, value] of input) {
      if (typeof keyId !== "string" || !KEY_ID.test(keyId)) {
        throw updaterError("key-invalid", "trusted keyId is invalid");
      }
      result.set(keyId, normalizePublicKey(value));
    }
    return result;
  }
  let entries;
  if (Array.isArray(input)) {
    entries = input;
  } else if (input !== null && typeof input === "object" && Array.isArray(input.keys)) {
    if (
      input.schemaVersion !== undefined
      && input.schemaVersion !== TRUSTED_KEYS_SCHEMA_VERSION
    ) {
      throw updaterError("key-invalid", "unsupported trusted key schema version");
    }
    entries = input.keys;
  } else if (input !== null && typeof input === "object") {
    entries = Object.entries(input).map(([keyId, publicKey]) => ({ keyId, publicKey }));
  } else {
    throw updaterError("key-invalid", "trusted keys must be an array, map or JSON object");
  }
  const result = new Map();
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw updaterError("key-invalid", "trusted key entry must be an object");
    }
    const keyId = entry.keyId;
    if (typeof keyId !== "string" || !KEY_ID.test(keyId)) {
      throw updaterError("key-invalid", "trusted keyId is invalid");
    }
    if (entry.algorithm !== undefined && entry.algorithm !== "ed25519") {
      throw updaterError("key-invalid", "trusted key algorithm must be ed25519");
    }
    if (result.has(keyId)) throw updaterError("key-invalid", "duplicate trusted keyId");
    result.set(keyId, normalizePublicKey(entry.publicKey ?? entry.key ?? entry.publicKeyPem));
  }
  return result;
}

/**
 * Decode the detached signature. Canonical form is base64 text; raw 64-byte buffers and
 * 128-character hex are accepted for tooling compatibility.
 */
export function decodeSignature(input) {
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    const raw = Buffer.from(input);
    if (raw.length === 64) return raw;
    input = raw.toString("utf8");
  }
  if (typeof input !== "string") {
    throw updaterError("signature-missing", "detached signature is missing");
  }
  const text = input.replace(/\s+/g, "");
  if (text === "") throw updaterError("signature-missing", "detached signature is empty");
  if (HEX_128.test(text)) return Buffer.from(text, "hex");
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
  let padded = base64;
  while (padded.length % 4 !== 0) padded += "=";
  const decoded = Buffer.from(padded, "base64");
  if (decoded.length !== 64) {
    throw updaterError("signature-format", "detached signature is not a 64-byte Ed25519 signature");
  }
  return decoded;
}

/**
 * @param {Buffer} manifestBytes - exact manifest file bytes.
 * @param {string|Buffer} signature - detached signature file content.
 * @param {Map<string, import("node:crypto").KeyObject>|object|Array} trustedKeys
 * @returns {{ keyId: string }}
 */
export function verifyManifestSignature(manifestBytes, signature, trustedKeys) {
  if (!Buffer.isBuffer(manifestBytes)) {
    throw updaterError("manifest-invalid", "manifest bytes must be a Buffer");
  }
  const keys = trustedKeys instanceof Map ? trustedKeys : parseTrustedKeys(trustedKeys);
  if (keys.size === 0) {
    throw updaterError("no-trusted-keys", "no pinned release signing keys are configured");
  }
  const rawSignature = decodeSignature(signature);
  for (const [keyId, key] of keys) {
    let valid = false;
    try {
      valid = verifySignature(null, manifestBytes, key, rawSignature);
    } catch {
      valid = false;
    }
    if (valid) return { keyId };
  }
  throw updaterError("signature-invalid", "manifest signature is not valid for any pinned key");
}

function fail(code, message) {
  throw updaterError(code, message);
}

function requireString(object, key, code = "manifest-invalid") {
  const value = object?.[key];
  if (typeof value !== "string" || value === "") fail(code, `manifest field ${key} is missing`);
  return value;
}

/**
 * Verify a complete v2 release manifest against local policy.
 *
 * @param {object} options
 * @param {Buffer} options.manifestBytes - exact bytes that were signed.
 * @param {string|Buffer} options.signature - detached .sig content.
 * @param {Map<string, import("node:crypto").KeyObject>|object|Array} options.trustedKeys
 * @param {string} options.targetVersion - job target version (strict stable semver).
 * @param {string} options.currentVersion - locally installed client-agent version.
 * @param {string} options.dshVersion - locally detected DSH version.
 * @param {string} [options.expectedRepository] - test hook; production uses the fixed repo.
 * @returns {{ manifest: object, keyId: string, tarballAsset: string, officialUrl: string }}
 */
export function verifyReleaseManifest({
  manifestBytes,
  signature,
  trustedKeys,
  targetVersion,
  currentVersion,
  dshVersion,
  expectedRepository = OFFICIAL_REPOSITORY,
}) {
  if (!isStableVersion(targetVersion)) {
    fail("target-version", "update target must be a strict stable semver version");
  }
  if (!isStrictVersion(currentVersion)) {
    fail("current-version", "locally installed client version is not valid semver");
  }
  if (typeof dshVersion !== "string" || dshVersion.trim() === "") {
    fail("dsh-version-unavailable", "local DSH version is unavailable; refusing an automatic update");
  }

  const { keyId } = verifyManifestSignature(manifestBytes, signature, trustedKeys);

  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
  } catch (error) {
    throw updaterError("manifest-invalid", "manifest is not valid JSON", error);
  }
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    fail("manifest-invalid", "manifest must be a JSON object");
  }
  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    fail("manifest-schema", "manifest schemaVersion must be 2");
  }
  if (manifest.line !== "client") fail("manifest-line", "manifest line must be client");
  if (manifest.version !== targetVersion) {
    fail("manifest-version", "manifest version does not match the update target");
  }
  const tag = releaseTag(targetVersion);
  if (manifest.tag !== tag) fail("manifest-tag", "manifest tag does not match the fixed release tag");
  if (manifest.channel !== ALLOWED_CHANNEL) fail("manifest-channel", "only the stable channel is allowed");
  if (manifest.prerelease !== false) fail("manifest-prerelease", "prerelease manifests are not allowed");
  if (manifest.distribution !== undefined && manifest.distribution !== ALLOWED_DISTRIBUTION) {
    fail("manifest-distribution", "manifest distribution must be github-release");
  }
  if (typeof manifest.product !== "string" || manifest.product.trim() === "") {
    fail("manifest-product", "manifest product is missing");
  }

  const assets = officialAssetNames(targetVersion);
  const pkg = manifest.package;
  if (pkg === null || typeof pkg !== "object" || Array.isArray(pkg)) {
    fail("manifest-package", "manifest package is missing");
  }
  if (pkg.name !== PACKAGE_NAME) fail("manifest-package", "manifest package name is not the client agent");
  if (pkg.version !== undefined && pkg.version !== targetVersion) {
    fail("manifest-package", "manifest package version does not match the update target");
  }
  const expectedUrl = officialTarballUrl(targetVersion, expectedRepository);
  if (pkg.tarball !== undefined && pkg.tarball !== assets.tarball) {
    fail("manifest-package", "manifest tarball name does not match the fixed asset name");
  }
  if (pkg.url !== undefined && pkg.url !== expectedUrl) {
    fail("manifest-url", "manifest package.url is not the fixed official release URL");
  }
  if (pkg.tarball === undefined && pkg.url === undefined) {
    fail("manifest-package", "manifest package.url or package.tarball is required");
  }
  const declaredSha = pkg.sha256 ?? manifest.packageSha256;
  if (typeof declaredSha !== "string" || !/^[0-9a-fA-F]{64}$/.test(declaredSha)) {
    fail("manifest-package", "manifest package.sha256 must be 64 lowercase hex characters");
  }
  const declaredSize = pkg.size ?? manifest.packageSize;
  if (!Number.isSafeInteger(declaredSize) || declaredSize <= 0) {
    fail("manifest-package", "manifest package.size must be a positive integer");
  }
  pkg.sha256 = declaredSha.toLowerCase();
  pkg.size = declaredSize;

  const dsh = manifest.dsh;
  if (dsh === null || typeof dsh !== "object" || Array.isArray(dsh)) {
    fail("manifest-dsh", "manifest dsh compatibility metadata is missing");
  }
  if (typeof dsh.compatibility !== "string" || dsh.compatibility.trim() === "") {
    fail("manifest-dsh", "manifest dsh.compatibility is missing");
  }
  if (dsh.validated !== undefined && !isStrictVersion(dsh.validated)) {
    fail("manifest-dsh", "manifest dsh.validated must be an exact semver version");
  }
  let compatible = false;
  try {
    compatible = satisfies(dshVersion, dsh.compatibility);
  } catch {
    fail("manifest-dsh", "manifest dsh.compatibility is not a valid range");
  }
  if (!compatible) {
    fail(
      "dsh-incompatible",
      `local DSH ${dshVersion} does not satisfy manifest compatibility ${dsh.compatibility}`,
    );
  }

  if (manifest.requiresUpdater !== true) {
    fail("manifest-updater", "manifest must require the updater helper");
  }
  if (!isStableVersion(manifest.minimumClientVersion)) {
    fail("manifest-minimum", "manifest minimumClientVersion must be stable semver");
  }
  if (compareVersions(manifest.minimumClientVersion, targetVersion) > 0) {
    fail("manifest-minimum", "manifest minimumClientVersion must not exceed the release version");
  }
  if (compareVersions(currentVersion, manifest.minimumClientVersion) < 0) {
    fail(
      "client-too-old",
      `installed client ${currentVersion} is older than minimumClientVersion ${manifest.minimumClientVersion}`,
    );
  }
  if (compareVersions(targetVersion, currentVersion) <= 0) {
    fail("downgrade", `update target ${targetVersion} is not newer than installed ${currentVersion}`);
  }

  const source = manifest.source;
  if (source === null || typeof source !== "object" || Array.isArray(source)) {
    fail("manifest-source", "manifest source is missing");
  }
  if (source.repository !== expectedRepository) {
    fail("manifest-source", "manifest source repository is not the official repository");
  }
  if (source.ref !== `refs/tags/${tag}`) {
    fail("manifest-source", "manifest source ref is not the fixed release tag");
  }
  if (typeof source.commit !== "string" || !HEX_40.test(source.commit)) {
    fail("manifest-source", "manifest source commit must be a 40-character lowercase SHA");
  }

  const signing = manifest.signing;
  const declaredKeyId = signing?.keyId ?? manifest.signingKeyId;
  if (declaredKeyId !== keyId) {
    fail("manifest-key", "manifest signing keyId does not match the pinned key that verified the signature");
  }
  if (signing !== undefined) {
    if (signing === null || typeof signing !== "object" || Array.isArray(signing)) {
      fail("manifest-key", "manifest signing metadata is malformed");
    }
    if (signing.algorithm !== undefined && signing.algorithm !== "ed25519") {
      fail("manifest-key", "manifest signing algorithm must be ed25519");
    }
  }

  return { manifest, keyId, tarballAsset: assets.tarball, officialUrl: expectedUrl };
}
