/**
 * Worker used by permission-store.test.ts to exercise real concurrent SQLite connections.
 * Each worker opens its own connection to the same database file, waits on a shared barrier, then
 * performs one store operation. The barrier makes the operations actually race for the write lock.
 */
import { parentPort, workerData } from "node:worker_threads";

const { SqlitePermissionStore } = await import("../permission/store.ts");

const { dbPath, now, op, args, barrier, requestTtlMs, singleMaxAgeMs } = workerData;
const store = new SqlitePermissionStore(dbPath, {
  now: () => now,
  ...(requestTtlMs === undefined ? {} : { requestTtlMs }),
  ...(singleMaxAgeMs === undefined ? {} : { singleMaxAgeMs }),
});
const gate = new Int32Array(barrier);

parentPort.postMessage({ type: "ready" });
Atomics.wait(gate, 0, 0, 15_000);

try {
  let result;
  if (op === "authorize") result = store.authorize(args);
  else if (op === "answer") result = store.answer(args);
  else if (op === "wait") result = store.wait(args);
  else throw new Error(`unknown worker op: ${String(op)}`);
  parentPort.postMessage({ type: "result", ok: true, result });
} catch (error) {
  parentPort.postMessage({ type: "result", ok: false, error: error instanceof Error ? error.message : String(error) });
} finally {
  store.close();
}
