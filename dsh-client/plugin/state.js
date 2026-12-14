/**
 * Where the outbox waits while the network is down: one small JSON file next to the profile.
 *
 * It is written atomically (write a temp file, then rename) because a half-written outbox would
 * either lose turns or replay them, and both are worse than an extra file.
 *
 * @module @astronexus/dsh-client/plugin/state
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Storage for `createOutbox`.
 * @param path - the JSON file to keep the queue in.
 * @returns `{ read, write }` as the outbox expects.
 */
export function fileStorage(path) {
  return {
    async read() {
      try {
        return JSON.parse(await readFile(path, "utf8"));
      } catch {
        // Missing or unreadable: an empty queue is the only safe assumption.
        return { sessions: {} };
      }
    },
    async write(state) {
      await mkdir(dirname(path), { recursive: true });
      // 每次写入用独立的临时名：并发写同一目录时 rename 才不会互相覆盖。
      const temporary = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      await writeFile(temporary, JSON.stringify(state, null, 2));
      await rename(temporary, path);
    },
  };
}
