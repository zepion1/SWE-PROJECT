# Project TODOs

## Team discussion and final submission

- [ ] Confirm section author and editor credits for each paper and identify any outside contributors. Agree on how to describe AI assistance.
- [ ] Fill the Assigned to column in Design §11.2 (page 45) and sign the Test Plan approval page (page 30) after review.
  - Note: Test Plan §2.6 already assigns module tests (M01–M04 Maria, M05–M08 Marko, M09–M12 Ryan, M13–M16 Samuel). The same split could fill Design §11.2 if the team agrees.
- [ ] Prepare the User Manual with a contents page and setup instructions. Collect the test suites, results, and individual test reports.
  - Note: Test Plan §2.4 dates individual test reports **December 2** and the User Manual draft **December 3**. The README's Getting started section can seed the setup instructions.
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
- [ ] Link commercial notes to invoices. Allow multiple GRNs for one purchase invoice. Keep invoice entry and physical count observations out of the stock calculation.
- [ ] Inspect the delivery against its purchase order and invoice. Generate an immutable GRN for quantities kept after inspection and any required manager confirmation. Post any later delivery on a separate GRN.
- [ ] Implement cycle-count corrections through manager approval. Write a correction GRN or GIN and its audit entry in the same transaction as approval. An equal count will produce no stock document.
- [ ] Run the receiving, issue, and correction cases in the Test Plan, including the receiving replay with the original request ID and payload.

## POS sales and offline synchronization

- [ ] For online checkout, have the POS request approval before completing the sale. Check sellable stock and post the invoice, GIN, and audit entry in one transaction. Show a rejection immediately if stock is insufficient.
  - Iteration 3: the M04 side is done (`recordSale`, T04). The signed POS endpoint and the simulator come with M14 in Iteration 4.
- [ ] Use one simulated POS for the offline demo. Persist queued sales across restart with a stable POS sale ID, and remove them from the pending queue only after acknowledgement. A retry must return the original result without a second invoice or stock issue.
- [ ] Keep sales that cannot be posted visible as conflicts for staff. Verify that a conflict creates no invoice or GIN and leaves central stock unchanged.
- [ ] Run T14's lost-acknowledgement case with a fresh queued sale. Drop the first reply after the server commits, then retry the same sale ID. Verify one invoice, one GIN, and one stock deduction.

## Scope decisions

- [ ] Confirm with the team whether to deliver the optional read-only chat. Keep forecasting and reorder suggestions separate from that decision.
- [ ] Keep the nearby-pharmacy list in the demo. The embedded map is deferred, and external directions links are optional.

## Design questions to resolve

These come from the December 1 review of the SRS, Design v0.2 and Test Plan v1.0. Each answer changes an expected result or an interface, so it should be settled before the affected module is built. Update the documents together when a question is decided.

**Before Iteration 2 (sign-in and schema)**
- [ ] **Sign-in code limits.** State the code's lifetime and the number of attempts allowed per challenge. Test Plan §3.5 lists "OTP time limits" for boundary-value tests, but no document gives a value. Decide whether account lockout stays; the current code locks an account after 5 failed sign-ins, and no document mentions lockout.
  - Iteration 2 default: a code lasts 10 minutes and works once; a new sign-in cancels older codes. Wrong passwords and wrong codes both count toward a 5-failure account lockout. If the team agrees, add these values to Design M01 and the T01 boundary cases.
- [ ] **One role and pharmacy per account.** RequestContext holds one role and one pharmacy, and UC-03 assigns "role and pharmacy". Confirm that each staff account has exactly one assignment.
  - Iteration 2 default: one assignment per account, enforced by a unique index. A System Administrator has no pharmacy.
- [ ] **Offline queue location.** Design §3.1 and Figure 3.1 put the durable queue in the staff client ("store application", UC-14). This file plans one simulated POS. Choose one and update Design §3.
- [ ] **Synchronization conflicts.** Design Appendix B.5 and T14 C5 define a conflict as an expected-version mismatch ("version 2 while current inventory version is 3"). Calculated stock has no version. This file treats a sale that can't be posted as a conflict. Define which record's version T14 C5 compares, or redefine a conflict as a sale that can't be posted.

**Before Iterations 3–4 (documents and orders)**
- [ ] **Adjustment input.** Design §8 `POST /adjustments` takes "lot, delta, reason". M05 `requestAdjustment(lotId, countedQuantity, reason)` and T05 use a counted quantity.
- [ ] **Expiration pseudocode.** Design Appendix B.2 marks a lot EXPIRED only when `days_left < 0`. Design §4 and T06 C2 make a lot unsellable from 00:00 on its expiration date (`days_left = 0`). Correct B.2.
- [ ] **Purchase-order states.** UC-08 records a rejected draft and lets the supplier cancel an undelivered remainder. Design Table 7.2.1 has no state for either.
  - Iteration 3 default: `POST /orders/:id/reject` moves a DRAFT to CANCELED and stores the reason in the audit event. Supplier cancellation of a remainder is still open; it will come with M03 receiving in Iteration 4.
  - Iteration 3 default: PARTIALLY_RECEIVED and RECEIVED are computed on read from the order's DELIVERY GRNs. The stored status stops at SENT.
- [ ] **Purchase-invoice matching.** T07 C3 rejects a 9-unit invoice for a 10-unit order. State the matching rule M07 applies, for example "every invoice line must equal an order line's product and quantity".
  - Iteration 3 default:
    - The invoice must list exactly the order's products and quantities.
    - Price differences are accepted and returned as `priceDifferences` (F14 "flag differences").
    - An optional printed total must equal the sum of the lines.
    - One invoice per order; later deliveries link their GRNs to the same invoice.
    - An invoice can be linked once the order is APPROVED.
- [ ] **Sales-invoice prices.** State whether line prices come from the POS event or from the pharmacy's cash price.
  - Iteration 3 default: from the POS event lines (unit price and tax). The invoice date is the pharmacy-local date of the sale.
- [ ] **Rejected sales.** A sale rejected for stock (INSUFFICIENT_STOCK or EXPIRED_LOT) currently stores nothing, so a retry with the same event ID re-checks stock. T14's conflict handling may need rejected sales kept as visible conflicts (see "Synchronization conflicts").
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

  `ARCHITECTURE.md` › API surface marks them "proposed".

**Before Iterations 5–6 (public and analytics)**
- [ ] **Directions links.** This file and Design §2.1 make them optional, but T11 C1–C2 and T18 step 5 expect them. Make them required, or update T11 and T18.
- [ ] **Forecast visibility.** Design Table 9.1.1 denies Technicians forecast and recommendation review. UC-13 shows AI warnings on the Technician's dashboard, and UC-15 lists Technicians as assistant users.

**Document consistency**
- [ ] The SRS still reads "Draft: Version 0.3, November 10, 2026", although F3, F5 and F7 changed. SRS F4 still lists price as a product field, while Design §5 stores cash price per pharmacy (StoreProduct).
- [ ] Design Table 4.1 "Concurrency: row lock for lot decrement" predates calculated stock. Design §9.2 already says to re-read LotStock inside the transaction.
- [ ] "Commercial notes" in this file isn't defined in either glossary. Use GRN and GIN, or define the term.
