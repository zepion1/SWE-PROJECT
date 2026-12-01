// M07 Suppliers and Purchase Orders: driver for draftOrder(lines) -> PurchaseOrder (DRAFT)
import type { DraftOrderInput } from "../modules/m07-ordering/service";
import { defineDriver, fixtures } from "./harness";

const sampleInput: DraftOrderInput = {
  supplierId: "sup-acme",
  lines: [{ productId: "prod-lisin", quantity: 30, unitPriceCents: 250 }],
};

export default defineDriver("M07 Suppliers and Purchase Orders", sampleInput, (ctx, input) =>
  ctx.ordering.draftOrder(fixtures.manager, input),
);
