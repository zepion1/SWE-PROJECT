import type { DeliveryEntry } from "@pharma/shared";
import { defineDriver, fixtures } from "./harness";

const entry: DeliveryEntry = { ndc: "09999-0201-50", lotNumber: "L-2409", expiresOn: "2027-04-30", physicalQuantity: 20 };

export default defineDriver("M03 Stock Receiving and Lot Registry", entry, (ctx, input) => {
  const lines = [{ productId: "prod-amox", quantity: input.physicalQuantity, unitPriceCents: 440, taxCents: 0 }];
  const order = ctx.ordering.draftOrder(fixtures.manager, { supplierId: "sup-north", lines });
  ctx.ordering.approveOrder(fixtures.manager, order.id);
  const invoice = ctx.ordering.recordPurchaseInvoice(fixtures.manager, order.id, {
    number: "PI-DRIVER", currency: "USD", invoiceDate: "2026-11-19", lines,
  });
  return ctx.receiving.inspectDelivery(fixtures.technician, {
    purchaseOrderId: order.id, purchaseInvoiceId: invoice.id, entries: [input],
  }, "delivery-check-7fc9");
});
