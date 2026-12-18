/**
 * Worker used by device-store.test.ts to exercise real concurrent SQLite connections. Each
 * worker opens its own connection to the same database file, waits on a shared barrier, then
 * performs one store operation, so the operations actually race for the write lock.
 */
import { parentPort, workerData } from "node:worker_threads";

const { SqliteDeviceStore } = await import("../executor/device-store.ts");

const { dbPath, now, op, args, barrier } = workerData;
const store = new SqliteDeviceStore(dbPath, { now: () => now });
const gate = new Int32Array(barrier);

parentPort.postMessage({ type: "ready" });
Atomics.wait(gate, 0, 0, 15_000);

try {
  let result;
  if (op === "redeem") {
    result = store.redeemPairingCode(args.code, args.report, now);
  } else if (op === "issueRotation") {
    result = store.issueRotationToken(args.agentId, now, args.graceMs);
  } else {
    throw new Error(`unknown worker op: ${String(op)}`);
  }
  parentPort.postMessage({ type: "result", ok: true, result });
} catch (error) {
  const code =
    error !== null && typeof error === "object" && "code" in error
      ? String(error.code)
      : undefined;
  parentPort.postMessage({
    type: "result",
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    ...(code === undefined ? {} : { code }),
  });
} finally {
  store.close();
}
