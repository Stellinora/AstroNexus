/**
 * Where each session's download position is remembered.
 *
 * The cursor is the cloud's own monotonic position, never a local sequence number: after a pull
 * the client stores "I have seen up to here", and the next pull asks for everything after it.
 * Losing this file costs a re-pull, never a lost turn, so it is written the same atomic way as
 * the outbox.
 *
 * @module @astronexus/dsh-client/plugin/cursor
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * @param path - JSON file holding `{ cursors: { sessionId: cursor } }`.
 * @returns `{ get, set }`.
 */
export function cursorStore(path) {
  async function read() {
    try {
      const state = JSON.parse(await readFile(path, "utf8"));
      return state && typeof state === "object" && state.cursors && typeof state.cursors === "object"
        ? state
        : { cursors: {} };
    } catch {
      return { cursors: {} };
    }
  }

  async function write(state) {
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(temporary, JSON.stringify(state, null, 2));
    await rename(temporary, path);
  }

  return {
    /** Cursor for one session; 0 means "pull everything". */
    async get(sessionId) {
      const state = await read();
      return Number(state.cursors[sessionId] ?? 0);
    },
    /** Remember how far this session has been read. */
    async set(sessionId, cursor) {
      const state = await read();
      state.cursors[sessionId] = Number(cursor);
      await write(state);
    },
  };
}
