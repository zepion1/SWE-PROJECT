/**
 * One POS client for T04 C5 / D04: opens its own connection to the shared database
 * file, waits at the barrier, then sells one unit. Runs in a worker thread so the two
 * sales really compete for the SQLite write lock.
 */
import { parentPort, workerData } from "node:worker_threads";
import { fixedClock } from "../../src/core/clock";
import { AppError } from "../../src/core/errors";
import { serviceContext } from "../../src/core/request-context";
import { createContext } from "../../src/context";
import { openDatabase } from "../../src/db/connection";

const { dbPath, eventId, productId, now, barrier } = workerData as {
  dbPath: string;
  eventId: string;
  productId: string;
  now: string;
  barrier: SharedArrayBuffer;
};

const db = openDatabase(dbPath);
const ctx = createContext({ db, clock: fixedClock(now) });
const gate = new Int32Array(barrier);

parentPort!.postMessage({ type: "ready" });
Atomics.wait(gate, 0, 0); // released by the test when both clients are ready

try {
  const sale = ctx.ledger.recordSale(serviceContext("POS_ADAPTER", eventId, "PH-A"), {
    externalEventId: eventId,
    soldAt: now,
    lines: [{ productId, quantity: 1, unitPriceCents: 1250, taxCents: 0 }],
  });
  parentPort!.postMessage({ type: "done", ok: true, ginNumber: sale.ginNumber });
} catch (err) {
  parentPort!.postMessage({ type: "done", ok: false, code: err instanceof AppError ? err.code : String(err) });
} finally {
  db.close();
}
