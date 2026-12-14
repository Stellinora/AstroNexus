/**
 * The client's own chat store: one JSONL file per conversation.
 *
 * It deliberately does not share code with the cloud store. The cloud's store is a server (many
 * clients, cursors, migration); this one is a person's own local copy — append a line, read the
 * lines. Keeping them apart means the shell can be installed into any profile without dragging the
 * server package with it.
 *
 * The shape matches what the renderer and the router expect: `{turnId, seq, at, role, content, context}`.
 *
 * @module @astronexus/dsh-client/chat-bridge/store
 */
import { mkdirSync, readFileSync, appendFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * @param options.root - directory holding one `<sessionId>.jsonl` per conversation.
 * @param options.now - clock injection.
 */
export function createFileStore(options) {
  const root = String(options.root);
  const now = options.now ?? (() => Date.now());

  const fileOf = (sessionId) => join(root, `${encodeURIComponent(sessionId)}.jsonl`);

  /** Read every turn of one conversation, in write order. */
  function readAll(sessionId) {
    const file = fileOf(sessionId);
    if (!existsSync(file)) return [];
    const turns = [];
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      try {
        turns.push(JSON.parse(line));
      } catch {
        // 半行（进程被杀）跳过：宁可少一条，也不要整个会话打不开。
      }
    }
    return turns;
  }

  return {
    /** Turns after a cursor; the local cursor is just the line number. */
    pull(sessionId, { sinceCursor = 0, limit = 500 } = {}) {
      const turns = readAll(sessionId);
      const sliced = turns.slice(Number(sinceCursor) || 0, (Number(sinceCursor) || 0) + Number(limit));
      return { head: headOf(turns), turns: sliced.map((turn, index) => ({ ...turn, cursor: (Number(sinceCursor) || 0) + index + 1 })) };
    },

    /** Append turns; the caller owns their ids and seqs, as with the cloud store. */
    append(sessionId, turns, options_ = {}) {
      mkdirSync(dirname(fileOf(sessionId)), { recursive: true });
      const accepted = [];
      for (const turn of turns) {
        appendFileSync(fileOf(sessionId), `${JSON.stringify({ ...turn, ...(options_.title ? { title: options_.title } : {}) })}\n`);
        accepted.push(turn.turnId);
      }
      return { accepted, duplicates: [], cursor: readAll(sessionId).length, head: headOf(readAll(sessionId)) };
    },

    /** Where the conversation stands. */
    head(sessionId) {
      return headOf(readAll(sessionId));
    },
  };

  function headOf(turns) {
    const last = turns[turns.length - 1];
    return last === undefined
      ? undefined
      : { lastSeq: Number(last.seq ?? turns.length), cursor: turns.length, updatedAt: Number(last.at ?? 0) };
  }
}
