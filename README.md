# RedHawk Pharmacy

**AI-Driven Pharmaceutical Real-Time Inventory and Customer Information System**

RedHawk Pharmacy is a centralized platform that connects participating pharmacies.
- **Staff** inspect deliveries against purchase orders and invoices, sell through the point of sale, correct counts with manager approval, and manage expiration dates, suppliers and purchase orders. Every stock change is an immutable goods received note (GRN) or goods issue note (GIN), and stock on hand is calculated from those documents.
- **Advisory forecasts** and reorder suggestions always need a person's decision.
- **Customers** use a public portal to check coarse availability, cash prices and the nearest pharmacy.

> **Course:** CSIT 515 Software Engineering & Reliability, Fall 2026, Montclair State University
> **Team Seal-SIMD:** Maria Molano Escobar, Marko Maksuti, Ryan Petillo, Samuel Cordova
> **Stakeholder / Instructor:** Prof. Hubert Johnson

This is a classroom prototype. It uses **synthetic data only**. It implements technical safeguards inspired by HIPAA and DSCSA, but makes **no claim of regulatory certification**.

---

## Table of contents

1. [Project documents](#project-documents)
2. [Scope](#scope) · [Brand](#brand)
3. [Users and roles](#users-and-roles)
4. [Requirements and modules](#requirements-and-modules)
5. [Non-functional targets](#non-functional-targets)
6. [Tech stack](#tech-stack)
7. [Repository layout](#repository-layout)
8. [Getting started](#getting-started)
9. [API conventions](#api-conventions)
10. [Core invariants](#core-invariants)
11. [Roadmap](#roadmap)
12. [Testing](#testing)
13. [Development workflow](#development-workflow)
14. [Design decisions](#design-decisions)

---

## Project documents

The LaTeX sources are in [`docs/latex/`](docs/latex/). The **Build project PDFs** workflow compiles them on every push to `main` and uploads them as the `project-pdfs` artifact. Local PDF copies in the repository root are older versions; use the artifact.

| Document | Source | Version | What it defines |
|---|---|---|---|
| Software Requirements Specification (SRS) | `requirements.tex`, `use-cases.tex` | Draft v0.3 | Requirements **F1–F25**, non-functional requirements, roles, use cases **UC-01–UC-15** with activity diagrams |
| Detailed Design Specification | `design.tex`, `sequence-diagrams.tex` | Draft v0.2, Nov 28 2026 | Modules **M01–M16**, data model, interfaces, sequence diagrams, permission matrix, prospective tests **D01–D20** |
| Software Test Plan | `test-plan.tex` | Final v1.0, Nov 26 2026 | Objectives **O1–O9**, integration stages **I1–I6**, test documents **T01–T18** with cases C1…Cn, schedule, responsibilities |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | this repo | living | Mermaid diagrams of the design, plus implementation status |
| [`TODO.md`](TODO.md) | this repo | living | Team tasks, implementation tasks and open design questions |

Code, comments and tests use these IDs, for example `F7`, `M04`, `UC-05` or `T04 C4`, so any line traces back to a requirement.

## Scope

**In scope** (SRS §1.2)
- Inventory for participating pharmacies, tracked by pharmacy, product and lot:
  - products and suppliers
  - delivery inspection with immutable GRNs
  - sales and other issues with immutable GINs
  - approved count corrections
  - expiration management
  - purchase orders and purchase invoices
  - reporting
- Point-of-sale (POS) sales that reduce stock, including sales queued during an internet outage and synchronized afterwards.
- Advisory ML demand forecasts (7 / 30 / 90 days), reorder recommendations, and expiration-risk and unusual-activity warnings. A person always decides.
- A customer portal: medication search, coarse availability, cash price, a distance-sorted list of nearby pharmacies, and optional back-in-stock notices.
- **Optional extensions:** a read-only inventory assistant (chat) and external directions links.

**Out of scope**
- Barcode scanning (delivery counts are entered by hand).
- Separate stock balances for warehouses or rooms, and transfers between locations.
- An embedded map (deferred).
- Prescription dispensing and e-prescribing, insurance claims, online payment and home delivery.
- Any medical or dosing advice.

## Users and roles

| Role | Can do | Cannot do |
|---|---|---|
| **Pharmacy Technician** | Inspect deliveries and enter physical counts; record whether each delivery matches; perform physical counts; record disposals and returns | Approve corrections or orders; confirm kept quantities; decide recommendations |
| **Pharmacist / Manager** | Confirm kept quantities for incorrect deliveries; approve count corrections and purchase orders; decide forecasts and recommendations; view reports | Inspect deliveries; approve their own correction requests; manage users |
| **System Administrator** | Manage staff accounts, roles and pharmacies; review audit logs | Approve inventory actions |
| **Customer** (guest or registered) | Search products, see coarse availability and cash price, find nearby pharmacies; registered and verified customers can request back-in-stock notices | See exact quantities or Schedule II availability |

Every staff session belongs to **one pharmacy**. The server rejects any request for another pharmacy's data before a business module runs (Design §3.2, §9.1).

## Requirements and modules

Priorities follow MoSCoW (SRS Table 3.1). Owning modules follow Design §12, and test documents follow the Test Plan.

| ID | Function | Priority | Module(s) | Test |
|---|---|---|---|---|
| F1 | Staff sign-in: username, password, emailed one-time code; role and pharmacy access | Must | M01 | T01 |
| F2 | Search without an account; optional customer registration | Should | M15 | T15 |
| F3 | Record who created each inventory document, when and why; documents immutable | Must | M03, M04, M05, M13 | T13 |
| F4 | Product records (name, NDC, strength, dosage form, category, price) | Must | M02 | T02 |
| F5 | Inspect a delivery against its purchase order and invoice; generate an immutable GRN | Must | M03 | T03 |
| F6 | POS sales reduce stock; manual corrections need manager approval | Must | M04, M05, M14 | T04, T05, T14 |
| F7 | Stock on hand per lot = GRN line total − GIN line total; search and filter | Must | M04 | T04 |
| F8 | Physical counts flag differences for manager review | Should | M05 | T05 |
| F9 | Expiration dashboard: expired, within 30 / 60 / 90 days | Must | M06, M12 | T06, T12 |
| F10 | Daily expiration alerts; expired stock can't be sold | Must | M04, M06 | T04, T06 |
| F11 | First-expired-first-out advice; disposal or return with dollar loss | Should | M06, M04, M13 | T06 |
| F12 | Supplier records and per-product reorder points | Must | M07, M08 | T07 |
| F13 | Reorder alerts and draft purchase orders that need approval | Must | M07, M08 | T08 |
| F14 | Send approved orders; status Draft → Received derived from GRNs; flag differences | Should | M07, M03 | T07 |
| F15 | Expiration-risk and unusual-activity warnings with explanations | Should | M08, M12 | T08 |
| F16 | Demand forecasts for 7 / 30 / 90 days | Must | M09 | T09 |
| F17 | Reorder recommendations: accept / change / reject | Must | M08, M09 | T08, T09 |
| F18 | AI output never places orders or changes stock | Must | M08, M16 | T08, T16 |
| F19 | Public search by brand / generic / NDC; In Stock / Low Stock / Out of Stock | Must | M10 | T10 |
| F20 | Cash price with "insurance pricing may differ" note | Must | M10 | T10 |
| F21 | Nearby pharmacies by consented location or ZIP; location never stored | Must | M11 | T11 |
| F22 | Schedule II: "Contact pharmacy for availability" | Must | M02, M10 | T02, T10 |
| F23 | Generic alternatives; back-in-stock notices | Should | M10, M15 | T10, T15 |
| F24 | Pharmacist dashboard: low stock, expiring, pending orders, AI alerts | Must | M12 | T12 |
| F25 | Exportable reports: inventory value, movement, expiration loss, forecast accuracy | Should | M13 | T13 |
| — | Reliability: queue sales during an outage; apply each once after reconnecting | NFR | M14 | T14, T17 |

### Modules (Design §6)

Stage = Test Plan integration stage (Test Plan §2.3). Status: ✅ done · 🟡 partly built · ⬜ not started (stub returns `501`). Status as of December 9 (`main` at PR #22).

| Module | Name | Stage | Test | Status | Code location |
|---|---|---|---|---|---|
| M01 | Identity and Authorization | I2 | T01 | ✅ Username + password, then an emailed code; sessions; lockout; access gate and RequestContext; staff accounts | `server/src/modules/m01-identity` |
| M02 | Product Catalog | I2 | T02 | ✅ Catalog; cash price set when a product is added; product active per pharmacy. Reorder point, low-stock threshold and target are set through M08 | `server/src/modules/m02-catalog` |
| M03 | Stock Receiving and Lot Registry | I4 | T03 | ✅ Delivery preview and inspection with an idempotency key; manager confirmation of kept quantities; GRNs matched to invoices in either arrival order | `server/src/modules/m03-receiving` |
| M04 | Inventory Documents and Sales | I3 | T04 | ✅ Stock on hand; sales with first-expired-first-out allocation (sales invoice + GIN); correction GRN/GIN and disposal/return GIN for M05 and M06; sales history and inventory movements | `server/src/modules/m04-stock-ledger` |
| M05 | Adjustments and Cycle Counts | I5 | T05 | ✅ Counts, correction requests, manager approval (no self-review; stale requests rejected) | `server/src/modules/m05-adjustments` |
| M06 | Expiration Management | I5 | T06 | ✅ Expiration windows, daily alerts, FEFO advice and stock removal | `server/src/modules/m06-expiration` |
| M07 | Suppliers and Purchase Orders | I3 | T07 | ✅ Suppliers and prices; orders drafted, approved or rejected, and sent; several purchase invoices per order (no overbilling); supplier cancellation of a remainder; receipt status from GRNs | `server/src/modules/m07-ordering` |
| M08 | Reorder Rules, Suggestions and Inventory Warnings | I5 | T08 | ✅ Reorder suggestions, expiry-risk and unusual-activity warnings; accept, change or reject; an accepted suggestion creates a DRAFT order | `server/src/modules/m08-reorder` |
| M09 | Sales History and Forecasting | I5 | T09 | ✅ Baseline forecast (`baseline-0`) for 7, 30 and 90 days, with a labeled insufficient-data fallback. The ML model is on hold | `server/src/modules/m09-forecasting` |
| M10 | Public Catalog and Availability | I5 | T10 | ✅ Public search by brand, generic or NDC; In Stock / Low Stock / Out of Stock labels, cash price, Schedule II message; no exact quantities | `server/src/modules/m10-public-catalog` |
| M11 | Pharmacy Proximity | I5 | T11 | ✅ Nearby pharmacies with the medication, by ZIP or consented coordinates (stub geocoder); the origin is used only in memory | `server/src/modules/m11-proximity` |
| M12 | Dashboard and Alerts | I5 | T12 | ✅ Low stock, expiring lots, open orders and warnings for the session's pharmacy | `server/src/modules/m12-dashboard` |
| M13 | Reporting and Audit | I1, I5 | T13 | 🟡 Audit Port implementation and audit log ✅; report export and CSV escaping ⬜ (stub) | `server/src/modules/m13-audit-reporting` |
| M14 | Checkout and Offline Synchronization | I5 | T14 | ✅ Checkout in the staff application; browser offline queue; replay-safe sync; unpostable sales shown as conflicts | `server/src/modules/m14-pos-adapter` |
| M15 | Customer Accounts and Notices | I5 | T15 | ⬜ Routes exist; the service is a stub | `server/src/modules/m15-customers` |
| M16 | AI Chat Interface (optional) | I5 | T16 | ⬜ Stub; in scope only if the team keeps it (`TODO.md`) | `server/src/modules/m16-ai-chat` |

## Non-functional targets

SRS Table 3.2. The N-numbers are shorthand used in code comments. The Test Plan measures these targets in T17.

| ID | Category | Target |
|---|---|---|
| N1 | Performance | Customer search ≤ 2 s; a committed inventory document visible system-wide ≤ 5 s |
| N2 | Scalability | 100 pharmacies, 20,000 products per pharmacy, 1,000 concurrent customer sessions |
| N3 | Availability | 99.5% uptime; daily backups; recovery ≤ 4 h |
| N4 | Security | Encryption in transit and at rest; hashed passwords; tested against common web vulnerabilities |
| N5 | Privacy & compliance | HIPAA-style safeguards; DSCSA lot traceability; customer location used only with consent, never stored |
| N6 | Usability | Common staff tasks ≤ 3 clicks from the dashboard; customer portal meets WCAG 2.1 AA |
| N7 | Reliability | Queue transactions during an outage; synchronize after reconnecting |
| N8 | AI quality | MAPE ≤ 20% for products with ≥ 6 months of sales history |
| N9 | Maintainability | Modular design, documented APIs, ≥ 70% automated test coverage |

## Brand

| Token | Value | Use |
|---|---|---|
| RedHawk White | `#FFFFFF` | Page backgrounds, text on red |
| RedHawk Red | `#D1190D` | Header, primary buttons, links, focus rings |

Red on white has a contrast ratio of about 5.4:1, which meets WCAG 2.1 AA for normal text (N6). The tokens live in `client/src/styles.css`.

## Tech stack

Design §2.3 and Test Plan §2.5.

| Layer | Choice | Why |
|---|---|---|
| Language | **TypeScript** everywhere | One language and shared types across client, server and tests |
| Frontend | **React** + Vite + React Router | Fast dev server, standard tooling |
| Backend | **Node.js** + Express | Small, well-known HTTP layer for the `/api/v1` REST/JSON contracts |
| Database | **SQLite** (via `better-sqlite3`) | Zero-setup file database; serialized write transactions keep document posting atomic |
| Validation | Zod | Request schemas that double as API documentation |
| Testing | Vitest + Supertest (+ Testing Library on the client) | One runner for unit and integration tests, with built-in coverage for N9 |
| CI | GitHub Actions | Typecheck, tests with coverage, client build and module drivers on every push to `main` |

The deployment follows Design §3.4: one backend process, one SQLite database file, one background worker, and a simulated POS for checkout and offline sales.

## Repository layout

```
.
├── README.md
├── ARCHITECTURE.md            # Mermaid diagrams of the design + implementation status
├── TODO.md                    # Team tasks and open design questions
├── docs/latex/                # SRS, design and test plan sources (PDFs built by CI)
├── package.json               # npm workspaces root
├── shared/                    # Types shared by client and server
│   └── src/                   #   API envelope, error codes, domain enums, DTOs
├── server/                    # Express API + SQLite + background jobs
│   ├── src/
│   │   ├── app.ts             #   Express app factory
│   │   ├── index.ts           #   Server entry point
│   │   ├── core/              #   Errors, HTTP envelope, clock, ids, money, crypto
│   │   ├── db/                #   Connection, migrations, seed data, CLI
│   │   ├── modules/           #   M01–M16, one folder per design module
│   │   ├── adapters/          #   Supplier / location / mail / MFA / POS ports + stubs
│   │   ├── jobs/              #   Background worker (daily alerts, forecasts, notices)
│   │   └── drivers/           #   Module drivers
│   └── tests/
└── client/                    # React app
    └── src/
        ├── api/               #   Typed API client
        ├── auth/              #   Staff session state
        ├── pages/staff/       #   Pharmacy operations views
        └── pages/public/      #   Customer portal views
```

## Getting started

### Prerequisites
- **Node.js 24** (see `.nvmrc`; run `nvm use`) and npm 10+. The Test Plan requires Node.js 20 or later.
- No database server is needed: SQLite runs from a local file.

### Install and run

```bash
npm install            # installs all workspaces
npm run db:migrate     # creates ./server/data/pharmacy.db
npm run db:seed        # loads synthetic demo data
npm run dev            # API on http://localhost:3000, web app on http://localhost:5173
```

The Vite dev server forwards `/api` requests to the backend.

### Useful scripts (run from the repo root)

| Script | What it does |
|---|---|
| `npm run dev` | Start server and client together in watch mode |
| `npm run typecheck` | Type-check every workspace (also the "drivers compile" gate) |
| `npm test` | Run all unit and integration tests |
| `npm run test:integration` | Run I1–I4 in order and rerun earlier cases at each stage. Append `-- I2` to stop at I2 or `-- I5` to include the count, expiration and POS cases. |
| `npm run test:coverage` | Tests with coverage; fails below 70% lines or statements (N9) |
| `npm run build` | Typecheck + production build of the client |
| `npm run db:migrate` / `npm run db:seed` | Apply schema migrations / load synthetic data |
| `npm run drivers` | Run the module drivers |
| `npm run worker` | Run the daily background jobs once (expiry alerts, forecasts, notices) |

### Use checkout

Sign in as a pharmacy technician or manager and open **Checkout**. Search by product name or NDC, tap a product to add it, and use the quantity keypad to adjust the selected line. Select **Complete sale** to request server approval.

Open Checkout while connected so it can load and cache the pharmacy catalog. While disconnected, checkout will save completed carts in a browser queue for the signed-in cashier. On reconnection while Checkout is open, it will attempt to sync. Use **Sync pending sales** to retry or resume after signing back in on the same browser. Open **Sale sync conflicts** to see offline sales the server could not post.

### Signing in (staff)

Staff sign in at **http://localhost:5173/staff/login** in two steps (UC-02):
1. Enter a **username and password**. If the pair is wrong, the page says so and no code is sent.
2. The server **emails a 6-digit code** to the account's address. The code field appears only after the email is sent.
3. Enter the code to start a session for the account's pharmacy.

| Seeded username | Role | Pharmacy |
|---|---|---|
| `admin` | System Administrator | all pharmacies |
| `manager` | Pharmacist / Manager | Montclair |
| `tech` | Technician | Montclair |
| `tech.clifton` | Technician | Clifton |

All seeded accounts share the dev-only password `ChangeMe!123`. All seed data is synthetic.

**Emailed codes.** The prototype has no real email provider, so the server prints every email to its console. `MFA_MODE` decides the code:
- `dev` (the default in development and tests): the code is always `123456`.
- `email` (the default in production; `dev` is refused there): a random code, read from the printed email.

**Limits** (Iteration 2 defaults; see `TODO.md` › Design questions):
- A code expires after **10 minutes**, works once, and starting a new sign-in cancels it.
- **Five** consecutive failures (wrong passwords or wrong codes) lock the account until a System Administrator unlocks it.
- Sessions last **8 hours** and end if the account is locked or moved to another pharmacy.

**Upgrading an older local database:** migration `002` replaces the old stock tables, so run `npm run db:migrate` and then `npm run db:seed`. Previously seeded accounts get usernames from their email addresses.

### Environment variables (server)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | API port |
| `DATABASE_PATH` | `./data/pharmacy.db` | SQLite file (relative to `server/`) |
| `NODE_ENV` | `development` | `test` uses an in-memory database |
| `MFA_MODE` | `dev` (`email` in production) | Emailed sign-in code: `dev` always `123456`; `email` random |

## API conventions

These conventions come from Design §4 and apply to every endpoint under `/api/v1`. The full endpoint list, with status, is in [`ARCHITECTURE.md`](ARCHITECTURE.md#api-surface).

- **Envelope:** a success returns `{ "data": ..., "requestId": "..." }`, and an error returns `{ "error": { "code", "message", "details" }, "requestId": "..." }`.
- **Error codes** (Design §4.2):

  | Code | HTTP | Meaning |
  |---|---|---|
  | `VALIDATION_ERROR` | 400 | Missing, malformed or out-of-range field |
  | `UNAUTHENTICATED` | 401 | No valid staff session, or a failed sign-in check |
  | `FORBIDDEN` | 403 | Role or pharmacy access denied |
  | `NOT_FOUND` | 404 | Resource absent or hidden |
  | `CONFLICT` | 409 | Concurrent modification, duplicate, or invalid state transition |
  | `INSUFFICIENT_STOCK` | 409 | Issue exceeds sellable calculated stock |
  | `EXPIRED_LOT` | 409 | Attempted sale of an expired lot |
  | `DEPENDENCY_UNAVAILABLE` | 503 | POS, supplier, forecast or location service down |
  | `INTERNAL_ERROR` | 500 | Unexpected failure (generic message + correlation ID) |
  | `NOT_IMPLEMENTED` | 501 | *Skeleton only*: endpoint not yet built |

- **Pharmacy scope:** a path that names a pharmacy must match the pharmacy in the verified session; otherwise the server returns `403` before any business logic runs. Modules never trust a pharmacy ID sent by the client.
- **Identifiers:** opaque UUID strings. NDC is always a **string**, so leading zeros are preserved.
- **Time:** timestamps are stored in UTC (ISO-8601). Expiration dates are calendar dates in the pharmacy's local timezone.
- **Money:** integer **cents**, never floating point.
- **Idempotency:** a replay of any of these returns the original result and creates no second document:
  - a POS event ID
  - a sync event ID
  - a delivery-check `Idempotency-Key`
  - a supplier dispatch
- **Pagination:** default page size 25, maximum 100.

## Core invariants

These rules come from Design §4.1, §5 and §9.2. Each one gets at least one automated test.

1. **Stock is calculated, never stored.** On-hand units per pharmacy, product and lot = sum of GRN line quantities − sum of GIN line quantities.
2. **Documents are immutable.** A GRN or GIN is never edited or deleted. A mistake is fixed by an approved correction GRN or GIN.
3. **Invoices never change stock.** Purchase and sales invoices record charges only.
4. **No negative stock.** An issue that would make calculated stock negative is rejected and creates no document.
5. **Atomic audit.** Each change and its audit event commit in one transaction. If the audit write fails, the change rolls back.
6. **Expired lots never sell.** A lot is unsellable from 00:00 pharmacy-local time on its expiration date. The sale transaction enforces this, not just the UI.
7. **Exactly once.** A replayed POS event, sync event or delivery-check key returns the original result and creates no second document.
8. **People decide.** Only a Pharmacist/Manager can:
   - confirm kept quantities for an incorrect delivery
   - approve count corrections and purchase orders, but never their own requests
   - decide recommendations

   AI output only proposes, and the assistant refuses requests to change data.
9. **Pharmacy isolation.** Staff never see or change another pharmacy's data.
10. **Public privacy.** Customers never see exact quantities or Schedule II availability, and their location is never stored.

> **Status:**
> - **Database:** migration `002` enforces rules 1–4. The `lot_stock` view calculates stock, triggers keep GRNs and GINs immutable, and a trigger rejects any GIN line that would make stock negative.
> - **Code:**
>   - Rule 5: each module that changes data writes its audit event in the same transaction (M01, M02, M03, M04, M05, M07, M08, M14). M06 removals go through M04.
>   - Rule 6 is enforced inside the sale transaction (M04), for online checkout and offline sync alike.
>   - Rule 7 holds for POS event IDs and offline sync events (M14), delivery-check keys (M03) and supplier dispatch (M07).
>   - Rule 8: managers confirm kept delivery quantities (M03), approve corrections without self-review (M05), approve orders (M07) and decide recommendations (M08). The assistant (M16) is not built.
>   - Rule 9 is enforced by the API access gate and by each module's pharmacy-scoped queries.
>   - Rule 10: public search (M10) and nearby pharmacies (M11) show labels, never exact quantities, and withhold Schedule II availability. M11 uses the customer's origin only in memory.

## Roadmap

### Integration stages (Test Plan §2.3, bottom-up)

| Stage | Modules | Status |
|---|---|---|
| I1 | M13 audit writer | ✅ |
| I2 | M01, M02 | ✅ |
| I3 | M04, M07 | ✅ |
| I4 | M03 | ✅ |
| I5 | M05, M06, M09, M08, M10, M11, M12, M13 reports, M14, M15, M16 | 🟡 Built except M13 reports, M15 and M16 (optional) |
| I6 | Full system: T17 performance and recovery, T18 acceptance | ⬜ |

`npm run test:integration -- I5` runs the automated stage suites from I1 through I5, rerunning the earlier stages at each step.

### Iterations

| Iteration | Status | Delivered or planned |
|---|---|---|
| **0** | ✅ PR #4 | Monorepo, schema, route stubs, module drivers, CI |
| **1** | ✅ PR #5 | M13 audit writer and audit log; M01 sign-in (authenticator code), sessions, lockout, roles, staff accounts; M02 catalog; staff sign-in, Products and Administration pages |
| **2** | ✅ PR #13 | **Align with Design v0.2:** M01 username + emailed code (`/auth/login` → `/auth/verify`); API access gate, RequestContext and Audit Port; permissions per Design Table 9.1.1; migration `002` (GRN/GIN, invoices, delivery checks, count requests, `lot_stock` view); stub routes renamed to Design §8 paths; tests named after Test Plan v1.0 (T01, T02) and Design examples (D16, D18). Offline-sync tables move to Iteration 4 with M14. |
| **3** | ✅ PR #14 | **I3:** M04 stock on hand, sales with first-expired-first-out allocation (sales invoice + GIN), correction and removal documents (T04, D03, D04, D16); M07 suppliers, purchase orders (draft, approve or reject, send), purchase invoices matched to the order, receipt status from GRNs (T07, D09, D19); Stock on hand, Purchase orders and Suppliers pages |
| **4** | ✅ PRs #15–#18 | **I4 receiving and I5 inventory:** M03 delivery inspection (T03); M05 count corrections (T05); M06 expiry alerts and disposals (T06); M14 checkout in the staff application and offline sync (T14); several purchase invoices per order and supplier remainder cancellation (T07); sales history and inventory movements (T04 C7–C9); user manual prototype |
| **5** | ✅ PRs #19–#22 (demo baseline) | **I5:** M10 public search (T10); M11 nearby pharmacies (T11); M08 reorder and warnings (T08); M09 baseline forecast (T09); M12 dashboard (T12); one search for products and nearby pharmacies. The ML forecast model remains on hold. |
| **6** | remaining | **I5 remainder and I6:** M13 reports (T13); M15 customer accounts and notices (T15); M16 if kept in scope (T16); T17 and the T18 acceptance run |

This order builds the T18 acceptance path first. Each module is still integration-tested against its stage dependencies.

**Remaining course dates** (Test Plan §2.4):
- Dec 2: individual test reports
- Dec 3: User Manual draft
- Dec 3–7: I6 system, volume, stress, performance, security and reliability tests, plus demo rehearsal
- Dec 8–9: regression of accepted fixes and evidence packaging
- **Dec 10: acceptance demonstration**

## Testing

- **Test Plan v1.0** has one test document per module, **T01–T16**, plus **T17** (integrated performance and recovery) and **T18** (acceptance). Each has numbered cases (C1…Cn) with fixed fixtures: `tech.a` / `Tech!234`, pharmacies `PH-A` / `PH-B`, `PO-100` / `PI-100`, `EVT-100`, `ExampleMed`.
  - Name tests after the case they implement, e.g. `it("T04 C4: selling 8 with stock 7 returns INSUFFICIENT_STOCK", …)`.
- **Design examples D01–D20** (Design §10) are extra module-level checks.
- **Unit tests** exercise each module through its exports, with a controllable clock for expiration dates and code lifetimes.
- **Integration tests** call the real Express app against an in-memory SQLite database (`NODE_ENV=test`).
- **Module drivers** (`server/src/drivers/`) call each module's exports with representative inputs and print a structured result.
- **Coverage:** `npm run test:coverage` fails if line or statement coverage falls below 70% in either workspace (N9).
- **Implemented so far.** Case numbers are the ones named in the test titles. Server files are in `server/tests/`:
  - T01 C1–C4: `t01-identity.test.ts`
  - T02 C1–C5: `t02-catalog.test.ts`
  - T03 C1, C2, C6–C8, the C9 scenario (receive 10 against invoices for 8 and 2) and remainder cancellation: `t03-receiving.test.ts`
  - T04 C1–C6, C8, C9, the C7 scenario (inventory scope and inactive products), D03, D04 and D16: `t04-stock-ledger.test.ts`. C5 runs two POS clients in separate worker threads against one database file.
  - T05 C2, C4, C5 and D06: `t05-adjustments.test.ts`; the C1 and C3 paths run in the T04 file
  - T06 C1–C3: `domain.test.ts`; T06 C4, C5 and removals: `t06-expiration.test.ts`
  - T07 C1–C7, D09 and D19: `t07-ordering.test.ts` and `t03-receiving.test.ts`
  - T08 C4 and C7, T09 C1–C5, T10 C1–C5, T12 C1–C4: `iteration-5.test.ts`
  - T11 C1–C2 and Schedule II: `t11-proximity.test.ts`
  - T14 C1 and C3–C7: `t14-pos.test.ts`
  - M13 audit writer and audit-log access: `m13-audit-writer.test.ts`, `m13-audit-log.test.ts`
  - D16 and D18: `access-gate.test.ts`; Design Table 9.1.1: `permissions.test.ts`
  - Client (`client/src/App.test.tsx`): page flows for the built screens, including T14 C2–C4 and C8 in the browser checkout
- **Not automated yet:** T13 reports, T15, T16, T17 and the T18 acceptance run. T03 C3–C5 and T11 C3–C5 have no test named after them.
- **Fixtures:** `tests/fixtures.ts` builds the Test Plan fixtures (PH-A, PH-B, SUP-01, ExampleMed) and receives stock through purchase order → delivery check → GRN.

## Development workflow

1. Branch from `main` with a descriptive prefix: `feat/m04-documents`, `fix/…`, `test/…`, `documentation/…`. Don't use a `docs/` prefix: the existing `docs` branch blocks that namespace in git.
2. Keep pull requests focused: one module or one workflow per PR when possible.
3. Reference requirement, use-case, module and test IDs in the PR description, e.g. "Implements F5 / UC-01 / M03; adds T03 C1–C6".
4. **CI runs only after a merge** (on push to `main`). Before opening a PR, run `npm run typecheck && npm run test:coverage && npm run build -w client` locally and state the result in the PR description.
5. **Every PR is reviewed manually before it merges to `main`.** A peer reviews another member's section, as the course requires.
6. Never commit real patient or customer data, secrets or `.env` files.

## Design decisions

Decisions the documents settled, with the code that applies them. Open questions are listed in [`TODO.md`](TODO.md#design-questions-to-resolve).

| Topic | Decision | Source | In code |
|---|---|---|---|
| Stack | TypeScript, React + Vite, Express, SQLite (better-sqlite3), Zod, Vitest | Design §2.3 | ✅ |
| Stock model | Calculated from immutable GRN and GIN lines; invoices don't affect stock | SRS F3, F7; Design §5 | ✅ schema (migration `002`); M03 posts delivery GRNs; M04 posts sales, corrections and removals |
| Staff sign-in | Username + password, then an emailed one-time code | SRS UC-02; Design M01 | ✅ |
| Sign-in limits | Code valid 10 minutes, single use; 5 failures lock the account | Iteration 2 default; needs team sign-off (`TODO.md`) | ✅ |
| Role scope | One role and one pharmacy per staff account | Design §4.1; UC-03 | ✅ (DB unique index) |
| Access control | API access gate builds an immutable RequestContext; modules write audit through the Audit Port | Design §3.2, §4.1 | ✅ |
| Expiration | Unsellable from 00:00 pharmacy-local time on the expiration date | Design §4; T06 | ✅ `m06-expiration/service.ts`; enforced by M04 sales |
| Sale allocation | First-expired-first-out across sellable lots; the whole sale is rejected if any line can't be filled | SRS F6, F11; Design M04 | ✅ |
| Purchase invoice | Partial invoices may bill ordered products up to the remaining quantity; price differences and unmatched billed units are shown | Design M07; T07 C3–C7 | ✅ |
| Receipt status | Partially Received / Received derived from the GRNs linked to the order | SRS F14; Design §6 M03 | ✅ derived on read |
| Low Stock | Positive and at or below the pharmacy's low-stock threshold; Out of Stock at 0 | Design §4 | ✅ (M10) |
| Self-approval | A manager can't approve their own correction | Design M05 | ✅ (M05; D06) |
| Receiving | Manual entry; barcode scanning out of scope | SRS §1.2 | ✅ (M03) |
| Map | Distance-sorted list required; embedded map deferred; directions links optional | SRS §1.2; Design §2.1 | ✅ list (M11); a directions link appears only when the location provider is available |
| Assistant | Optional; read-only; refuses data changes and medical advice | Design M16 | ⬜ (M16) |
| Integration | Bottom-up, stages I1–I6 | Test Plan §2.3 | — |
| CI | Runs on push to `main` only | Team decision, Nov 28 | ✅ |
