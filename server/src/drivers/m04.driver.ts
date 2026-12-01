// M04 Inventory Documents and Sales: driver for recordSale(storeId, eventId, lines) -> SaleResult (Design Appendix B.1)
import type { SaleInput } from "../modules/m04-stock-ledger/service";
import { DRIVER_NOW, defineDriver, fixtures } from "./harness";

const sampleInput: SaleInput = {
  externalEventId: "EVT-100",
  soldAt: DRIVER_NOW,
  lines: [{ productId: "prod-amox", quantity: 1, unitPriceCents: 1099, taxCents: 0 }],
};

export default defineDriver("M04 Inventory Documents and Sales", sampleInput, (ctx, input) =>
  ctx.ledger.recordSale(fixtures.pos, input),
);
