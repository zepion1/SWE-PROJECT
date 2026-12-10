import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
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
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace("/api/v1", "");
      const key = `${init?.method ?? "GET"} ${path}`;
      calls.push(key.split("?")[0]!);
      urls.push(url);
      const route = routes[key] ?? routes[key.split("?")[0]!];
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

    expect(await screen.findByRole("heading", { name: "Inventory" })).toBeTruthy();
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
    routes["GET /stores/store-montclair/inventory"] = [200, { items: [amoxStock], nextCursor: null }];
    renderAt("/staff/products");
    expect(await screen.findByText("09999-0201-50")).toBeTruthy();
    expect(screen.queryByText("Add product")).toBeNull();
    expect(screen.queryByRole("button", { name: "Deactivate Amoxicillin" })).toBeNull();
  });

  it("deactivates and reactivates a product from its list row", async () => {
    signedInAs(manager);
    routes["GET /stores/store-montclair/inventory"] = [200, { items: [amoxStock], nextCursor: null }];
    routes["PATCH /stores/store-montclair/products/prod-amox"] = (body) => [200, { ...amox, ...body as { active: boolean } }];
    renderAt("/staff/products");
    fireEvent.click(await screen.findByRole("checkbox", { name: "Show inactive" }));
    fireEvent.click(await screen.findByRole("button", { name: "Deactivate Amoxicillin" }));
    expect(await screen.findByText("Inactive", { exact: true })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Reactivate Amoxicillin" }));
    expect(await screen.findByText("Active", { exact: true })).toBeTruthy();
    expect(calls).not.toContain("GET /products/prod-amox");
  });

  it("keeps the direct add-product route restricted to managers", async () => {
    signedInAs(technician);
    renderAt("/staff/products/new");
    expect(await screen.findByText("You don't have access to add products.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save product" })).toBeNull();
  });

  it("managers can add a product, keeping NDC leading zeros (T25)", async () => {
    signedInAs(manager);
    routes["GET /stores/store-montclair/inventory"] = [200, { items: [], nextCursor: null }];
    routes["POST /products"] = (body) => {
      expect(body).toMatchObject({ ndc: "00999-0701-30", brandName: null, scheduleClass: "NONE", cashPriceCents: 1250 });
      const product = { ...amox, id: "prod-levo", ndc: "00999-0701-30", genericName: "Levothyroxine" };
      routes["GET /stores/store-montclair/products/prod-levo"] = [200, product];
      return [201, product];
    };
    renderAt("/staff/products");

    fireEvent.click(await screen.findByRole("link", { name: "Add product" }));
    const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fill("NDC", "00999-0701-30");
    fill("Generic name", "Levothyroxine");
    fill("Strength", "50 mcg");
    fill("Dosage form", "Tablet");
    fill("Category", "Endocrine");
    fill("Cash price ($)", "12.50");
    fireEvent.click(screen.getByRole("button", { name: "Save product" }));

    expect(await screen.findByText("00999-0701-30")).toBeTruthy();
    expect(screen.getByText("Levothyroxine added.")).toBeTruthy();
  });
});

describe("administration screens", () => {
  it("opens account creation and audit events on separate pages", async () => {
    signedInAs(admin);
    routes["GET /admin/users"] = [200, []];
    routes["GET /stores"] = [200, []];
    routes["GET /audit"] = [200, []];
    renderAt("/staff/admin");

    expect(screen.queryByLabelText("Temporary password")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Recent audit events" })).toBeNull();
    fireEvent.click(await screen.findByRole("link", { name: "Create staff account" }));
    expect(await screen.findByLabelText("Temporary password")).toBeTruthy();
    expect(calls).not.toContain("GET /audit");

    fireEvent.click(screen.getByRole("link", { name: "Back to administration" }));
    fireEvent.click(await screen.findByRole("link", { name: "Audit log" }));
    expect(await screen.findByRole("heading", { name: "Recent audit events" })).toBeTruthy();
    expect(await screen.findByText("No audit events.")).toBeTruthy();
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
  active: true,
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
  subtotalCents: 4000,
  estimatedTaxCents: 0,
  totalCents: 4000,
  lines: [{ productId: "prod-amox", ndc: "09999-0201-50", productName: "Amoxicillin 500 mg", quantity: 10, unitPriceCents: 400, estimatedTaxCents: 0, receivedQuantity: 0, invoicedQuantity: 0 }],
  invoices: [],
};

function orderingRoutes(orders: PurchaseOrderView[] = []) {
  routes["GET /orders"] = [200, orders];
  routes["GET /suppliers"] = [200, [acme]];
  routes["GET /stores/store-montclair/inventory"] = [200, { items: [amoxStock], nextCursor: null }];
}

describe("stock on hand (M04, F7)", () => {
  it("filters stock while typing and restores the inventory list when cleared", async () => {
    signedInAs(technician);
    const path = "/stores/store-montclair/inventory";
    const atorvastatin = { ...amoxStock, productId: "prod-atorva", name: "Atorvastatin", ndc: "09999-0102-30", lots: [] };
    routes[`GET ${path}`] = [200, { items: [amoxStock], nextCursor: "old-page" }];
    routes[`GET ${path}?includeEmpty=false&includeInactive=false&limit=25&q=${atorvastatin.ndc}`] = [200, { items: [atorvastatin], nextCursor: null }];
    renderAt("/staff/inventory");
    expect(await screen.findByText(amoxStock.ndc)).toBeTruthy();

    const search = screen.getByRole("searchbox", { name: /Search by brand/ });
    fireEvent.change(search, { target: { value: atorvastatin.ndc } });
    expect(await screen.findByText(atorvastatin.ndc)).toBeTruthy();
    expect(screen.queryByText(amoxStock.ndc)).toBeNull();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();

    fireEvent.change(search, { target: { value: "" } });
    expect(await screen.findByText(amoxStock.ndc)).toBeTruthy();
    expect(screen.queryByText(atorvastatin.ndc)).toBeNull();
  });

  it("shows calculated stock per lot, first to expire first, and can include depleted lots", async () => {
    signedInAs(technician);
    routes["GET /stores/store-montclair/inventory"] = [200, { items: [amoxStock], nextCursor: null }];
    renderAt("/staff/inventory");
    const link = await screen.findByRole("link", { name: "Amoxicillin 500 mg" });
    const row = link.closest("tr")!;
    expect(link.getAttribute("href")).toBe("/staff/inventory/products/prod-amox");
    expect(within(row).getByText("40")).toBeTruthy();
    expect(within(row).getByText("42")).toBeTruthy();
    expect(screen.queryByText("AMX-001")).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: /Show lots/ }));
    const lots = screen.getByRole("table", { name: /Lots for Amoxicillin/ });
    expect(within(lots).getByText("AMX-001")).toBeTruthy();
    expect(within(lots).getByText("Sellable")).toBeTruthy();
    expect(within(lots).getByText("Expired")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: /Hide lots/ }));
    expect(screen.queryByText("AMX-001")).toBeNull();
    expect(urls.at(-1)).toContain("includeEmpty=false");

    const depletedLot = { ...amoxStock.lots[0], lotId: "depleted", lotNumber: "AMX-EMPTY", onHand: 0, status: "DEPLETED" };
    routes["GET /stores/store-montclair/inventory"] = [200, {
      items: [{ ...amoxStock, lots: [...amoxStock.lots, depletedLot] }], nextCursor: null,
    }];
    fireEvent.click(within(row).getByRole("button", { name: /Show lots/ }));
    expect(screen.queryByText("AMX-EMPTY")).toBeNull();
    fireEvent.click(screen.getByLabelText("Show depleted lots"));
    expect(await screen.findByText("AMX-EMPTY")).toBeTruthy();
    await vi.waitFor(() => expect(urls.at(-1)).toContain("includeEmpty=true"));
  });
});

describe("purchase orders (M07, UC-08)", () => {
  it("finds a product by NDC in the PO combobox and lets the user select it with the keyboard", async () => {
    signedInAs(manager);
    orderingRoutes();
    const inventory = "/stores/store-montclair/inventory";
    const atorvastatin = { ...amoxStock, productId: "prod-atorva", name: "Atorvastatin", ndc: "09999-0102-30", onHand: 0 };
    renderAt("/staff/orders/new");
    const picker = await screen.findByRole<HTMLInputElement>("combobox", { name: "Product 1" });
    fireEvent.focus(picker);
    expect(screen.queryByRole("option", { name: /Atorvastatin/ })).toBeNull();

    routes[`GET ${inventory}`] = [200, { items: [atorvastatin], nextCursor: null }];
    fireEvent.change(picker, { target: { value: atorvastatin.ndc } });
    expect(await screen.findByRole("option", { name: /Atorvastatin.*09999-0102-30/ })).toBeTruthy();
    expect(urls.some((url) => url.includes(`q=${atorvastatin.ndc}`) && url.includes("includeEmpty=true"))).toBe(true);

    fireEvent.keyDown(picker, { key: "ArrowDown" });
    expect(picker.getAttribute("aria-activedescendant")).toBeTruthy();
    fireEvent.keyDown(picker, { key: "Enter" });
    expect(picker.value).toContain("Atorvastatin");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it.each(["new", "po-1"])("blocks technicians from the direct order route %s", async (page) => {
    signedInAs(technician);
    renderAt(`/staff/orders/${page}`);
    expect((await screen.findByRole("alert")).textContent).toContain("You don't have access to Purchase orders");
    expect(calls).not.toContain("GET /orders/po-1");
    expect(calls).not.toContain("GET /suppliers");
  });

  it("shows only the list on the orders page and opens an order at its own URL", async () => {
    signedInAs(manager);
    orderingRoutes([draftOrder]);
    routes["GET /orders/po-1"] = [200, draftOrder];
    renderAt("/staff/orders");

    const orderLink = await screen.findByRole("link", { name: "PO-000001" });
    expect(orderLink.getAttribute("href")).toBe("/staff/orders/po-1");
    expect(screen.queryByLabelText("Supplier")).toBeNull();
    expect(calls).not.toContain("GET /suppliers");
    fireEvent.click(orderLink);
    expect(await screen.findByRole("heading", { name: "PO-000001 · Acme Pharma Distribution" })).toBeTruthy();
    expect(screen.queryByLabelText("Status")).toBeNull();

    fireEvent.click(screen.getByRole("link", { name: "Back to purchase orders" }));
    expect(await screen.findByRole("link", { name: "PO-000001" })).toBeTruthy();
  });

  it.each([true, false])("creates and approves an order with Send now (dispatch succeeds: %s)", async (succeeds) => {
    signedInAs(manager);
    orderingRoutes();
    const approved = { ...draftOrder, status: "APPROVED" };
    const sent = { ...approved, status: "SENT" };
    routes["POST /orders"] = [201, draftOrder];
    routes["POST /orders/po-1/approve"] = [200, approved];
    routes["POST /orders/po-1/send"] = succeeds
      ? [200, sent]
      : [503, { code: "DEPENDENCY_UNAVAILABLE", message: "Supplier dispatch is unavailable" }];
    routes["GET /orders/po-1"] = [200, succeeds ? sent : approved];

    renderAt("/staff/orders");
    fireEvent.click(await screen.findByRole("link", { name: "New purchase order" }));
    await screen.findByRole("option", { name: /Acme Pharma Distribution/ });
    fireEvent.change(screen.getByLabelText("Supplier"), { target: { value: "sup-acme" } });
    fireEvent.focus(screen.getByLabelText("Product 1"));
    fireEvent.click(screen.getByRole("option", { name: /Amoxicillin/ }));
    fireEvent.change(screen.getByLabelText("Quantity 1"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Send now" }));

    if (succeeds) {
      expect(await screen.findByText("PO-000001 sent to Acme Pharma Distribution.")).toBeTruthy();
    } else {
      expect(await screen.findByText("Supplier dispatch is unavailable")).toBeTruthy();
      expect(await screen.findByRole("button", { name: "Send to supplier" })).toBeTruthy();
    }
    expect(calls.filter((call) => call.startsWith("POST /orders"))).toEqual([
      "POST /orders", "POST /orders/po-1/approve", "POST /orders/po-1/send",
    ]);
  });

  it("drafts an order at the supplier's price, approves it, sends it and links the invoice", async () => {
    signedInAs(manager);
    orderingRoutes();
    const taxedOrder = {
      ...draftOrder,
      estimatedTaxCents: 200,
      totalCents: 4200,
      lines: draftOrder.lines.map((line) => ({ ...line, estimatedTaxCents: 200 })),
    };
    routes["POST /orders"] = (body) => {
      expect(body).toEqual({ supplierId: "sup-acme", lines: [{ productId: "prod-amox", quantity: 10, estimatedTaxCents: 200 }] }); // blank price: supplier's
      return [201, taxedOrder];
    };
    routes["GET /orders/po-1"] = [200, taxedOrder];
    renderAt("/staff/orders");

    fireEvent.click(await screen.findByRole("link", { name: "New purchase order" }));
    await screen.findByRole("option", { name: /Acme Pharma Distribution/ });
    fireEvent.change(screen.getByLabelText("Supplier"), { target: { value: "sup-acme" } });
    fireEvent.focus(await screen.findByLabelText("Product 1"));
    fireEvent.click(screen.getByRole("option", { name: /Amoxicillin/ }));
    expect((screen.getByLabelText("Unit price 1 ($)") as HTMLInputElement).placeholder).toBe("4.00");
    fireEvent.change(screen.getByLabelText("Quantity 1"), { target: { value: "10" } });
    expect(screen.getByText("Order total").parentElement?.nextElementSibling?.textContent).toBe("$40.00");
    fireEvent.change(screen.getByLabelText("Estimated line tax 1 ($)"), { target: { value: "2.00" } });
    expect(screen.getByText("Estimated tax", { exact: true }).nextElementSibling?.textContent).toBe("$2.00");
    expect(screen.getByText("Order total").parentElement?.nextElementSibling?.textContent).toBe("$42.00");
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    expect(await screen.findByRole("heading", { name: "PO-000001 · Acme Pharma Distribution" })).toBeTruthy();
    expect(screen.getByText(/PO-000001 drafted/)).toBeTruthy();

    const approved = { ...taxedOrder, status: "APPROVED" as const, approvedAt: "2026-11-28T17:05:00.000Z" };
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
        totalCents: 4500,
        lines: [{ productId: "prod-amox", quantity: 10, unitPriceCents: 420, taxCents: 300 }],
      });
      return [201, { id: "pi-1", number: "PI-100", priceDifferences: [{ productId: "prod-amox", orderedUnitPriceCents: 400, invoicedUnitPriceCents: 420 }] }];
    };
    routes["GET /orders/po-1"] = [200, {
      ...sent,
      lines: sent.lines.map((line) => ({ ...line, invoicedQuantity: 10 })),
      invoices: [{
        id: "pi-1", number: "PI-100", invoiceDate: "2026-11-27", currency: "USD", subtotalCents: 4200, taxCents: 300, totalCents: 4500,
        lines: [{ productId: "prod-amox", quantity: 10, matchedQuantity: 0, unitPriceCents: 420, taxCents: 300, totalCents: 4500 }],
      }],
    }];
    fireEvent.click(screen.getByText("Record purchase invoice"));
    fireEvent.change(screen.getByLabelText("Supplier invoice number"), { target: { value: "PI-100" } });
    fireEvent.change(screen.getByLabelText("Unit price ($)"), { target: { value: "4.20" } });
    expect(screen.getByText(/\$0\.20 higher/)).toBeTruthy();
    expect(screen.getByText("Invoice total").parentElement?.nextElementSibling?.textContent).toBe("$42.00");
    fireEvent.change(screen.getByLabelText("Invoice line tax ($)"), { target: { value: "3.00" } });
    expect(screen.getByText("Invoice tax").nextElementSibling?.textContent).toBe("$3.00");
    expect(screen.getByText("Invoice total").parentElement?.nextElementSibling?.textContent).toBe("$45.00");
    fireEvent.click(screen.getByRole("button", { name: "Link invoice" }));

    expect((await screen.findByText(/Invoice PI-100 linked/)).textContent).toContain("1 price differs from the order");
    expect(screen.getByRole("heading", { name: "Purchase invoice PI-100" })).toBeTruthy();
    const comparison = screen.getByRole("table", { name: "Invoice and purchase order price comparison" });
    const orderLines = screen.getByRole("table", { name: "Order lines" });
    const headers = ["Product", "Quantity", "Unit price", "Tax", "Line total"];
    for (const table of [orderLines, comparison]) {
      expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual(headers);
    }
    expect(within(orderLines).getByText(/0 received · 0 canceled · 10 remaining/)).toBeTruthy();
    expect(within(comparison).getByRole("cell", { name: /\$4\.20 PO \$4\.00 · \$0\.20 higher/ })).toBeTruthy();
    for (const amount of ["$3.00", "$45.00"]) {
      expect(within(comparison).getByRole("cell", { name: amount })).toBeTruthy();
    }
    expect(screen.queryByText("Record purchase invoice")).toBeNull(); // all ordered units have been invoiced
  });

  it("records an invoice for the received units and offers the unbilled remainder separately", async () => {
    signedInAs(manager);
    const partiallyReceived = {
      ...draftOrder, status: "PARTIALLY_RECEIVED",
      lines: draftOrder.lines.map((line) => ({ ...line, receivedQuantity: 8 })),
    };
    routes["GET /orders/po-1"] = [200, partiallyReceived];
    routes["POST /orders/po-1/purchase-invoices"] = (body) => {
      expect(body).toMatchObject({ number: "PI-800", lines: [{ productId: "prod-amox", quantity: 8 }], totalCents: 3200 });
      routes["GET /orders/po-1"] = [200, {
        ...partiallyReceived,
        lines: partiallyReceived.lines.map((line) => ({ ...line, invoicedQuantity: 8 })),
        invoices: [{ id: "pi-8", number: "PI-800", invoiceDate: "2026-11-28", currency: "USD", subtotalCents: 3200,
          taxCents: 0, totalCents: 3200, lines: [{ productId: "prod-amox", quantity: 8, matchedQuantity: 8,
            unitPriceCents: 400, taxCents: 0, totalCents: 3200 }] }],
      }];
      return [201, { id: "pi-8", number: "PI-800", priceDifferences: [] }];
    };
    renderAt("/staff/orders/po-1");
    fireEvent.click(await screen.findByText("Record purchase invoice"));
    expect(screen.getByLabelText<HTMLInputElement>("Invoiced quantity").value).toBe("8");
    fireEvent.change(screen.getByLabelText("Supplier invoice number"), { target: { value: "PI-800" } });
    fireEvent.click(screen.getByRole("button", { name: "Link invoice" }));
    expect(await screen.findByText("Quantity matched")).toBeTruthy();
    fireEvent.click(screen.getByText("Record purchase invoice"));
    const remainder = screen.getByLabelText<HTMLInputElement>("Invoiced quantity");
    expect(remainder.value).toBe("2");
    expect(remainder.max).toBe("2");
  });

  it("rejecting a draft needs a reason and sends nothing", async () => {
    signedInAs(manager);
    orderingRoutes([draftOrder]);
    routes["GET /orders/po-1"] = [200, draftOrder];
    routes["POST /orders/po-1/reject"] = (body) => {
      expect(body).toEqual({ reason: "Overstocked" });
      return [200, { ...draftOrder, status: "CANCELED" }];
    };
    renderAt("/staff/orders");
    fireEvent.click(await screen.findByRole("link", { name: "PO-000001" }));
    const reject = await screen.findByRole<HTMLButtonElement>("button", { name: "Reject" });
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
    routes["GET /orders/po-1"] = [200, { ...draftOrder, status: "APPROVED" }];
    routes["POST /orders/po-1/send"] = [503, { code: "DEPENDENCY_UNAVAILABLE", message: "The supplier system is unavailable" }];
    renderAt("/staff/orders");
    fireEvent.click(await screen.findByRole("link", { name: "PO-000001" }));
    fireEvent.click(await screen.findByRole("button", { name: "Send to supplier" }));
    expect((await screen.findByRole("alert")).textContent).toContain("supplier system is unavailable");
  });
});

describe("suppliers (M07, F12)", () => {
  it("deactivates a supplier from its list row", async () => {
    signedInAs(manager);
    orderingRoutes();
    routes["PATCH /suppliers/sup-acme"] = (body) => {
      expect(body).toEqual({ active: false });
      return [200, { ...acme, active: false }];
    };
    renderAt("/staff/suppliers");
    fireEvent.click(await screen.findByRole("button", { name: "Deactivate Acme Pharma Distribution" }));
    expect(await screen.findByRole("button", { name: "Reactivate Acme Pharma Distribution" })).toBeTruthy();
    expect(calls).not.toContain("GET /stores/store-montclair/inventory");
  });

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
      const supplier = { ...acme, id: "sup-gsw", name: "Garden State Wholesale", prices: [] };
      routes["GET /suppliers"] = [200, [acme, supplier]];
      return [201, supplier];
    };
    renderAt("/staff/suppliers");
    fireEvent.click(await screen.findByRole("link", { name: "Add supplier" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Garden State Wholesale" } });
    fireEvent.change(screen.getByLabelText("Order email"), { target: { value: "orders@gsw.example" } });
    fireEvent.change(screen.getByLabelText("Lead time (days)"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("Minimum order ($)"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Save supplier" }));
    expect(await screen.findByText("Garden State Wholesale added.")).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Garden State Wholesale" })).toBeTruthy();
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
    fireEvent.click(await screen.findByRole("link", { name: "Acme Pharma Distribution" }));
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

describe("deliveries (M03)", () => {
  const path = "/stores/store-montclair/delivery-checks";
  const entry = { ndc: amox.ndc, lotNumber: "AMX-200", expiresOn: "2027-06-30", physicalQuantity: 8 };
  const line = { ...entry, id: "line-1", discrepancyType: "QUANTITY_DIFFERENCE", keptQuantity: null };

  it.each([false, true])("explains the delivery outcome after editing counts (exact delivery: %s)", async (exact) => {
    // jsdom does not implement the native modal methods.
    const dialogPrototype = HTMLDialogElement.prototype;
    const modalMethods = {
      showModal: function (this: HTMLDialogElement) { this.setAttribute("open", ""); },
      close: function (this: HTMLDialogElement) { this.removeAttribute("open"); },
    };
    for (const [name, value] of Object.entries(modalMethods)) {
      const previous = Object.getOwnPropertyDescriptor(dialogPrototype, name);
      Object.defineProperty(dialogPrototype, name, { value, configurable: true });
      onTestFinished(() => {
        if (previous) Object.defineProperty(dialogPrototype, name, previous);
        else Reflect.deleteProperty(dialogPrototype, name);
      });
    }
    signedInAs(technician);
    routes["GET /orders?status=APPROVED"] = [200, []];
    routes["GET /orders?status=PARTIALLY_RECEIVED"] = [200, []];
    const sentOrder = {
      ...draftOrder,
      status: "SENT",
      invoices: [{
        id: "pi-1", number: "PI-100", invoiceDate: "2026-11-28", currency: "USD", subtotalCents: 4000, taxCents: 0, totalCents: 4000,
        lines: [{ productId: "prod-amox", quantity: 10, matchedQuantity: 0, unitPriceCents: 400, taxCents: 0, totalCents: 4000 }],
      }],
    };
    routes["GET /orders?status=SENT"] = [200, [sentOrder]];
    routes["GET /orders/po-1"] = [200, sentOrder];
    let expectedCount = 8;
    routes[`POST ${path}/preview`] = (body) => {
      expect(body).toEqual({ purchaseOrderId: "po-1", purchaseInvoiceId: "pi-1", entries: [{ ...entry, physicalQuantity: expectedCount }] });
      return [200, [{ ...line, physicalQuantity: expectedCount, discrepancyType: expectedCount === 10 ? null : line.discrepancyType }]];
    };
    routes[`POST ${path}`] = (body) => {
      expect(body).toEqual({ purchaseOrderId: "po-1", purchaseInvoiceId: "pi-1", entries: [{ ...entry, physicalQuantity: exact ? 10 : 9 }] });
      return [201, { deliveryCheckId: "check-1", result: exact ? "CORRECT" : "INCORRECT", grnId: exact ? "grn-1" : null, discrepancies: [] }];
    };
    renderAt("/staff/receive");
    const orderLink = await screen.findByRole("link", { name: "PO-000001" });
    expect(screen.queryByLabelText("NDC")).toBeNull();
    fireEvent.click(orderLink);
    const ndc = await screen.findByLabelText<HTMLInputElement>("NDC");
    const suggestions = document.getElementById(ndc.getAttribute("list") ?? "");
    expect(suggestions?.querySelector("option")?.value).toBe(entry.ndc);
    fireEvent.change(ndc, { target: { value: "0009-0030-02" } });
    expect(ndc.value).toBe("0009-0030-02");
    expect(ndc.checkValidity()).toBe(true);
    fireEvent.change(ndc, { target: { value: entry.ndc } });
    fireEvent.change(screen.getByLabelText("Lot number"), { target: { value: entry.lotNumber } });
    fireEvent.change(screen.getByLabelText("Expiration date"), { target: { value: entry.expiresOn } });
    const physicalCount = screen.getByLabelText<HTMLInputElement>("Physical count");
    fireEvent.change(physicalCount, { target: { value: entry.physicalQuantity } });
    fireEvent.click(screen.getByRole("button", { name: "Review delivery" }));
    const summary = await screen.findByRole("dialog", { name: "Manager review required" });
    expect(within(summary).getByText(/Stock stays unchanged/)).toBeTruthy();
    expect(within(summary).getByRole("cell", { name: "8" })).toBeTruthy();
    expect(within(summary).getByText("Expected 10")).toBeTruthy();
    expect(summary.closest("form")).toBeNull();
    expect(calls).not.toContain(`POST ${path}`);
    fireEvent.click(within(summary).getByRole("button", { name: "Edit counts" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("Physical count")).toBe(physicalCount);
    expect(physicalCount.value).toBe("8");
    expect(calls.filter((call) => call === `POST ${path}/preview`)).toHaveLength(1);
    expect(calls).not.toContain(`POST ${path}`);
    expectedCount = exact ? 10 : 9;
    fireEvent.change(physicalCount, { target: { value: expectedCount } });
    fireEvent.click(screen.getByRole("button", { name: "Review delivery" }));
    const updatedSummary = await screen.findByRole("dialog", { name: exact ? "Ready to receive" : "Manager review required" });
    expect(within(updatedSummary).getByRole("cell", { name: String(expectedCount) })).toBeTruthy();
    expect(within(updatedSummary).getByText(exact ? /adds 10 units to Stock on hand/ : /Stock stays unchanged/)).toBeTruthy();
    fireEvent.click(within(updatedSummary).getByRole("button", { name: exact ? "Confirm and receive" : "Send for manager review" }));
    expect(await screen.findByText(exact ? "Delivery recorded. The GRN was posted to stock." : "Delivery saved for manager confirmation.")).toBeTruthy();
    const submit = vi.mocked(fetch).mock.calls.find(([url, init]) => url === `/api/v1${path}` && init?.method === "POST");
    expect(new Headers(submit?.[1]?.headers).get("Idempotency-Key")).toBeTruthy();
  });

  it("lets a manager post kept quantities with an explanation", async () => {
    signedInAs(manager);
    routes[`GET ${path}/pending`] = [200, [{
      deliveryCheckId: "check-1", purchaseOrderId: "po-1", purchaseInvoiceId: "pi-1",
      orderNumber: "PO-000001", invoiceNumber: "PI-100", lines: [line],
    }]];
    routes[`POST ${path}/check-1/confirm`] = (body) => {
      expect(body).toEqual({
        explanation: "Supplier will deliver the balance later",
        kept: [{ deliveryCheckLineId: "line-1", keptQuantity: 8 }],
      });
      routes[`GET ${path}/pending`] = [200, []];
      return [200, { deliveryCheckId: "check-1", result: "INCORRECT", grnId: "grn-1", discrepancies: [] }];
    };
    renderAt("/staff/receive");
    const pendingLink = await screen.findByRole("link", { name: "PO-000001" });
    expect(screen.queryByLabelText(/Quantity kept/)).toBeNull();
    fireEvent.click(pendingLink);
    fireEvent.change(await screen.findByLabelText(/Quantity kept/), { target: { value: 8 } });
    fireEvent.change(screen.getByLabelText("Explanation"), { target: { value: "Supplier will deliver the balance later" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm kept quantities" }));
    expect(await screen.findByText("Delivery confirmed. The GRN was posted to stock.")).toBeTruthy();
    expect(await screen.findByText("No deliveries awaiting confirmation.")).toBeTruthy();
  });
});

describe("T14 browser checkout", () => {
  const product = { ...amox, name: "Amoxicillin", unitPriceCents: 1099 };
  const pending = () => Object.keys(localStorage).filter((key) => key.includes(".sale."));
  const salePath = "POST /stores/store-montclair/sales-events";
  const syncPath = "POST /stores/store-montclair/sync/events";

  it("uses the quantity keypad and submits the cart at the displayed price", async () => {
    signedInAs(technician);
    routes["GET /checkout/products"] = [200, [product]];
    routes[salePath] = (body) => {
      expect(body).toMatchObject({ lines: [{ productId: amox.id, quantity: 3, unitPriceCents: 1099, taxCents: 0 }] });
      return [200, { status: "ACCEPTED", results: [{ salesInvoiceNumber: "SI-001" }] }];
    };
    renderAt("/staff/checkout");
    fireEvent.click(await screen.findByRole("button", { name: /Amoxicillin 500/ }));
    fireEvent.click(within(screen.getByRole("group", { name: "Quantity keypad" })).getByRole("button", { name: "3" }));
    expect(screen.getAllByText("$32.97")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    expect(await screen.findByText("Sale complete. Invoice SI-001.")).toBeTruthy();
    expect(pending()).toHaveLength(0);
  });

  it("C2–C4 keeps the original sale across reload and a dropped sync reply", async () => {
    signedInAs(technician);
    let event: unknown;
    routes["GET /checkout/products"] = [200, [product]];
    routes[salePath] = (body) => { event = body; throw new Error("network disconnected"); };
    const first = renderAt("/staff/checkout");
    fireEvent.click(await screen.findByRole("button", { name: /Amoxicillin 500/ }));
    fireEvent.click(screen.getByRole("button", { name: "Complete sale" }));
    await screen.findByText("Sale is pending synchronization.");
    expect(pending()).toHaveLength(1);
    first.unmount();

    let attempts = 0;
    routes[syncPath] = (body) => {
      expect(body).toEqual(event);
      if (++attempts === 1) throw new Error("acknowledgement lost");
      return [200, { status: "ALREADY_PROCESSED", results: [{ salesInvoiceNumber: "SI-001" }] }];
    };
    renderAt("/staff/checkout");
    fireEvent.click(await screen.findByRole("button", { name: /Sync pending sales/ }));
    await screen.findByRole("alert");
    expect(pending()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /Sync pending sales/ }));
    await screen.findByText("Synchronized: 1. Conflicts: 0.");
    expect(pending()).toHaveLength(0);
  });
});

it("opens a completed sale, follows its GIN, and shows the stock-out lot", async () => {
  signedInAs(technician);
  const sale = { id: "sale-1", number: "SI-000001", soldAt: "2026-11-28T17:00:00Z", totalCents: 2500 };
  routes["GET /sales"] = [200, { items: [sale], nextCursor: null }];
  routes["GET /sales/sale-1"] = [200, { ...sale, subtotalCents: 2500, taxCents: 0, ginId: "gin-1", ginNumber: "GIN-000001", lines: [] }];
  routes["GET /inventory-movements/GIN/gin-1"] = [200, {
    kind: "GIN", number: "GIN-000001", source: "SALE", createdAt: sale.soldAt, createdBy: technician.displayName,
    invoiceId: sale.id, invoiceNumber: sale.number, lines: [{
      id: "line-1", product: "Amoxicillin", ndc: amox.ndc, lotNumber: "AMX-001", expiresOn: "2027-06-30", quantity: 2,
    }],
  }];
  renderAt("/staff/sales");
  fireEvent.click(await screen.findByRole("link", { name: "SI-000001" }));
  fireEvent.click(await screen.findByRole("link", { name: "GIN-000001" }));
  expect(await screen.findByText("AMX-001")).toBeTruthy();
  expect(screen.getByText("−2")).toBeTruthy();
  expect(screen.getByRole("link", { name: "SI-000001" }).getAttribute("href")).toBe("/staff/sales/sale-1");
});

it("prefills an expired disposal reason and submits the edited text", async () => {
  signedInAs(technician);
  routes["GET /stores/store-montclair/inventory"] = [200, { items: [amoxStock], nextCursor: null }];
  routes["POST /stores/store-montclair/inventory-issues"] = (body) => {
    expect(body).toEqual({ lotId: "lot-amox-0", source: "DISPOSAL", quantity: 1, reason: "Damaged package" });
    return [201, { ginNumber: "GIN-000002", lostValueCents: 400 }];
  };
  renderAt("/staff/expiring/remove/lot-amox-0?productId=prod-amox");
  const reason = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Reason" });
  expect(reason.value).toBe("Expired");
  fireEvent.change(reason, { target: { value: "" } });
  expect(reason.validity.valueMissing).toBe(true);
  fireEvent.change(reason, { target: { value: "Damaged package" } });
  fireEvent.change(screen.getByRole("spinbutton", { name: /Quantity/ }), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Record removal" }));
  expect(await screen.findByText(/Recorded GIN-000002/)).toBeTruthy();
});

describe("reorder recommendation order actions", () => {
  it.each([
    { action: "Save draft", sent: false, expected: "Draft created" },
    { action: "Send now", sent: true, expected: "Sent" },
    { action: "Send now", sent: false, expected: "Approved for sending" },
  ])("$action shows $expected", async ({ action, sent, expected }) => {
    signedInAs(manager);
    const recommendation = {
      id: "recommendation-1", kind: "REORDER", productName: "Amoxicillin", suggestedQty: 8,
      status: "PROPOSED", reason: "Low stock", draftOrderId: null, orderStatus: null,
    };
    routes["GET /stores/store-montclair/recommendations"] = [200, [recommendation]];
    routes["POST /recommendations/recommendation-1/review"] = [200, {
      ...recommendation, status: "ACCEPTED", draftOrderId: "po-1", orderStatus: "DRAFT",
    }];
    const approved = { ...draftOrder, status: "APPROVED" };
    routes["POST /orders/po-1/approve"] = [200, approved];
    routes["POST /orders/po-1/send"] = sent
      ? [200, { ...draftOrder, status: "SENT" }]
      : [503, { code: "DEPENDENCY_UNAVAILABLE", message: "Supplier dispatch is unavailable" }];
    routes["GET /orders/po-1"] = [200, approved];

    renderAt("/staff/forecasts/recommendations/recommendation-1");
    fireEvent.click(await screen.findByRole("button", { name: action }));

    expect(await screen.findByText(expected, { exact: false })).toBeTruthy();
    expect(screen.getByRole("link", { name: "View purchase order" }).getAttribute("href")).toBe("/staff/orders/po-1");
    expect(calls.filter((call) => call.startsWith("POST /"))).toEqual([
      "POST /recommendations/recommendation-1/review",
      ...(action === "Send now" ? ["POST /orders/po-1/approve", "POST /orders/po-1/send"] : []),
    ]);
  });
});

it("looks up pharmacies for the selected medication and returns to the same results", async () => {
  routes["GET /public/search"] = [200, [{
    productId: "prod-amox", name: "Amoxicillin", availability: "In Stock", cashPrice: "10.99",
    strength: "500 mg", dosageForm: "Capsule", genericAlternatives: [], pricingNote: "Insurance pricing may differ",
  }]];
  routes["GET /public/nearby"] = [200, [{
    storeId: "store-montclair", name: "RedHawk Pharmacy Montclair", address: "1 Normal Ave, Montclair, NJ",
    distanceMiles: 0.5, directionsUrl: null,
  }]];

  renderAt("/");
  fireEvent.change(screen.getByLabelText("Medication"), { target: { value: "Amoxicillin" } });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  fireEvent.click(await screen.findByRole("link", { name: "Find a pharmacy for Amoxicillin" }));
  expect(screen.getByRole("heading", { name: "Find a pharmacy for Amoxicillin" })).toBeTruthy();
  fireEvent.change(screen.getByLabelText("ZIP code"), { target: { value: "07043" } });
  fireEvent.click(screen.getByRole("button", { name: "Find pharmacies" }));
  expect(await screen.findByText("RedHawk Pharmacy Montclair")).toBeTruthy();
  expect(urls).toContain("/api/v1/public/nearby?productId=prod-amox&zip=07043");
  fireEvent.click(screen.getByRole("link", { name: "Back to medication search" }));
  expect(screen.getByRole("link", { name: "Find a pharmacy for Amoxicillin" })).toBeTruthy();
});

describe("customer notices", () => {
  it("registers, verifies and signs into a separate customer session", async () => {
    const email = "customer@example.test";
    const password = "A long test password";
    routes["POST /customers/register"] = body => {
      expect(body).toEqual({ email, password });
      return [201, { customerId: "customer" }];
    };
    routes["POST /customers/verify"] = body => {
      expect(body).toEqual({ email, code: "654321" });
      return [200, { verified: true }];
    };
    routes["POST /customers/login"] = [200, { token: "customer-token" }];
    routes["GET /customers/me"] = [200, { email }];
    routes["GET /subscriptions"] = [200, []];
    routes["POST /customers/logout"] = [200, {}];
    renderAt("/account");
    fireEvent.click(screen.getByRole("button", { name: "Create a customer account" }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    fireEvent.change(await screen.findByLabelText("Verification code"), { target: { value: "654321" } });
    fireEvent.submit(screen.getByLabelText("Verification code").closest("form")!);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { name: "Back-in-stock notices" })).toBeTruthy();
    expect(sessionStorage.getItem("redhawk.customerSession")).toBe("customer-token");
    expect(sessionStorage.getItem("redhawk.session")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Customer account" })).toBeTruthy();
    expect(sessionStorage.getItem("redhawk.customerSession")).toBeNull();
  });

  it("opens a notice for the selected medication, requests it at one pharmacy, and cancels it", async () => {
    const notice = { id: "notice", product: "Amoxicillin", pharmacy: "RedHawk Montclair", status: "ACTIVE" };
    sessionStorage.setItem("redhawk.customerSession", "customer-token");
    routes["GET /public/search"] = [200, [{
      productId: amox.id, name: "Amoxicillin", genericName: "Amoxicillin", strength: "500 mg", dosageForm: "Capsule",
      availability: "Out of Stock", cashPrice: "10.99", pricingNote: "Insurance pricing may differ", genericAlternatives: [],
    }]];
    routes["GET /customers/me"] = [200, { email: "customer@example.test" }];
    routes["GET /subscriptions"] = [200, []];
    routes["GET /public/products/prod-amox/notice-pharmacies"] = [200, [{ ...notice, storeProductId: "listing" }]];
    routes["POST /subscriptions"] = body => {
      expect(body).toEqual({ storeProductId: "listing" });
      return [201, notice];
    };
    routes["DELETE /subscriptions/notice"] = [200, { ...notice, status: "UNSUBSCRIBED" }];
    renderAt("/");
    fireEvent.change(screen.getByLabelText("Medication"), { target: { value: "Amoxicillin" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByRole("link", { name: "Notify me when back in stock" }));
    fireEvent.change(await screen.findByLabelText("Pharmacy for Amoxicillin"), { target: { value: "listing" } });
    fireEvent.click(screen.getByRole("button", { name: "Request notice" }));
    expect(await screen.findByText("Waiting for stock")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel notice" }));
    expect(await screen.findByText("Canceled")).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "Back to medication search" }));
    expect(screen.getByRole("link", { name: "Notify me when back in stock" })).toBeTruthy();
  });
});

describe("staff reports", () => {
  it("passes the pharmacy, dates, format and staff authorization when downloading a report", async () => {
    signedInAs(manager);
    const fetchMock = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (!url.includes("/reports?")) return fetchMock(url, init);
      expect(init?.headers).toEqual({ Authorization: "Bearer token-123" });
      expect(url).toContain("/stores/store-montclair/reports?type=STOCK_MOVEMENT&from=2026-11-01&to=2026-11-30&format=csv");
      return Promise.resolve(new Response("Product,Received,Issued\r\nAmoxicillin,10,3\r\n", {
        headers: { "Content-Type": "text/csv" },
      }));
    }));
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:csv");
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    onTestFinished(() => { create.mockRestore(); click.mockRestore(); });
    renderAt("/staff/reports");
    await screen.findByRole("heading", { name: "Reports" });
    fireEvent.change(screen.getByLabelText("Report"), { target: { value: "STOCK_MOVEMENT" } });
    fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2026-11-30" } });
    fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
    await vi.waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect((click.mock.instances[0] as HTMLAnchorElement).download).toBe("stock-movement-2026-11-01-2026-11-30.csv");
  });
});
