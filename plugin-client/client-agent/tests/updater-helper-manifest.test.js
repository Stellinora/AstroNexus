import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";

import {
  officialAssetNames,
  officialReleaseBaseUrl,
  officialTarballUrl,
  parseTrustedKeys,
  verifyReleaseManifest,
} from "../updater/lib/manifest.js";
import { compareVersions, isNewerVersion, isStableVersion, parseVersion, satisfies } from "../updater/lib/semver.js";

function keypair(keyId = "test-1") {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  return {
    keyId,
    privateKey,
    publicKeyBase64: raw.toString("base64"),
    trustedKeys: parseTrustedKeys({
      schemaVersion: 1,
      keys: [{ keyId, algorithm: "ed25519", publicKey: raw.toString("base64") }],
    }),
  };
}

function makeManifest(version = "0.2.0", overrides = {}) {
  const assets = officialAssetNames(version);
  return {
    schemaVersion: 2,
    line: "client",
    product: "AstroNexus Client Agent",
    version,
    tag: `client-v${version}`,
    channel: "stable",
    prerelease: false,
    distribution: "github-release",
    package: {
      name: "@astronexus/dsh-client-agent",
      version,
      tarball: assets.tarball,
      url: officialTarballUrl(version),
      sha256: "a".repeat(64),
      size: 1234,
      private: true,
    },
    dsh: { compatibility: "^0.3.0-rc.2", validated: "0.3.0-rc.4", node: ">=24" },
    minimumClientVersion: "0.1.6",
    requiresUpdater: true,
    source: {
      repository: "Stellinora/AstroNexus",
      commit: "b".repeat(40),
      ref: `refs/tags/client-v${version}`,
    },
    signing: { keyId: "test-1", algorithm: "ed25519" },
    generatedAt: "2026-12-28T00:00:00Z",
    ...overrides,
  };
}

function signed(manifest, key, { pretty = true } = {}) {
  const text = pretty ? `${JSON.stringify(manifest, null, 2)}\n` : JSON.stringify(manifest);
  const bytes = Buffer.from(text);
  return { bytes, signature: sign(null, bytes, key.privateKey).toString("base64") + "\n" };
}

function verify(manifest, key, options = {}) {
  const { bytes, signature } = signed(manifest, key, options);
  return verifyReleaseManifest({
    manifestBytes: options.bytes ?? bytes,
    signature: options.signature ?? signature,
    trustedKeys: options.trustedKeys ?? key.trustedKeys,
    targetVersion: options.targetVersion ?? manifest.version,
    currentVersion: options.currentVersion ?? "0.1.6",
    dshVersion: options.dshVersion ?? "0.3.0-rc.4",
    ...(options.expectedRepository === undefined ? {} : { expectedRepository: options.expectedRepository }),
  });
}

test("official release URLs and asset names are constructed from the fixed repository and tag", () => {
  assert.equal(
    officialReleaseBaseUrl("0.2.0"),
    "https://github.com/Stellinora/AstroNexus/releases/download/client-v0.2.0",
  );
  assert.deepEqual(officialAssetNames("0.2.0"), {
    tarball: "astronexus-client-0.2.0.tgz",
    manifest: "astronexus-client-0.2.0.manifest.json",
    signature: "astronexus-client-0.2.0.manifest.json.sig",
  });
  assert.equal(
    officialTarballUrl("0.2.0"),
    "https://github.com/Stellinora/AstroNexus/releases/download/client-v0.2.0/astronexus-client-0.2.0.tgz",
  );
});

test("a valid v2 manifest verifies against pinned Ed25519 keys", () => {
  const key = keypair();
  const result = verify(makeManifest(), key);
  assert.equal(result.keyId, "test-1");
  assert.equal(result.tarballAsset, "astronexus-client-0.2.0.tgz");
  assert.equal(result.officialUrl, officialTarballUrl("0.2.0"));
});

test("tampering with the exact manifest bytes invalidates the detached signature", () => {
  const key = keypair();
  const manifest = makeManifest();
  const { bytes, signature } = signed(manifest, key);
  const tampered = Buffer.from(`${bytes.toString("utf8")} `);
  assert.throws(
    () =>
      verifyReleaseManifest({
        manifestBytes: tampered,
        signature,
        trustedKeys: key.trustedKeys,
        targetVersion: "0.2.0",
        currentVersion: "0.1.6",
        dshVersion: "0.3.0-rc.4",
      }),
    (error) => error.code === "signature-invalid",
  );
});

test("a signature from a different key is rejected and a rotated keyId can verify", () => {
  const first = keypair("test-1");
  const second = keypair("test-2");
  const manifest = makeManifest();
  const { bytes, signature } = signed(manifest, second);
  assert.throws(
    () =>
      verifyReleaseManifest({
        manifestBytes: bytes,
        signature,
        trustedKeys: first.trustedKeys,
        targetVersion: "0.2.0",
        currentVersion: "0.1.6",
        dshVersion: "0.3.0-rc.4",
      }),
    (error) => error.code === "signature-invalid",
  );
  const rotated = parseTrustedKeys({
    schemaVersion: 1,
    keys: [
      { keyId: "test-1", algorithm: "ed25519", publicKey: first.publicKeyBase64 },
      { keyId: "test-2", algorithm: "ed25519", publicKey: second.publicKeyBase64 },
    ],
  });
  const rotatedManifest = makeManifest("0.2.0", { signing: { keyId: "test-2", algorithm: "ed25519" } });
  const signedBySecond = signed(rotatedManifest, second);
  const result = verifyReleaseManifest({
    manifestBytes: signedBySecond.bytes,
    signature: signedBySecond.signature,
    trustedKeys: rotated,
    targetVersion: "0.2.0",
    currentVersion: "0.1.6",
    dshVersion: "0.3.0-rc.4",
  });
  assert.equal(result.keyId, "test-2");
});

test("a manifest claiming a different signing keyId than the pinned verifier is rejected", () => {
  const key = keypair("test-1");
  const manifest = makeManifest("0.2.0", { signing: { keyId: "other", algorithm: "ed25519" } });
  assert.throws(() => verify(manifest, key), (error) => error.code === "manifest-key");
});

test("malformed SHA-256, size, official URL, tag, repository and source ref are rejected", () => {
  const key = keypair();
  const cases = [
    ["sha", makeManifest("0.2.0", { package: { ...makeManifest().package, sha256: "not-a-sha" } })],
    ["size", makeManifest("0.2.0", { package: { ...makeManifest().package, size: 0 } })],
    [
      "url",
      makeManifest("0.2.0", {
        package: { ...makeManifest().package, url: "https://evil.example/astronexus-client-0.2.0.tgz" },
      }),
    ],
    ["tag", makeManifest("0.2.0", { tag: "client-v9.9.9" })],
    [
      "repository",
      makeManifest("0.2.0", {
        source: { ...makeManifest().source, repository: "attacker/AstroNexus" },
      }),
    ],
    [
      "ref",
      makeManifest("0.2.0", {
        source: { ...makeManifest().source, ref: "refs/heads/main" },
      }),
    ],
  ];
  for (const [name, manifest] of cases) {
    assert.throws(
      () => verify(manifest, key),
      (error) => typeof error.code === "string",
      `${name} should be rejected`,
    );
  }
});

test("a release cannot downgrade the installed client or demand an impossible minimum", () => {
  const key = keypair();
  const downgrade = makeManifest("0.2.0");
  assert.throws(
    () => verify(downgrade, key, { currentVersion: "0.3.0" }),
    (error) => error.code === "downgrade",
  );
  const tooOld = makeManifest("0.2.0", { minimumClientVersion: "0.2.0" });
  assert.throws(
    () => verify(tooOld, key, { currentVersion: "0.1.6" }),
    (error) => error.code === "client-too-old",
  );
});

test("DSH compatibility is enforced and an unknown DSH version fails closed", () => {
  const key = keypair();
  const manifest = makeManifest("0.2.0");
  assert.throws(
    () => verify(manifest, key, { dshVersion: "0.4.0" }),
    (error) => error.code === "dsh-incompatible",
  );
  assert.throws(
    () => verify(manifest, key, { dshVersion: "" }),
    (error) => error.code === "dsh-version-unavailable",
  );
  assert.doesNotThrow(() => verify(manifest, key, { dshVersion: "0.3.0-rc.4" }));
  assert.doesNotThrow(() => verify(manifest, key, { dshVersion: "0.3.1" }));
});

test("a prerelease channel/tag or a manifest that does not require the updater is rejected", () => {
  const key = keypair();
  assert.throws(
    () => verify(makeManifest("0.2.0", { channel: "beta" }), key),
    (error) => error.code === "manifest-channel",
  );
  assert.throws(
    () => verify(makeManifest("0.2.0", { prerelease: true }), key),
    (error) => error.code === "manifest-prerelease",
  );
  assert.throws(
    () => verify(makeManifest("0.2.0", { requiresUpdater: false }), key),
    (error) => error.code === "manifest-updater",
  );
  assert.throws(
    () =>
      verifyReleaseManifest({
        manifestBytes: signed(makeManifest("0.2.0"), key).bytes,
        signature: signed(makeManifest("0.2.0"), key).signature,
        trustedKeys: key.trustedKeys,
        targetVersion: "0.2.0-rc.1",
        currentVersion: "0.1.6",
        dshVersion: "0.3.0-rc.4",
      }),
    (error) => error.code === "target-version",
  );
});

test("hex signatures and a single-key JSON map are accepted; empty trust roots fail closed", () => {
  const key = keypair();
  const manifest = makeManifest();
  const { bytes } = signed(manifest, key);
  const hexSignature = sign(null, bytes, key.privateKey).toString("hex");
  const result = verifyReleaseManifest({
    manifestBytes: bytes,
    signature: hexSignature,
    trustedKeys: { "test-1": key.publicKeyBase64 },
    targetVersion: "0.2.0",
    currentVersion: "0.1.6",
    dshVersion: "0.3.0-rc.4",
  });
  assert.equal(result.keyId, "test-1");
  assert.throws(
    () =>
      verifyReleaseManifest({
        manifestBytes: bytes,
        signature: hexSignature,
        trustedKeys: { schemaVersion: 1, keys: [] },
        targetVersion: "0.2.0",
        currentVersion: "0.1.6",
        dshVersion: "0.3.0-rc.4",
      }),
    (error) => error.code === "no-trusted-keys",
  );
});

test("semver helpers handle strict versions, prereleases and common DSH ranges", () => {
  assert.equal(isStableVersion("0.2.0"), true);
  assert.equal(isStableVersion("0.2.0-rc.1"), false);
  assert.equal(parseVersion("01.2.3"), null);
  assert.equal(compareVersions("0.3.0-rc.4", "0.3.0-rc.2") > 0, true);
  assert.equal(compareVersions("0.3.0", "0.3.0-rc.4") > 0, true);
  assert.equal(isNewerVersion("0.2.0", "0.1.6"), true);
  assert.equal(satisfies("0.3.0-rc.4", "^0.3.0-rc.2"), true);
  assert.equal(satisfies("0.3.1", "^0.3.0-rc.2"), true);
  assert.equal(satisfies("0.4.0", "^0.3.0-rc.2"), false);
  assert.equal(satisfies("0.4.0-rc.1", "^0.3.0-rc.2"), false);
  assert.equal(satisfies("0.3.0-rc.4", "*"), true);
  assert.equal(satisfies("0.3.0-rc.4", "0.3.0-rc.2 - 0.3.0"), true);
  assert.equal(satisfies("1.5.0", ">=1.2.0 <2.0.0"), true);
  assert.equal(satisfies("2.0.0", ">=1.2.0 <2.0.0"), false);
  assert.equal(satisfies("0.2.9", "~0.2.3"), true);
  assert.equal(satisfies("0.3.0", "~0.2.3"), false);
});
