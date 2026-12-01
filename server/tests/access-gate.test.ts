import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RequestContext } from "../src/core/request-context";
import { bearer, createTestApp, signIn } from "./helpers";

/** Design §3.2 and D18: the gate validates the session, permission and pharmacy BEFORE any module runs. */
describe("API access gate", () => {
  let t: ReturnType<typeof createTestApp>;
  beforeEach(() => {
    t = createTestApp({ testPlanFixtures: true });
  });

  it("D18: a PH-A manager asking for PH-B's dashboard gets 403 and the module is never called", async () => {
    const getDashboard = vi.spyOn(t.ctx.dashboard, "getDashboard");
    const token = await signIn(t.app, "manager.a", "Manager!234");
    const res = await request(t.app).get("/api/v1/stores/PH-B/dashboard").set(bearer(token));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
    expect(getDashboard).not.toHaveBeenCalled();
  });

  it("returns 401 without a valid session, before the module runs", async () => {
    const getDashboard = vi.spyOn(t.ctx.dashboard, "getDashboard");
    expect((await request(t.app).get("/api/v1/stores/PH-A/dashboard")).status).toBe(401);
    expect((await request(t.app).get("/api/v1/stores/PH-A/dashboard").set(bearer("forged"))).status).toBe(401);
    expect(getDashboard).not.toHaveBeenCalled();
  });

  it("returns 403 when the role lacks the route's permission, even in its own pharmacy", async () => {
    const listRecommendations = vi.spyOn(t.ctx.reorder, "listRecommendations");
    const token = await signIn(t.app, "tech.a", "Tech!234");
    const res = await request(t.app).get("/api/v1/stores/PH-A/recommendations").set(bearer(token));
    expect(res.status).toBe(403); // Technicians don't review forecasts (Design Table 9.1.1)
    expect(listRecommendations).not.toHaveBeenCalled();
  });

  it("passes an immutable RequestContext with the session's role, pharmacy and correlation ID", async () => {
    let seen: RequestContext | undefined;
    vi.spyOn(t.ctx.dashboard, "getDashboard").mockImplementation((context) => {
      seen = context;
      return { storeId: "PH-A", lowStock: [], expiring: [], pendingOrders: [], aiAlerts: [], analyticsUnavailable: false, asOf: "" };
    });
    const token = await signIn(t.app, "manager.a", "Manager!234");
    const res = await request(t.app).get("/api/v1/stores/PH-A/dashboard").set(bearer(token)).set("X-Request-Id", "req-42");
    expect(res.status).toBe(200);
    expect(seen).toEqual({
      actorType: "USER",
      actorId: "u-manager-a",
      role: "PHARMACIST_MANAGER",
      pharmacyId: "PH-A",
      correlationId: "req-42",
    });
    expect(Object.isFrozen(seen)).toBe(true);
  });
});
