import request from "supertest";
import { describe, expect, it } from "vitest";
import { createTestApp } from "./helpers";

describe("T11 pharmacy proximity", () => {
  it.each([{ zip: "07043" }, { lat: 40.8649, lng: -74.1987 }])(
    "C1–C2: lists only pharmacies with the selected medication, nearest first (%j)",
    async (origin) => {
      const { app, db } = createTestApp({ seed: true });
      const changes = () => db.prepare("SELECT total_changes() AS count").get();
      const before = changes();
      const res = await request(app).get("/api/v1/public/nearby").query({ productId: "prod-amox", ...origin });
      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.body.data.map((row: { storeId: string }) => row.storeId)).toEqual(["store-montclair", "store-clifton"]);
      expect(res.body.data[0].distanceMiles).toBeCloseTo(0);
      const directions = new URL(res.body.data[0].directionsUrl);
      expect(directions.searchParams.has("destination")).toBe(true);
      expect(directions.searchParams.has("origin")).toBe(false);
      expect(changes()).toEqual(before); // C5: the lookup persists no origin.
    },
  );

  it.each([{ zip: "ABCDE" }, { zip: "99999" }, {}])("C3–C4: rejects unusable location %j", async (origin) => {
    const { app } = createTestApp();
    const res = await request(app).get("/api/v1/public/nearby").query({ productId: "prod-amox", ...origin });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("withholds pharmacy stock for Schedule II products", async () => {
    const { ctx } = createTestApp({ seed: true });
    await expect(ctx.proximity.nearby("prod-oxy", { zip: "07043" })).resolves.toEqual([]);
  });
});

it("resolves real ZIP codes outside the four demo fixtures in the running server", async () => {
  const { createAdapters } = await import("../src/adapters/stubs");
  const geocoder = createAdapters({ mfaMode: "dev" }).geocoder;
  await expect(geocoder.resolveZip("10001")).resolves.toMatchObject({ lat: expect.any(Number), lng: expect.any(Number) });
  await expect(geocoder.resolveZip("02108")).resolves.toMatchObject({ lat: expect.any(Number), lng: expect.any(Number) });
  await expect(geocoder.resolveZip("99999")).resolves.toBeNull();
});
