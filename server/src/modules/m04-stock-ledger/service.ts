/**
 * M04 Inventory Documents and Sales (F3, F6, F7, F10; UC-05; Test Plan T04, D03–D05, D16)
 * Subparts: FEFOLotSelector, GINService, SalesInvoiceService, LotStockQuery, IdempotencyGuard
 *
 * Stock is never stored. It is read from the lot_stock view (sum of GRN lines minus
 * sum of GIN lines, migration 002). Every stock change here creates an immutable
 * document in ONE write transaction, together with its audit event (fail closed):
 * - recordSale: one sales invoice and one SALE GIN, first-expired-first-out (FEFO)
 *   across ACTIVE, unexpired lots. The whole sale is rejected if any line can't be
 *   filled: EXPIRED_LOT when only expired stock stands in the way, otherwise
 *   INSUFFICIENT_STOCK. A rejected sale stores nothing, so a retry re-checks stock.
 *   A replayed external event ID returns the stored result (T04 C6).
 * - createCorrectionNote: a correction GRN (count above stock) or GIN (count below), for M05.
 * - createGIN: a DISPOSAL or SUPPLIER_RETURN GIN with its lost value, for M06.
 * Writes use BEGIN IMMEDIATE, so competing writers are serialized. Each one re-reads
 * lot_stock inside its own transaction, so two sales can't both take the last unit
 * (T04 C5, D04). The gin_lines_no_negative_stock trigger is the final backstop.
 *
 * Iteration 3 defaults (open questions in TODO.md):
 * - sales-invoice prices and tax come from the POS event lines;
 * - lost value = quantity × the unit price on the purchase invoice that received the
 *   lot, falling back to the pharmacy's cash price;
 * - document numbers are PREFIX-000001 per type (db/document-numbers.ts).
 */
import type { LotStatus, LotView, Page, SaleResult, ScheduleClass, StockView } from "@pharma/shared";
import type { AuditPort } from "../../core/audit-port";
import { errors } from "../../core/errors";
import { newId } from "../../core/ids";
import { decodeCursor, encodeCursor, productSearchClause } from "../../core/pagination";
import { contextPharmacy, type RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";
import { writeTransaction } from "../../db/connection";
import { nextDocumentNumber } from "../../db/document-numbers";
import { classifyExpiry, isSellable, pharmacyLocalDate } from "../../core/stock-expiry";

export interface SaleLine {
  productId: string;
  quantity: number;
  unitPriceCents: number;
  taxCents: number;
}

export interface SaleInput {
  externalEventId: string;
  soldAt: string;
  lines: SaleLine[];
}

export interface CorrectionNoteInput {
  adjustmentRequestId: string;
  lotId: string;
  /** Counted minus calculated. Positive creates a correction GRN; negative a correction GIN. */
  signedDifference: number;
  reason: string;
}

export interface IssueInput {
  source: "DISPOSAL" | "SUPPLIER_RETURN";
  lines: { lotId: string; quantity: number }[];
  reason: string;
}

export interface LotStockFilter {
  q?: string;
  productId?: string;
  /** Also list lots whose calculated stock is 0. */
  includeEmpty: boolean;
  includeInactive?: boolean;
  limit: number;
  cursor?: string;
}

export interface DocumentRef {
  documentType: "GRN" | "GIN";
  documentId: string;
  number: string;
}

interface LotRow {
  lot_id: string;
  lot_number: string;
  supplier_id: string;
  store_product_id: string;
  product_id: string;
  expires_on: string;
  status: "ACTIVE" | "QUARANTINED";
  on_hand: number;
}

const LOT_SELECT = `
  SELECT ls.lot_id, l.lot_number, l.supplier_id, l.store_product_id, ls.product_id, l.expires_on, l.status, ls.on_hand
  FROM lot_stock ls JOIN lots l ON l.id = ls.lot_id`;

function requirePositiveInteger(value: number, what: string): void {
  if (!Number.isInteger(value) || value <= 0) throw errors.validation(`${what} must be a positive whole number`);
}

export class StockLedgerService {
  constructor(
    private readonly infra: Infra,
    private readonly audit: AuditPort,
  ) {}

  // ---- Sales (UC-05) ---------------------------------------------------------

  /** Design M04: recordSale(storeId, eventId, lines) -> SaleResult. Errors: VALIDATION_ERROR, INSUFFICIENT_STOCK, EXPIRED_LOT. */
  recordSale(context: RequestContext, input: SaleInput): SaleResult {
    const storeId = contextPharmacy(context);
    if (!input.externalEventId.trim()) throw errors.validation("The sale needs an external event ID");
    if (input.lines.length === 0) throw errors.validation("A sale needs at least one line");
    const soldAt = new Date(input.soldAt);
    if (Number.isNaN(soldAt.getTime())) throw errors.validation("soldAt must be an ISO-8601 date and time");
    for (const line of input.lines) {
      requirePositiveInteger(line.quantity, "Sale quantity"); // T04 C1
      if (!Number.isInteger(line.unitPriceCents) || line.unitPriceCents < 0) throw errors.validation("unitPriceCents must be a nonnegative whole number");
      if (!Number.isInteger(line.taxCents) || line.taxCents < 0) throw errors.validation("taxCents must be a nonnegative whole number");
    }

    const { db, clock } = this.infra;
    return writeTransaction(db, () => {
      const prior = db
        .prepare("SELECT store_id, result_json FROM sales_events WHERE external_event_id = ?")
        .get(input.externalEventId) as { store_id: string; result_json: string } | undefined;
      if (prior) {
        if (prior.store_id !== storeId) throw errors.conflict("This sale event ID was already used by another pharmacy");
        return { ...(JSON.parse(prior.result_json) as SaleResult), replayed: true };
      }

      const today = pharmacyLocalDate(this.infra, storeId, clock.now());
      const allocations = this.allocateFefo(storeId, input.lines, today);

      const now = clock.now().toISOString();
      const salesEventId = newId();
      const salesInvoiceId = newId();
      const ginId = newId();
      const salesInvoiceNumber = nextDocumentNumber(db, "sales_invoices");
      const ginNumber = nextDocumentNumber(db, "gins");
      const subtotalCents = input.lines.reduce((sum, l) => sum + l.quantity * l.unitPriceCents, 0);
      const taxCents = input.lines.reduce((sum, l) => sum + l.taxCents, 0);
      const result: SaleResult = {
        externalEventId: input.externalEventId,
        salesInvoiceId,
        salesInvoiceNumber,
        ginId,
        ginNumber,
        totalCents: subtotalCents + taxCents,
        allocations,
        replayed: false,
      };

      db.prepare(
        `INSERT INTO sales_events (id, external_event_id, store_id, sold_at, status, result_json, received_at)
         VALUES (?, ?, ?, ?, 'ACCEPTED', ?, ?)`,
      ).run(salesEventId, input.externalEventId, storeId, soldAt.toISOString(), JSON.stringify(result), now);
      db.prepare(
        `INSERT INTO sales_invoices (id, number, store_id, sales_event_id, invoice_date, subtotal_cents, tax_cents, total_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        salesInvoiceId,
        salesInvoiceNumber,
        storeId,
        salesEventId,
        pharmacyLocalDate(this.infra, storeId, soldAt),
        subtotalCents,
        taxCents,
        subtotalCents + taxCents,
      );
      const eventLine = db.prepare(
        "INSERT INTO sales_event_lines (id, sales_event_id, product_id, quantity, unit_price_cents, tax_cents) VALUES (?, ?, ?, ?, ?, ?)",
      );
      const invoiceLine = db.prepare(
        `INSERT INTO sales_invoice_lines (id, sales_invoice_id, product_id, quantity, unit_price_cents, tax_cents, line_total_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const l of input.lines) {
        eventLine.run(newId(), salesEventId, l.productId, l.quantity, l.unitPriceCents, l.taxCents);
        invoiceLine.run(newId(), salesInvoiceId, l.productId, l.quantity, l.unitPriceCents, l.taxCents, l.quantity * l.unitPriceCents + l.taxCents);
      }
      this.insertGin(ginId, ginNumber, storeId, "SALE", { salesInvoiceId }, null, context, now, allocations);

      this.audit.record({
        context,
        action: "SALE_RECORDED",
        entityType: "sales_invoice",
        entityId: salesInvoiceId,
        after: { externalEventId: input.externalEventId, salesInvoiceNumber, ginNumber, totalCents: result.totalCents, allocations },
      });
      return result;
    });
  }

  /** FEFOLotSelector: allocate every line, or throw without allocating anything. */
  private allocateFefo(storeId: string, lines: SaleLine[], today: string): SaleResult["allocations"] {
    const { db } = this.infra;
    const taken = new Map<string, number>(); // lots used by earlier lines of the same sale
    const allocations: SaleResult["allocations"] = [];

    for (const line of lines) {
      const listing = db
        .prepare(
          `SELECT sp.active AS listed, p.active AS active FROM store_products sp
           JOIN products p ON p.id = sp.product_id WHERE sp.store_id = ? AND sp.product_id = ?`,
        )
        .get(storeId, line.productId) as { listed: number; active: number } | undefined;
      if (!listing || !listing.listed || !listing.active) {
        throw errors.validation(`Product ${line.productId} is not sold at this pharmacy`, { productId: line.productId });
      }

      const lots = db
        .prepare(`${LOT_SELECT} WHERE ls.store_id = ? AND ls.product_id = ? AND ls.on_hand > 0 ORDER BY l.expires_on, l.id`)
        .all(storeId, line.productId) as LotRow[];
      let sellable = 0;
      let expired = 0;
      const candidates: { lotId: string; available: number }[] = [];
      for (const lot of lots) {
        const available = lot.on_hand - (taken.get(lot.lot_id) ?? 0);
        if (available <= 0) continue;
        if (!isSellable(lot.expires_on, today)) {
          expired += available;
        } else if (lot.status === "ACTIVE") {
          sellable += available;
          candidates.push({ lotId: lot.lot_id, available });
        }
      }

      if (sellable < line.quantity) {
        const details = { productId: line.productId, requested: line.quantity, sellable };
        // EXPIRED_LOT when the stock exists but is expired (D03, T06 C5).
        throw sellable + expired >= line.quantity ? errors.expiredLot(details) : errors.insufficientStock(details);
      }

      let remaining = line.quantity;
      for (const c of candidates) {
        if (remaining === 0) break;
        const quantity = Math.min(c.available, remaining);
        allocations.push({ productId: line.productId, lotId: c.lotId, quantity });
        taken.set(c.lotId, (taken.get(c.lotId) ?? 0) + quantity);
        remaining -= quantity;
      }
    }
    return allocations;
  }

  // ---- Corrections (UC-06) and removals (UC-07) ----------------------------------

  /**
   * Design M04: createCorrectionNote(requestId, lotId, signedDifference, reason) -> GRN or GIN.
   * M05 calls this inside its approval transaction, so it joins that transaction.
   */
  createCorrectionNote(context: RequestContext, input: CorrectionNoteInput): DocumentRef {
    const storeId = contextPharmacy(context);
    if (!Number.isInteger(input.signedDifference) || input.signedDifference === 0) {
      throw errors.validation("A correction needs a nonzero whole-number difference; an equal count creates no document");
    }
    if (!input.reason.trim()) throw errors.validation("A correction needs a reason");
    const { db, clock } = this.infra;

    return writeTransaction(db, () => {
      const lot = this.getLot(storeId, input.lotId);
      const request = db
        .prepare("SELECT lot_id, store_id FROM adjustment_requests WHERE id = ?")
        .get(input.adjustmentRequestId) as { lot_id: string; store_id: string } | undefined;
      if (!request || request.lot_id !== lot.lot_id || request.store_id !== storeId) {
        throw errors.validation("The adjustment request doesn't match this lot");
      }
      const now = clock.now().toISOString();
      const documentId = newId();

      if (input.signedDifference > 0) {
        const number = nextDocumentNumber(db, "grns");
        db.prepare(
          `INSERT INTO grns (id, number, store_id, source, adjustment_request_id, created_by, created_at)
           VALUES (?, ?, ?, 'CORRECTION', ?, ?, ?)`,
        ).run(documentId, number, storeId, input.adjustmentRequestId, context.actorId, now);
        db.prepare(
          "INSERT INTO grn_lines (id, grn_id, product_id, lot_id, expiration_date, quantity) VALUES (?, ?, ?, ?, ?, ?)",
        ).run(newId(), documentId, lot.product_id, lot.lot_id, lot.expires_on, input.signedDifference);
        this.audit.record({
          context,
          action: "CORRECTION_GRN_CREATED",
          entityType: "grn",
          entityId: documentId,
          after: { number, lotId: lot.lot_id, quantity: input.signedDifference, adjustmentRequestId: input.adjustmentRequestId, reason: input.reason },
        });
        return { documentType: "GRN", documentId, number };
      }

      const quantity = -input.signedDifference;
      if (lot.on_hand < quantity) throw errors.insufficientStock({ lotId: lot.lot_id, requested: quantity, available: lot.on_hand });
      const number = nextDocumentNumber(db, "gins");
      this.insertGin(documentId, number, storeId, "CORRECTION", { adjustmentRequestId: input.adjustmentRequestId }, input.reason, context, now, [
        { productId: lot.product_id, lotId: lot.lot_id, quantity },
      ]);
      this.audit.record({
        context,
        action: "CORRECTION_GIN_CREATED",
        entityType: "gin",
        entityId: documentId,
        after: { number, lotId: lot.lot_id, quantity, adjustmentRequestId: input.adjustmentRequestId, reason: input.reason },
      });
      return { documentType: "GIN", documentId, number };
    });
  }

  /** Design M04: createGIN(source, lines, reason) -> GIN, for disposals and supplier returns (M06, UC-07). */
  createGIN(context: RequestContext, input: IssueInput): DocumentRef & { lostValueCents: number } {
    const storeId = contextPharmacy(context);
    if (input.source !== "DISPOSAL" && input.source !== "SUPPLIER_RETURN") {
      throw errors.validation("source must be DISPOSAL or SUPPLIER_RETURN");
    }
    if (!input.reason.trim()) throw errors.validation("A disposal or return needs a reason");
    if (input.lines.length === 0) throw errors.validation("A GIN needs at least one line");
    for (const line of input.lines) requirePositiveInteger(line.quantity, "Quantity");
    const { db, clock } = this.infra;

    return writeTransaction(db, () => {
      const perLot = new Map<string, number>();
      for (const line of input.lines) perLot.set(line.lotId, (perLot.get(line.lotId) ?? 0) + line.quantity);

      const lines: { productId: string; lotId: string; quantity: number; lostValueCents: number }[] = [];
      let lostValueCents = 0;
      for (const [lotId, quantity] of perLot) {
        const lot = this.getLot(storeId, lotId);
        if (lot.on_hand < quantity) throw errors.insufficientStock({ lotId, requested: quantity, available: lot.on_hand }); // UC-07
        const lineLossCents = quantity * this.unitValueCents(lot);
        lines.push({ productId: lot.product_id, lotId, quantity, lostValueCents: lineLossCents });
        lostValueCents += lineLossCents;
      }

      const ginId = newId();
      const number = nextDocumentNumber(db, "gins");
      const now = clock.now().toISOString();
      this.insertGin(ginId, number, storeId, input.source, {}, input.reason, context, now, lines);
      this.audit.record({
        context,
        action: "STOCK_REMOVED",
        entityType: "gin",
        entityId: ginId,
        after: { number, source: input.source, reason: input.reason, lines, lostValueCents },
      });
      return { documentType: "GIN", documentId: ginId, number, lostValueCents };
    });
  }

  // ---- Stock on hand (F7) --------------------------------------------------------

  /** Design M04: getLotStock(storeId, filters) -> LotStockView, for products listed at the context pharmacy. */
  getLotStock(context: RequestContext, filter: LotStockFilter): Page<StockView> {
    const storeId = contextPharmacy(context);
    const { db, clock } = this.infra;
    const where: string[] = [];
    if (!filter.includeInactive) where.push("p.active = 1", "sp.active = 1");
    const params: (string | number)[] = [storeId];
    if (filter.productId) {
      where.push("p.id = ?");
      params.push(filter.productId);
    }
    const q = filter.q?.trim();
    if (q) {
      const search = productSearchClause("p", q);
      where.push(search.clause);
      params.push(...search.params);
    }
    const offset = decodeCursor(filter.cursor);
    const products = db
      .prepare(
        `SELECT p.id, p.ndc, p.brand_name, p.generic_name, p.strength, p.dosage_form, p.schedule_class,
                p.active AND sp.active AS active
         FROM products p JOIN store_products sp ON sp.product_id = p.id AND sp.store_id = ?
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY p.generic_name COLLATE NOCASE, p.strength, p.brand_name IS NOT NULL, p.brand_name, p.id
         LIMIT ? OFFSET ?`,
      )
      .all(...params, filter.limit + 1, offset) as {
      id: string;
      ndc: string;
      brand_name: string | null;
      generic_name: string;
      strength: string;
      dosage_form: string;
      schedule_class: ScheduleClass;
      active: number;
    }[];

    const today = pharmacyLocalDate(this.infra, storeId, clock.now());
    const lotsOf = db.prepare(
      `${LOT_SELECT} WHERE ls.store_id = ? AND ls.product_id = ? ${filter.includeEmpty ? "" : "AND ls.on_hand > 0"} ORDER BY l.expires_on, l.id`,
    );
    const asOf = clock.now().toISOString();
    const items = products.slice(0, filter.limit).map((p): StockView => {
      const lots = (lotsOf.all(storeId, p.id) as LotRow[]).map((lot) => this.toLotView(lot, today));
      return {
        storeId,
        productId: p.id,
        ndc: p.ndc,
        name: p.brand_name ? `${p.brand_name} (${p.generic_name})` : p.generic_name,
        strength: p.strength,
        dosageForm: p.dosage_form,
        scheduleClass: p.schedule_class,
        active: Boolean(p.active),
        sellableQty: p.active ? lots.filter((l) => l.status === "ACTIVE").reduce((sum, l) => sum + l.onHand, 0) : 0,
        onHand: lots.reduce((sum, l) => sum + l.onHand, 0),
        lots,
        asOf,
      };
    });
    return { items, nextCursor: products.length > filter.limit ? encodeCursor(offset + filter.limit) : null };
  }

  // ---- internals -------------------------------------------------------------

  /** A lot of the given pharmacy with its calculated stock; another pharmacy's lot is NOT_FOUND. */
  private getLot(storeId: string, lotId: string): LotRow {
    const lot = this.infra.db.prepare(`${LOT_SELECT} WHERE ls.lot_id = ? AND ls.store_id = ?`).get(lotId, storeId) as
      | LotRow
      | undefined;
    if (!lot) throw errors.notFound("Lot");
    return lot;
  }

  /** Lost-value unit: the earliest matched supplier invoice price for this lot, else its cash price. */
  private unitValueCents(lot: LotRow): number {
    const paid = this.infra.db
      .prepare(
        `SELECT pil.unit_price_cents AS cents
         FROM grn_lines gl
         JOIN grns g ON g.id = gl.grn_id AND g.source = 'DELIVERY'
         JOIN purchase_invoice_receipt_matches m ON m.grn_line_id = gl.id
         JOIN purchase_invoice_lines pil ON pil.id = m.purchase_invoice_line_id
         JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
         WHERE gl.lot_id = ?
         ORDER BY g.created_at, g.rowid, pi.created_at, pi.rowid LIMIT 1`,
      )
      .get(lot.lot_id) as { cents: number } | undefined;
    if (paid) return paid.cents;
    const listing = this.infra.db
      .prepare("SELECT cash_price_cents AS cents FROM store_products WHERE id = ?")
      .get(lot.store_product_id) as { cents: number };
    return listing.cents;
  }

  private insertGin(
    ginId: string,
    number: string,
    storeId: string,
    source: "SALE" | "DISPOSAL" | "SUPPLIER_RETURN" | "CORRECTION",
    refs: { salesInvoiceId?: string; adjustmentRequestId?: string },
    reason: string | null,
    context: RequestContext,
    now: string,
    lines: { productId: string; lotId: string; quantity: number }[],
  ): void {
    const { db } = this.infra;
    db.prepare(
      `INSERT INTO gins (id, number, store_id, source, sales_invoice_id, adjustment_request_id, reason, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(ginId, number, storeId, source, refs.salesInvoiceId ?? null, refs.adjustmentRequestId ?? null, reason, context.actorId, now);
    const line = db.prepare("INSERT INTO gin_lines (id, gin_id, product_id, lot_id, quantity) VALUES (?, ?, ?, ?, ?)");
    for (const l of lines) line.run(newId(), ginId, l.productId, l.lotId, l.quantity);
  }

  private toLotView(lot: LotRow, today: string): LotView {
    let status: LotStatus = lot.status;
    if (status === "ACTIVE") {
      if (lot.on_hand === 0) status = "DEPLETED";
      else if (!isSellable(lot.expires_on, today)) status = "EXPIRED";
    }
    return {
      lotId: lot.lot_id,
      lotNumber: lot.lot_number,
      supplierId: lot.supplier_id,
      expiresOn: lot.expires_on,
      onHand: lot.on_hand,
      status,
      expiryBucket: lot.on_hand > 0 ? classifyExpiry(lot.expires_on, today) : null,
    };
  }
}
