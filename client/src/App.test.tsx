import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActorView, ProductView, PurchaseOrderView, StockView, SupplierView } from "@pharma/shared";
import { App } from "./App";
import { staffScreens } from "./routes";

// ---- tiny API mock: "METHOD /path" -> [status, data] ------------------------------
type Reply = [number, unknown];
let routes: Record<string, Reply | ((body: unknown) => Reply)> = {};
const calls: string[] = [];
const urls: string[] = [];

function envelope([status, data]: Reply) {
  const body = status < 400 ? { data, requestId: "test" } : { error: data, requestId: "test" };
  return Response.json(body, { status });
}

beforeEach(() => {
  calls.length = 0;
  urls.length = 0;
  routes = { "GET /health": [200, { status: "ok", db: "ok" }] };
  sessionStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace("/api/v1", "").split("?")[0];
      const key = `${init?.method ?? "GET"} ${path}`;
      calls.push(key);
      urls.push(url);
      const route = routes[key];
      if (!route) return envelope([404, { code: "NOT_FOUND", message: `no mock for ${key}` }]);
      return envelope(typeof route === "function" ? route(init?.body ? JSON.parse(String(init.body)) : undefined) : route);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

const actor = (role: ActorView["role"], username: string, displayName: string): ActorView => ({
  userId: `u-${username}`,
  username,
  email: `${username}@redhawk.test`,
  displayName,
  role,
  pharmacyId: role === "SYSTEM_ADMIN" ? null : "store-montclair",
});
const manager = actor("PHARMACIST_MANAGER", "manager", "Morgan Manager");
const technician = actor("TECHNICIAN", "tech", "Taylor Technician");
const admin = actor("SYSTEM_ADMIN", "admin", "Avery Admin");

/** Simulate a session restored from sessionStorage. */
function signedInAs(who: ActorView) {
  sessionStorage.setItem("redhawk.session", "token-123");
  routes["GET /auth/me"] = [200, who];
}

const amox: ProductView = {
  id: "prod-amox",
  ndc: "09999-0201-50",
  brandName: null,
  genericName: "Amoxicillin",
  strength: "500 mg",
  dosageForm: "Capsule",
  category: "Antibiotic",
  scheduleClass: "NONE",
  active: true,
};

// ---- tests -----------------------------------------------------------------

describe("public portal", () => {
  it("shows the RedHawk brand and the medication search", () => {
    renderAt("/");
    expect(screen.getByText("RedHawk Pharmacy")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Find your medication" })).toBeTruthy();
  });
});

describe("staff sign-in (F1, UC-02)", () => {
  it("redirects to sign-in when there is no session", async () => {
    renderAt("/staff/products");
    expect(await screen.findByRole("heading", { name: "Staff sign-in" })).toBeTruthy();
  });

  it("asks for the emailed code only after the password step succeeds, then opens the requested page", async () => {
    routes["POST /auth/login"] = (body) => {
      expect(body).toEqual({ username: "manager", password: "ChangeMe!123" });
      return [200, { challengeId: "ch-1", expiresAt: "2026-11-28T17:10:00Z", sentTo: "m***@redhawk.test" }];
    };
    routes["POST /auth/verify"] = (body) => {
      expect(body).toEqual({ challengeId: "ch-1", code: "123456" });
      return [200, { token: "tok", expiresAt: "2026-11-29T01:00:00Z", actor: manager }];
    };
    routes["GET /products"] = [200, { items: [amox], nextCursor: null }];
    renderAt("/staff/products");

    fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "manager" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "ChangeMe!123" } });
    expect(screen.queryByLabelText("One-time code")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect((await screen.findByRole("status")).textContent).toContain("m***@redhawk.test");
    const codeInput = screen.getByLabelText<HTMLInputElement>("One-time code");
    expect(codeInput.value).toBe("");
    fireEvent.change(codeInput, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("heading", { name: "Products" })).toBeTruthy();
    expect(screen.getByText("Morgan Manager")).toBeTruthy();
    expect(sessionStorage.getItem("redhawk.session")).toBe("tok");
  });

  it("keeps the password step and shows the server's message when the pair is wrong (T01 C2)", async () => {
    routes["POST /auth/login"] = [401, { code: "UNAUTHENTICATED", message: "Username or password is incorrect" }];
    renderAt("/staff/login");
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "tech.a" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "Manager!234" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Username or password is incorrect");
    expect(screen.queryByLabelText("One-time code")).toBeNull();
  });

  it("shows the server's message when the code is wrong (T01 C3)", async () => {
    routes["POST /auth/login"] = [200, { challengeId: "ch-1", expiresAt: "x", sentTo: "t***@example.test" }];
    routes["POST /auth/verify"] = [401, { code: "UNAUTHENTICATED", message: "The one-time code is incorrect or has expired." }];
    renderAt("/staff/login");
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "tech.a" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "Tech!234" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.change(await screen.findByLabelText("One-time code"), { target: { value: "123455" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toContain("incorrect or has expired");
    expect(sessionStorage.getItem("redhawk.session")).toBeNull();
  });

  it("signing out clears the session and revokes it on the server", async () => {
    signedInAs(manager);
    routes["POST /auth/logout"] = [200, { loggedOut: true }];
    renderAt("/staff");
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Staff sign-in" })).toBeTruthy();
    expect(calls).toContain("POST /auth/logout");
    expect(sessionStorage.getItem("redhawk.session")).toBeNull();
  });

  it("an expired session sends the user back to sign-in", async () => {
    signedInAs(manager);
    routes["GET /auth/me"] = [401, { code: "UNAUTHENTICATED", message: "Sign in required" }];
    renderAt("/staff");
    expect(await screen.findByRole("heading", { name: "Staff sign-in" })).toBeTruthy();
  });
});

describe("role-aware staff navigation (N6, Design Table 9.1.1)", () => {
  it("managers see every operations screen, but not Administration", async () => {
    signedInAs(manager);
    renderAt("/staff");
    const nav = await screen.findByRole("navigation", { name: "Staff" });
    for (const s of staffScreens.filter((s) => s.path !== "/staff/admin")) {
      expect(within(nav).getByRole("link", { name: s.title })).toBeTruthy();
    }
    expect(within(nav).queryByRole("link", { name: "Administration" })).toBeNull();
  });

  it("technicians don't see purchase orders, suppliers or forecasts", async () => {
    signedInAs(technician);
    renderAt("/staff");
    const nav = await screen.findByRole("navigation", { name: "Staff" });
    expect(within(nav).getByRole("link", { name: "Deliveries" })).toBeTruthy();
    for (const hidden of ["Purchase orders", "Suppliers", "Forecasts & recommendations", "Administration"]) {
      expect(within(nav).queryByRole("link", { name: hidden })).toBeNull();
    }
  });

  it("administrators land on Administration", async () => {
    signedInAs(admin);
    routes["GET /admin/users"] = [200, [{ ...admin, status: "ACTIVE", createdAt: "2026-11-19" }]];
    routes["GET /stores"] = [200, []];
    routes["GET /audit"] = [200, []];
    renderAt("/staff");
    expect(await screen.findByRole("heading", { name: "Administration" })).toBeTruthy();
    const table = (await screen.findAllByRole("table"))[0]!;
    expect(await within(table).findByText("Avery Admin")).toBeTruthy();
  });

  it("a technician who opens the admin URL is told they have no access", async () => {
    signedInAs(technician);
    renderAt("/staff/admin");
    expect((await screen.findByRole("alert")).textContent).toContain("don't have access");
  });
});

describe("products page (M02, F4)", () => {
  it("technicians can browse but not add products", async () => {
    signedInAs(technician);
    routes["GET /products"] = [200, { items: [amox], nextCursor: null }];
    renderAt("/staff/products");
    expect(await screen.findByText("09999-0201-50")).toBeTruthy();
    expect(screen.queryByText("Add product")).toBeNull();
  });

  it("managers can add a product, keeping NDC leading zeros (T25)", async () => {
    signedInAs(manager);
    routes["GET /products"] = [200, { items: [], nextCursor: null }];
    routes["POST /products"] = (body) => {
      expect(body).toMatchObject({ ndc: "00999-0701-30", brandName: null, scheduleClass: "NONE" });
      return [201, { ...amox, id: "new", ndc: "00999-0701-30", genericName: "Levothyroxine" }];
    };
    renderAt("/staff/products");

    fireEvent.click(await screen.findByText("Add product"));
    const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fill("NDC", "00999-0701-30");
    fill("Generic name", "Levothyroxine");
    fill("Strength", "50 mcg");
    fill("Dosage form", "Tablet");
    fill("Category", "Endocrine");
    fireEvent.click(screen.getByRole("button", { name: "Save product" }));

    expect(await screen.findByText("00999-0701-30")).toBeTruthy();
    expect(screen.getByText("Levothyroxine added.")).toBeTruthy();
  });
});

// ---- Iteration 3: stock on hand, purchase orders, suppliers (M04, M07) ------------

const amoxStock: StockView = {
  storeId: "store-montclair",
  productId: "prod-amox",
  ndc: "09999-0201-50",
  name: "Amoxicillin",
  strength: "500 mg",
  dosageForm: "Capsule",
  scheduleClass: "NONE",
  sellableQty: 40,
  onHand: 42,
  lots: [
    { lotId: "lot-amox-1", lotNumber: "AMX-001", supplierId: "sup-north", expiresOn: "2027-06-16", onHand: 40, status: "ACTIVE", expiryBucket: null },
    { lotId: "lot-amox-0", lotNumber: "AMX-000", supplierId: "sup-north", expiresOn: "2026-11-01", onHand: 2, status: "EXPIRED", expiryBucket: "EXPIRED" },
  ],
  asOf: "2026-11-28T17:00:00.000Z",
};

const acme: SupplierView = {
  id: "sup-acme",
  name: "Acme Pharma Distribution",
  contactName: null,
  contactEmail: "orders@acme.example",
  contactPhone: "555-0100",
  leadDays: 2,
  minimumOrderCents: 10000,
  active: true,
  prices: [
    { productId: "prod-amox", unitCostCents: 400 },
    { productId: "prod-sold-elsewhere", unitCostCents: 999 },
  ],
};

const draftOrder: PurchaseOrderView = {
  id: "po-1",
  number: "PO-000001",
  storeId: "store-montclair",
  supplierId: "sup-acme",
  supplierName: "Acme Pharma Distribution",
  status: "DRAFT",
  createdAt: "2026-11-28T17:00:00.000Z",
  approvedAt: null,
  sentAt: null,
  supplierConfirmation: null,
  totalCents: 4000,
  lines: [{ productId: "prod-amox", ndc: "09999-0201-50", productName: "Amoxicillin 500 mg", quantity: 10, unitPriceCents: 400, receivedQuantity: 0 }],
  invoices: [],
};

function orderingRoutes(orders: PurchaseOrderView[] = []) {
  routes["GET /orders"] = [200, orders];
  routes["GET /suppliers"] = [200, [acme]];
  routes["GET /stores/store-montclair/inventory"] = [200, { items: [amoxStock], nextCursor: null }];
}

describe("stock on hand (M04, F7)", () => {
  it("shows calculated stock per lot, first to expire first, and can include empty lots", async () => {
    signedInAs(technician);
    routes["GET /stores/store-montclair/inventory"] = [200, { items: [amoxStock], nextCursor: null }];
    renderAt("/staff/inventory");
    expect(await screen.findByText("AMX-001")).toBeTruthy();
    const row = screen.getByText("AMX-001").closest("tr")!;
    expect(within(row).getByText("40")).toBeTruthy(); // sellable
    expect(within(row).getByText("42")).toBeTruthy(); // on hand
    expect(within(row).getByText("Sellable")).toBeTruthy();
    expect(within(row).getByText("Expired")).toBeTruthy();
    expect(urls.at(-1)).toContain("includeEmpty=false");

    fireEvent.click(screen.getByLabelText("Show empty lots"));
    await vi.waitFor(() => expect(urls.at(-1)).toContain("includeEmpty=true"));
  });
});

describe("purchase orders (M07, UC-08)", () => {
  it("drafts an order at the supplier's price, approves it, sends it and links the invoice", async () => {
    signedInAs(manager);
    orderingRoutes();
    routes["POST /orders"] = (body) => {
      expect(body).toEqual({ supplierId: "sup-acme", lines: [{ productId: "prod-amox", quantity: 10 }] }); // blank price: supplier's
      return [201, draftOrder];
    };
    renderAt("/staff/orders");

    fireEvent.click(await screen.findByText("New purchase order"));
    await screen.findByRole("option", { name: /Acme Pharma Distribution/ });
    fireEvent.change(screen.getByLabelText("Supplier"), { target: { value: "sup-acme" } });
    fireEvent.change(await screen.findByLabelText("Product 1"), { target: { value: "prod-amox" } });
    expect((screen.getByLabelText("Unit price 1 ($)") as HTMLInputElement).placeholder).toBe("4.00");
    fireEvent.change(screen.getByLabelText("Quantity 1"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    expect(await screen.findByRole("heading", { name: "PO-000001 · Acme Pharma Distribution" })).toBeTruthy();
    expect(screen.getByText(/PO-000001 drafted/)).toBeTruthy();

    const approved = { ...draftOrder, status: "APPROVED" as const, approvedAt: "2026-11-28T17:05:00.000Z" };
    routes["POST /orders/po-1/approve"] = [200, approved];
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("PO-000001 approved.")).toBeTruthy();

    const sent = { ...approved, status: "SENT" as const, sentAt: "2026-11-28T17:06:00.000Z", supplierConfirmation: "CONF-po-1" };
    routes["POST /orders/po-1/send"] = [200, sent];
    fireEvent.click(screen.getByRole("button", { name: "Send to supplier" }));
    expect(await screen.findByText("PO-000001 sent to Acme Pharma Distribution.")).toBeTruthy();

    routes["POST /orders/po-1/purchase-invoices"] = (body) => {
      expect(body).toMatchObject({
        number: "PI-100",
        invoiceDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        totalCents: 4200,
        lines: [{ productId: "prod-amox", quantity: 10, unitPriceCents: 420, taxCents: 0 }],
      });
      return [201, { id: "pi-1", number: "PI-100", priceDifferences: [{ productId: "prod-amox", orderedUnitPriceCents: 400, invoicedUnitPriceCents: 420 }] }];
    };
    routes["GET /orders/po-1"] = [200, { ...sent, invoices: [{ id: "pi-1", number: "PI-100", invoiceDate: "2026-11-27", totalCents: 4200 }] }];
    fireEvent.click(screen.getByText("Record purchase invoice"));
    fireEvent.change(screen.getByLabelText("Supplier invoice number"), { target: { value: "PI-100" } });
    fireEvent.change(screen.getByLabelText("Unit price ($)"), { target: { value: "4.20" } });
    expect(screen.getByText("$42.00")).toBeTruthy(); // live invoice total
    fireEvent.click(screen.getByRole("button", { name: "Link invoice" }));

    expect((await screen.findByText(/Invoice PI-100 linked/)).textContent).toContain("1 price differs from the order");
    expect(screen.getByText("PI-100")).toBeTruthy();
    expect(screen.queryByText("Record purchase invoice")).toBeNull(); // one invoice per order
  });

  it("rejecting a draft needs a reason and sends nothing", async () => {
    signedInAs(manager);
    orderingRoutes([draftOrder]);
    routes["POST /orders/po-1/reject"] = (body) => {
      expect(body).toEqual({ reason: "Overstocked" });
      return [200, { ...draftOrder, status: "CANCELED" }];
    };
    renderAt("/staff/orders");
    fireEvent.click(await screen.findByRole("button", { name: "PO-000001" }));
    const reject = screen.getByRole("button", { name: "Reject" }) as HTMLButtonElement;
    expect(reject.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Reason for rejecting"), { target: { value: "Overstocked" } });
    fireEvent.click(reject);
    expect(await screen.findByText(/rejected. Nothing was sent/)).toBeTruthy();
    expect(screen.getAllByText("Rejected").length).toBeGreaterThan(0);
    expect(calls).not.toContain("POST /orders/po-1/send");
  });

  it("shows the server's reason when an action is refused", async () => {
    signedInAs(manager);
    orderingRoutes([{ ...draftOrder, status: "APPROVED" }]);
    routes["POST /orders/po-1/send"] = [503, { code: "DEPENDENCY_UNAVAILABLE", message: "The supplier system is unavailable" }];
    renderAt("/staff/orders");
    fireEvent.click(await screen.findByRole("button", { name: "PO-000001" }));
    fireEvent.click(screen.getByRole("button", { name: "Send to supplier" }));
    expect((await screen.findByRole("alert")).textContent).toContain("supplier system is unavailable");
  });
});

describe("suppliers (M07, F12)", () => {
  it("adds a supplier", async () => {
    signedInAs(manager);
    orderingRoutes();
    routes["POST /suppliers"] = (body) => {
      expect(body).toEqual({
        name: "Garden State Wholesale",
        contactName: null,
        contactEmail: "orders@gsw.example",
        contactPhone: null,
        leadDays: 4,
        minimumOrderCents: 5000,
      });
      return [201, { ...acme, id: "sup-gsw", name: "Garden State Wholesale", prices: [] }];
    };
    renderAt("/staff/suppliers");
    fireEvent.click(await screen.findByText("Add supplier"));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Garden State Wholesale" } });
    fireEvent.change(screen.getByLabelText("Order email"), { target: { value: "orders@gsw.example" } });
    fireEvent.change(screen.getByLabelText("Lead time (days)"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("Minimum order ($)"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Save supplier" }));
    expect(await screen.findByText("Garden State Wholesale added.")).toBeTruthy();
  });

  it("edits this pharmacy's prices and keeps prices for products sold elsewhere", async () => {
    signedInAs(manager);
    orderingRoutes();
    routes["PATCH /suppliers/sup-acme"] = (body) => {
      expect(body).toEqual({
        prices: [
          { productId: "prod-sold-elsewhere", unitCostCents: 999 },
          { productId: "prod-amox", unitCostCents: 410 },
        ],
      });
      return [200, { ...acme, prices: [{ productId: "prod-amox", unitCostCents: 410 }, acme.prices[1]] }];
    };
    renderAt("/staff/suppliers");
    fireEvent.click(await screen.findByRole("button", { name: "Prices for Acme Pharma Distribution" }));
    await screen.findByLabelText("Amoxicillin 500 mg");
    expect(screen.getByText(/1 more price for products sold at other pharmacies/)).toBeTruthy();
    expect((screen.getByLabelText("Amoxicillin 500 mg") as HTMLInputElement).value).toBe("4.00");
    fireEvent.change(screen.getByLabelText("Amoxicillin 500 mg"), { target: { value: "4.10" } });
    fireEvent.click(screen.getByRole("button", { name: "Save prices" }));
    expect(await screen.findByText("Prices for Acme Pharma Distribution saved.")).toBeTruthy();
  });

  it("a technician who opens the suppliers URL is told they have no access", async () => {
    signedInAs(technician);
    renderAt("/staff/suppliers");
    expect((await screen.findByRole("alert")).textContent).toContain("don't have access to Suppliers");
  });
});
