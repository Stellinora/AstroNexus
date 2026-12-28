import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";

import {
  ClientReleaseError,
  OFFICIAL_CLIENT_REPOSITORY,
  clientReleaseAssetNames,
  compareSemver,
  dshVersionSatisfies,
  normalizeSigningKeys,
  officialReleaseAssetUrl,
  verifyClientReleaseManifest,
  type ClientReleaseErrorCode,
  type VerifyClientReleaseInput,
} from "../executor/client-release.ts";

const KEY_ID = "astronexus-client-test";

function keyPair() {
  const pair = generateKeyPairSync("ed25519");
  const spki = pair.publicKey.export({ format: "der", type: "spki" });
  return {
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
    rawPublicKey: spki.subarray(spki.length - 32),
    pem: pair.publicKey.export({ format: "pem", type: "spki" }).toString(),
  };
}

function manifest(overrides: Record<string, unknown> = {}) {
  const version = (overrides.version as string | undefined) ?? "0.2.1";
  const tag = (overrides.tag as string | undefined) ?? `client-v${version}`;
  return {
    schemaVersion: 2,
    line: "client",
    product: "AstroNexus Client Agent",
    version,
    tag,
    channel: "stable",
    prerelease: false,
    distribution: "github-release",
    package: {
      name: "@astronexus/dsh-client-agent",
      version,
      tarball: `astronexus-client-${version}.tgz`,
      url: `https://github.com/${OFFICIAL_CLIENT_REPOSITORY}/releases/download/${tag}/astronexus-client-${version}.tgz`,
      sha256: "a".repeat(64),
      size: 1234,
      private: true,
    },
    dsh: { compatibility: "^0.3.0-rc.2", validated: "0.3.0-rc.4", node: ">=24" },
    minimumClientVersion: "0.2.0",
    requiresUpdater: true,
    source: {
      repository: OFFICIAL_CLIENT_REPOSITORY,
      commit: "c".repeat(40),
      ref: `refs/tags/${tag}`,
    },
    signing: { keyId: KEY_ID, algorithm: "ed25519" },
    generatedAt: "2026-12-28T00:00:00Z",
    ...overrides,
  };
}

function fixture(overrides: Record<string, unknown> = {}) {
  const keys = keyPair();
  const body = manifest(overrides);
  const bytes = Buffer.from(`${JSON.stringify(body, null, 2)}\n`, "utf8");
  const signature = sign(null, bytes, keys.privateKey);
  return {
    keys,
    body,
    bytes,
    signature,
    keyConfig: [{ keyId: KEY_ID, publicKey: keys.rawPublicKey.toString("base64") }],
  };
}

function verify(
  f: ReturnType<typeof fixture>,
  extra: Partial<VerifyClientReleaseInput> = {},
) {
  return verifyClientReleaseManifest({
    manifestBytes: f.bytes,
    signatureBytes: Buffer.from(`${f.signature.toString("base64")}\n`, "utf8"),
    keys: f.keyConfig,
    tarballSha256: "a".repeat(64),
    tarballSize: 1234,
    ...extra,
  });
}

function assertReleaseError(fn: () => unknown, code: ClientReleaseErrorCode): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof ClientReleaseError, `expected ClientReleaseError ${code}`);
  assert.equal(caught.code, code);
}

test("a valid v2 manifest verifies with an ephemeral pinned Ed25519 key", () => {
  const f = fixture();
  const verified = verify(f);
  assert.equal(verified.version, "0.2.1");
  assert.equal(verified.tag, "client-v0.2.1");
  assert.equal(verified.channel, "stable");
  assert.equal(verified.packageUrl, clientReleaseAssetNames("0.2.1").tarballUrl);
  assert.equal(verified.packageTarball, "astronexus-client-0.2.1.tgz");
  assert.equal(verified.dshCompatibility, "^0.3.0-rc.2");
  assert.equal(verified.minimumClientVersion, "0.2.0");
  assert.equal(verified.requiresUpdater, true);
  assert.equal(verified.signingKeyId, KEY_ID);
  assert.equal(verified.sourceCommit, "c".repeat(40));
  assert.equal(verified.manifestSha256.length, 64);

  // A raw 64-byte signature file and a 128-char hex file are also accepted.
  assert.equal(verify(f, { signatureBytes: f.signature }).version, "0.2.1");
  assert.equal(
    verify(f, { signatureBytes: Buffer.from(f.signature.toString("hex"), "utf8") }).version,
    "0.2.1",
  );
});

test("tampering with manifest bytes invalidates the exact-bytes signature", () => {
  const f = fixture();
  const tampered = Buffer.from(f.bytes.toString("utf8").replace("0.2.1", "0.2.2"), "utf8");
  assertReleaseError(
    () => verify(f, { manifestBytes: tampered }),
    "invalid-signature",
  );
});

test("missing/unknown keys, missing signatures, and non-Ed25519 algorithms fail closed", () => {
  const f = fixture();
  assertReleaseError(() => verify(f, { keys: [] }), "unknown-signing-key");
  assertReleaseError(
    () => verify(f, { keys: [{ keyId: "other", publicKey: f.keys.rawPublicKey.toString("base64") }] }),
    "unknown-signing-key",
  );
  assertReleaseError(() => verify(f, { signatureBytes: Buffer.from("") }), "signature-malformed");
  assertReleaseError(
    () => verify(f, { signatureBytes: Buffer.from("not base64 !!!") }),
    "signature-malformed",
  );
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  assertReleaseError(
    () =>
      verify(f, {
        keys: [
          {
            keyId: KEY_ID,
            publicKey: rsa.publicKey.export({ format: "pem", type: "spki" }).toString(),
          },
        ],
      }),
    "invalid-key",
  );
});

test("official URL, source, channel, and tag checks reject every non-official shape", () => {
  const cases: Array<[Record<string, unknown>, ClientReleaseErrorCode]> = [
    [
      {
        package: {
          name: "@astronexus/dsh-client-agent",
          version: "0.2.1",
          tarball: "astronexus-client-0.2.1.tgz",
          url: "https://evil.example/astronexus-client-0.2.1.tgz",
          sha256: "a".repeat(64),
          size: 1234,
        },
      },
      "official-source-mismatch",
    ],
    [
      {
        source: {
          repository: "evil/repo",
          commit: "c".repeat(40),
          ref: "refs/tags/client-v0.2.1",
        },
      },
      "official-source-mismatch",
    ],
    [
      { source: { repository: OFFICIAL_CLIENT_REPOSITORY, commit: "c".repeat(40), ref: "refs/heads/main" } },
      "invalid-manifest",
    ],
    [{ channel: "beta" }, "invalid-manifest"],
    [{ prerelease: true }, "invalid-manifest"],
    [{ tag: "client-v0.2.2" }, "invalid-manifest"],
    [{ schemaVersion: 1 }, "invalid-manifest"],
    [{ version: "0.2.1-rc.1" }, "invalid-manifest"],
  ];
  for (const [overrides, code] of cases) {
    const f = fixture(overrides);
    assertReleaseError(() => verify(f), code);
  }
  // The official URL helper refuses arbitrary hosts and unsafe asset names.
  assert.equal(
    officialReleaseAssetUrl("client-v0.2.1", "astronexus-client-0.2.1.tgz"),
    `https://github.com/${OFFICIAL_CLIENT_REPOSITORY}/releases/download/client-v0.2.1/astronexus-client-0.2.1.tgz`,
  );
  assert.throws(() => officialReleaseAssetUrl("client-v0.2.1", "../evil.tgz"));
  assert.throws(() => officialReleaseAssetUrl("latest", "astronexus-client-0.2.1.tgz"));
});

test("tarball SHA-256 and size must match the manifest", () => {
  const f = fixture();
  assertReleaseError(
    () => verify(f, { tarballSha256: "b".repeat(64) }),
    "tarball-mismatch",
  );
  assertReleaseError(() => verify(f, { tarballSize: 999 }), "tarball-mismatch");
  // A valid size/hash still passes.
  assert.equal(verify(f, { tarballSha256: "a".repeat(64), tarballSize: 1234 }).version, "0.2.1");
});

test("pinned keys accept raw base64, hex, PEM, and the shared {keys} file shape", () => {
  const f = fixture();
  for (const publicKey of [
    f.keys.rawPublicKey.toString("base64"),
    f.keys.rawPublicKey.toString("hex"),
    f.keys.pem,
    f.keys.publicKey,
  ]) {
    const keys = normalizeSigningKeys({ keys: [{ keyId: KEY_ID, publicKey }] });
    assert.equal(keys.size, 1);
    assert.equal(
      verify(f, { keys }).version,
      "0.2.1",
    );
  }
  assert.equal(normalizeSigningKeys(undefined).size, 0);
  assert.throws(() => normalizeSigningKeys([{ keyId: "x", publicKey: "not-a-key" }]));
});

test("SemVer comparison and DSH compatibility ranges are strict", () => {
  assert.equal(compareSemver("0.2.1", "0.2.0"), 1);
  assert.equal(compareSemver("0.2.0", "0.2.0"), 0);
  assert.equal(compareSemver("0.2.0-rc.1", "0.2.0"), -1);
  assert.equal(compareSemver("0.2.0-rc.2", "0.2.0-rc.10"), -1);
  assert.equal(compareSemver("not-a-version", "0.2.0"), undefined);

  assert.equal(dshVersionSatisfies("0.3.0-rc.4", "^0.3.0-rc.2"), true);
  assert.equal(dshVersionSatisfies("0.3.0", "^0.3.0-rc.2"), true);
  assert.equal(dshVersionSatisfies("0.4.0", "^0.3.0-rc.2"), false);
  assert.equal(dshVersionSatisfies("0.2.9", "^0.3.0-rc.2"), false);
  assert.equal(dshVersionSatisfies("0.3.5", ">=0.3.0 <0.4.0"), true);
  assert.equal(dshVersionSatisfies("0.4.0", ">=0.3.0 <0.4.0"), false);
  assert.equal(dshVersionSatisfies("0.3.0-rc.4", "^0.2.0 || ^0.3.0-rc.1"), true);
  assert.equal(dshVersionSatisfies("0.3.0-rc.4", ""), false);
  assert.equal(dshVersionSatisfies("0.3.0-rc.4", "garbage"), false);
});
