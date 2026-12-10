# RedHawk Pharmacy: Architecture

This document turns the **Detailed Design Specification v0.2** (Nov 28, 2026; source `docs/latex/design.tex`) into Mermaid diagrams for the chosen stack: **TypeScript · React · Express · SQLite**. GitHub renders every diagram inline.

M01–M15 identify modules, F1–F25 functional requirements, UC-01–UC-14 use cases, D01–D20 the design's prospective test cases, and T01–T17 the Test Plan v1.0 test documents (each with cases C1, C2, …).

> **Design vs. code.** This document describes the target design. Where the code on `main` still differs, a **Status** note says so. The README roadmap tracks progress.

**Contents**

1. [System context](#1-system-context)
2. [Containers and deployment](#2-containers-and-deployment)
3. [Layered architecture and dependency rules](#3-layered-architecture-and-dependency-rules)
4. [Module map (M01–M15)](#4-module-map-m01m15)
5. [Data model](#5-data-model)
6. [Key workflows](#6-key-workflows)
7. [State machines](#7-state-machines)
8. [API surface](#8-api-surface)
9. [Security and privacy boundaries](#9-security-and-privacy-boundaries)
10. [Integration stages](#10-integration-stages)

---

## 1. System context

Who uses the system and which external systems it talks to. Every external system sits behind an adapter port and is replaced by a deterministic stub in tests. In the demo, the supplier is simulated, ZIP codes resolve from bundled postal data, and email goes over SMTP when configured or to the server console.

```mermaid
flowchart TB
    tech["Pharmacy Technician"]
    pharm["Pharmacist / Manager"]
    admin["System Administrator"]
    cust["Customer<br/>(guest or registered)"]

    sys(["RedHawk Pharmacy<br/>Inventory and Customer Information System"])

    pos["Staff checkout<br/>(browser offline queue)"]
    sched["Daily scheduler<br/>(worker process)"]
    sup["Supplier system<br/>(simulated adapter)"]
    geo["Location resolver<br/>(ZIP to coordinates,<br/>bundled GeoNames data)"]
    mail["Email provider<br/>(SMTP, or console in the demo)"]

    tech -- "inspect deliveries, physical counts,<br/>disposals and returns" --> sys
    pharm -- "confirm kept quantities, approve corrections<br/>and orders, decide recommendations" --> sys
    admin -- "staff accounts, roles, pharmacies" --> sys
    cust -- "search, nearby pharmacies,<br/>back-in-stock requests" --> sys
    pos -- "sale events, queued events<br/>after an outage" --> sys
    sched -- "expiry alerts, reorder scan,<br/>forecasts, notices" --> sys

    sys -- "approved purchase orders" --> sup
    sys -- "resolve a ZIP code" --> geo
    sys -- "sign-in codes, email verification,<br/>back-in-stock notices" --> mail
```

## 2. Containers and deployment

The prototype runs one backend process, one SQLite database and one worker process (Design §3.4). The React app is a single bundle with two route trees, staff and public. The staff app includes checkout and a durable browser queue for pending sales (UC-14, T14).

```mermaid
flowchart TB
    subgraph browser["Browser"]
        staffUI["Staff app<br/>React routes /staff/*"]
        publicUI["Customer portal<br/>React routes /"]
        checkout["Staff checkout"]
        queue[("Durable offline queue<br/>pending sales")]
    end

    subgraph server["Node.js process: server/"]
        api["Express API<br/>/api/v1/*, Zod validation"]
        gate["API access gate<br/>session, route permission, pharmacy scope"]
        mods["Application modules<br/>M01 to M15"]
        adapters["Adapter ports<br/>supplier, location, email"]
    end

    subgraph worker["Worker: server/src/jobs"]
        jobs["Daily jobs<br/>expiry alerts, reorder scan,<br/>forecasts, notices"]
    end

    db[("SQLite<br/>inventory documents, LotStock view, audit")]

    staffUI -- "HTTPS JSON" --> api
    publicUI -- "HTTPS JSON, public routes" --> api
    checkout -- "online sale" --> api
    checkout -- "save while offline" --> queue
    queue -- "synchronize on reconnect" --> api
    api --> gate --> mods
    mods --> db
    mods --> adapters
    jobs -- "service context" --> mods
```

> **Status:**
> - **Serving:** `npm start` serves the built React bundle and the API from the same Express process. `npm run dev` runs Vite separately.
> - **Scheduled jobs:**
>   - The API process runs the reorder scan and expiration alerts once per pharmacy-local day. It also tries back-in-stock notices every 30 seconds.
>   - `npm run worker` runs the daily jobs once and exits: reorder scan, alerts, forecast refresh and notices.
> - **Checkout queue:** pending sales are kept in the browser's `localStorage`, one entry per sale ID and cashier.
> - **Email:** sent over SMTP when `SMTP_URL` and `SMTP_FROM` are set; otherwise printed to the server console.
> - **Backups:** `npm run db:backup -- <new file>` writes a consistent snapshot while the app is running.

> **Why SQLite?** `better-sqlite3` transactions are synchronous, and `BEGIN IMMEDIATE` serializes writers. That lets M04 re-read LotStock and post a GIN in one transaction, so two sales can't both take the last unit (T04 C5, D04). The single-writer model is fine at prototype scale, and repositories keep SQL in one place.

## 3. Layered architecture and dependency rules

Requests flow downward only. The API access gate validates the session and route permission once. It then passes an immutable **RequestContext** to the module, which scopes every pharmacy-owned query by the context's pharmacy ID. Command modules write audit events through an injected **Audit Port** inside the same transaction as the change (Design §3.2, §4.1).

```mermaid
flowchart TB
    ui["React staff and customer interfaces"]
    http["HTTP layer<br/>routes.ts per module, Zod request schemas"]
    gate["API access gate<br/>validate session, route permission, route pharmacy"]
    ctx["RequestContext, immutable<br/>actor ID, actor type, role, pharmacy ID, correlation ID"]
    svc["Application services<br/>service.ts per module"]
    docs["Inventory documents<br/>M03 delivery GRN, M04 sale or issue GIN,<br/>M05 correction GRN or GIN through M04"]
    auditPort["Audit Port<br/>injected interface"]
    audit["M13 audit writer<br/>implements the port"]
    repo["Repositories<br/>queries filtered by the context pharmacy"]
    db[("SQLite")]
    ports["Adapter ports<br/>supplier, location, email"]

    ui -->|"HTTP API contracts only"| http
    http --> gate --> ctx --> svc
    svc --> docs
    svc --> repo
    docs --> repo
    svc --> auditPort --> audit
    audit --> repo
    repo --> db
    svc --> ports
```

Public routes skip the gate and carry no staff context. Jobs, the POS adapter and synchronization use named **service contexts** that hold only the permissions they need.

| Caller | May depend on | Must never |
|---|---|---|
| Staff UI and customer portal | `/api/v1` contracts | Read the database |
| API access gate | M01 session validation and role policy; the route-permission table | Call a business module before the checks pass |
| Application modules | Verified RequestContext, own repositories, the module dependencies in §4, injected ports | Call M01; import the concrete M13; trust a pharmacy ID sent by the client |
| Command modules (anything that changes data) | Audit Port inside the command transaction | Commit a change without its audit event |
| Inventory changes | M03 for delivery GRNs; M04 for sale, disposal, return and correction documents | Store or update an on-hand balance; edit or delete a GRN or GIN |
| Public search (M10, M11) | Public product projection, availability classifier, store lookup | Return quantities or Schedule II availability |
| Customer accounts (M15) | Its own customer sessions, M10 availability, mail adapter | Accept a staff session; reveal stock quantities |
| Forecasting (M09) | Read-only sales history | Write stock or purchase orders |
| Adapters | Published ports only | Write stock directly |
| Jobs | Application-service commands under a service context, audited | Bypass audit |

> **Status:** implemented in Iteration 2. The gate is in `server/src/modules/m01-identity/access-gate.ts`, the context in `server/src/core/request-context.ts`, and the port in `server/src/core/audit-port.ts`. M01's own admin operations also re-check `rbac.ts`.

## 4. Module map (M01–M15)

These are the module calls from Design §6 and the Test Plan's call graph (`docs/latex/assets/module-dependencies.dot`). Each arrow points from caller to callee. Calls to M13 go through the Audit Port. Groups show the Test Plan's bottom-up integration stages.

```mermaid
flowchart LR
    subgraph I1["I1"]
        M13["M13 Reporting and Audit"]
    end

    subgraph I2["I2"]
        M01["M01 Identity and<br/>Authorization"]
        M02["M02 Product Catalog"]
    end

    subgraph I3["I3"]
        M04["M04 Inventory Documents<br/>and Sales"]
        M07["M07 Suppliers and<br/>Purchase Orders"]
    end

    subgraph I4["I4"]
        M06["M06 Expiration<br/>Management"]
        M03["M03 Stock Receiving<br/>and Lot Registry"]
    end

    subgraph I5["I5"]
        M09["M09 Sales History<br/>and Forecasting"]
        M12["M12 Dashboard<br/>and Alerts"]
        M05["M05 Adjustments and<br/>Cycle Counts"]
        M08["M08 Reorder Rules, Suggestions<br/>and Inventory Warnings"]
        M10["M10 Public Catalog<br/>and Availability"]
        M14["M14 POS and Offline<br/>Synchronization Adapter"]
        M11["M11 Pharmacy<br/>Proximity"]
        M15["M15 Customer Accounts<br/>and Notices"]
    end

    M03 --> M06
    M03 --> M07
    M05 --> M04
    M06 --> M04
    M08 --> M07
    M08 --> M09
    M10 --> M06
    M11 --> M10
    M12 --> M06
    M12 --> M07
    M14 --> M04
    M15 --> M10
    M01 & M02 & M03 & M04 & M05 & M07 & M08 & M14 --> M13
```

### Module exports (Design §6)

| Module | Exports | Imports |
|---|---|---|
| M01 | `beginSignIn(username, password) → Challenge`; `verifyCode(challengeId, otp) → Session`; `validateSession(token) → RequestContext`; `authorize(context, permission, pharmacy) → Decision` | User and role repositories, email (MFA) provider, Audit Port |
| M02 | `createProduct(dto)`; `updateProduct(id, patch)`; `lookup(query)` | Product repository, Audit Port |
| M03 | `inspectDelivery(purchaseOrderId, purchaseInvoiceId, entries, technicianId, idempotencyKey) → DeliveryCheckResult` | M02, M07, GRN and lot repositories, Audit Port |
| M04 | `recordSale(storeId, eventId, lines) → SaleResult`; `createCorrectionNote(requestId, lotId, signedDifference, reason) → GRN or GIN`; `createGIN(source, lines, reason)`; `getLotStock(storeId, filters)` | M02, document, invoice, sales-event and lot repositories, Audit Port |
| M05 | `requestAdjustment(lotId, countedQuantity, reason)`; `decideAdjustment(id, decision, managerId, expectedVersion)` | M04, adjustment repository, Audit Port |
| M06 | `listExpiring(storeId, days)`; `isSellable(lot, date)`; `recommendFEFO(product, store)` | Lot repository, alerts, M04 |
| M07 | `draftOrder(lines)`; `approveOrder(id, user)`; `sendOrder(id)`; `recordPurchaseInvoice(orderId, invoice)` | M02, order repository, Supplier Port, Audit Port |
| M08 | `evaluateReorder(storeProductId)`; `evaluateInventoryActivity(storeProductId, window)`; `reviewSuggestion(id, decision, qty)` | M04 stock and document history, M07, M09, Audit Port |
| M09 | `forecast(storeProductId, horizon) → ForecastResult` | Sales-event and product read repositories |
| M10 | `searchProducts(query, storeFilter) → PublicSearchResult` | Products, read-only inventory, store products |
| M11 | `nearby(productId, locationOrZip) → PharmacyList` | M10 public availability, store catalog |
| M12 | `getDashboard(storeId)`; `runDailyAlerts(storeId, date)` | Dashboard read repository, alert repository, Audit Port |
| M13 | `AuditPort.record(event)`; `exportReport(context, type, period) → File` | Audit repository, read-only report repositories |
| M14 | `postSale(context, sale) → Acknowledgment`; `queueOffline(event) → PendingEvent`; `synchronize(storeId, eventId, payload) → SyncResult` | M04, central event repository, Audit Port |
| M15 | `subscribe(customer, product, store)`; `sendBackInStock() → Summary` | M10, mail adapter |

> **Status:** the code follows the call graph above. In three places it differs from the Imports column:
> - M03 calls M06 to check expiration and M07 to read orders. It does not call M02.
> - M10 and M12 call M06.
> - M12 calls M07 for pending orders.
>
> M14's `queueOffline` runs in the browser, in the checkout page. `synchronize` takes the staff context and the sale.

Each module lives in `server/src/modules/mNN-<name>/`. The folders keep their Iteration 0 names; for example, `m04-stock-ledger` holds M04 Inventory Documents and Sales, and `m14-pos-adapter` holds M14 POS and Offline Synchronization.

| File | Contents |
|---|---|
| `service.ts` | The module's exports with the Design §6 signatures |
| `routes.ts` | Express router for the module's `/api/v1` endpoints, with Zod request schemas |
| `server/tests/*.test.ts` | Tests named after Test Plan cases, e.g. `T04 C4` |
| `server/src/drivers/mNN.driver.ts` | Module driver: calls an export with a mocked context and prints a structured result |

## 5. Data model

The data model implements Design §5:
- **Stock is never stored.** The `LotStock` view calculates on-hand units per pharmacy, product and lot as the sum of GRN line quantities minus the sum of GIN line quantities.
- **Documents can't be changed.** GRNs, GINs and their lines are immutable.
- **Invoices don't move stock.** Purchase and sales invoices record charges only.
- **Formats:** money is integer cents; timestamps are ISO-8601 UTC; `expires_on` is a pharmacy-local calendar date (`YYYY-MM-DD`).

Tables whose key is marked "not in Design 5" aren't in Design §5, but the implementation needs them:
- **M01:** sessions and sign-in challenges.
- **F12:** supplier prices.
- **M03:** delivery inspection requests, for replay (T03 C6).
- **UC-08:** purchase-order cancellations, for a canceled remainder.
- **M05:** physical counts.
- **M15:** customer verifications and customer sessions.

> **Status:** migrations `002`–`010` implement §5.1–§5.3 and the constraints below.
> - **`003`:** delivery inspection requests and purchase-order cancellations.
> - **`004`:** estimated tax on order lines.
> - **`005`:** a delivery check or GRN may come before its invoice. Invoice-to-receipt matches are stored separately.
> - **`006`:** physical counts and synchronization conflicts.
> - **`007` and `008`:** a reorder target per pharmacy product, and one inventory warning per product and day.
> - **`009`:** customer verification and sessions.
> - **`010`:** an FTS5 trigram index `product_search` for public search.
>
> `OFFLINE_TRANSACTION` is not a server table, because the checkout queue lives in the browser (see §2). The server stores only the sales it can't post, as `SYNCHRONIZATION_CONFLICT` rows keyed by pharmacy and sale ID. The `idempotency_keys` table from migration `001` is no longer used.

### 5.1 Pharmacies, identity, catalog and customers

```mermaid
erDiagram
    STORE ||--o{ ROLE_ASSIGNMENT : scopes
    USER ||--o{ ROLE_ASSIGNMENT : holds
    USER ||--o{ SESSION : "signs in with"
    USER ||--o{ SIGN_IN_CHALLENGE : receives
    STORE ||--o{ STORE_PRODUCT : lists
    PRODUCT ||--o{ STORE_PRODUCT : "is listed as"
    SUPPLIER ||--o{ SUPPLIER_PRODUCT : prices
    PRODUCT ||--o{ SUPPLIER_PRODUCT : "is priced by"
    CUSTOMER ||--o{ SUBSCRIPTION : requests
    CUSTOMER ||--o| CUSTOMER_VERIFICATION : "verifies email with"
    CUSTOMER ||--o{ CUSTOMER_SESSION : "signs in with"
    STORE_PRODUCT ||--o{ SUBSCRIPTION : "is watched by"

    STORE {
        string id PK
        string name
        string address
        string postal_code
        float latitude
        float longitude
        string timezone
        int active
    }
    USER {
        string id PK
        string username UK
        string email
        string password_hash
        int mfa_enabled
        string status "ACTIVE LOCKED DISABLED"
    }
    ROLE_ASSIGNMENT {
        string id PK
        string user_id FK
        string store_id FK "null for System Administrator"
        string role "PHARMACIST_MANAGER TECHNICIAN SYSTEM_ADMIN"
    }
    SESSION {
        string id PK "not in Design 5"
        string user_id FK
        string store_id FK "session pharmacy"
        string token_hash UK
        string expires_at
    }
    SIGN_IN_CHALLENGE {
        string id PK "not in Design 5"
        string user_id FK
        string code_hash "never the code itself"
        string created_at
        string expires_at "10 minutes"
        int attempts
        string consumed_at "used or superseded"
    }
    PRODUCT {
        string id PK
        string ndc UK "string, leading zeros kept"
        string brand_name
        string generic_name
        string strength
        string form
        string category
        string schedule_class "NONE I II III IV V"
        int active
    }
    STORE_PRODUCT {
        string id PK
        string store_id FK
        string product_id FK
        int cash_price_cents
        int reorder_point
        int reorder_target "optional"
        int low_stock_threshold
        int active
    }
    SUPPLIER {
        string id PK
        string name
        string contact
        int lead_days
        int minimum_order_cents
    }
    SUPPLIER_PRODUCT {
        string id PK "not in Design 5"
        string supplier_id FK
        string product_id FK
        int unit_cost_cents
    }
    CUSTOMER {
        string id PK
        string email UK
        string password_hash
        string verified_at "null until the email is verified"
        string status "ACTIVE DISABLED"
    }
    CUSTOMER_VERIFICATION {
        string customer_id PK, FK "not in Design 5"
        string token_hash "never the code itself"
        string expires_at "30 minutes"
    }
    CUSTOMER_SESSION {
        string token_hash PK "not in Design 5"
        string customer_id FK
        string expires_at "8 hours"
    }
    SUBSCRIPTION {
        string id PK
        string customer_id FK
        string store_product_id FK "one row per customer and pharmacy product"
        string status "ACTIVE NOTIFIED UNSUBSCRIBED"
        string notified_at
        string sending_at "claim while a notice is sent"
    }
```

### 5.2 Inventory documents

```mermaid
erDiagram
    PURCHASE_ORDER ||--|{ PURCHASE_ORDER_LINE : contains
    PURCHASE_ORDER ||--o| PURCHASE_ORDER_CANCELLATION : "remainder closed by"
    PURCHASE_ORDER_CANCELLATION ||--|{ PURCHASE_ORDER_CANCELLATION_LINE : lists
    PURCHASE_ORDER ||--o{ PURCHASE_INVOICE : "is billed by"
    PURCHASE_INVOICE ||--|{ PURCHASE_INVOICE_LINE : contains
    PURCHASE_ORDER ||--o{ DELIVERY_CHECK : "is inspected in"
    DELIVERY_CHECK ||--|{ DELIVERY_CHECK_LINE : records
    DELIVERY_CHECK |o--o| GRN : produces
    PURCHASE_INVOICE |o--o{ GRN : "is selected at receipt"
    PURCHASE_INVOICE_LINE ||--o{ INVOICE_RECEIPT_MATCH : "is matched by"
    GRN_LINE ||--o{ INVOICE_RECEIPT_MATCH : "is allocated by"
    GRN ||--|{ GRN_LINE : contains
    LOT ||--o{ GRN_LINE : "is received in"
    GIN ||--|{ GIN_LINE : contains
    LOT ||--o{ GIN_LINE : "is issued in"
    SALES_EVENT ||--|{ SALES_EVENT_LINE : contains
    SALES_EVENT ||--o| SALES_INVOICE : "is invoiced as"
    SALES_INVOICE ||--|{ SALES_INVOICE_LINE : contains
    SALES_INVOICE ||--o| GIN : "is issued by"
    LOT ||--o{ PHYSICAL_COUNT : "is counted in"
    PHYSICAL_COUNT |o--o| ADJUSTMENT_REQUEST : "raises when the count differs"
    LOT ||--o{ ADJUSTMENT_REQUEST : "is corrected through"
    ADJUSTMENT_REQUEST |o--o| GRN : "corrects up with"
    ADJUSTMENT_REQUEST |o--o| GIN : "corrects down with"
    LOT ||..o| LOT_STOCK : "is calculated as"

    PURCHASE_ORDER {
        string id PK
        string store_id FK
        string supplier_id FK
        string status "stored DRAFT APPROVED SENT CANCELED"
        string created_by
        string approved_by
        string created_at
    }
    PURCHASE_ORDER_LINE {
        string id PK
        string order_id FK
        string product_id FK
        int qty
        int unit_price_cents
        int estimated_tax_cents
    }
    PURCHASE_ORDER_CANCELLATION {
        string order_id PK, FK "not in Design 5"
        string supplier_reference
        string canceled_by
        string canceled_at
    }
    PURCHASE_ORDER_CANCELLATION_LINE {
        string order_id PK, FK
        string product_id PK, FK
        int quantity "undelivered units canceled"
    }
    PURCHASE_INVOICE {
        string id PK
        string number "unique per supplier"
        string supplier_id FK
        string purchase_order_id FK
        string invoice_date
        string currency
        int subtotal_cents
        int tax_cents
        int total_cents
    }
    PURCHASE_INVOICE_LINE {
        string id PK
        string purchase_invoice_id FK
        string product_id FK
        int quantity
        int unit_price_cents
        int tax_cents
        int line_total_cents
    }
    INVOICE_RECEIPT_MATCH {
        string purchase_invoice_line_id PK, FK
        string grn_line_id PK, FK
        int quantity
    }

    DELIVERY_CHECK {
        string id PK
        string purchase_order_id FK
        string purchase_invoice_id FK "optional"
        string store_id FK
        string result "CORRECT INCORRECT"
        string checked_by
        string checked_at
        string confirmed_by
        string confirmed_at
        string explanation
    }
    DELIVERY_CHECK_LINE {
        string id PK
        string delivery_check_id FK
        string product_id FK
        string lot_number
        string expiration_date
        int physical_quantity
        string discrepancy_type "EXTRA_PRODUCT MISSING_PRODUCT EXPIRED_PRODUCT QUANTITY_DIFFERENCE"
        int kept_quantity
    }
    GRN {
        string id PK
        string number
        string store_id FK
        string purchase_order_id FK "delivery only"
        string purchase_invoice_id FK "optional on delivery"
        string adjustment_request_id FK "correction only"
        string source "DELIVERY CORRECTION"
        string created_by
        string created_at
    }
    GRN_LINE {
        string id PK
        string grn_id FK
        string product_id FK
        string lot_id FK
        string expiration_date
        int quantity "positive"
    }
    GIN {
        string id PK
        string number
        string store_id FK
        string sales_invoice_id FK "sale only"
        string adjustment_request_id FK "correction only"
        string source "SALE DISPOSAL SUPPLIER_RETURN CORRECTION"
        string reason
        string created_by
        string created_at
    }
    GIN_LINE {
        string id PK
        string gin_id FK
        string product_id FK
        string lot_id FK
        int quantity "positive"
    }
    LOT {
        string id PK
        string store_product_id FK
        string supplier_id FK
        string lot_number
        string expires_on "pharmacy-local date"
        string status "stored ACTIVE QUARANTINED"
        int version
    }
    LOT_STOCK {
        string store_id "SQL view"
        string product_id
        string lot_id
        int on_hand "sum GRN lines minus sum GIN lines"
    }
    SALES_EVENT {
        string id PK
        string external_event_id UK "replay safety"
        string store_id FK
        string sold_at
        string status
    }
    SALES_EVENT_LINE {
        string id PK
        string sales_event_id FK
        string product_id FK
        int quantity
        int unit_price_cents
        int tax_cents
    }
    SALES_INVOICE {
        string id PK
        string number
        string customer_id FK "optional"
        string store_id FK
        string sales_event_id FK "unique"
        string invoice_date
        string currency
        int subtotal_cents
        int tax_cents
        int total_cents
    }
    SALES_INVOICE_LINE {
        string id PK
        string sales_invoice_id FK
        string product_id FK
        int quantity
        int unit_price_cents
        int tax_cents
        int line_total_cents
    }
    ADJUSTMENT_REQUEST {
        string id PK
        string lot_id FK
        int calculated_quantity
        int counted_quantity
        string reason_code
        string explanation
        string status "PENDING APPROVED REJECTED"
        string requested_by
        string reviewed_by "must differ from requested_by"
        string resulting_grn_id FK
        string resulting_gin_id FK
    }
    PHYSICAL_COUNT {
        string id PK "not in Design 5"
        string store_id FK
        string lot_id FK
        int calculated_quantity
        int counted_quantity
        string counted_by
        string counted_at
        string adjustment_request_id FK "null when the count matches"
    }
```

The `lot_stock` view (migration `002`). It lists every lot, including lots with zero stock:

```sql
CREATE VIEW lot_stock AS
SELECT
  sp.store_id   AS store_id,
  sp.product_id AS product_id,
  l.id          AS lot_id,
  COALESCE((SELECT SUM(quantity) FROM grn_lines WHERE lot_id = l.id), 0)
    - COALESCE((SELECT SUM(quantity) FROM gin_lines WHERE lot_id = l.id), 0) AS on_hand
FROM lots l
JOIN store_products sp ON sp.id = l.store_product_id;
```

Triggers check that each GRN or GIN line matches its lot's product, pharmacy and expiration date. They also reject a GIN line larger than the lot's `on_hand`.

### 5.3 Analytics, alerts, audit and synchronization

```mermaid
erDiagram
    STORE_PRODUCT ||--o{ FORECAST : "is forecast by"
    STORE_PRODUCT ||--o{ RECOMMENDATION : "is advised by"
    STORE ||--o{ SYNCHRONIZATION_CONFLICT : "keeps unpostable sales as"
    STORE ||--o{ DELIVERY_INSPECTION_REQUEST : "replays inspections from"

    STORE {
        string id PK
    }
    STORE_PRODUCT {
        string id PK
    }
    FORECAST {
        string id PK
        string store_product_id FK
        int horizon_days "7 30 90"
        float predicted_units
        string generated_at
        string model_version "baseline-0"
        string quality
        int insufficient_data "under 28 days of history"
    }
    RECOMMENDATION {
        string id PK
        string store_product_id FK
        string kind "REORDER EXPIRY_RISK UNUSUAL_ACTIVITY"
        int suggested_qty
        int final_qty "after ACCEPT or EDIT"
        string reason
        string status "PROPOSED ACCEPTED EDITED REJECTED"
        string reviewer_id
        string activity_date "one warning per product and day"
    }
    ALERT {
        string id PK
        string store_id FK
        string alert_type
        string resource_id
        string severity
        string created_at
        string viewed_at
    }
    AUDIT_EVENT {
        string id PK
        string actor_id
        string store_id
        string action
        string entity_type
        string entity_id
        string before_json
        string after_json
        string at
    }
    SYNCHRONIZATION_CONFLICT {
        string store_id PK, FK
        string external_event_id PK "the queued sale ID"
        string payload_hash "same ID with another sale is refused"
        string code "INSUFFICIENT_STOCK EXPIRED_LOT PRODUCT_UNAVAILABLE"
        string message
        string details_json
        string detected_at
    }
    DELIVERY_INSPECTION_REQUEST {
        string store_id PK, FK "not in Design 5"
        string request_key PK "Idempotency-Key header"
        string payload
        string result_json
    }
```

**Constraints** (Design §5.3):
- **Quantities:** GRN and GIN line quantities are positive whole numbers. Calculated LotStock never goes negative; an issue that would make it negative is rejected and creates no document.
- **Other ranges:** purchase-order quantities are positive; cash price is nonnegative; forecast horizon is 7, 30 or 90.
- `(store_product_id, lot_number, supplier_id)` is unique for a lot.
- **GRN references:**
  - A delivery GRN references its delivery check and purchase order. Its shipment-invoice reference is optional, and each invoice-to-receipt match records a quantity separately. A delivery GRN excludes expired product.
  - A correction GRN references its approved adjustment request.
- **GIN references:**
  - A sale GIN references exactly one sales invoice.
  - Correction, disposal and supplier-return GINs record their source and reason.
- Invoices and their lines are never part of `LotStock`.
- Schedule class is validated when a product is saved, never inferred from free text.
- `SALES_EVENT.external_event_id` is unique, so a replayed POS event can't post twice.
- Audit events are append-only and point to their target by `(entity_type, entity_id)`.

## 6. Key workflows

### UC-01 Receive stock: inspect a delivery (F5, T03)

```mermaid
sequenceDiagram
    autonumber
    actor T as Technician
    actor P as Pharmacist / Manager
    participant M03 as M03 Receiving
    participant M07 as M07 Orders
    participant M06 as M06 Expiration
    participant DB as SQLite

    opt preview before saving
        T->>M03: POST delivery-checks/preview with the same entries
        M03-->>T: per-line discrepancies, nothing recorded
    end
    T->>M03: inspectDelivery(order, optional invoice, entries, idempotency key)
    M03->>DB: has this key been used?
    alt same key and same payload
        DB-->>M03: stored result
        M03-->>T: original result, no second GRN (T03 C6)
    else new request
        M03->>M07: load the order, its invoices and prior GRNs for the session pharmacy
        M03->>M06: pharmacy-local date for the sellable check
        M03->>M03: compare each NDC, lot, expiration date and count
        alt every entry matches
            Note over M03,DB: one transaction
            M03->>DB: delivery check CORRECT, GRN and lines, lots, audit
            M03-->>T: CORRECT and GRN number (T03 C1)
        else extra, missing, expired or confirmed quantity difference
            M03->>DB: delivery check INCORRECT with named discrepancies, audit
            M03-->>T: INCORRECT and the discrepancies (T03 C2 to C5)
            P->>M03: open the pending check, confirm kept quantities, enter an explanation
            Note over M03,DB: one transaction
            M03->>DB: GRN for kept, ordered, unexpired quantities, audit
            M03-->>P: GRN number
        end
    end
    Note over M07,DB: The order's receipt status is derived from the total of its linked GRNs (T07 C4, C5). An invoice can arrive before or after the GRN, and matches are stored without changing either document.
```

> **Status:** implemented in Iteration 4. Only a Technician previews and inspects, and only a Pharmacist / Manager confirms. A check with a discrepancy stays in `GET /stores/:id/delivery-checks/pending` until a manager confirms it.

### UC-02 Staff sign-in (F1, T01)

```mermaid
sequenceDiagram
    autonumber
    actor S as Staff member
    participant UI as Sign-in page
    participant M01 as M01 Identity
    participant Mail as Email adapter

    S->>UI: username and password
    UI->>M01: POST /auth/login
    alt username and password don't match
        M01-->>UI: 401 before any code is sent (T01 C2)
    else pair matches
        M01->>Mail: send a one-time code to the registered email
        M01-->>UI: challenge ID
        UI->>S: show the code field only after the send succeeds
        S->>UI: one-time code
        UI->>M01: POST /auth/verify with challenge ID and code
        alt code wrong or expired
            M01-->>UI: 401 and no session (T01 C3)
        else code valid
            M01-->>UI: session scoped to the user's pharmacy (T01 C1)
        end
    end
    Note over UI,M01: Later requests pass the access gate, which builds the RequestContext. Another pharmacy's data returns 403 (T01 C4, D18).
```

> **Status:** implemented in Iteration 2.
> - **Code limits:** a code lives 10 minutes and works once; starting a new sign-in cancels older codes.
> - **Lockout:** wrong passwords and wrong codes both count toward a 5-failure lockout.
> - **Email failure:** if the code can't be emailed, the server returns `503` and leaves no usable code.
>
> These limits are defaults pending team sign-off (`TODO.md`).

### UC-05 POS sale with first-expired-first-out allocation (F6, F10, T04)

```mermaid
sequenceDiagram
    autonumber
    participant POS as Staff checkout
    participant M14 as M14 Checkout and Synchronization
    participant M04 as M04 Documents and Sales
    participant Audit as Audit Port
    participant DB as SQLite

    POS->>M14: sale ID and lines with staff session
    M14->>M14: verify session, pharmacy and schema
    alt unauthorized or malformed sale
        M14-->>POS: reject the request (D17)
    else valid
        M14->>M04: recordSale(storeId, eventId, lines)
        Note over M04,DB: BEGIN IMMEDIATE, one transaction
        M04->>DB: is this event ID already recorded?
        alt replayed event
            M04-->>M14: original result, no second GIN (T04 C6, T14 C1)
        else new event
            M04->>DB: for each line, read LotStock of unexpired lots, earliest expiration first
            alt any line cannot be fulfilled
                M04->>DB: ROLLBACK
                M04-->>M14: INSUFFICIENT_STOCK or EXPIRED_LOT naming the product (T04 C4, T06 C5)
            else every line can be fulfilled
                M04->>DB: sales event, sales invoice and lines, SALE GIN and lines
                M04->>Audit: record SALE with invoice and GIN references
                M04->>DB: COMMIT
                M04-->>M14: invoice and GIN references (T04 C2, C3)
            end
        end
        M14-->>POS: acknowledgement
    end
```

> **Status:** implemented. M04 came in Iteration 3: `recordSale`, replay by event ID, first-expired-first-out allocation and the EXPIRED_LOT / INSUFFICIENT_STOCK split. M14 checkout came in Iteration 4 and posts with the cashier's staff session.
> - **Online sale rejected for stock:** nothing is stored, so a retry with the same sale ID re-checks stock.
> - **Queued sale that can't be posted:** it becomes a synchronization conflict (UC-14). After that, `sales-events` refuses that sale ID with `409`.

### UC-06 Physical count and stock correction (F6, F8, T05)

```mermaid
sequenceDiagram
    autonumber
    actor Tech as Technician
    actor Mgr as Pharmacist / Manager
    participant M05 as M05 Adjustments
    participant M04 as M04 Documents and Sales
    participant DB as SQLite

    Tech->>M05: requestAdjustment(lot, counted quantity, reason)
    M05->>M04: calculated LotStock for the lot
    M05->>DB: physical count with calculated and counted quantities, audit
    alt count equals calculated stock
        M05-->>Tech: count recorded, no request and no document (T05 C2)
    else count differs
        M05->>DB: PENDING request with calculated and counted quantities
        M05-->>Tech: pending, stock unchanged
        Mgr->>M05: decideAdjustment(id, decision, expected version)
        alt self-approval, already decided or stale version
            M05-->>Mgr: FORBIDDEN or CONFLICT, nothing created
        else REJECT
            M05->>DB: REJECTED and audit, stock unchanged
        else APPROVE
            Note over M05,DB: one transaction
            M05->>M04: createCorrectionNote(request, lot, counted minus calculated, reason)
            M04->>DB: correction GRN if the count is higher, correction GIN if lower
            M05->>DB: APPROVED, document reference and audit
            M05-->>Mgr: new calculated stock (T05 C1, C3)
        end
    end
```

### UC-07 Expiration and stock removal (F9, F10, F11, T06)

```mermaid
sequenceDiagram
    autonumber
    participant Job as Daily scheduler
    participant M06 as M06 Expiration
    actor Staff as Technician or Manager
    participant M04 as M04 Documents and Sales

    Job->>M06: classify lots for the pharmacy-local date
    M06->>M06: expired, or expiring within 30, 60 or 90 days
    M06->>M06: upsert one alert per lot, threshold and run date (T06 C4)
    Staff->>M06: remove a lot quantity as DISPOSAL or SUPPLIER_RETURN, with a reason
    M06->>M04: createGIN(source, lines, reason)
    alt quantity above calculated lot stock
        M04-->>Staff: rejected with the available quantity, no GIN
    else quantity available
        M04-->>Staff: GIN number, lost value recorded with the audit event
    end
```

Daily classification. A lot is unsellable from 00:00 pharmacy-local time on its expiration date (Design §4, T06 C2):

```mermaid
flowchart LR
    start(["Worker, once per pharmacy-local day"]) --> scan["Lots with LotStock on_hand above 0"]
    scan --> calc["daysLeft = expires_on minus local today"]
    calc --> b{"daysLeft"}
    b -- "0 or less" --> e["EXPIRED, unsellable"]
    b -- "1 to 30" --> w30["WITHIN_30"]
    b -- "31 to 60" --> w60["WITHIN_60"]
    b -- "61 to 90" --> w90["WITHIN_90"]
    b -- "over 90" --> skip["no alert"]
    e --> up["Upsert alert, unique per pharmacy, lot, threshold and date"]
    w30 --> up
    w60 --> up
    w90 --> up
```

> **Status:** implemented in `server/src/modules/m06-expiration/service.ts`. Design Appendix B.2 now uses the same rule (`days_left <= 0`).

### UC-08 and UC-09 Reorder, forecasts and purchase orders (F12–F18, T07, T08, T09)

```mermaid
sequenceDiagram
    autonumber
    participant Job as Daily scheduler
    participant M08 as M08 Reorder
    participant M09 as M09 Forecasting
    participant M07 as M07 Purchase Orders
    actor Mgr as Pharmacist / Manager
    participant Sup as Supplier adapter

    Job->>M08: evaluateReorder(storeProductId), daily or on refresh
    M08->>M09: forecast(storeProductId, 30)
    alt under 28 days of sales history or forecast unavailable
        M09-->>M08: estimate labeled insufficient data (T09 C5)
        M08->>M08: trigger = configured reorder point
    else enough history
        M09-->>M08: baseline-0 units and model version
        M08->>M08: trigger = larger of reorder point and forecast demand over the supplier lead time
    end
    M08->>M08: sellable stock at or below the trigger? suggest target minus stock (T08 C1 to C3)
    M08-->>Mgr: one active suggestion with its supporting values (T08 C4)
    Note over M08: Recommendations leave stock unchanged and require approval before dispatch (F18)

    Mgr->>M08: reviewSuggestion(id, ACCEPT, EDIT or REJECT, qty)
    alt stock or forecast changed since the suggestion
        M08-->>Mgr: 409, refresh before reviewing
    else ACCEPT or EDIT
        M08->>M07: draftOrder(lines) from the supplier's price list
        Mgr->>M07: approveOrder(id)
        M07->>Sup: sendOrder(id), only when APPROVED (T07 C1, C2)
        Sup-->>M07: SENT, or a retry-safe failure
    else REJECT
        M08-->>Mgr: decision recorded, no draft (T08 C5)
    end
    Note over M07: Receipt status comes from linked GRNs. A supplier cancellation closes an undelivered remainder without a GRN.
```

> **Status:** implemented.
> - **M07 (Iteration 3, extended in Iteration 4):**
>   - draft, approve, reject (DRAFT → CANCELED) and send;
>   - several purchase invoices per order, up to the ordered quantity less any canceled quantity;
>   - remainder cancellation with a supplier reference;
>   - receipt status derived on read from the order's DELIVERY GRNs.
> - **Supplier adapter:** called outside the database transaction. The status is checked again before SENT is recorded, so concurrent sends record it once.
> - **M08 and M09 (Iteration 5):** the reorder scan, inventory warnings (EXPIRY_RISK, UNUSUAL_ACTIVITY), the `baseline-0` forecast, and per-product reorder point, target and low-stock threshold.
> - **M09 baseline:** averages the full-history daily rate and the rate over the most recent 28 days or fewer.

### UC-10 and UC-11 Public search and nearby pharmacies (F19–F23, T10, T11)

```mermaid
sequenceDiagram
    autonumber
    actor C as Customer
    participant M10 as M10 Public Catalog
    participant M11 as M11 Proximity
    participant Geo as Location resolver

    C->>M10: GET /public/search?q= brand, generic name or NDC
    M10->>M10: trigram full-text match, active products only (T10 C4)
    loop each matching product and pharmacy
        alt schedule_class is II
            M10->>M10: hide availability, show the contact-pharmacy message (T10 C5)
        else other products
            M10->>M10: sellable = LotStock on_hand of lots M06 says are sellable today
            M10->>M10: 0 is Out of Stock, at or below threshold is Low Stock, above is In Stock
        end
    end
    M10-->>C: availability, cash price, insurance note, generic alternatives, no quantities (T10 C2)

    C->>M11: GET /public/nearby with product and ZIP, or consented coordinates
    alt origin cannot be resolved
        M11-->>C: location error, no list (T11 C3, C4)
    else origin resolved
        M11->>Geo: ZIP to coordinates, in memory only
        M11->>M10: pharmacies where the product is In Stock or Low Stock
        M11->>M11: nearest first, ties by pharmacy ID
        M11-->>C: ranked pharmacies, then the origin is discarded (T11 C5)
    end
```

> **Status:** implemented in Iterations 5 and 6.
> - **Search:** the `product_search` index (migration `010`) matches brand name, generic name and NDC. Each client IP may search 120 times a minute; after that the server returns `429` with `Retry-After`.
> - **ZIP codes:** resolved from bundled GeoNames postal data.
> - **Directions:** each pharmacy comes with a Google Maps directions link (`directionsUrl`). It is `null` only when the provider is marked unavailable, and the list still works then.

### UC-12 Customer account and back-in-stock notice (F2, F23, T15)

```mermaid
sequenceDiagram
    autonumber
    actor C as Customer
    participant M15 as M15 Customers
    participant M10 as M10 Public Catalog
    participant Mail as Email adapter
    participant Job as Notice job

    C->>M15: POST /customers/register with email and password
    M15->>Mail: verification code, kept only as a hash for 30 minutes
    alt email can't be sent
        M15-->>C: 503, and a new account is removed
    else sent
        C->>M15: POST /customers/verify with email and code
        C->>M15: POST /customers/login
        M15-->>C: customer session, sent as X-Customer-Session
    end

    C->>M15: GET /public/products/:id/notice-pharmacies
    M15->>M10: pharmacies where the product is sellable
    M15-->>C: listing pharmacies where it is out of stock
    C->>M15: POST /subscriptions with that pharmacy product
    alt duplicate active notice, or already in stock
        M15-->>C: 409, nothing created (T15 C3)
    else new notice
        M15-->>C: ACTIVE subscription
    end

    loop every 30 seconds in the API process, and in the worker
        Job->>M15: sendBackInStock()
        M15->>M10: is the product sellable at that pharmacy now?
        M15->>M15: claim the subscription (sending_at)
        M15->>Mail: one notice
        alt mail accepted
            M15->>M15: NOTIFIED with notified_at, so later runs send nothing (T15 C4)
        else mail failed
            M15->>M15: release the claim and retry on the next run
        end
    end
```

> **Status:** implemented in Iteration 6. Customer sessions are separate from staff sessions: a staff token is never accepted on customer routes. An unverified customer can't sign in or subscribe. `DELETE /subscriptions/:id` marks the subscription UNSUBSCRIBED (T15 C5, D20).

### UC-14 Synchronize after an outage (Reliability, T14)

```mermaid
sequenceDiagram
    autonumber
    participant POS as Staff checkout
    participant Q as Browser queue (localStorage)
    participant M14 as M14 Synchronization
    participant M04 as M04 Documents and Sales

    Note over POS,Q: Internet outage
    POS->>Q: save the sale with a stable event ID, shown as pending
    Note over POS,Q: The queue survives a reload or restart (T14 C2)
    Note over POS,M14: Connection restored, or Sync pending sales pressed
    loop each pending event, in creation order
        Q->>M14: POST /stores/:id/sync/events with staff session and sale
        alt event ID already applied
            M14-->>Q: prior result, no second effect (T14 C4)
        else event cannot be applied
            M14->>M14: store a synchronization conflict and audit it, no invoice or GIN (T14 C5)
            M14-->>Q: CONFLICT with the reason
            Q->>Q: remove the event, and count it as a conflict
            Note over POS,M14: Staff see it under Sale sync conflicts (GET /sync/conflicts)
        else new event
            M14->>M04: recordSale(storeId, eventId, lines)
            M04-->>M14: invoice and GIN references
            M14-->>Q: acknowledgement
            Q->>Q: remove the event only after the acknowledgement (T14 C3)
        end
    end
```

## 7. State machines

These implement Design Table 7.2.1, plus delivery-check and offline-transaction states from Design §5. A transition that isn't drawn is rejected with `CONFLICT`. The purchase-order transitions live in `shared/src/domain.ts`.

### Delivery check

```mermaid
stateDiagram-v2
    [*] --> CORRECT: every entry matches the order and invoice
    [*] --> INCORRECT: extra, missing, expired or confirmed quantity difference
    CORRECT --> [*]: GRN generated at once
    INCORRECT --> CONFIRMED: manager confirms kept quantities and explanation
    CONFIRMED --> [*]: GRN generated for the kept quantities
```

Design §5 records the result as `CORRECT` or `INCORRECT`. `CONFIRMED` corresponds to `confirmed_by` and `confirmed_at` being set.

### Adjustment request

```mermaid
stateDiagram-v2
    [*] --> PENDING: count differs from calculated stock
    PENDING --> APPROVED: another user with the manager role approves
    PENDING --> REJECTED: manager rejects, stock unchanged
    APPROVED --> [*]: one correction GRN or GIN created
    REJECTED --> [*]
```

### Purchase order

```mermaid
stateDiagram-v2
    [*] --> DRAFT: manager drafts, or accepts a recommendation
    DRAFT --> APPROVED: Pharmacist / Manager approves
    DRAFT --> CANCELED: manager rejects with a reason
    APPROVED --> SENT: supplier adapter accepts, retry safe
    SENT --> PARTIALLY_RECEIVED: linked GRN total below the ordered quantity
    SENT --> RECEIVED: linked GRN total reaches the ordered quantity
    PARTIALLY_RECEIVED --> RECEIVED: a later GRN completes the order
    SENT --> CLOSED_FOR_RECEIVING: supplier cancels the undelivered remainder
    PARTIALLY_RECEIVED --> CLOSED_FOR_RECEIVING: supplier cancels the undelivered remainder
    CANCELED --> [*]
    RECEIVED --> [*]
    CLOSED_FOR_RECEIVING --> [*]: no further deliveries accepted
```

> **Status:** the stored status stops at SENT or CANCELED. PARTIALLY_RECEIVED and RECEIVED are derived on read from DELIVERY GRNs. CLOSED_FOR_RECEIVING is derived from a recorded supplier cancellation (`purchase_order_cancellations`).

### Reorder recommendation

```mermaid
stateDiagram-v2
    [*] --> PROPOSED: M08 generates it with supporting values
    PROPOSED --> ACCEPTED: manager accepts, draft order created
    PROPOSED --> EDITED: manager changes the quantity, draft order created
    PROPOSED --> REJECTED: manager rejects, no draft
    ACCEPTED --> [*]
    EDITED --> [*]
    REJECTED --> [*]
    note right of PROPOSED
        No path from any recommendation
        state to a stock change or a sent order.
    end note
```

### Lot

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: first GRN line for the lot
    ACTIVE --> QUARANTINED: recall or discrepancy
    QUARANTINED --> ACTIVE: authorized review
    ACTIVE --> DEPLETED: LotStock reaches 0
    DEPLETED --> ACTIVE: a later GRN adds stock
    ACTIVE --> EXPIRED: midnight local time on the expiration date
    EXPIRED --> [*]: remaining stock disposed of or returned with a GIN
    note right of EXPIRED
        Never sellable. M04 re-checks the
        expiration date inside every sale.
    end note
```

With calculated stock, `DEPLETED` and `EXPIRED` can be derived from `LotStock` and the date. Only `QUARANTINED` needs to be stored.

> **Status:** `lots.status` stores `ACTIVE` or `QUARANTINED`, and sales, reorder and public availability count only active lots. No command quarantines a lot yet.

### Offline transaction

```mermaid
stateDiagram-v2
    [*] --> PENDING: saved in the browser during an outage
    PENDING --> SYNCHRONIZED: server applies it once and acknowledges
    PENDING --> CONFLICT: server cannot apply it
    SYNCHRONIZED --> [*]: removed from the browser queue
    CONFLICT --> [*]: removed from the queue, kept on the server for staff review
```

> **Status:** the PENDING state exists only in the browser queue. CONFLICT is the server's `synchronization_conflicts` row. Staff can list conflicts, but the code has no command that marks one resolved.

## 8. API surface

All paths are prefixed with `/api/v1` and use the `{ data, requestId }` / `{ error, requestId }` envelope. Every route below is implemented on `main`.
- **Pharmacy scope:** a path with a pharmacy ID must match the pharmacy in the verified session, unless the role is system-wide (Design §8). Routes without a pharmacy ID read and write only the session pharmacy's records.
- **Source:** "§8" means the endpoint is in Design Table 8.1. "Proposed" means a use case or test needs the endpoint, but Table 8.1 doesn't list it yet (see `TODO.md`).
- **Caller:**
  - **staff:** Technician or Pharmacist / Manager.
  - **manager:** Pharmacist / Manager only.
  - **technician:** Technician only.
  - **admin:** System Administrator.
  - **signed in:** any staff session, including System Administrator.
  - **public:** no session needed.
  - **customer session:** the `X-Customer-Session` token from `/customers/login`.

**Identity, catalog and suppliers**

| Method | Path | Owner | Caller | Source | Notes |
|---|---|---|---|---|---|
| GET | `/health` | core | public | proposed | |
| POST | `/auth/login` | M01 | public | §8 | Username + password → emails a code, returns challenge ID and masked address |
| POST | `/auth/verify` | M01 | public | §8 | Challenge ID + emailed code → session scoped to the account's pharmacy |
| POST | `/auth/logout` | M01 | signed in | proposed | |
| GET | `/auth/me` | M01 | signed in | proposed | |
| GET | `/stores` | M01 | signed in | proposed | |
| GET | `/admin/users` | M01 | admin | proposed | |
| POST | `/admin/users` | M01 | admin | proposed (UC-03) | Username, email, name, password, one role and pharmacy |
| POST | `/admin/users/:id/unlock` | M01 | admin | proposed | Lockout isn't in the design (see `TODO.md`) |
| GET | `/products` | M02 | staff | §8 | `q`, `includeInactive`, cursor paging |
| GET | `/products/:id` | M02 | staff | proposed | |
| POST | `/products` | M02 | manager | proposed (UC-04) | Creates the product, or lists an existing NDC, at the session pharmacy with its cash price |
| PATCH | `/products/:id` | M02 | manager | proposed (UC-04) | Catalog fields and `active` |
| GET | `/stores/:id/products/:productId` | M02 | staff | proposed (UC-04) | The product as listed at the session pharmacy |
| PATCH | `/stores/:id/products/:productId` | M02 | manager | proposed (UC-04) | `active` at this pharmacy only. Reorder settings use `/reorder-settings` |
| GET, POST | `/suppliers` | M07 | manager | proposed (UC-04) | Shared by all pharmacies; optional unit prices |
| PATCH | `/suppliers/:id` | M07 | manager | proposed (UC-04) | Contacts, lead time, minimum order, `active`; `prices` replaces the list |

**Receiving, stock and checkout**

| Method | Path | Owner | Caller | Source | Notes |
|---|---|---|---|---|---|
| GET | `/stores/:id/delivery-checks/pending` | M03 | manager | proposed (UC-01) | Incorrect deliveries waiting for confirmation |
| POST | `/stores/:id/delivery-checks/preview` | M03 | technician | proposed (UC-01) | Same body as an inspection. Returns the per-line discrepancies and records nothing |
| POST | `/stores/:id/delivery-checks` | M03 | technician | §8 | `Idempotency-Key` header required; invoice optional. CORRECT → GRN at once |
| POST | `/stores/:id/delivery-checks/:checkId/confirm` | M03 | manager | proposed (UC-01) | Kept quantities + explanation → GRN for an incorrect delivery |
| GET | `/stores/:id/inventory` | M04 | staff | §8 | Per-lot LotStock; `q`, `productId`, `includeEmpty`, `includeInactive`, cursor paging |
| GET | `/sales`, `/sales/:id` | M04 | staff | proposed (UC-05) | Sales invoices, newest first. The detail adds the lines and the GIN |
| GET | `/inventory-movements?kind=` | M04 | staff | proposed (F3) | GRNs and GINs, newest first; `kind` is `GRN` or `GIN` |
| GET | `/inventory-movements/:kind/:id` | M04 | staff | proposed (F3) | One GRN or GIN with its lines |
| GET | `/checkout/products` | M14 | staff | proposed (T14) | Products and prices that checkout caches for offline use |
| POST | `/stores/:id/sales-events` | M14 | staff | §8 | Idempotent by sale ID. A sale ID already stored as a conflict is `409` |
| POST | `/stores/:id/sync/events` | M14 | staff | §8 | Applied result, prior result, or CONFLICT stored for staff review |
| GET | `/sync/conflicts` | M14 | staff | proposed (T14 C5) | Queued sales the server couldn't post |
| GET | `/adjustments`, `/adjustments/:id` | M05 | staff | proposed (UC-06) | Count correction requests |
| POST | `/adjustments` | M05 | staff | §8 | `lotId`, `countedQuantity`, `reasonCode`, `explanation`. A matching count creates no request |
| POST | `/adjustments/:id/approve` | M05 | manager | §8 | `{ decision, expectedVersion }`. No self-approval; a stale version is `409` |
| GET | `/stores/:id/expiring?days=30` | M06 | staff | §8 | days ∈ {30, 60, 90} |
| GET | `/stores/:id/expiration-alerts` | M06 | staff | proposed (UC-07) | Today's expired and expiring alerts from the daily job |
| POST | `/stores/:id/inventory-issues` | M06, M04 | staff | §8 | DISPOSAL or SUPPLIER_RETURN → GIN. A quantity above calculated stock is rejected |

**Purchase orders, forecasts and recommendations**

| Method | Path | Owner | Caller | Source | Notes |
|---|---|---|---|---|---|
| GET | `/orders?status=` | M07 | staff | proposed (UC-01, UC-08) | Newest first; status is the derived one |
| GET | `/orders/:id` | M07 | staff | proposed (UC-01, UC-08) | Lines with received and canceled quantities, linked invoices; another pharmacy's order is `404` |
| POST | `/orders` | M07 | manager | §8 | Creates DRAFT. A line without a price takes the supplier's price; optional estimated tax |
| POST | `/orders/:id/approve` | M07 | manager | §8 | DRAFT → APPROVED; a repeat is `409` |
| POST | `/orders/:id/reject` | M07 | manager | proposed (UC-08) | DRAFT → CANCELED with a reason; nothing is sent |
| POST | `/orders/:id/send` | M07 | manager | proposed (T07) | Only from APPROVED (`409` otherwise). The order ID is the idempotency key. A supplier outage is `503` and the order stays APPROVED |
| POST | `/orders/:id/purchase-invoices` | M07 | manager | §8 | Several invoices per order, up to the ordered quantity less canceled units. Unmatched billed quantities and price differences are shown. A duplicate supplier number is `409` |
| POST | `/orders/:id/cancel-remainder` | M07 | manager | proposed (UC-08) | Supplier reference. SENT or PARTIALLY_RECEIVED → CLOSED_FOR_RECEIVING. A repeat with the same reference returns the order |
| GET | `/stores/:id/forecast-products` | M09 | manager | proposed (UC-09) | Active products with their reorder settings |
| GET | `/forecast/:storeProductId?days=30` | M09 | manager | §8 | days ∈ {7, 30, 90}; `baseline-0`, flagged when history is under 28 days |
| GET | `/stores/:id/recommendations` | M08 | manager | proposed (UC-09) | Reorder suggestions and inventory warnings |
| POST | `/stores/:id/recommendations/refresh` | M08 | manager | proposed (UC-09) | Runs the reorder scan now, then lists |
| PATCH | `/reorder-settings/:storeProductId` | M08 | manager | proposed (UC-04) | `reorderPoint`, `lowStockThreshold`, `reorderTarget` |
| POST | `/recommendations/:id/review` | M08 | manager | §8 | ACCEPT, EDIT with `qty`, or REJECT. ACCEPT or EDIT drafts an order. Changed stock or forecast is `409` |
| GET | `/stores/:id/dashboard` | M12 | staff | §8 | Low stock, expiring lots, pending orders, inventory warnings |
| GET | `/stores/:id/reports?type=&from=&to=` | M13 | staff | §8 | CSV: `INVENTORY_VALUE`, `STOCK_MOVEMENT`, `EXPIRATION_LOSS` or `FORECAST_ACCURACY`. Formula-like cells escaped |
| GET | `/audit` | M13 | admin | proposed (SRS Table 2.1.1) | |

**Public search and customer accounts**

| Method | Path | Owner | Caller | Source | Notes |
|---|---|---|---|---|---|
| GET | `/public/search?q=&storeId=` | M10 | public | §8 | No quantities; Schedule II masked. 120 searches a minute per IP, then `429` |
| GET | `/public/nearby` | M11 | public | §8 | `productId` + `zip`, or consented `lat` and `lng`. The origin is never stored |
| POST | `/customers/register` | M15 | public | §8 | Email + password (12 to 128 characters); emails a verification code |
| POST | `/customers/verify` | M15 | public | §8 | Email + code; the code is valid for 30 minutes |
| POST | `/customers/login` | M15 | public | §8 | Verified customers only. Returns a customer session token, valid for 8 hours |
| GET | `/customers/me` | M15 | customer session | proposed (UC-12) | |
| POST | `/customers/logout` | M15 | customer session | proposed (UC-12) | |
| GET | `/public/products/:id/notice-pharmacies` | M15 | public | proposed (UC-12) | Pharmacies that list the product but have none sellable |
| GET | `/subscriptions` | M15 | customer session | §8 | The customer's own notices |
| POST | `/subscriptions` | M15 | customer session | §8 | `storeProductId`. A duplicate active notice, or a product already in stock, is `409` |
| DELETE | `/subscriptions/:id` | M15 | customer session | §8 | Marks it UNSUBSCRIBED (T15 C5, D20) |

Iteration 2 renamed the old stub routes to these paths. It removed `/stores/:storeId/cycle-counts` and `/orders/:id/receipts`: counts go through `/adjustments`, and receipt status now comes from GRNs. Iteration 6 removed `/assistant/questions` with M16.

## 9. Security and privacy boundaries

```mermaid
flowchart LR
    subgraph public["Public zone: no staff session"]
        c["Customer portal"]
        ps["/public/*<br/>guest search and nearby"]
        cs["/customers/*, /subscriptions<br/>verified email + customer session"]
    end
    subgraph staff["Staff zone: password + emailed code"]
        s["Staff app"]
        sr["Pharmacy routes"]
        gate{"Access gate<br/>session, permission,<br/>pharmacy scope"}
    end
    subgraph core["Trusted core"]
        svc["Services with RequestContext"]
        docs["Inventory documents<br/>one transaction"]
        audit["Audit Port<br/>M13 implementation"]
        db[("SQLite")]
    end
    pos["Staff checkout"] -- "Staff session and sale ID" --> sr

    c --> ps -- "projection: no quantities,<br/>Schedule II masked,<br/>location in memory only" --> svc
    c --> cs -- "own subscriptions only" --> svc
    s --> sr --> gate -- "allowed" --> svc
    gate -- "denied: 401 or 403" --> s
    svc --> docs --> db
    docs --> audit --> db
```

**Permission matrix** (Design Table 9.1.1). Every "own" cell is limited to the pharmacy in the authenticated session.

| Operation | Technician | Pharmacist / Manager | System Admin | Customer |
|---|---|---|---|---|
| Inspect a delivery and enter physical quantities | ✅ own | ❌ | ❌ | ❌ |
| Confirm kept quantities for an incorrect delivery | ❌ | ✅ own | ❌ | ❌ |
| Approve adjustments | ❌ | ✅ own | ❌ | ❌ |
| Approve purchase orders | ❌ | ✅ own | ❌ | ❌ |
| View detailed lots | ✅ own | ✅ own | ❌ | ❌ |
| Public search | ✅ | ✅ | ✅ | ✅ |
| Manage users and stores | ❌ | ❌ | ✅ | ❌ |
| Review forecasts and recommendations | ❌ | ✅ own | ❌ | ❌ |

> **Status:** `server/src/modules/m01-identity/rbac.ts` follows this matrix (Iteration 2). `server/tests/permissions.test.ts` checks it row by row. Both pharmacy roles also record counts and stock removals (UC-06, UC-07). They also read purchase orders (`VIEW_ORDERS`), because technicians inspect deliveries against them (UC-01).

**Implementation notes**
- **Passwords:** staff and customer passwords are hashed with `scrypt` (Node `crypto`) and a per-user salt.
- **Sign-in codes:** emailed 6-digit codes; the challenge stores only a hash. Codes expire after 10 minutes, work once, and are cancelled by a newer sign-in or a lockout. These are Iteration 2 defaults pending team sign-off (`TODO.md`).
- **Customer verification:** the emailed code is stored only as a hash and expires after 30 minutes. If the email can't be sent, the new account is removed and the request returns `503`.
- **Email:** sent over SMTP when `SMTP_URL` and `SMTP_FROM` are set. Without them, messages are printed to the server console (`ConsoleMail`). Tests use a stub that records messages.
- **Sessions:** staff and customer tokens are random, and only their hash is stored. Customer sessions last 8 hours, and the two kinds are never interchangeable.
- **Errors:** the error envelope never returns stack traces. `INTERNAL_ERROR` carries the correlation `requestId`.
- **Location privacy:** the server writes no request log. The `/public/nearby` handler keeps the origin in memory, never logs the query, and replies with `Cache-Control: no-store` (F21, T11 C5).
- **Public search limit:** 120 searches a minute per client IP, then `429` with `Retry-After`.
- **CSV exports:** a text cell that starts with `=`, `+`, `-` or `@` (after optional spaces), or with a tab or line break, gets a leading apostrophe (T13 C5).
- **Backups:** `npm run db:backup` writes a snapshot to a new file with owner-only permissions (T17 recovery).
- **Encryption at rest:** out of scope for the SQLite prototype, and documented as a gap. Options are SQLCipher or an encrypted volume.

## 10. Integration stages

The Test Plan (§2.3) and Design §11.1 use bottom-up incremental integration. I1 exercises the M13 audit writer directly. Each later stage connects callers after their dependencies and reruns the earlier groups. I4 tests expiration with the inventory service before connecting receiving. I5 runs in three groups. I6 checks the release candidate against the SRS and measures performance and recovery (T17). The client will evaluate the working application at the project demonstration.

```mermaid
flowchart TB
    I1["I1<br/>M13 audit writer"]
    I2["I2<br/>M01, M02"]
    I3["I3<br/>M04, M07"]
    I4["I4<br/>M06, then M03"]
    I5["I5<br/>M09, M10<br/>then M05, M14, M08<br/>then M12, M11, M15, M13 reports"]
    I6["I6<br/>Functional and performance testing"]

    I1 --> I2 --> I3 --> I4 --> I5 --> I6
```

> **Status:** `server/scripts/test-integration.mjs` runs the groups in `server/tests/bottom-up.test.ts` in this order.
> - `npm run test:integration` stops after I4. Append `-- I5` for the I5 groups, or `-- I6` to run the full backend suite after them.
> - `npm run test:load` runs the separate T17 search workload (`server/scripts/t17-load.ts`).
> - `server/tests/t17-recovery.test.ts` covers T17 C3–C5.

Implementation status and the proposed build order are in the [README roadmap](README.md#roadmap).
