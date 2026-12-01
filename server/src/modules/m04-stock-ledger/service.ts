/**
 * M04 Inventory Documents and Sales (F3, F6, F7, F10; UC-05; Test Plan T04, D03–D05) · planned for Iteration 3
 * Subparts: FEFOLotSelector, GINService, SalesInvoiceService, LotStockQuery, IdempotencyGuard
 *
 * Stock is never stored. It is read from the lot_stock view: sum of GRN lines minus
 * sum of GIN lines (migration 002). Every stock change creates an immutable GIN here,
 * or an immutable correction GRN for an approved positive count (M05), and:
 *   1. runs inside ONE db.transaction(...) (better-sqlite3 serializes writers);
 *   2. re-reads lot_stock inside that transaction before creating a GIN (D04 race);
 *   3. records its audit event through the Audit Port in the same transaction (D16);
 *   4. never sells an expired lot (expiration.isSellable, T04, T06 C5).
 * A sale allocates first-expired-first-out across sellable lots and creates one
 * sales invoice plus one SALE GIN. A replayed external event ID returns the stored
 * result (T04 C6). The DB trigger gin_lines_no_negative_stock is the last backstop.
 */
import type { GinSource, SaleResult, StockView } from "@pharma/shared";
import type { AuditPort } from "../../core/audit-port";
import { notImplemented } from "../../core/errors";
import type { RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";
import type { ExpirationService } from "../m06-expiration/service";

export interface SaleInput {
  externalEventId: string;
  soldAt: string;
  lines: { productId: string; quantity: number; unitPriceCents: number; taxCents: number }[];
}

export interface CorrectionNoteInput {
  adjustmentRequestId: string;
  lotId: string;
  /** Counted minus calculated. Positive creates a correction GRN; negative a correction GIN. */
  signedDifference: number;
  reason: string;
}

export interface IssueInput {
  source: Exclude<GinSource, "SALE" | "CORRECTION">;
  lines: { lotId: string; quantity: number }[];
  reason: string;
}

export interface LotStockFilter {
  q?: string;
  productId?: string;
  limit: number;
}

export class StockLedgerService {
  constructor(
    private readonly infra: Infra,
    private readonly audit: AuditPort,
    private readonly expiration: ExpirationService,
  ) {}

  /** Design M04: recordSale(storeId, eventId, lines) -> SaleResult. Errors: INSUFFICIENT_STOCK, EXPIRED_LOT. */
  recordSale(context: RequestContext, input: SaleInput): SaleResult {
    throw notImplemented("M04 record sale");
  }

  /** Design M04: createCorrectionNote(requestId, lotId, signedDifference, reason) -> GRN or GIN. Called by M05. */
  createCorrectionNote(context: RequestContext, input: CorrectionNoteInput): { documentType: "GRN" | "GIN"; documentId: string } {
    throw notImplemented("M04 correction note");
  }

  /** Design M04: createGIN(source, lines, reason) -> GIN, for disposals and supplier returns (M06). */
  createGIN(context: RequestContext, input: IssueInput): { ginId: string; lostValueCents: number } {
    throw notImplemented("M04 create GIN");
  }

  /** Design M04: getLotStock(storeId, filters) -> LotStockView, for the context pharmacy (F7). */
  getLotStock(context: RequestContext, filter: LotStockFilter): StockView[] {
    throw notImplemented("M04 lot stock");
  }
}
