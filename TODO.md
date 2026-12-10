# Project TODOs

## Team discussion and final submission

- [ ] Confirm section author and editor credits for each paper and identify any outside contributors. Agree on how to describe AI assistance.
- [ ] Fill the Assigned to column in Design §11.2 (page 45) and sign the Test Plan approval page (page 30) after review.
  - Note: Test Plan §2.6 already assigns module tests (M01–M04 Maria, M05–M08 Marko, M09–M12 Ryan, M13–M16 Samuel). The same split could fill Design §11.2 if the team agrees.
- [ ] Prepare the User Manual with a contents page and setup instructions. Collect the test suites, results, and individual test reports.
  - Note: Test Plan §2.4 dates individual test reports **December 2** and the User Manual draft **December 3**. The README's Getting started section can seed the setup instructions.
  - Status (Dec 9): a User Manual draft with screenshots is in `docs/latex/user-manual.tex` (PRs #15–#20); CI builds it with the other PDFs. `npm run test:integration -- I5` reruns the automated stage suites for the test evidence.
- [ ] Prepare the final project evaluation and rehearse the working demonstration for December 10. Allow about ten minutes for the demo and five for questions.
- [ ] Assemble the printed and electronic submission copies specified in the course due-dates document.

## Documentation standard

Write requirements as observable system behavior. Name the actor, input, conditions for success, and system response to rejected input. Define terms such as "valid" wherever their meaning affects behavior.

## Staff sign-in

- [x] Send the sign-in code by email. *(Iteration 2: the prototype prints emails to the server console; a real provider plugs into `MailPort`.)*
- [x] Show the code field only after the server confirms the email was sent.
- [x] Add a unique username to staff accounts (UC-03; T01 signs in as `tech.a`). The administrator's account form will collect username and email, and will no longer show an authenticator setup link.
- [x] Add the API access gate and the immutable RequestContext (Design §3.2, §4.1). Write audit events through an injected Audit Port.
- [x] Align the role permissions with Design Table 9.1.1. Technicians will not review forecasts, and Pharmacist / Managers will not inspect deliveries.

## Inventory movement documents

- [x] Replace stored lot balances and the independent movement ledger with a live SQL view: sum GRN quantities minus GIN quantities per pharmacy, product and lot. Check availability and post issues atomically.
  - Iteration 2: migration `002` added the `lot_stock` view, immutable GRN/GIN tables, and a trigger that rejects a GIN line exceeding stock.
  - Iteration 3: M04 posts each sale, correction or removal in one `BEGIN IMMEDIATE` transaction. The transaction re-reads `lot_stock`, writes the documents and writes the audit event. T04 C5 checks two competing sales in separate threads.
- [x] Match accepted GRN quantities to supplier invoices in either arrival order. Keep invoice entry and physical count observations out of the stock calculation.
- [x] Inspect the delivery against its purchase order and any selected shipment invoice. Generate an immutable GRN for quantities kept after inspection and any required manager confirmation. Post later deliveries on separate GRNs.
- [x] Implement cycle-count corrections through manager approval. Write a correction GRN or GIN and its audit entry in the same transaction as approval. An equal count will produce no stock document.
- [x] Run the receiving, issue, and correction cases in the Test Plan, including the receiving replay with the original request ID and payload.

## POS sales and offline synchronization

- [x] For online checkout, have the POS request approval before completing the sale. Check sellable stock and post the invoice, GIN, and audit entry in one transaction. Show a rejection immediately if stock is insufficient.
  - M14 will use the cashier’s authenticated session and will call M04 to post the invoice and GIN atomically.
- [x] Record sales through the store application’s checkout, including during the offline demo. Persist queued sales across restart with a stable POS sale ID, and remove them from the pending queue only after acknowledgement. A retry must return the original result without a second invoice or stock issue.
- [x] Keep sales that cannot be posted visible as conflicts for staff. Verify that a conflict creates no invoice or GIN and leaves central stock unchanged.
- [x] Run T14's lost-acknowledgement case with a fresh queued sale. Drop the first reply after the server commits, then retry the same sale ID. Verify one invoice, one GIN, and one stock deduction.

## Scope decisions

- [ ] Confirm with the team whether to deliver the optional read-only chat. Keep forecasting and reorder suggestions separate from that decision.
- [x] Keep the nearby-pharmacy list in the demo. The embedded map is deferred, and external directions links are optional.
  - Done in Iteration 5 (M11, PRs #19–#21): the list works by ZIP or consented location. See "Directions links" below for the open test question.

## Design questions to resolve

These come from the December 1 review of the SRS, Design v0.2 and Test Plan v1.0. Each answer changes an expected result or an interface, so it should be settled before the affected module is built. Update the documents together when a question is decided.

**Before Iteration 2 (sign-in and schema)**
- [ ] **Sign-in code limits.** State the code's lifetime and the number of attempts allowed per challenge. Test Plan §3.5 lists "OTP time limits" for boundary-value tests, but no document gives a value. Decide whether account lockout stays; the current code locks an account after 5 failed sign-ins, and no document mentions lockout.
  - Iteration 2 default: a code lasts 10 minutes and works once; a new sign-in cancels older codes. Wrong passwords and wrong codes both count toward a 5-failure account lockout. If the team agrees, add these values to Design M01 and the T01 boundary cases.
- [ ] **One role and pharmacy per account.** RequestContext holds one role and one pharmacy, and UC-03 assigns "role and pharmacy". Confirm that each staff account has exactly one assignment.
  - Iteration 2 default: one assignment per account, enforced by a unique index. A System Administrator has no pharmacy.
- [x] **Offline queue location.** The store application will persist the checkout queue on the browser device.
- [x] **Synchronization conflicts.** An offline sale will become a conflict when the pharmacy cannot fulfill it from sellable stock or when a product is unavailable there.

**Before Iterations 3–4 (documents and orders)**
- [x] **Adjustment input.** The API will accept a lot, counted quantity, reason code and written explanation.
- [x] **Expiration pseudocode.** A lot will become unsellable at 00:00 pharmacy-local time on its expiration date.
- [ ] **Purchase-order states.** UC-08 records a rejected draft and lets the supplier cancel an undelivered remainder. Design Table 7.2.1 lists DRAFT → CANCELED, but has no state for a closed remainder.
  - In code: `POST /orders/:id/reject` moves a DRAFT to CANCELED and stores the reason in the audit event (Iteration 3).
  - In code: `POST /orders/:id/cancel-remainder` records the canceled quantities and supplier reference. The order then shows **CLOSED_FOR_RECEIVING** (Iteration 4, migration `003`).
  - PARTIALLY_RECEIVED, RECEIVED and CLOSED_FOR_RECEIVING are computed on read from the order's GRNs and cancellations; the stored status stops at SENT.
  - To decide: add CLOSED_FOR_RECEIVING (SENT or PARTIALLY_RECEIVED → CLOSED_FOR_RECEIVING) to Design Table 7.2.1, or rename it in the code.
- [x] **Purchase-invoice matching.** Accept multiple invoices for ordered products. Reject cumulative invoice quantities above the ordered quantities less cancellations. Keep unit-price differences and unmatched billed quantities visible. Match to accepted GRN quantities in either arrival order without changing stock when the invoice is recorded.
- [ ] **Sales-invoice prices.** State whether line prices come from the POS event or from the pharmacy's cash price.
  - Iteration 3 default: from the POS event lines (unit price and tax). The invoice date is the pharmacy-local date of the sale.
- [x] **Rejected sales.** An online sale rejected for stock is refused at once and stores nothing (T14 C6). An offline sale that can't be posted is kept as a SynchronizationConflict and shown to its pharmacy's staff (T14 C5; Design §5).
- [ ] **Document numbers.** State the number format for GRNs, GINs, sales invoices and purchase invoices.
  - Iteration 3 default: `GRN-000001`, `GIN-000001`, `SI-000001` and `PO-000001`, with one sequence per type shared by all pharmacies (`server/src/db/document-numbers.ts`). A purchase invoice keeps the supplier's own number, unique per supplier.
- [ ] **Disposal loss (F11).** Value lost stock at supplier unit cost or at cash price?
  - Iteration 3 default: the unit price on the purchase invoice that received the lot, falling back to the pharmacy's cash price when the lot has no delivery invoice.
- [ ] **Technician access to orders.** Design Table 9.1.1 doesn't mention reading purchase orders, but UC-01 has the technician inspect a delivery against its order.
  - Iteration 3 default: both pharmacy roles can read their pharmacy's orders (`VIEW_ORDERS`). Only the Pharmacist / Manager drafts, approves, rejects, sends or invoices them.
- [ ] **Missing endpoints in Design Table 8.1.** These are needed by use cases and tests:
  - product create and update (UC-04)
  - pharmacy price, reorder point and low-stock threshold (UC-04)
  - suppliers (UC-04)
  - staff-account creation (UC-03)
  - confirming kept quantities (UC-01)
  - purchase-order listing, rejection, dispatch and remainder cancellation (UC-01, UC-08, T07)
  - customer email verification and unsubscribe (UC-12, T15)
  - audit-log review (SRS Table 2.1.1)
  - routes added in Iterations 4–5: delivery-check preview and pending confirmations (UC-01); sales history and inventory movements (T04 C7–C9); expiration alerts (UC-07); recommendation refresh and reorder settings (UC-09); forecastable products; checkout products and sync conflicts (T14)

  `ARCHITECTURE.md` › API surface marks the earlier ones "proposed". The routes added in Iterations 4–5 aren't in that table yet.
  - Status (Dec 9): Design Table 8.1 was revised (delivery checks, checkout, sync), but none of these endpoints were added.

**Before Iterations 5–6 (public and analytics)**
- [ ] **Directions links.** This file and Design §2.1 make them optional, but T11 C1–C2 and T18 step 5 expect them. Make them required, or update T11 and T18.
  - In code: M11 returns a directions link when the location provider is available, and `null` otherwise.
- [ ] **Forecast visibility.** Design Table 9.1.1 denies Technicians forecast and recommendation review. UC-13 shows AI warnings on the Technician's dashboard, and UC-15 lists Technicians as assistant users.

**Document consistency**
- [ ] The SRS still reads "Draft: Version 0.3", although F3, F5 and F7 changed. SRS F4 still lists price as a product field, while Design §5 stores cash price per pharmacy (StoreProduct). *(Still true on Dec 9.)*
- [ ] Design Table 4.1 still reads "Atomic compare-and-update or row lock for lot decrement", which predates calculated stock. Design §9.2 already says to re-read LotStock inside the transaction. *(Still true on Dec 9.)*
- [x] "Commercial notes" in this file isn't defined in either glossary. Use GRN and GIN, or define the term. *(The term no longer appears; the receiving tasks now say GRN.)*
