import { remainingToReceive, type DeliveryCheckResult, type DeliveryCheckView, type DeliveryEntry, type DiscrepancyType, type PurchaseOrderView } from "@pharma/shared";
import type { AuditPort } from "../../core/audit-port";
import { errors } from "../../core/errors";
import { newId } from "../../core/ids";
import { contextPharmacy, type RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";
import { writeTransaction } from "../../db/connection";
import { matchPurchaseReceipts } from "../../db/purchase-invoice-matching";
import { nextDocumentNumber } from "../../db/document-numbers";
import { isSellable, type ExpirationService } from "../m06-expiration/service";
import type { OrderingService } from "../m07-ordering/service";

export interface InspectDeliveryInput {
  purchaseOrderId: string;
  purchaseInvoiceId?: string | null;
  entries: DeliveryEntry[];
}

export interface ConfirmDeliveryInput {
  kept: { deliveryCheckLineId: string; keptQuantity: number }[];
  explanation: string;
}

type InspectionLine = DeliveryCheckView["lines"][number] & { productId: string | null };
type CheckRow = {
  id: string;
  purchaseOrderId: string;
  purchaseInvoiceId: string | null;
  result: DeliveryCheckResult["result"];
  confirmedAt: string | null;
  supplierId: string;
  orderNumber: string;
  invoiceNumber: string | null;
};

const CHECK_SELECT = `SELECT c.id, c.purchase_order_id AS purchaseOrderId, c.purchase_invoice_id AS purchaseInvoiceId,
  c.result, c.confirmed_at AS confirmedAt, o.supplier_id AS supplierId, o.number AS orderNumber, i.number AS invoiceNumber
  FROM delivery_checks c JOIN purchase_orders o ON o.id = c.purchase_order_id
  LEFT JOIN purchase_invoices i ON i.id = c.purchase_invoice_id`;

export class ReceivingService {
  constructor(
    private readonly infra: Infra,
    private readonly audit: AuditPort,
    private readonly ordering: OrderingService,
    private readonly expiration: ExpirationService,
  ) {}

  listPending(context: RequestContext): DeliveryCheckView[] {
    const rows = this.infra.db.prepare(
      `${CHECK_SELECT} WHERE c.store_id = ? AND c.result = 'INCORRECT' AND c.confirmed_at IS NULL ORDER BY c.checked_at DESC`,
    ).all(contextPharmacy(context)) as CheckRow[];
    return rows.map((row) => ({
      deliveryCheckId: row.id,
      orderNumber: row.orderNumber,
      invoiceNumber: row.invoiceNumber,
      purchaseOrderId: row.purchaseOrderId,
      purchaseInvoiceId: row.purchaseInvoiceId,
      lines: this.readLines(row.id),
    }));
  }

  previewDelivery(context: RequestContext, input: InspectDeliveryInput): DeliveryCheckView["lines"] {
    if (context.role !== "TECHNICIAN") throw errors.forbidden();
    const order = this.receivableOrder(context, input.purchaseOrderId);
    const invoice = this.shipmentInvoice(order, input.purchaseInvoiceId);
    return this.matchEntries(input.entries, order.lines, invoice, this.expiration.todayForStore(contextPharmacy(context)));
  }

  inspectDelivery(context: RequestContext, input: InspectDeliveryInput, idempotencyKey: string): DeliveryCheckResult {
    const storeId = contextPharmacy(context);
    if (context.role !== "TECHNICIAN") throw errors.forbidden();
    if (!idempotencyKey.trim() || idempotencyKey.length > 200) throw errors.validation("Invalid Idempotency-Key");
    const { purchaseOrderId, purchaseInvoiceId = null, entries } = input;
    const payload = JSON.stringify({ purchaseOrderId, purchaseInvoiceId, entries });
    const { db, clock } = this.infra;

    return writeTransaction(db, () => {
      const previous = db.prepare(
        "SELECT payload, result_json FROM delivery_inspection_requests WHERE store_id = ? AND request_key = ?",
      ).get(storeId, idempotencyKey) as { payload: string; result_json: string } | undefined;
      if (previous) {
        if (previous.payload !== payload) throw errors.conflict("This request key was already used with different delivery details");
        return JSON.parse(previous.result_json) as DeliveryCheckResult;
      }
      const order = this.receivableOrder(context, purchaseOrderId);
      const invoice = this.shipmentInvoice(order, purchaseInvoiceId);
      const today = this.expiration.localDateAt(storeId, clock.now());
      const lines = this.matchEntries(entries, order.lines, invoice, today);
      const result = lines.some((line) => line.discrepancyType) ? "INCORRECT" : "CORRECT";
      const check: CheckRow = {
        id: newId(), purchaseOrderId, purchaseInvoiceId, result, confirmedAt: null, supplierId: order.supplierId,
        orderNumber: order.number, invoiceNumber: invoice?.number ?? null,
      };
      db.prepare(
        `INSERT INTO delivery_checks (id, store_id, purchase_order_id, purchase_invoice_id, result, checked_by, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(check.id, storeId, purchaseOrderId, purchaseInvoiceId, result, context.actorId, clock.now().toISOString());
      const insert = db.prepare(
        `INSERT INTO delivery_check_lines (id, delivery_check_id, ndc, product_id, lot_number, expiration_date,
          physical_quantity, discrepancy_type, kept_quantity) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const line of lines) {
        insert.run(line.id, check.id, line.ndc, line.productId, line.lotNumber, line.expiresOn, line.physicalQuantity,
          line.discrepancyType, result === "CORRECT" ? line.physicalQuantity : null);
      }
      const grnId = result === "CORRECT"
        ? this.postReceipt(context, check, lines.map((line) => ({ ...line, keptQuantity: line.physicalQuantity })))
        : null;
      const response = this.result(check, lines, grnId);
      this.audit.record({ context, action: "DELIVERY_INSPECTED", entityType: "delivery_check", entityId: check.id,
        after: { ...response, purchaseOrderId, purchaseInvoiceId, lines } });
      db.prepare(
        "INSERT INTO delivery_inspection_requests (store_id, request_key, payload, result_json) VALUES (?, ?, ?, ?)",
      ).run(storeId, idempotencyKey, payload, JSON.stringify(response));
      return response;
    });
  }

  confirmDelivery(context: RequestContext, checkId: string, input: ConfirmDeliveryInput): DeliveryCheckResult {
    const storeId = contextPharmacy(context);
    if (context.role !== "PHARMACIST_MANAGER") throw errors.forbidden();
    const { db, clock } = this.infra;
    const explanation = input.explanation.trim();
    if (!explanation || explanation.length > 1000) throw errors.validation("Enter a confirmation explanation");

    return writeTransaction(db, () => {
      const check = db.prepare(`${CHECK_SELECT} WHERE c.id = ? AND c.store_id = ?`).get(checkId, storeId) as CheckRow | undefined;
      if (!check) throw errors.notFound("Delivery check");
      if (check.result !== "INCORRECT") throw errors.conflict("Only discrepant deliveries need confirmation");
      const lines = this.readLines(checkId);
      const kept = new Map(input.kept.map((line) => [line.deliveryCheckLineId, line.keptQuantity]));
      if (kept.size !== input.kept.length || [...kept.keys()].some((id) => !lines.some((line) => line.id === id))) {
        throw errors.validation("Enter kept quantities only once for each line in this delivery");
      }
      if (check.confirmedAt) {
        const saved = db.prepare(
          `SELECT c.explanation, g.id AS grnId FROM delivery_checks c LEFT JOIN grns g ON g.delivery_check_id = c.id WHERE c.id = ?`,
        ).get(checkId) as { explanation: string; grnId: string | null };
        if (saved.explanation === explanation && lines.every((line) => line.keptQuantity === (kept.get(line.id) ?? 0))) {
          return this.result(check, lines, saved.grnId);
        }
        throw errors.conflict("This delivery has already been confirmed");
      }
      const order = this.ordering.getOrder(context, check.purchaseOrderId);
      const invoice = order.invoices.find((item) => item.id === check.purchaseInvoiceId);
      const remaining = new Map(order.lines.map((line) => [line.productId, remainingToReceive(line, invoice)]));
      const today = this.expiration.localDateAt(storeId, clock.now());
      for (const line of lines) {
        const quantity = kept.get(line.id) ?? 0;
        if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > line.physicalQuantity) {
          throw errors.validation("Kept quantity must be between zero and the physical count");
        }
        if (quantity > 0) {
          if (order.status !== "APPROVED" && order.status !== "SENT" && order.status !== "PARTIALLY_RECEIVED") {
            throw errors.conflict("This purchase order is closed for receiving");
          }
          const available = line.productId ? remaining.get(line.productId) ?? 0 : 0;
          if (!line.productId || line.discrepancyType === "EXTRA_PRODUCT" || !isSellable(line.expiresOn, today) || available < quantity) {
            throw errors.validation("Keep only ordered, unexpired units up to the outstanding order and invoice quantities", { lineId: line.id });
          }
          remaining.set(line.productId, available - quantity);
        }
        line.keptQuantity = quantity;
      }
      const saveLine = db.prepare("UPDATE delivery_check_lines SET kept_quantity = ? WHERE id = ?");
      for (const line of lines) saveLine.run(line.keptQuantity, line.id);
      db.prepare("UPDATE delivery_checks SET confirmed_by = ?, confirmed_at = ?, explanation = ? WHERE id = ?")
        .run(context.actorId, clock.now().toISOString(), explanation, checkId);
      const grnId = this.postReceipt(context, check, lines);
      const response = this.result(check, lines, grnId);
      this.audit.record({ context, action: "DELIVERY_CONFIRMED", entityType: "delivery_check", entityId: checkId,
        after: { ...response, explanation, lines } });
      return response;
    });
  }

  private receivableOrder(context: RequestContext, id: string) {
    const order = this.ordering.getOrder(context, id);
    if (order.status !== "APPROVED" && order.status !== "SENT" && order.status !== "PARTIALLY_RECEIVED") {
      throw errors.conflict("This purchase order is closed or has not been approved for receiving");
    }
    return order;
  }

  private shipmentInvoice(order: PurchaseOrderView, id?: string | null) {
    if (!id) return undefined;
    const invoice = order.invoices.find((item) => item.id === id);
    if (!invoice) throw errors.validation("Select a purchase invoice linked to this order");
    if (!order.lines.some((line) => remainingToReceive(line, invoice) > 0)) {
      throw errors.conflict("This invoice has no quantities left to receive");
    }
    return invoice;
  }

  private matchEntries(
    entries: DeliveryEntry[],
    orderLines: PurchaseOrderView["lines"],
    invoice: PurchaseOrderView["invoices"][number] | undefined,
    today: string,
  ): InspectionLine[] {
    const expected = orderLines.filter((line) => remainingToReceive(line, invoice) > 0);
    const byNdc = new Map(expected.map((line) => [line.ndc, line]));
    const counts = new Map<string, number>();
    for (const entry of entries) {
      const date = new Date(`${entry.expiresOn}T00:00:00Z`);
      if (!entry.ndc.trim() || !entry.lotNumber.trim() || !Number.isSafeInteger(entry.physicalQuantity) || entry.physicalQuantity < 0
        || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== entry.expiresOn) {
        throw errors.validation("Enter a valid NDC, lot, expiration date and nonnegative physical count");
      }
      counts.set(entry.ndc, (counts.get(entry.ndc) ?? 0) + entry.physicalQuantity);
    }
    const lines = entries.map((entry): InspectionLine => {
      const ordered = byNdc.get(entry.ndc);
      const count = counts.get(entry.ndc);
      let discrepancyType: DiscrepancyType | null = null;
      if (!ordered) discrepancyType = "EXTRA_PRODUCT";
      else if (count === 0) discrepancyType = "MISSING_PRODUCT";
      else if (entry.physicalQuantity > 0 && !isSellable(entry.expiresOn, today)) discrepancyType = "EXPIRED_PRODUCT";
      else if (count !== remainingToReceive(ordered, invoice)) discrepancyType = "QUANTITY_DIFFERENCE";
      return { ...entry, id: newId(), productId: ordered?.productId ?? null, discrepancyType, keptQuantity: null };
    });
    for (const line of expected) {
      if (!counts.has(line.ndc)) {
        lines.push({ id: newId(), ndc: line.ndc, productId: line.productId, lotNumber: "", expiresOn: today,
          physicalQuantity: 0, discrepancyType: "MISSING_PRODUCT", keptQuantity: null });
      }
    }
    return lines;
  }

  private readLines(checkId: string): InspectionLine[] {
    return this.infra.db.prepare(
      `SELECT id, ndc, product_id AS productId, lot_number AS lotNumber, expiration_date AS expiresOn,
       physical_quantity AS physicalQuantity, discrepancy_type AS discrepancyType, kept_quantity AS keptQuantity
       FROM delivery_check_lines WHERE delivery_check_id = ? ORDER BY rowid`,
    ).all(checkId) as InspectionLine[];
  }

  private postReceipt(context: RequestContext, check: CheckRow, lines: InspectionLine[]): string | null {
    const kept = lines.filter((line) => (line.keptQuantity ?? 0) > 0);
    if (!kept.length) return null;
    const { db, clock } = this.infra;
    const storeId = contextPharmacy(context);
    const grnId = newId();
    const number = nextDocumentNumber(db, "grns");
    const at = clock.now().toISOString();
    db.prepare(
      `INSERT INTO grns (id, number, store_id, source, purchase_order_id, purchase_invoice_id, delivery_check_id, created_by, created_at)
       VALUES (?, ?, ?, 'DELIVERY', ?, ?, ?, ?, ?)`,
    ).run(grnId, number, storeId, check.purchaseOrderId, check.purchaseInvoiceId, check.id, context.actorId, at);
    const lookupListing = db.prepare("SELECT id FROM store_products WHERE store_id = ? AND product_id = ?");
    const lookupLot = db.prepare("SELECT id, expires_on FROM lots WHERE store_product_id = ? AND supplier_id = ? AND lot_number = ?");
    const insertLot = db.prepare(
      "INSERT INTO lots (id, store_product_id, supplier_id, lot_number, expires_on, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const insertLine = db.prepare(
      "INSERT INTO grn_lines (id, grn_id, product_id, lot_id, expiration_date, quantity) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const line of kept) {
      const listing = lookupListing.get(storeId, line.productId) as { id: string } | undefined;
      if (!listing) throw errors.conflict("An ordered product has no listing for this pharmacy");
      const lot = lookupLot.get(listing.id, check.supplierId, line.lotNumber) as { id: string; expires_on: string } | undefined;
      if (lot && lot.expires_on !== line.expiresOn) throw errors.conflict("This lot number already has a different expiration date");
      const lotId = lot?.id ?? newId();
      if (!lot) insertLot.run(lotId, listing.id, check.supplierId, line.lotNumber, line.expiresOn, at);
      insertLine.run(newId(), grnId, line.productId, lotId, line.expiresOn, line.keptQuantity);
    }
    matchPurchaseReceipts(db, check.purchaseOrderId);
    this.audit.record({ context, action: "GRN_CREATED", entityType: "grn", entityId: grnId,
      after: { number, deliveryCheckId: check.id, lines: kept } });
    return grnId;
  }

  private result(check: CheckRow, lines: InspectionLine[], grnId: string | null): DeliveryCheckResult {
    return {
      deliveryCheckId: check.id, result: check.result, grnId,
      discrepancies: lines.flatMap(({ ndc, lotNumber, discrepancyType }) =>
        discrepancyType ? [{ ndc, lotNumber, type: discrepancyType }] : []),
    };
  }
}
