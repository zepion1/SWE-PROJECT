# RedHawk Pharmacy: Architecture

This document turns the **Detailed Design Specification v0.2** (Nov 28, 2026; source `docs/latex/design.tex`) into Mermaid diagrams for the chosen stack: **TypeScript · React · Express · SQLite**. GitHub renders every diagram inline.

M01–M16 identify modules, F1–F25 functional requirements, UC-01–UC-15 use cases, D01–D20 the design's prospective test cases, and T01–T18 the Test Plan v1.0 test documents (each with cases C1, C2, …).

> **Design vs. code.** This document describes the target design. Where the code on `main` still differs, a **Status** note says so. The README roadmap tracks progress.

**Contents**

1. [System context](#1-system-context)
2. [Containers and deployment](#2-containers-and-deployment)
3. [Layered architecture and dependency rules](#3-layered-architecture-and-dependency-rules)
4. [Module map (M01–M16)](#4-module-map-m01m16)
5. [Data model](#5-data-model)
6. [Key workflows](#6-key-workflows)
7. [State machines](#7-state-machines)
8. [API surface](#api-surface)
9. [Security and privacy boundaries](#9-security-and-privacy-boundaries)
10. [Integration stages](#10-integration-stages)

---

## 1. System context

Who uses the system and which external systems it talks to. Every external system sits behind an adapter port and is replaced by a deterministic stub in tests and in the demo.

```mermaid
flowchart TB
    tech["Pharmacy Technician"]
    pharm["Pharmacist / Manager"]
    admin["System Administrator"]
    cust["Customer<br/>(guest or registered)"]

    sys(["RedHawk Pharmacy<br/>Inventory and Customer Information System"])

    pos["POS system<br/>(simulator with offline queue)"]
    sched["Daily scheduler<br/>(worker process)"]
    sup["Supplier system<br/>(simulated adapter)"]
    geo["Location resolver<br/>(ZIP to coordinates, stub)"]
    mail["Email provider<br/>(stub outbox)"]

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

The semester prototype runs one backend process, one SQLite database and one worker process (Design §3.4). The React app is a single bundle with two route trees, staff and public. The POS simulator stands in for each pharmacy's checkout. It keeps a durable queue of sales made during an internet outage (UC-14, T14).

```mermaid
flowchart TB
    subgraph browser["Browser"]
        staffUI["Staff app<br/>React routes /staff/*"]
        publicUI["Customer portal<br/>React routes /"]
    end

    subgraph possim["POS simulator, one per pharmacy"]
        checkout["Checkout client"]
        queue[("Durable offline queue<br/>pending sales")]
    end

    subgraph server["Node.js process: server/"]
        api["Express API<br/>/api/v1/*, Zod validation"]
        gate["API access gate<br/>session, route permission, pharmacy scope"]
        mods["Application modules<br/>M01 to M16"]
        adapters["Adapter ports<br/>supplier, location, email, POS signature"]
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

> **Open question:** Design §3.1 and Figure 3.1 place the durable queue in the staff client, which UC-14 calls the "store application". `TODO.md` plans one simulated POS for the offline demo, and this diagram follows `TODO.md`. See `TODO.md` › Design questions.

> **Why SQLite?** `better-sqlite3` transactions are synchronous, and `BEGIN IMMEDIATE` serializes writers. That lets M04 re-read LotStock and post a GIN in one transaction, so two sales can't both take the last unit (T04 C5, D04). The single-writer model is fine at prototype scale, and repositories keep SQL in one place.

## 3. Layered architecture and dependency rules

Requests flow downward only. The API access gate validates the session and route permission once. It then passes an immutable **RequestContext** to the module, which scopes every pharmacy-owned query by the context's pharmacy ID. Command modules write audit events through an injected **Audit Port** inside the same transaction as the change (Design §3.2, §4.1).

```mermaid
flowchart TB
    ui["React UI and POS simulator"]
    http["HTTP layer<br/>routes.ts per module, Zod request schemas"]
    gate["API access gate<br/>validate session, route permission, route pharmacy"]
    ctx["RequestContext, immutable<br/>actor ID, actor type, role, pharmacy ID, correlation ID"]
    svc["Application services<br/>service.ts per module"]
    docs["Inventory documents<br/>M03 delivery GRN, M04 sale or issue GIN,<br/>M05 correction GRN or GIN through M04"]
    auditPort["Audit Port<br/>injected interface"]
    audit["M13 audit writer<br/>implements the port"]
    repo["Repositories<br/>queries filtered by the context pharmacy"]
    db[("SQLite")]
    ports["Adapter ports<br/>supplier, location, email, POS signature"]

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
| Staff UI, customer portal, POS simulator | `/api/v1` contracts | Read the database |
| API access gate | M01 session validation and role policy; the route-permission table | Call a business module before the checks pass |
| Application modules | Verified RequestContext, own repositories, the module dependencies in §4, injected ports | Call M01; import the concrete M13; trust a pharmacy ID sent by the client |
| Command modules (anything that changes data) | Audit Port inside the command transaction | Commit a change without its audit event |
| Inventory changes | M03 for delivery GRNs; M04 for sale, disposal, return and correction documents | Store or update an on-hand balance; edit or delete a GRN or GIN |
| Public search (M10, M11) | Public product projection, availability classifier, store lookup | Return quantities or Schedule II availability |
| Forecasting (M09) | Read-only sales history | Write stock or purchase orders |
| Assistant (M16) | Read-only M08 and M09 queries for the context pharmacy | Change data. A request to change data is refused, and no review request is created. |
| Adapters | Published ports only | Write stock directly |
| Jobs | Application-service commands under a service context, audited | Bypass audit |

> **Status:** implemented in Iteration 2. The gate is in `server/src/modules/m01-identity/access-gate.ts`, the context in `server/src/core/request-context.ts`, and the port in `server/src/core/audit-port.ts`. M01's own admin operations also re-check `rbac.ts`.

## 4. Module map (M01–M16)

These are the module calls from Design §6 and the Test Plan's call graph (`docs/latex/assets/module-dependencies.dot`). Each arrow points from caller to callee. Arrows into M13 go through the Audit Port. Groups show the Test Plan's bottom-up integration stages.

```mermaid
flowchart LR
    subgraph I1["I1"]
        M13["M13 Reporting<br/>and Audit"]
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
        M03["M03 Stock Receiving<br/>and Lot Registry"]
    end

    subgraph I5["I5"]
        M09["M09 Sales History<br/>and Forecasting"]
        M12["M12 Dashboard<br/>and Alerts"]
        M05["M05 Adjustments and<br/>Cycle Counts"]
        M06["M06 Expiration<br/>Management"]
        M08["M08 Reorder Rules, Suggestions<br/>and Inventory Warnings"]
        M10["M10 Public Catalog<br/>and Availability"]
        M14["M14 POS and Offline<br/>Synchronization Adapter"]
        M11["M11 Pharmacy<br/>Proximity"]
        M15["M15 Customer Accounts<br/>and Notices"]
        M16["M16 AI Chat<br/>Interface"]
    end

    M03 --> M02
    M03 --> M07
    M04 --> M02
    M05 --> M04
    M06 --> M04
    M07 --> M02
    M08 --> M04
    M08 --> M07
    M08 --> M09
    M10 --> M02
    M10 -. "read-only" .-> M04
    M11 --> M10
    M14 --> M04
    M15 --> M10
    M16 -. "read-only" .-> M08
    M16 -. "read-only" .-> M09
    M01 & M02 & M03 & M04 & M05 & M07 & M08 & M12 & M14 --> M13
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
| M14 | `ingestSale(externalId, lines)`; `queueOffline(event)`; `synchronize(eventId, payload, expectedVersion) → SyncResult` | M04, central event repository, Audit Port |
| M15 | `subscribe(customer, product, store)`; `sendBackInStock()` | M10, mail adapter |
| M16 | `answer(question, context) → Answer` | M08, M09 (read-only) |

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

Tables whose `id` is marked "not in Design 5" aren't in Design §5. The implementation needs them: sessions and sign-in challenges (M01), supplier prices (F12), and idempotency keys (M03 replay, T03 C6).

> **Status:** migration `002_document_model.sql` implements §5.1 and §5.2 and the constraints below. In §5.3, `OFFLINE_TRANSACTION` and `SYNCHRONIZATION_CONFLICT` come later with M14, because the queue location and the meaning of a conflict are open questions in `TODO.md`.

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
        string verified_at
        string status
    }
    SUBSCRIPTION {
        string id PK
        string customer_id FK
        string store_product_id FK
        string status "one active per customer, product, pharmacy"
    }
```

### 5.2 Inventory documents

```mermaid
erDiagram
    PURCHASE_ORDER ||--|{ PURCHASE_ORDER_LINE : contains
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
    LOT ||--o{ ADJUSTMENT_REQUEST : "is counted in"
    ADJUSTMENT_REQUEST |o--o| GRN : "corrects up with"
    ADJUSTMENT_REQUEST |o--o| GIN : "corrects down with"
    LOT ||..o| LOT_STOCK : "is calculated as"

    PURCHASE_ORDER {
        string id PK
        string store_id FK
        string supplier_id FK
        string status "receipt status derived from linked GRNs"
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
        string purchase_invoice_id FK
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
        string discrepancy_type "EXTRA MISSING EXPIRED QUANTITY"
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
        string status "ACTIVE QUARANTINED DEPLETED EXPIRED"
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
    OFFLINE_TRANSACTION ||--o| SYNCHRONIZATION_CONFLICT : "may raise"

    STORE_PRODUCT {
        string id PK
    }
    FORECAST {
        string id PK
        string store_product_id FK
        int horizon_days "7 30 90"
        float predicted_units
        string generated_at
        string model_version
        string quality
    }
    RECOMMENDATION {
        string id PK
        string store_product_id FK
        int suggested_qty
        string reason
        string status "PROPOSED ACCEPTED EDITED REJECTED"
        string reviewer_id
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
    OFFLINE_TRANSACTION {
        string id PK
        string store_id FK
        string event_id UK
        string event_type
        string payload
        int expected_version
        string created_at
        string synchronization_status
    }
    SYNCHRONIZATION_CONFLICT {
        string id PK
        string offline_transaction_id FK
        int server_version
        string conflict_code
        string detected_at
        string resolved_at
    }
    IDEMPOTENCY_KEY {
        string scope PK "not in Design 5"
        string key PK
        string request_hash
        string response_json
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
    participant DB as SQLite

    T->>M03: inspectDelivery(order, invoice, entries, idempotency key)
    M03->>DB: has this key been used?
    alt same key and same payload
        DB-->>M03: stored result
        M03-->>T: original result, no second GRN (T03 C6)
    else new request
        M03->>M07: load the order, linked invoice and prior GRNs for the session pharmacy
        M03->>M03: compare each NDC, lot, expiration date and count
        alt every entry matches
            Note over M03,DB: one transaction
            M03->>DB: delivery check CORRECT, GRN and lines, lots, audit
            M03-->>T: CORRECT and GRN number (T03 C1)
        else extra, missing, expired or confirmed quantity difference
            M03->>DB: delivery check INCORRECT with named discrepancies, audit
            M03-->>T: INCORRECT and the discrepancies (T03 C2 to C5)
            P->>M03: confirm kept quantities and enter an explanation
            Note over M03,DB: one transaction
            M03->>DB: GRN for kept, ordered, unexpired quantities, audit
            M03-->>P: GRN number
        end
    end
    Note over M07,DB: The order's receipt status is derived from the total of its linked GRNs (T07 C4, C5)
```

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
    participant POS as POS simulator
    participant M14 as M14 POS adapter
    participant M04 as M04 Documents and Sales
    participant Audit as Audit Port
    participant DB as SQLite

    POS->>M14: sale event with external ID, lines and signature
    M14->>M14: verify signature and schema
    alt bad signature or malformed event
        M14-->>POS: rejected and logged (D17)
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

> **Status:** the M04 part is implemented (Iteration 3). It includes `recordSale`, replay by event ID, first-expired-first-out allocation and the EXPIRED_LOT / INSUFFICIENT_STOCK split. M14's signed endpoint and offline queue come in Iteration 4. A rejected sale stores nothing, so a later retry with the same event ID re-checks stock.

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

> Design Appendix B.2 marks a lot EXPIRED only when `days_left < 0`, which conflicts with this rule and with T06 C2. The code follows §4 and T06 (`server/src/modules/m06-expiration/service.ts`). See `TODO.md`.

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

    Job->>M08: evaluateReorder(storeProductId)
    M08->>M09: forecast(storeProductId, 30)
    alt insufficient sales history or forecast unavailable
        M09-->>M08: labeled rule-based estimate (T09 C5)
    else enough history
        M09-->>M08: forecast units and model version
    end
    M08->>M08: calculated stock at or below reorder point? suggest target minus stock (T08 C1 to C3)
    M08-->>Mgr: one active suggestion with its supporting values (T08 C4)
    Note over M08: AI output never writes stock or sends orders (F18)

    Mgr->>M08: reviewSuggestion(id, ACCEPT, EDIT or REJECT, qty)
    alt ACCEPT or EDIT
        M08->>M07: draftOrder(lines)
        Mgr->>M07: approveOrder(id)
        M07->>Sup: sendOrder(id), only when APPROVED (T07 C1, C2)
        Sup-->>M07: SENT, or a retry-safe failure
    else REJECT
        M08-->>Mgr: decision recorded, no draft (T08 C5)
    end
    Note over M07: Receipt status comes from linked GRNs. A supplier cancellation closes an undelivered remainder without a GRN.
```

> **Status:** M07 is implemented (Iteration 3):
> - draft, approve, reject (DRAFT → CANCELED) and send;
> - purchase invoices;
> - receipt status derived on read from the DELIVERY GRNs linked to the order.
>
> The supplier adapter is called outside the database transaction. The status is checked again before SENT is recorded, so concurrent sends record it once. M08 drafting and the supplier-cancellation command are still to come.

### UC-10 and UC-11 Public search and nearby pharmacies (F19–F23, T10, T11)

```mermaid
sequenceDiagram
    autonumber
    actor C as Customer
    participant M10 as M10 Public Catalog
    participant M11 as M11 Proximity
    participant Geo as Location resolver

    C->>M10: GET /public/search?q= brand, generic name or NDC
    M10->>M10: active products only (T10 C4)
    loop each matching product and pharmacy
        alt schedule_class is II
            M10->>M10: hide availability, show the contact-pharmacy message (T10 C5)
        else other products
            M10->>M10: sellable = unexpired LotStock on_hand
            M10->>M10: 0 is Out of Stock, at or below threshold is Low Stock, above is In Stock
        end
    end
    M10-->>C: availability, cash price, insurance note, generic alternatives, no quantities (T10 C2)

    C->>M11: GET /public/nearby with product and ZIP, or consented coordinates
    alt origin cannot be resolved
        M11-->>C: location error, no list (T11 C3, C4)
    else origin resolved
        M11->>Geo: ZIP to coordinates, in memory only
        M11->>M11: pharmacies with the product in stock, nearest first
        M11-->>C: ranked pharmacies, then the origin is discarded (T11 C5)
    end
```

### UC-14 Synchronize after an outage (Reliability, T14)

```mermaid
sequenceDiagram
    autonumber
    participant POS as POS simulator
    participant Q as Durable local queue
    participant M14 as M14 Synchronization
    participant M04 as M04 Documents and Sales

    Note over POS,Q: Internet outage
    POS->>Q: save the sale with a stable event ID, shown as pending
    Note over POS,Q: The queue survives a restart (T14 C2)
    Note over POS,M14: Connection restored
    loop each pending event, in creation order
        Q->>M14: POST /sync/events with event ID and payload
        alt event ID already applied
            M14-->>Q: prior result, no second effect (T14 C4)
        else event cannot be applied
            M14-->>Q: explicit conflict, no invoice or GIN (T14 C5)
            Q->>POS: keep the event visible for staff action
        else new event
            M14->>M04: recordSale(storeId, eventId, lines)
            M04-->>M14: invoice and GIN references
            M14-->>Q: acknowledgement
            Q->>Q: remove the event only after the acknowledgement (T14 C3)
        end
    end
```

## 7. State machines

These implement Design Table 7.2.1, plus delivery-check and offline-transaction states from Design §5. A transition that isn't drawn is rejected with `CONFLICT`.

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
    [*] --> DRAFT: reorder point reached or recommendation accepted
    DRAFT --> APPROVED: Pharmacist / Manager approves
    DRAFT --> CANCELED
    APPROVED --> SENT: supplier adapter accepts, retry safe
    SENT --> PARTIALLY_RECEIVED: linked GRN total below the ordered quantity
    SENT --> RECEIVED: linked GRN total reaches the ordered quantity
    PARTIALLY_RECEIVED --> RECEIVED: a later GRN completes the order
    CANCELED --> [*]
    RECEIVED --> [*]
```

Two UC-08 outcomes have no state in Design Table 7.2.1: a rejected draft, and a remainder the supplier cancels. See `TODO.md`.

### Recommendation (AI advisory output)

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

### Offline transaction

```mermaid
stateDiagram-v2
    [*] --> PENDING: saved locally during an outage
    PENDING --> SYNCHRONIZED: server applies it once and acknowledges
    PENDING --> CONFLICT: server cannot apply it
    SYNCHRONIZED --> [*]
    CONFLICT --> [*]: staff resolve it
```

## API surface

All paths are prefixed with `/api/v1` and use the `{ data, requestId }` / `{ error, requestId }` envelope.
- **Pharmacy scope:** a path with a pharmacy ID must match the pharmacy in the verified session, unless the role is system-wide (Design §8).
- **Source:** "§8" means the endpoint is in Design Table 8.1. "Proposed" means a use case or test needs the endpoint, but §8 doesn't list it yet.
- **Status:**
  - ✅ implemented
  - 🔄 implemented, but changes to match the design
  - ⬜ not built yet (any existing route returns `501 NOT_IMPLEMENTED`)

| Method | Path | Owner | Caller | Source | Status and notes |
|---|---|---|---|---|---|
| GET | `/health` | core | public | proposed | ✅ |
| POST | `/auth/login` | M01 | public | §8 | ✅ Username + password → emails a code, returns challenge ID and masked address |
| POST | `/auth/verify` | M01 | public | §8 | ✅ Challenge ID + emailed code → session scoped to the account's pharmacy |
| POST | `/auth/logout` | M01 | staff | proposed | ✅ |
| GET | `/auth/me` | M01 | staff | proposed | ✅ |
| GET | `/stores` | M01 | staff | proposed | ✅ |
| GET | `/admin/users` | M01 | admin | proposed | ✅ |
| POST | `/admin/users` | M01 | admin | proposed (UC-03) | ✅ Username, email, name, password, one role and pharmacy |
| POST | `/admin/users/:id/unlock` | M01 | admin | proposed | ✅ Lockout isn't in the design (see `TODO.md`) |
| GET | `/products` | M02 | staff | §8 | ✅ |
| GET | `/products/:id` | M02 | staff | proposed | ✅ |
| POST | `/products` | M02 | manager | proposed (UC-04) | ✅ |
| PATCH | `/products/:id` | M02 | manager | proposed (UC-04) | ✅ |
| PATCH | `/stores/:id/products/:productId` | M02, M08 | manager | proposed (UC-04) | ⬜ Cash price, reorder point, low-stock threshold |
| GET, POST | `/suppliers` | M07 | manager | proposed (UC-04) | ✅ Shared by all pharmacies; optional unit prices |
| PATCH | `/suppliers/:id` | M07 | manager | proposed (UC-04) | ✅ Contacts, lead time, minimum order, `active`; `prices` replaces the list |
| POST | `/stores/:id/delivery-checks` | M03 | technician | §8 | ⬜ `Idempotency-Key` header |
| POST | `/stores/:id/delivery-checks/:checkId/confirm` | M03 | manager | proposed (UC-01) | ⬜ Kept quantities + explanation for an incorrect delivery |
| GET | `/stores/:id/inventory` | M04 | staff | §8 | ✅ Per-lot LotStock; `q`, `productId`, `includeEmpty`, cursor paging |
| POST | `/stores/:id/sales-events` | M14 | POS service | §8 | ⬜ Signed; idempotent by external event ID |
| POST | `/sync/events` | M14 | POS / store application | §8 | ⬜ Event ID, type, payload, expected version |
| POST | `/adjustments` | M05 | staff | §8 | ⬜ §8 says "lot, delta, reason"; M05 and T05 use a counted quantity. The stub follows M05: `lotId`, `countedQuantity`, `reasonCode`, `explanation` (see `TODO.md`) |
| POST | `/adjustments/:id/approve` | M05 | manager | §8 | ⬜ `{ decision, expectedVersion }` |
| POST | `/stores/:id/inventory-issues` | M06, M04 | staff | §8 | ⬜ Disposal or supplier return → GIN |
| GET | `/stores/:id/expiring?days=30` | M06 | staff | §8 | ⬜ days ∈ {30, 60, 90} |
| GET | `/orders?status=` | M07 | staff | proposed (UC-01, UC-08) | ✅ The session pharmacy's orders, newest first; status is the derived one |
| GET | `/orders/:id` | M07 | staff | proposed (UC-01, UC-08) | ✅ Lines with received quantities, linked invoices; another pharmacy's order is `404` |
| POST | `/orders` | M07 | manager | §8 | ✅ Creates DRAFT; a line without a price takes the supplier's price |
| POST | `/orders/:id/approve` | M07 | manager | §8 | ✅ DRAFT → APPROVED; a repeat is `409` |
| POST | `/orders/:id/reject` | M07 | manager | proposed (UC-08 "Order rejected") | ✅ DRAFT → CANCELED with a reason; nothing is sent |
| POST | `/orders/:id/send` | M07 | manager | proposed (T07) | ✅ Only from APPROVED (`409` otherwise); the order ID is the idempotency key; a supplier outage is `503` and the order stays APPROVED |
| POST | `/orders/:id/purchase-invoices` | M07 | manager | §8 | ✅ Partial invoices accepted within outstanding billable quantities; unmatched billed quantities and price differences shown; duplicate supplier number `409` |
| POST | `/orders/:id/cancel-remainder` | M07 | manager | proposed (UC-08) | ⬜ Supplier cancels an undelivered remainder (Iteration 4, with M03 receiving) |
| GET | `/forecast/:storeProductId?days=30` | M09 | manager | §8 | ⬜ days ∈ {7, 30, 90} |
| GET | `/stores/:id/recommendations` | M08 | manager | proposed | ⬜ |
| POST | `/recommendations/:id/review` | M08 | manager | §8 | ⬜ accept / edit / reject |
| GET | `/stores/:id/dashboard` | M12 | staff | §8 | ⬜ |
| GET | `/stores/:id/reports?type=&from=&to=` | M13 | staff | §8 | ⬜ CSV, formula-like cells escaped |
| GET | `/audit` | M13 | admin | proposed (SRS Table 2.1.1) | ✅ |
| GET | `/public/search?q=` | M10 | public | §8 | ⬜ No quantities; Schedule II masked |
| GET | `/public/nearby` | M11 | public | §8 | ⬜ Product + ZIP or consented coordinates; origin never stored |
| POST | `/customers/register` | M15 | public | §8 | ⬜ |
| POST | `/customers/verify` | M15 | public | proposed (UC-12, T15) | ⬜ Email verification code |
| POST | `/subscriptions` | M15 | verified customer | §8 | ⬜ |
| DELETE | `/subscriptions/:id` | M15 | verified customer | proposed (T15 C5, D20) | ⬜ |
| POST | `/assistant/questions` | M16 | manager | §8 | ⬜ Optional (E2) |

Iteration 2 renamed the old stub routes to these paths. It removed `/stores/:storeId/cycle-counts` and `/orders/:id/receipts`: counts go through `/adjustments`, and receipt status now comes from GRNs.

## 9. Security and privacy boundaries

```mermaid
flowchart LR
    subgraph public["Public zone: no session"]
        c["Customer portal"]
        ps["/public/*, /customers/*"]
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
    pos["POS simulator"] -- "HMAC-signed events" --> sr

    c --> ps -- "projection: no quantities,<br/>Schedule II masked,<br/>location in memory only" --> svc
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

> **Status:** `server/src/modules/m01-identity/rbac.ts` follows this matrix (Iteration 2). `server/tests/permissions.test.ts` checks it row by row. Both pharmacy roles also record counts and stock removals (UC-06, UC-07). They also read purchase orders (`VIEW_ORDERS`), because technicians inspect deliveries against them (UC-01). Assistant use follows the forecast row (manager only); UC-15 also lists Technicians, which is an open question.

**Implementation notes**
- **Passwords:** hashed with `scrypt` (Node `crypto`) and a per-user salt.
- **Sign-in codes:** emailed 6-digit codes; the challenge stores only a hash. Codes expire after 10 minutes, work once, and are cancelled by a newer sign-in or a lockout. These are Iteration 2 defaults pending team sign-off (`TODO.md`).
- **Email in the prototype:** printed to the server console (`ConsoleMail`). A production deployment must plug a real provider into `MailPort`.
- **Sessions:** tokens are random, and only their hash is stored.
- **Errors:** the error envelope never returns stack traces. `INTERNAL_ERROR` carries the correlation `requestId`.
- **Logs:** request logs drop `lat`, `lng` and `zip` (F21, T11 C5).
- **CSV exports:** cells that start with `=`, `+`, `-` or `@` are escaped (T13 C5).
- **Encryption at rest:** out of scope for the SQLite prototype, and documented as a gap. Options are SQLCipher or an encrypted volume.

## 10. Integration stages

The Test Plan (§2.3) uses bottom-up incremental integration. I1 will exercise the M13 audit writer directly. Later stages will verify callers after their dependencies. The team will run I1–I4 with `npm run test:integration`. I6 will contain T17 performance and recovery and T18 acceptance.

```mermaid
flowchart TB
    I1["I1<br/>M13 audit writer"]
    I2["I2<br/>M01, M02"]
    I3["I3<br/>M04, M07"]
    I4["I4<br/>M03"]
    I5["I5<br/>M05, M06, M09, M08, M10, M11, M12, M13 reports, M14, M15, M16"]
    I6["I6<br/>Full-system testing"]

    I1 --> I2 --> I3 --> I4 --> I5 --> I6
```

Implementation status and the proposed build order are in the [README roadmap](README.md#roadmap).
