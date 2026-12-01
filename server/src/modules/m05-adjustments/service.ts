/**
 * M05 Adjustments and Cycle Counts (F6, F8; UC-06; Test Plan T05, D06, D07) · planned for Iteration 4
 * Subparts: CountComparison, AdjustmentStateMachine, CorrectionDocumentFactory
 *
 * requestAdjustment compares the counted quantity with calculated lot_stock:
 * - equal   -> the count is recorded; no request and no document (T05 C2);
 * - differs -> a PENDING request with both quantities and the reason.
 * decideAdjustment (a Pharmacist / Manager who is not the requester; the DB
 * enforces this too) moves PENDING to APPROVED or REJECTED once. Approval calls
 * M04.createCorrectionNote in the same transaction: a correction GRN for a higher
 * count (T05 C1) or a correction GIN for a lower one (T05 C3). A stale
 * expectedVersion or repeated decision returns CONFLICT.
 */
import type { AdjustmentStatus } from "@pharma/shared";
import type { AuditPort } from "../../core/audit-port";
import { notImplemented } from "../../core/errors";
import type { RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";
import type { StockLedgerService } from "../m04-stock-ledger/service";

export const ADJUSTMENT_REASON_CODES = ["DAMAGED", "MISCOUNT", "THEFT_LOSS", "FOUND", "DATA_ENTRY_ERROR", "OTHER"] as const;
export type AdjustmentReasonCode = (typeof ADJUSTMENT_REASON_CODES)[number];

export interface AdjustmentView {
  id: string;
  lotId: string;
  calculatedQuantity: number;
  countedQuantity: number;
  reasonCode: AdjustmentReasonCode;
  explanation: string;
  status: AdjustmentStatus;
  version: number;
  requestedBy: string;
  reviewedBy: string | null;
  resultingDocument: { type: "GRN" | "GIN"; id: string } | null;
}

export class AdjustmentService {
  constructor(
    private readonly infra: Infra,
    private readonly ledger: StockLedgerService,
    private readonly audit: AuditPort,
  ) {}

  /** Design M05: requestAdjustment(lotId, countedQuantity, reason) -> AdjustmentRequest, or null for an equal count. */
  requestAdjustment(
    context: RequestContext,
    input: { lotId: string; countedQuantity: number; reasonCode: AdjustmentReasonCode; explanation: string },
  ): AdjustmentView | null {
    throw notImplemented("M05 request adjustment");
  }

  /** Design M05: decideAdjustment(id, decision, managerId, expectedVersion) -> AdjustmentResult. */
  decideAdjustment(
    context: RequestContext,
    adjustmentId: string,
    input: { decision: "APPROVE" | "REJECT"; expectedVersion: number },
  ): AdjustmentView {
    throw notImplemented("M05 decide adjustment");
  }
}
