// M05 Adjustments and Cycle Counts: driver for requestAdjustment(lotId, countedQuantity, reason) -> AdjustmentRequest
import type { AdjustmentReasonCode } from "../modules/m05-adjustments/service";
import { defineDriver, fixtures } from "./harness";

const sampleInput = {
  lotId: "lot-amox-1",
  countedQuantity: 38,
  reasonCode: "DAMAGED" as AdjustmentReasonCode,
  explanation: "two damaged units",
};

export default defineDriver("M05 Adjustments and Cycle Counts", sampleInput, (ctx, input) =>
  ctx.adjustments.requestAdjustment(fixtures.technician, input),
);
