# Project TODOs

## Team discussion and final submission

- [ ] Confirm section author and editor credits for each paper and identify any outside contributors. Agree on how to describe AI assistance.
- [ ] Fill the Assigned to column in Design §11.2 (page 45) and sign the Test Plan approval page (page 30) after review.
- [ ] Prepare the User Manual with a contents page and setup instructions. Collect the test suites, results, and individual test reports.
- [ ] Prepare the final project evaluation and rehearse the working demonstration for December 10. Allow about ten minutes for the demo and five for questions.
- [ ] Assemble the printed and electronic submission copies specified in the course due-dates document.

## Documentation standard

Write requirements as observable system behavior. Name the actor, input, conditions for success, and system response to rejected input. Define terms such as "valid" wherever their meaning affects behavior.

## Staff sign-in

- [ ] Send the sign-in code by email.
- [ ] Show the code field only after the server confirms the email was sent.

## Inventory movement documents

- [ ] Replace stored lot balances and the independent movement ledger with a live SQL view: sum GRN quantities minus GIN quantities per pharmacy, product and lot. Check availability and post issues atomically.
- [ ] Link commercial notes to invoices. Allow multiple GRNs for one purchase invoice. Keep invoice entry and physical count observations out of the stock calculation.
- [ ] Inspect the delivery against its purchase order and invoice. Generate an immutable GRN for quantities kept after inspection and any required manager confirmation. Post any later delivery on a separate GRN.
- [ ] Implement cycle-count corrections through manager approval. Write a correction GRN or GIN and its audit entry in the same transaction as approval. An equal count will produce no stock document.
- [ ] Run the receiving, issue, and correction cases in the Test Plan, including the receiving replay with the original request ID and payload.

## POS sales and offline synchronization

- [ ] For online checkout, have the POS request approval before completing the sale. Check sellable stock and post the invoice, GIN, and audit entry in one transaction. Show a rejection immediately if stock is insufficient.
- [ ] Use one simulated POS for the offline demo. Persist queued sales across restart with a stable POS sale ID, and remove them from the pending queue only after acknowledgement. A retry must return the original result without a second invoice or stock issue.
- [ ] Keep sales that cannot be posted visible as conflicts for staff. Verify that a conflict creates no invoice or GIN and leaves central stock unchanged.
- [ ] Run T14's lost-acknowledgement case with a fresh queued sale. Drop the first reply after the server commits, then retry the same sale ID. Verify one invoice, one GIN, and one stock deduction.

## Scope decisions

- [ ] Confirm with the team whether to deliver the optional read-only chat. Keep forecasting and reorder suggestions separate from that decision.
- [ ] Keep the nearby-pharmacy list in the demo. The embedded map is deferred, and external directions links are optional.
