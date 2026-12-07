/**
 * M05 Adjustments and Cycle Counts (F6, F8; UC-06; Test Plan T05, D06, D07)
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
import { errors } from "../../core/errors";
import { contextPharmacy, type RequestContext } from "../../core/request-context";
import { newId } from "../../core/ids";
import { writeTransaction } from "../../db/connection";
import type { Infra } from "../../context";
import type { StockLedgerService } from "../m04-stock-ledger/service";

export const ADJUSTMENT_REASON_CODES = ["DAMAGED", "MISCOUNT", "THEFT_LOSS", "FOUND", "DATA_ENTRY_ERROR", "OTHER"] as const;
export type AdjustmentReasonCode = (typeof ADJUSTMENT_REASON_CODES)[number];

export interface AdjustmentView {
  id: string;
  lotId: string;
  lotNumber: string;
  productName: string;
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

interface AdjustmentRow {
  id: string;
  lot_id: string;
  lot_number: string;
  product_name: string;
  calculated_quantity: number;
  counted_quantity: number;
  reason_code: AdjustmentReasonCode;
  explanation: string;
  status: AdjustmentStatus;
  version: number;
  requested_by: string;
  reviewed_by: string | null;
  resulting_grn_id: string | null;
  resulting_gin_id: string | null;
}

const SELECT_ADJUSTMENT = `
  SELECT a.*, l.lot_number, COALESCE(p.brand_name, p.generic_name) || ' ' || p.strength AS product_name
  FROM adjustment_requests a JOIN lots l ON l.id = a.lot_id
  JOIN store_products sp ON sp.id = l.store_product_id JOIN products p ON p.id = sp.product_id`;

function toView(row: AdjustmentRow): AdjustmentView {
  return {
    id: row.id,
    lotId: row.lot_id,
    lotNumber: row.lot_number,
    productName: row.product_name,
    calculatedQuantity: row.calculated_quantity,
    countedQuantity: row.counted_quantity,
    reasonCode: row.reason_code,
    explanation: row.explanation,
    status: row.status,
    version: row.version,
    requestedBy: row.requested_by,
    reviewedBy: row.reviewed_by,
    resultingDocument: row.resulting_grn_id
      ? { type: "GRN", id: row.resulting_grn_id }
      : row.resulting_gin_id ? { type: "GIN", id: row.resulting_gin_id } : null,
  };
}

export class AdjustmentService {
  constructor(
    private readonly infra: Infra,
    private readonly ledger: StockLedgerService,
    private readonly audit: AuditPort,
  ) {}

  list(context: RequestContext): AdjustmentView[] {
    const storeId = contextPharmacy(context);
    const rows = this.infra.db.prepare(
      `${SELECT_ADJUSTMENT} WHERE a.store_id = ? ORDER BY a.requested_at DESC, a.rowid DESC`,
    ).all(storeId) as AdjustmentRow[];
    return rows.map(toView);
  }

  get(context: RequestContext, id: string): AdjustmentView {
    return toView(this.find(contextPharmacy(context), id));
  }

  requestAdjustment(
    context: RequestContext,
    input: { lotId: string; countedQuantity: number; reasonCode: AdjustmentReasonCode; explanation: string },
  ): AdjustmentView | null {
    const storeId = contextPharmacy(context);
    if (context.actorType !== "USER") throw errors.forbidden();
    if (!Number.isSafeInteger(input.countedQuantity) || input.countedQuantity < 0) {
      throw errors.validation("The physical count must be a nonnegative whole number");
    }
    const explanation = input.explanation.trim();
    if (!ADJUSTMENT_REASON_CODES.includes(input.reasonCode) || !explanation || explanation.length > 500) {
      throw errors.validation("Select a reason and enter an explanation of up to 500 characters");
    }

    const { db, clock } = this.infra;
    return writeTransaction(db, () => {
      const calculatedQuantity = this.onHand(storeId, input.lotId);
      const now = clock.now().toISOString();
      const adjustmentId = calculatedQuantity === input.countedQuantity ? null : newId();
      if (adjustmentId) {
        db.prepare(`
          INSERT INTO adjustment_requests
            (id, store_id, lot_id, calculated_quantity, counted_quantity, reason_code, explanation, requested_by, requested_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(adjustmentId, storeId, input.lotId, calculatedQuantity, input.countedQuantity,
          input.reasonCode, explanation, context.actorId, now);
      }

      const countId = newId();
      db.prepare(`
        INSERT INTO physical_counts
          (id, store_id, lot_id, calculated_quantity, counted_quantity, counted_by, counted_at, adjustment_request_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(countId, storeId, input.lotId, calculatedQuantity, input.countedQuantity, context.actorId, now, adjustmentId);
      this.audit.record({
        context, action: "PHYSICAL_COUNT_RECORDED", entityType: "physical_count", entityId: countId,
        after: { ...input, explanation, calculatedQuantity, adjustmentId },
      });
      return adjustmentId ? toView(this.find(storeId, adjustmentId)) : null;
    });
  }

  decideAdjustment(
    context: RequestContext,
    adjustmentId: string,
    input: { decision: "APPROVE" | "REJECT"; expectedVersion: number },
  ): AdjustmentView {
    const storeId = contextPharmacy(context);
    if (context.role !== "PHARMACIST_MANAGER") throw errors.forbidden();
    const { db, clock } = this.infra;
    return writeTransaction(db, () => {
      const row = this.find(storeId, adjustmentId);
      if (row.requested_by === context.actorId) throw errors.forbidden("A different manager must review this correction");
      if (row.status !== "PENDING" || row.version !== input.expectedVersion) {
        throw errors.conflict("This correction request has changed. Reload it before reviewing");
      }

      let grnId: string | null = null;
      let ginId: string | null = null;
      const approved = input.decision === "APPROVE";
      if (approved) {
        if (this.onHand(storeId, row.lot_id) !== row.calculated_quantity) {
          throw errors.conflict("Stock changed after this count. Reject this request and record a fresh count");
        }
        const document = this.ledger.createCorrectionNote(context, {
          adjustmentRequestId: row.id,
          lotId: row.lot_id,
          signedDifference: row.counted_quantity - row.calculated_quantity,
          reason: `${row.reason_code}: ${row.explanation}`,
        });
        if (document.documentType === "GRN") grnId = document.documentId;
        else ginId = document.documentId;
      }

      db.prepare(`
        UPDATE adjustment_requests SET status = ?, version = version + 1, reviewed_by = ?, reviewed_at = ?,
          resulting_grn_id = ?, resulting_gin_id = ? WHERE id = ?
      `).run(approved ? "APPROVED" : "REJECTED", context.actorId, clock.now().toISOString(), grnId, ginId, row.id);
      const result = toView(this.find(storeId, row.id));
      this.audit.record({
        context, action: approved ? "ADJUSTMENT_APPROVED" : "ADJUSTMENT_REJECTED",
        entityType: "adjustment_request", entityId: row.id, before: toView(row), after: result,
      });
      return result;
    });
  }

  private find(storeId: string, id: string): AdjustmentRow {
    const row = this.infra.db.prepare(`${SELECT_ADJUSTMENT} WHERE a.store_id = ? AND a.id = ?`)
      .get(storeId, id) as AdjustmentRow | undefined;
    if (!row) throw errors.notFound("Correction request");
    return row;
  }

  private onHand(storeId: string, lotId: string): number {
    const row = this.infra.db.prepare("SELECT on_hand FROM lot_stock WHERE store_id = ? AND lot_id = ?")
      .get(storeId, lotId) as { on_hand: number } | undefined;
    if (!row) throw errors.notFound("Lot");
    return row.on_hand;
  }
}
