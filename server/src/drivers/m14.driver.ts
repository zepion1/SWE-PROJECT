// M14 POS and Offline Synchronization Adapter: driver for ingestSale(externalId, lines) -> Acknowledgment
import type { PosSaleEvent } from "../modules/m14-pos-adapter/service";
import { DRIVER_NOW, defineDriver, fixtures } from "./harness";

const sampleInput: PosSaleEvent = {
  externalEventId: "EVT-101",
  soldAt: DRIVER_NOW,
  lines: [{ productId: "prod-amox", quantity: 1, unitPriceCents: 1099, taxCents: 0 }],
};

export default defineDriver("M14 POS and Offline Synchronization Adapter", sampleInput, (ctx, input) =>
  ctx.pos.ingestSale(fixtures.pos, input, JSON.stringify(input), "dev-signature"),
);
