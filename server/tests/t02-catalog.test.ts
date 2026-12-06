import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bearer, createTestApp, signIn } from "./helpers";

type TestApp = ReturnType<typeof createTestApp>;

/** Test Plan T02 fixture: NDC 0002-8215-01, ExampleMed 10 mg (generic examplezole, as in T10). */
const exampleMed = {
  ndc: "0002-8215-01",
  brandName: "ExampleMed",
  genericName: "examplezole",
  strength: "10 mg",
  dosageForm: "Tablet",
  category: "Analgesic",
  scheduleClass: "NONE",
};

describe("T02 M02 Product Catalog", () => {
  let t: TestApp;
  let manager: string;
  let tech: string;

  beforeEach(async () => {
    t = createTestApp({ seed: true });
    manager = await signIn(t.app, "manager");
    tech = await signIn(t.app, "tech");
  });

  const create = (body: object, token = manager) => request(t.app).post("/api/v1/products").set(bearer(token)).send(body);
  const list = (query: Record<string, string> = {}, token = tech) =>
    request(t.app).get("/api/v1/products").query(query).set(bearer(token));

  it("T02 C1: creates one active product, keeping the NDC's leading zeros, findable by NDC", async () => {
    const res = await create({ ...exampleMed, cashPriceCents: 1250 });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ ndc: "0002-8215-01", brandName: "ExampleMed", active: true });
    const productId = res.body.data.id as string;
    expect(t.db.prepare("SELECT cash_price_cents FROM store_products WHERE store_id = ? AND product_id = ?")
      .get("store-montclair", productId)).toEqual({ cash_price_cents: 1250 });

    const byNdc = await list({ q: "0002-8215" });
    expect(byNdc.body.data.items.map((p: { ndc: string }) => p.ndc)).toEqual(["0002-8215-01"]);
    const byDigits = await list({ q: "0002821501" });
    expect(byDigits.body.data.items).toHaveLength(1);
  });

  it("uses one NDC record across pharmacies and deactivates only the requesting pharmacy's product", async () => {
    const admin = await signIn(t.app, "admin");
    const createdUser = await request(t.app).post("/api/v1/admin/users").set(bearer(admin)).send({
      username: "manager.clifton", displayName: "Clifton Manager", email: "manager.clifton@example.test",
      password: "ChangeMe!123", role: "PHARMACIST_MANAGER", pharmacyId: "store-clifton",
    });
    expect(createdUser.status).toBe(201);
    const clifton = await signIn(t.app, "manager.clifton");
    const first = await create({ ...exampleMed, cashPriceCents: 1250 });
    const id = first.body.data.id as string;
    expect(first.status).toBe(201);
    const cliftonProduct = `/api/v1/stores/store-clifton/products/${id}`;
    expect((await request(t.app).get(cliftonProduct).set(bearer(clifton))).status).toBe(404);
    const second = await create({ ...exampleMed, cashPriceCents: 1500 }, clifton);
    expect(second.status).toBe(201);
    expect(second.body.data.id).toBe(id);

    const montclairProduct = `/api/v1/stores/store-montclair/products/${id}`;
    expect((await request(t.app).patch(montclairProduct).set(bearer(manager)).send({ active: false })).body.data.active).toBe(false);
    expect((await request(t.app).get(cliftonProduct).set(bearer(clifton))).body.data.active).toBe(true);
    expect(t.db.prepare("SELECT cash_price_cents, active FROM store_products WHERE product_id = ? ORDER BY store_id").all(id))
      .toEqual([{ cash_price_cents: 1500, active: 1 }, { cash_price_cents: 1250, active: 0 }]);
  });

  it("T02 C2: rejects a product without its name and creates none", async () => {
    const { genericName: _omit, ...withoutName } = exampleMed;
    const res = await create(withoutName);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM products WHERE ndc = ?").get(exampleMed.ndc)).toEqual({ n: 0 });
  });

  it("T02 C3: rejects NDC ABC and creates none", async () => {
    expect((await create({ ...exampleMed, ndc: "ABC" })).status).toBe(400);
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM products WHERE ndc = 'ABC'").get()).toEqual({ n: 0 });
  });

  it("T02 C4: creating the same product twice reports a duplicate NDC and keeps one row", async () => {
    expect((await create(exampleMed)).status).toBe(201);
    const second = await create(exampleMed);
    expect(second.status).toBe(409);
    expect(second.body.error.message).toMatch(/NDC 0002-8215-01 already exists/);
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM products WHERE ndc = ?").get(exampleMed.ndc)).toEqual({ n: 1 });
  });

  it("rejects an NDC already used by a seeded product with CONFLICT", async () => {
    const res = await create({ ...exampleMed, ndc: "09999-0201-50" }); // seeded amoxicillin
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CONFLICT");
  });

  it("rejects a missing or blank dosage form with VALIDATION_ERROR (Design M02)", async () => {
    const { dosageForm: _omit, ...withoutForm } = exampleMed;
    expect((await create(withoutForm)).body.error.code).toBe("VALIDATION_ERROR");
    expect((await create({ ...exampleMed, dosageForm: "   " })).status).toBe(400);
  });

  it("T02 C5: a deactivated product stays as an inactive staff record and leaves active listings", async () => {
    const res = await request(t.app)
      .patch("/api/v1/products/prod-lisin")
      .set(bearer(manager))
      .send({ active: false });
    expect(res.status).toBe(200);
    expect(res.body.data.active).toBe(false);

    const ids = (r: request.Response) => r.body.data.items.map((p: { id: string }) => p.id);
    expect(ids(await list({ q: "lisinopril" }))).toEqual([]);
    expect(ids(await list({ q: "lisinopril", includeInactive: "false" }))).toEqual([]);
    expect(ids(await list({ q: "lisinopril", includeInactive: "true" }))).toEqual(["prod-lisin"]);
    expect((await request(t.app).get("/api/v1/products/prod-lisin").set(bearer(tech))).body.data.active).toBe(false);
  });

  it("validates NDC format and schedule class on save (Design §5.3)", async () => {
    expect((await create({ ...exampleMed, ndc: "12AB-34" })).status).toBe(400);
    expect((await create({ ...exampleMed, ndc: "123-456" })).status).toBe(400);
    expect((await create({ ...exampleMed, scheduleClass: "2" })).status).toBe(400);
  });

  it("searches brand and generic names case-insensitively and treats % literally", async () => {
    const brand = await list({ q: "LIPITOR" });
    expect(brand.body.data.items.map((p: { id: string }) => p.id)).toEqual(["prod-atorva-brand"]);
    const generic = await list({ q: "atorva" });
    expect(generic.body.data.items).toHaveLength(2);
    expect((await list({ q: "%" })).body.data.items).toEqual([]);
  });

  it("paginates with an opaque cursor", async () => {
    const first = await list({ limit: "3" });
    expect(first.body.data.items).toHaveLength(3);
    expect(first.body.data.nextCursor).toEqual(expect.any(String));
    const second = await list({ limit: "3", cursor: first.body.data.nextCursor });
    const overlap = second.body.data.items.filter((p: { id: string }) =>
      first.body.data.items.some((q: { id: string }) => q.id === p.id),
    );
    expect(overlap).toEqual([]);
    expect((await list({ cursor: "garbage" })).status).toBe(400);
  });

  it("technicians can view but not change the catalog", async () => {
    expect((await list()).status).toBe(200);
    expect((await create(exampleMed, tech)).status).toBe(403);
    expect((await request(t.app).patch("/api/v1/products/prod-amox").set(bearer(tech)).send({ active: false })).status).toBe(403);
  });

  it("returns 404 for an unknown product and 400 for an empty patch", async () => {
    expect((await request(t.app).patch("/api/v1/products/nope").set(bearer(manager)).send({ category: "X" })).status).toBe(404);
    expect((await request(t.app).patch("/api/v1/products/prod-amox").set(bearer(manager)).send({})).status).toBe(400);
  });

  it("F3: every catalog change is audited with before and after values", async () => {
    const created = await create(exampleMed);
    const id = created.body.data.id as string;
    await request(t.app).patch(`/api/v1/products/${id}`).set(bearer(manager)).send({ scheduleClass: "IV" });
    await request(t.app).patch(`/api/v1/products/${id}`).set(bearer(manager)).send({ active: false });

    const events = t.db
      .prepare("SELECT actor_id, action, before_json, after_json FROM audit_events WHERE entity_id = ? ORDER BY rowid")
      .all(id) as { actor_id: string; action: string; before_json: string | null; after_json: string }[];
    expect(events.map((e) => e.action)).toEqual(["PRODUCT_CREATED", "PRODUCT_UPDATED", "PRODUCT_DEACTIVATED"]);
    expect(events.every((e) => e.actor_id === "user-manager")).toBe(true);
    expect(JSON.parse(events[1]!.before_json!).scheduleClass).toBe("NONE");
    expect(JSON.parse(events[1]!.after_json).scheduleClass).toBe("IV");
  });

  it("D16: if the audit write fails, the product is not saved (fail closed)", async () => {
    vi.spyOn(t.ctx.audit, "record").mockImplementation(() => {
      throw new Error("audit store unavailable");
    });
    const res = await create(exampleMed);
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("INTERNAL_ERROR");
    const count = t.db.prepare("SELECT COUNT(*) AS n FROM products WHERE ndc = ?").get(exampleMed.ndc) as { n: number };
    expect(count.n).toBe(0);
  });
});
