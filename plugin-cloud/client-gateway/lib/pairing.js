/**
 * Owner pairing codes.
 *
 * A code is 80 bits of Crockford base32 payload plus a 16-bit truncated
 * SHA-256 checksum. It is displayed in groups of four and accepted
 * case-insensitively, without separators and with the usual ambiguous-character
 * aliases. Only the caller receives the plaintext; the token store keeps a
 * SHA-256 hash.
 *
 * @module @astronexus/dsh-plugin-client-gateway/pairing
 */

import { createHash, randomBytes } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const PAYLOAD_BYTES = 10;
const PAYLOAD_CHARS = 16;
const CHECKSUM_BYTES = 2;
const CHECKSUM_CHARS = 4;
const CODE_CHARS = PAYLOAD_CHARS + CHECKSUM_CHARS;
const GROUP_SIZE = 4;
const ALIASES = new Map([
  ["O", "0"],
  ["I", "1"],
  ["L", "1"],
]);

function encodeBase32(bytes) {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += ALPHABET[(value >>> bits) & 31];
    }
  }
  if (bits > 0) output += ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function checksumFor(payload) {
  const digest = createHash("sha256").update(payload, "ascii").digest();
  return encodeBase32(digest.subarray(0, CHECKSUM_BYTES));
}

function group(code) {
  const parts = [];
  for (let index = 0; index < code.length; index += GROUP_SIZE) {
    parts.push(code.slice(index, index + GROUP_SIZE));
  }
  return parts.join("-");
}

/**
 * Normalize and validate a pairing code.
 * @param value - user-supplied code.
 * @returns canonical ungrouped uppercase code, or undefined when invalid.
 */
export function normalizePairingCode(value) {
  if (typeof value !== "string") return undefined;
  const raw = value.trim().toUpperCase().replace(/[\s-]+/gu, "");
  if (raw.length !== CODE_CHARS) return undefined;
  let normalized = "";
  for (const character of raw) {
    const mapped = ALIASES.get(character) ?? character;
    if (!ALPHABET.includes(mapped)) return undefined;
    normalized += mapped;
  }
  const payload = normalized.slice(0, PAYLOAD_CHARS);
  const checksum = normalized.slice(PAYLOAD_CHARS);
  if (checksumFor(payload) !== checksum) return undefined;
  return normalized;
}

/**
 * Create one new pairing code.
 * @returns `{ code, normalized }`; `code` is the grouped display form.
 */
export function generatePairingCode() {
  const payload = encodeBase32(randomBytes(PAYLOAD_BYTES));
  const normalized = `${payload}${checksumFor(payload)}`;
  return { code: group(normalized), normalized };
}

/**
 * Hash the canonical form for storage. A malformed value has no hash.
 * @param value - pairing code.
 */
export function hashPairingCode(value) {
  const normalized = normalizePairingCode(value);
  if (normalized === undefined) return undefined;
  return createHash("sha256").update(normalized).digest("hex");
}

/**
 * Build the QR payload returned once at creation. The gateway origin is
 * validated by the caller and encoded, so the payload cannot smuggle another
 * URL or query parameter.
 * @param code - grouped display code.
 * @param gatewayOrigin - exact http(s) origin.
 */
export function pairingQrPayload(code, gatewayOrigin) {
  let origin;
  try {
    const parsed = new URL(gatewayOrigin);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.origin !== gatewayOrigin) {
      throw new Error("bad origin");
    }
    origin = parsed.origin;
  } catch {
    throw new Error("pairing gateway origin is invalid");
  }
  const query = new URLSearchParams({ code, gateway: origin });
  return `astronexus://pair?${query.toString()}`;
}

/** Number of characters in a canonical code (without separators). */
export const PAIRING_CODE_LENGTH = CODE_CHARS;
