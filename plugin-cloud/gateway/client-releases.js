/**
 * Owner-triggered client release catalog refresh.
 *
 * The cloud never accepts a URL, command, profile, or manifest from a request body. It asks the
 * fixed official GitHub repository for its releases, downloads the manifest/signature/tarball
 * from URLs constructed from the fixed repository + tag + asset name, and accepts a release only
 * after the Ed25519 signature over the exact manifest bytes and the tarball SHA-256/size have
 * both passed. Any missing signature, unknown key, non-official URL, or hash mismatch skips the
 * release; a failed refresh leaves the previously verified catalog untouched.
 *
 * @module @astronexus/dsh-plugin-gateway/client-releases
 */
import { readFileSync } from "node:fs";

import {
  ClientReleaseError,
  OFFICIAL_CLIENT_REPOSITORY,
  clientReleaseAssetNames,
  isStableSemver,
  normalizeSigningKeys,
  officialReleaseAssetUrl,
  sha256Hex,
  verifyClientReleaseManifest,
} from "@astronexus/dsh-domain/executor/client-release.ts";

/** Fixed GitHub API endpoint. Tests inject a fake fetch instead of changing this URL. */
export const CLIENT_RELEASES_API_URL =
  `https://api.github.com/repos/${OFFICIAL_CLIENT_REPOSITORY}/releases?per_page=100`;

/** Hard cap for a downloaded release tarball; the manifest must also agree on the size. */
export const DEFAULT_MAX_TARBALL_BYTES = 64 * 1024 * 1024;

const MAX_MANIFEST_BYTES = 512 * 1024;
const MAX_SIGNATURE_BYTES = 8 * 1024;
const FETCH_HEADERS = {
  accept: "application/vnd.github+json",
  "user-agent": "astronexus-cloud",
};

/**
 * Load pinned release-signing keys from trusted configuration, a trusted file, or the
 * environment. Invalid configuration yields an empty key ring (fail closed), never a default.
 * @param config - gateway row config.
 * @param env - process environment.
 * @returns key map plus a safe error label for logging.
 */
export function loadClientReleaseSigningKeys(config = {}, env = process.env) {
  let input;
  let error = null;
  const inline = config?.clientReleaseSigningKeys;
  const path =
    config?.clientReleaseSigningKeysPath ??
    env["ASTRONEXUS_CLIENT_RELEASE_SIGNING_KEYS_PATH"];
  const envJson = env["ASTRONEXUS_CLIENT_RELEASE_SIGNING_KEYS"];
  try {
    if (inline !== undefined && inline !== null) {
      input = inline;
    } else if (typeof path === "string" && path.trim() !== "") {
      input = JSON.parse(readFileSync(path, "utf8"));
    } else if (typeof envJson === "string" && envJson.trim() !== "") {
      input = JSON.parse(envJson);
    }
  } catch {
    error = "signing-keys-unreadable";
  }
  try {
    return { keys: normalizeSigningKeys(input), error };
  } catch {
    return { keys: new Map(), error: "signing-keys-invalid" };
  }
}

/**
 * Fetch, verify, and return stable client releases. The caller persists the accepted records.
 * @param options - fetch seam, pinned keys, limits.
 * @returns accepted releases, per-release failures, and a request-level error when applicable.
 */
export async function fetchVerifiedClientReleases({
  fetchImpl = globalThis.fetch,
  keys,
  maxTarballBytes = DEFAULT_MAX_TARBALL_BYTES,
  now,
} = {}) {
  const keyMap = normalizeSigningKeys(keys);
  if (keyMap.size === 0) {
    return { ok: false, error: "no-signing-keys", releases: [], errors: [], fetchedAt: now };
  }
  if (typeof fetchImpl !== "function") {
    return { ok: false, error: "fetch-unavailable", releases: [], errors: [], fetchedAt: now };
  }
  let releaseList;
  try {
    releaseList = await fetchJson(fetchImpl, CLIENT_RELEASES_API_URL);
  } catch {
    return { ok: false, error: "release-list-failed", releases: [], errors: [], fetchedAt: now };
  }
  if (!Array.isArray(releaseList)) {
    return { ok: false, error: "release-list-invalid", releases: [], errors: [], fetchedAt: now };
  }

  const releases = [];
  const errors = [];
  for (const item of releaseList) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    if (item.draft === true || item.prerelease === true) continue;
    const tag = typeof item.tag_name === "string" ? item.tag_name : "";
    const match = /^client-v(.+)$/.exec(tag);
    if (!match) continue;
    const version = match[1];
    if (!isStableSemver(version)) continue;
    const names = new Set(
      (Array.isArray(item.assets) ? item.assets : [])
        .map((asset) => (asset && typeof asset === "object" ? asset.name : undefined))
        .filter((name) => typeof name === "string"),
    );
    const manifestAsset = pickManifestAsset(names, version);
    if (manifestAsset === undefined) {
      errors.push({ tag, code: "manifest-asset-missing" });
      continue;
    }
    const signatureAsset = pickSignatureAsset(names, manifestAsset);
    if (signatureAsset === undefined) {
      errors.push({ tag, code: "signature-asset-missing" });
      continue;
    }
    try {
      const manifestBytes = await fetchAsset(
        fetchImpl,
        tag,
        manifestAsset,
        MAX_MANIFEST_BYTES,
      );
      const signatureBytes = await fetchAsset(
        fetchImpl,
        tag,
        signatureAsset,
        MAX_SIGNATURE_BYTES,
      );
      // Verify the signature and every manifest field before trusting the tarball name/size.
      const firstPass = verifyClientReleaseManifest({
        manifestBytes,
        signatureBytes,
        keys: keyMap,
      });
      if (firstPass.version !== version) {
        throw new ClientReleaseError("invalid-manifest", "manifest version does not match tag");
      }
      if (!names.has(firstPass.packageTarball)) {
        throw new ClientReleaseError("invalid-manifest", "tarball asset is not on the release");
      }
      if (firstPass.packageSize > maxTarballBytes) {
        throw new ClientReleaseError("invalid-manifest", "tarball exceeds the configured limit");
      }
      const tarballBytes = await fetchAsset(
        fetchImpl,
        tag,
        firstPass.packageTarball,
        maxTarballBytes,
      );
      const verified = verifyClientReleaseManifest({
        manifestBytes,
        signatureBytes,
        keys: keyMap,
        tarballSha256: sha256Hex(tarballBytes),
        tarballSize: tarballBytes.length,
      });
      releases.push(verified);
    } catch (error) {
      errors.push({
        tag,
        code: error instanceof ClientReleaseError ? error.code : "release-verification-failed",
      });
    }
  }
  return { ok: true, error: null, releases, errors, fetchedAt: now };
}

function pickManifestAsset(names, version) {
  const canonical = clientReleaseAssetNames(version).manifest;
  if (names.has(canonical)) return canonical;
  for (const name of names) {
    if (name.endsWith(".manifest.json")) return name;
  }
  return undefined;
}

function pickSignatureAsset(names, manifestAsset) {
  const direct = `${manifestAsset}.sig`;
  if (names.has(direct)) return direct;
  if (manifestAsset.endsWith(".manifest.json")) {
    const stem = manifestAsset.slice(0, -".manifest.json".length);
    if (names.has(`${stem}.sig`)) return `${stem}.sig`;
  }
  for (const name of names) {
    if (name.endsWith(".sig")) return name;
  }
  return undefined;
}

async function fetchAsset(fetchImpl, tag, asset, maxBytes) {
  const url = officialReleaseAssetUrl(tag, asset);
  const response = await fetchImpl(url, { headers: FETCH_HEADERS });
  if (!response || typeof response !== "object") {
    throw new ClientReleaseError("invalid-manifest", "release asset fetch failed");
  }
  if (response.ok !== true) {
    throw new ClientReleaseError("invalid-manifest", "release asset fetch was not successful");
  }
  const declaredLength = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new ClientReleaseError("invalid-manifest", "release asset is too large");
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > maxBytes) {
    throw new ClientReleaseError("invalid-manifest", "release asset is too large");
  }
  return bytes;
}

async function fetchJson(fetchImpl, url) {
  const response = await fetchImpl(url, { headers: FETCH_HEADERS });
  if (!response || typeof response !== "object" || response.ok !== true) {
    throw new Error("release list fetch failed");
  }
  return await response.json();
}
