// M03 Stock Receiving and Lot Registry: driver for inspectDelivery(order, invoice, entries, key) -> DeliveryCheckResult
import type { InspectDeliveryInput } from "../modules/m03-receiving/service";
import { defineDriver, fixtures } from "./harness";

const sampleInput: InspectDeliveryInput = {
  purchaseOrderId: "po-seed-montclair-acme",
  purchaseInvoiceId: "pi-seed-montclair-acme",
  entries: [{ ndc: "09999-0601-60", lotNumber: "L-2409", expiresOn: "2027-04-30", physicalQuantity: 20 }],
};

export default defineDriver("M03 Stock Receiving and Lot Registry", sampleInput, (ctx, input) =>
  ctx.receiving.inspectDelivery(fixtures.technician, input, "delivery-check-7fc9"),
);
