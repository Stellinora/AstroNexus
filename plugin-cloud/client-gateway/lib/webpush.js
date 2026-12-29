/**
 * WebPush message encryption (RFC 8291) with the `aes128gcm` content encoding
 * (RFC 8188), implemented with Node built-ins only.
 *
 * UnifiedPush endpoints such as ntfy accept WebPush without VAPID, so no
 * application-server signing key is used here. VAPID can be added later
 * without changing the subscription/registration contract.
 *
 * @module @astronexus/dsh-plugin-client-gateway/webpush
 */

import { createCipheriv, createECDH, createHmac, randomBytes } from "node:crypto";

const RECORD_SIZE = 4096;
// A record carries one delimiter octet and a 16-octet GCM tag in addition to
// the plaintext fragment.
const MAX_RECORD_PLAINTEXT = RECORD_SIZE - 17;
const P256DH_LENGTH = 65;
const AUTH_LENGTH = 16;
const INFO_PREFIX = Buffer.from("WebPush: info\0", "utf8");
const CEK_INFO = Buffer.from("Content-Encoding: aes128gcm\0", "utf8");
const NONCE_INFO = Buffer.from("Content-Encoding: nonce\0", "utf8");

/** Invalid WebPush subscription key material. */
export class WebPushKeyError extends Error {
  constructor(message) {
    super(message);
    this.name = "WebPushKeyError";
  }
}

function decodeKey(value, field) {
  if (typeof value !== "string") throw new WebPushKeyError(`${field} must be a string`);
  const text = value.trim();
  if (text === "" || !/^[A-Za-z0-9+/_-]+={0,2}$/u.test(text)) {
    throw new WebPushKeyError(`${field} must be base64url`);
  }
  // Accept padded/standard base64 as well, but store and use canonical
  // base64url without padding.
  const normalized = text.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
  const buffer = Buffer.from(normalized, "base64url");
  if (buffer.toString("base64url") !== normalized) {
    throw new WebPushKeyError(`${field} must be canonical base64url`);
  }
  return buffer;
}

/**
 * Validate and decode one WebPush subscription key pair.
 * @param keys - `{ p256dh, auth }` as base64/base64url strings.
 * @returns decoded `{ p256dh, auth }` buffers.
 */
export function validateWebPushKeys(keys) {
  if (keys === null || typeof keys !== "object" || Array.isArray(keys)) {
    throw new WebPushKeyError("keys must be an object");
  }
  const p256dh = decodeKey(keys.p256dh, "keys.p256dh");
  const auth = decodeKey(keys.auth, "keys.auth");
  if (p256dh.length !== P256DH_LENGTH || p256dh[0] !== 0x04) {
    throw new WebPushKeyError("keys.p256dh must be an uncompressed P-256 public key");
  }
  if (auth.length !== AUTH_LENGTH) {
    throw new WebPushKeyError("keys.auth must be 16 bytes");
  }
  // Reject points that are not on the curve before they are persisted.
  const probe = createECDH("prime256v1");
  probe.generateKeys();
  try {
    probe.computeSecret(p256dh);
  } catch {
    throw new WebPushKeyError("keys.p256dh is not a valid P-256 public key");
  }
  return { p256dh, auth };
}

/**
 * Validate keys and return the canonical string form stored in the state file.
 * @param keys - `{ p256dh, auth }`.
 * @returns `{ p256dh, auth }` base64url strings without padding.
 */
export function normalizeWebPushKeys(keys) {
  const { p256dh, auth } = validateWebPushKeys(keys);
  return {
    p256dh: p256dh.toString("base64url"),
    auth: auth.toString("base64url"),
  };
}

function hkdfExtract(salt, ikm) {
  return createHmac("sha256", salt).update(ikm).digest();
}

function hkdfExpand(prk, info, length) {
  const chunks = [];
  let previous = Buffer.alloc(0);
  let produced = 0;
  for (let counter = 1; produced < length; counter += 1) {
    previous = createHmac("sha256", prk)
      .update(Buffer.concat([previous, info, Buffer.from([counter])]))
      .digest();
    chunks.push(previous);
    produced += previous.length;
  }
  return Buffer.concat(chunks).subarray(0, length);
}

function nonceFor(base, sequence) {
  const nonce = Buffer.from(base);
  let value = BigInt(sequence);
  for (let index = 0; index < 12 && value > 0n; index += 1) {
    nonce[11 - index] ^= Number(value & 0xffn);
    value >>= 8n;
  }
  return nonce;
}

function splitRecords(plaintext) {
  const records = [];
  let offset = 0;
  while (offset + MAX_RECORD_PLAINTEXT < plaintext.length) {
    records.push({ data: plaintext.subarray(offset, offset + MAX_RECORD_PLAINTEXT), delimiter: 0x01 });
    offset += MAX_RECORD_PLAINTEXT;
  }
  records.push({ data: plaintext.subarray(offset), delimiter: 0x02 });
  return records;
}

/**
 * Encrypt one JSON payload for a WebPush endpoint.
 * @param payload - JSON-serializable object or an already serialized string/buffer.
 * @param keys - subscriber `{ p256dh, auth }` strings.
 * @param options - optional injectable salt and generated ECDH key.
 * @returns the complete `aes128gcm` request body.
 */
export function encryptWebPushPayload(payload, keys, { salt = randomBytes(16), ecdh } = {}) {
  const { p256dh, auth } = validateWebPushKeys(keys);
  if (!Buffer.isBuffer(salt) || salt.length !== 16) {
    throw new WebPushKeyError("salt must be 16 bytes");
  }
  const ephemeral = ecdh ?? createECDH("prime256v1");
  if (ecdh === undefined) ephemeral.generateKeys();
  const asPublic = ephemeral.getPublicKey();
  if (!Buffer.isBuffer(asPublic) || asPublic.length !== P256DH_LENGTH || asPublic[0] !== 0x04) {
    throw new WebPushKeyError("ecdh must expose an uncompressed P-256 public key");
  }

  // RFC 8291 section 3.4 key derivation.
  const shared = ephemeral.computeSecret(p256dh);
  const prkKey = hkdfExtract(auth, shared);
  const keyInfo = Buffer.concat([INFO_PREFIX, p256dh, asPublic]);
  const ikm = hkdfExpand(prkKey, keyInfo, 32);
  const prk = hkdfExtract(salt, ikm);
  const cek = hkdfExpand(prk, CEK_INFO, 16);
  const nonceBase = hkdfExpand(prk, NONCE_INFO, 12);

  const plaintext = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8");
  const header = Buffer.alloc(16 + 4 + 1 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  const records = splitRecords(plaintext).map((record, index) => {
    const data = Buffer.concat([record.data, Buffer.from([record.delimiter])]);
    const cipher = createCipheriv("aes-128-gcm", cek, nonceFor(nonceBase, index), { authTagLength: 16 });
    const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([ciphertext, cipher.getAuthTag()]);
  });
  return Buffer.concat([header, ...records]);
}
