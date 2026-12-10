import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import request from "supertest";
import { expect, it } from "vitest";
import { backupDatabase } from "../src/db/backup";
import { openDatabase } from "../src/db/connection";
import { count, EXAMPLE_MED, receiveStock, seedInventoryFixtures } from "./fixtures";
import { bearer, createTestApp, signIn, T01, TEST_NOW } from "./helpers";

it("T17 C3–C5: publishes a committed sale, replays once and restores document balances", async () => {
  const t = createTestApp({ testPlanFixtures: true });
  const directory = await mkdtemp(path.join(tmpdir(), "redhawk-restore-"));
  try {
    seedInventoryFixtures(t.db);
    receiveStock(t.db, "PH-A", [{ lotId: "recovery-lot", productId: EXAMPLE_MED, quantity: 6, expiresOn: "2027-01-01" }]);
    const tech = bearer(await signIn(t.app, T01.username, T01.password));
    const sale = (path: string, externalEventId: string) => request(t.app).post(`/api/v1/stores/PH-A/${path}`)
      .set(tech).send({ externalEventId, soldAt: TEST_NOW, lines: [{ productId: EXAMPLE_MED, quantity: 1, unitPriceCents: 1250, taxCents: 0 }] });
    const catalogSearch = () => request(t.app).get("/api/v1/public/search").query({ q: "ExampleMed", storeId: "PH-A" });
    expect((await catalogSearch()).body.data[0].availability).toBe("In Stock");
    const start = performance.now();
    expect((await sale("sales-events", "EVT-200")).body.data.status).toBe("ACCEPTED");
    const current = await catalogSearch();
    expect(current.body.data[0].availability).toBe("Low Stock");
    const inventory = await request(t.app).get("/api/v1/stores/PH-A/inventory").set(tech).query({ productId: EXAMPLE_MED });
    expect(inventory.body.data.items[0]).toMatchObject({ onHand: 5, sellableQty: 5 });
    expect(performance.now() - start).toBeLessThan(5000);
    expect((await sale("sync/events", "EVT-201")).body.data.status).toBe("ACCEPTED");
    expect((await sale("sync/events", "EVT-201")).body.data.status).toBe("ALREADY_PROCESSED");
    expect(count(t.db, "gins WHERE source = 'SALE'")).toBe(2);

    const snapshot = path.join(directory, "daily.sqlite");
    await backupDatabase(t.db, snapshot);
    const restoredFile = path.join(directory, "restored.sqlite");
    const restoreStart = performance.now();
    await copyFile(snapshot, restoredFile);
    const restored = openDatabase(restoredFile);
    try {
      expect(restored.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(restored.prepare("SELECT on_hand FROM lot_stock WHERE lot_id = 'recovery-lot'").get()).toEqual({ on_hand: 4 });
      expect(count(restored, "grns")).toBe(count(t.db, "grns"));
      expect(count(restored, "gins")).toBe(count(t.db, "gins"));
      expect(performance.now() - restoreStart).toBeLessThan(4 * 60 * 60 * 1000);
    } finally {
      restored.close();
    }
  } finally {
    t.db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
