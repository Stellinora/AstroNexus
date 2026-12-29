/**
 * Minimal RFC 6455 frame codec and mux-frame policy.
 *
 * The gateway only needs to inspect client text frames and forward them. It does
 * not negotiate extensions or subprotocols, so RSV bits stay zero and frames are
 * never compressed. Client frames must be masked; upstream frames are not parsed.
 *
 * @module @astronexus/dsh-plugin-client-gateway/ws
 */

import { createHash, randomBytes } from "node:crypto";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const OPCODE = Object.freeze({
  continuation: 0x0,
  text: 0x1,
  binary: 0x2,
  close: 0x8,
  ping: 0x9,
  pong: 0xa,
});

/** A malformed or policy-violating WebSocket frame. */
export class WebSocketProtocolError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "WebSocketProtocolError";
    this.closeCode = code;
  }
}

function masked(payload, key) {
  const output = Buffer.allocUnsafe(payload.length);
  for (let index = 0; index < payload.length; index += 1) {
    output[index] = payload[index] ^ key[index % 4];
  }
  return output;
}

/**
 * Encode one frame.
 * @param options - FIN, opcode, payload, masking and optional fixed mask key.
 * @returns the complete frame.
 */
export function encodeFrame({ fin = true, opcode = OPCODE.text, payload = Buffer.alloc(0), mask = false, maskKey } = {}) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const length = body.length;
  let headerLength = 2;
  if (length >= 126 && length <= 0xffff) headerLength += 2;
  else if (length > 0xffff) headerLength += 8;
  if (mask) headerLength += 4;
  const frame = Buffer.allocUnsafe(headerLength + length);
  frame[0] = (fin ? 0x80 : 0) | opcode;
  let offset = 2;
  if (length < 126) {
    frame[1] = (mask ? 0x80 : 0) | length;
  } else if (length <= 0xffff) {
    frame[1] = (mask ? 0x80 : 0) | 126;
    frame.writeUInt16BE(length, 2);
    offset = 4;
  } else {
    frame[1] = (mask ? 0x80 : 0) | 127;
    frame.writeBigUInt64BE(BigInt(length), 2);
    offset = 10;
  }
  let bodyOffset = offset;
  if (mask) {
    const key = maskKey ?? randomBytes(4);
    key.copy(frame, offset, 0, 4);
    offset += 4;
    bodyOffset = offset;
    masked(body, key).copy(frame, bodyOffset);
  } else {
    body.copy(frame, bodyOffset);
  }
  return frame;
}

/** Incremental frame parser. */
export class WebSocketFrameParser {
  /**
   * @param options - frame bound and whether client masking is mandatory.
   */
  constructor({ maxFrameBytes = 8 * 1024 * 1024, requireMasked = false } = {}) {
    this.maxFrameBytes = maxFrameBytes;
    this.requireMasked = requireMasked;
    this.buffer = Buffer.alloc(0);
  }

  /**
   * Feed bytes and return every complete frame.
   * @param chunk - bytes read from the socket.
   * @returns complete frames, in arrival order.
   */
  push(chunk) {
    if (chunk.length > 0) this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const frames = [];
    for (;;) {
      if (this.buffer.length < 2) break;
      const first = this.buffer[0];
      const second = this.buffer[1];
      const fin = (first & 0x80) !== 0;
      const rsv = first & 0x70;
      const opcode = first & 0x0f;
      const isMasked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;
      if (rsv !== 0) throw new WebSocketProtocolError(1002, "WebSocket extensions are not negotiated");
      if (![0, 1, 2, 8, 9, 10].includes(opcode)) {
        throw new WebSocketProtocolError(1002, "unsupported WebSocket opcode");
      }
      if (opcode >= 8) {
        if (!fin || length > 125) throw new WebSocketProtocolError(1002, "invalid WebSocket control frame");
      }
      if (length === 126) {
        if (this.buffer.length < 4) break;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) break;
        const big = this.buffer.readBigUInt64BE(2);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new WebSocketProtocolError(1009, "WebSocket frame is too large");
        length = Number(big);
        offset = 10;
      }
      if (length > this.maxFrameBytes) throw new WebSocketProtocolError(1009, "WebSocket frame is too large");
      if (this.requireMasked && !isMasked) throw new WebSocketProtocolError(1002, "client WebSocket frames must be masked");
      const maskLength = isMasked ? 4 : 0;
      if (this.buffer.length < offset + maskLength + length) break;
      const raw = this.buffer.subarray(0, offset + maskLength + length);
      const payloadStart = offset + maskLength;
      let payload = raw.subarray(payloadStart, payloadStart + length);
      if (isMasked) {
        const key = raw.subarray(offset, offset + 4);
        payload = masked(payload, key);
      }
      frames.push({ fin, opcode, masked: isMasked, payload: Buffer.from(payload), raw: Buffer.from(raw) });
      this.buffer = this.buffer.subarray(raw.length);
    }
    return frames;
  }
}

/** The expected Sec-WebSocket-Accept value for one key. */
export function acceptKey(key) {
  return createHash("sha1").update(`${key}${GUID}`).digest("base64");
}

/** A server-to-client close frame. */
export function closeFrame(code, reason = "") {
  const text = Buffer.from(reason, "utf8").subarray(0, 123);
  const payload = Buffer.allocUnsafe(2 + text.length);
  payload.writeUInt16BE(code, 0);
  text.copy(payload, 2);
  return encodeFrame({ opcode: OPCODE.close, payload });
}

/**
 * Validate one complete client text message and update the open-stream set.
 * @param text - decoded text message.
 * @param state - `{ streams: Set<string> }` for this socket.
 * @param isAllowed - RPC endpoint allowlist matcher.
 * @returns the parsed message when allowed.
 */
export function validateClientMuxMessage(text, state, isAllowed) {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    throw new WebSocketProtocolError(1008, "mux message is not valid JSON");
  }
  if (message === null || typeof message !== "object" || Array.isArray(message)) {
    throw new WebSocketProtocolError(1008, "mux message must be an object");
  }
  const type = message.type;
  if (type === "open") {
    if (
      typeof message.streamId !== "string" ||
      message.streamId === "" ||
      message.streamId.length > 256 ||
      typeof message.endpoint !== "string" ||
      message.endpoint === "" ||
      message.endpoint.length > 512
    ) {
      throw new WebSocketProtocolError(1008, "invalid mux open frame");
    }
    if (message.endpoint === "$events/result") {
      throw new WebSocketProtocolError(1008, "$events/result is not a stream endpoint");
    }
    if (!isAllowed(message.endpoint)) {
      throw new WebSocketProtocolError(1008, "mux stream endpoint is not allowed");
    }
    state.streams.add(message.streamId);
    return message;
  }
  if (type === "item" || type === "end" || type === "cancel") {
    if (typeof message.streamId !== "string" || !state.streams.has(message.streamId)) {
      throw new WebSocketProtocolError(1008, "mux frame references an unopened stream");
    }
    return message;
  }
  throw new WebSocketProtocolError(1008, "unsupported mux frame type");
}

/** Exposed for tests and the handshake. */
export { GUID, OPCODE };
