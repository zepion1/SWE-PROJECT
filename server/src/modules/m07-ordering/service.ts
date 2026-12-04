/**
 * M07 Suppliers and Purchase Orders (F12, F13, F14; UC-08; Test Plan T07, D09, D19)
 * Subparts: SupplierRepository, OrderStateMachine, PurchaseInvoiceService, SupplierAdapter
 *
 * - Transitions follow PURCHASE_ORDER_TRANSITIONS (@pharma/shared). Anything else is
 *   CONFLICT, including a repeated approval.
 * - Only an APPROVED order is sent (T07 C1, D09). The order ID is the idempotency key,
 *   so a retry after a failed or lost response never dispatches twice. A failed send
 *   leaves the order APPROVED and returns DEPENDENCY_UNAVAILABLE, so the manager can retry.
 * - Partial invoices bill ordered products within the remaining billable quantity.
 *   Receipt matching tracks accepted units and leaves stock unchanged. Unit-price
 *   differences are flagged and a duplicate supplier invoice number is CONFLICT.
 * - PARTIALLY_RECEIVED and RECEIVED are derived on read from the DELIVERY GRNs linked to
 *   the order (T07 C4, C5; D19). There is no "receive order" command.
 *
 * Iteration 3 defaults (open questions in TODO.md):
 * - a manager's rejection of a draft (UC-08 "Order rejected") is DRAFT -> CANCELED with a reason;
 * - a draft line without a price takes the supplier's unit cost (supplier_products).
 */
import {
  PURCHASE_ORDER_STATUSES,
  PURCHASE_ORDER_TRANSITIONS,
  type PurchaseInvoiceView,
  type PurchaseOrderStatus,
  type PurchaseOrderView,
  type SupplierView,
} from "@pharma/shared";
import type { AuditPort } from "../../core/audit-port";
import { errors } from "../../core/errors";
import { newId } from "../../core/ids";
import { contextPharmacy, type RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";
import { isUniqueViolation, writeTransaction } from "../../db/connection";
import { matchPurchaseReceipts } from "../../db/purchase-invoice-matching";
import { nextDocumentNumber } from "../../db/document-numbers";

export interface SupplierPrice {
  productId: string;
  unitCostCents: number;
}

export interface SupplierInput {
  name: string;
  contactName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  leadDays: number;
  minimumOrderCents: number;
  prices?: SupplierPrice[];
}

/** PATCH semantics: omitted fields keep their value; `prices`, when given, replaces the list. */
export type SupplierPatch = Partial<SupplierInput> & { active?: boolean };

export interface DraftOrderInput {
  supplierId: string;
  /** A line without unitPriceCents takes the supplier's unit cost for that product. */
  lines: { productId: string; quantity: number; unitPriceCents?: number; estimatedTaxCents?: number }[];
  sourceRecommendationId?: string;
}

export interface OrderFilter {
  status?: PurchaseOrderStatus;
}

export interface PurchaseInvoiceInput {
  number: string;
  invoiceDate: string;
  currency: string;
  /** Optional printed total; when given it must equal the sum of the lines. */
  totalCents?: number;
  lines: { productId: string; quantity: number; unitPriceCents: number; taxCents: number }[];
}

interface OrderRow {
  id: string;
  number: string;
  store_id: string;
  supplier_id: string;
  supplier_name: string;
  status: PurchaseOrderStatus;
  created_at: string;
  approved_at: string | null;
  sent_at: string | null;
  supplier_confirmation: string | null;
}

interface SupplierRow {
  id: string;
  name: string;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  lead_days: number;
  minimum_order_cents: number;
  active: number;
}

const ORDER_SELECT = `
  SELECT o.id, o.number, o.store_id, o.supplier_id, s.name AS supplier_name, o.status, o.created_at,
         o.approved_at, o.sent_at, o.supplier_confirmation
  FROM purchase_orders o JOIN suppliers s ON s.id = o.supplier_id`;

/** Invoices can be linked once the manager has approved the order (it may arrive before dispatch is confirmed). */
const INVOICEABLE: readonly PurchaseOrderStatus[] = ["APPROVED", "SENT", "PARTIALLY_RECEIVED", "RECEIVED", "CLOSED_FOR_RECEIVING"];

const MAX_LIST = 200;

function nonNegativeInteger(value: number, what: string): void {
  if (!Number.isInteger(value) || value < 0) throw errors.validation(`${what} must be a nonnegative whole number`);
}

function positiveInteger(value: number, what: string): void {
  if (!Number.isInteger(value) || value <= 0) throw errors.validation(`${what} must be a positive whole number`);
}

/** Empty strings from forms mean "no value". */
function optionalText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/**
 * F14: received quantity = sum of GRN lines linked to the order. Correction GRNs have no
 * order, so only DELIVERY GRNs count. DRAFT and CANCELED never derive a receipt status.
 */
export function deriveOrderStatus(
  stored: PurchaseOrderStatus,
  ordered: Map<string, number>,
  received: Map<string, number>,
): PurchaseOrderStatus {
  if (stored === "DRAFT" || stored === "CANCELED") return stored;
  const anyReceived = [...received.values()].some((q) => q > 0);
  if (!anyReceived) return stored;
  const complete = [...ordered].every(([productId, qty]) => (received.get(productId) ?? 0) >= qty);
  return complete ? "RECEIVED" : "PARTIALLY_RECEIVED";
}

export class OrderingService {
  constructor(
    private readonly infra: Infra,
    private readonly audit: AuditPort,
  ) {}

  // ---- Suppliers (F12) --------------------------------------------------------

  /** Suppliers are shared by all pharmacies. Active first, then by name. */
  listSuppliers(_context: RequestContext): SupplierView[] {
    const rows = this.infra.db.prepare("SELECT * FROM suppliers ORDER BY active DESC, name COLLATE NOCASE, id").all() as SupplierRow[];
    return rows.map((row) => this.toSupplierView(row));
  }

  createSupplier(context: RequestContext, input: SupplierInput): SupplierView {
    const values = this.validateSupplier(input);
    const prices = input.prices ?? [];
    this.validatePrices(prices);
    const { db } = this.infra;
    return writeTransaction(db, () => {
      const id = newId();
      db.prepare(
        `INSERT INTO suppliers (id, name, contact_name, contact_email, contact_phone, lead_days, minimum_order_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, values.name, values.contactName, values.contactEmail, values.contactPhone, values.leadDays, values.minimumOrderCents);
      this.replacePrices(id, prices);
      const view = this.getSupplier(id);
      this.audit.record({ context, action: "SUPPLIER_CREATED", entityType: "supplier", entityId: id, after: view });
      return view;
    });
  }

  updateSupplier(context: RequestContext, supplierId: string, patch: SupplierPatch): SupplierView {
    const { db } = this.infra;
    return writeTransaction(db, () => {
      const before = this.getSupplier(supplierId);
      const values = this.validateSupplier({
        name: patch.name ?? before.name,
        contactName: patch.contactName === undefined ? before.contactName : patch.contactName,
        contactEmail: patch.contactEmail === undefined ? before.contactEmail : patch.contactEmail,
        contactPhone: patch.contactPhone === undefined ? before.contactPhone : patch.contactPhone,
        leadDays: patch.leadDays ?? before.leadDays,
        minimumOrderCents: patch.minimumOrderCents ?? before.minimumOrderCents,
      });
      if (patch.prices) this.validatePrices(patch.prices);
      const active = patch.active ?? before.active;
      db.prepare(
        `UPDATE suppliers SET name = ?, contact_name = ?, contact_email = ?, contact_phone = ?, lead_days = ?,
           minimum_order_cents = ?, active = ? WHERE id = ?`,
      ).run(
        values.name,
        values.contactName,
        values.contactEmail,
        values.contactPhone,
        values.leadDays,
        values.minimumOrderCents,
        active ? 1 : 0,
        supplierId,
      );
      if (patch.prices) this.replacePrices(supplierId, patch.prices);
      const after = this.getSupplier(supplierId);
      this.audit.record({ context, action: "SUPPLIER_UPDATED", entityType: "supplier", entityId: supplierId, before, after });
      return after;
    });
  }

  private getSupplier(supplierId: string): SupplierView {
    const row = this.infra.db.prepare("SELECT * FROM suppliers WHERE id = ?").get(supplierId) as SupplierRow | undefined;
    if (!row) throw errors.notFound("Supplier");
    return this.toSupplierView(row);
  }

  private toSupplierView(row: SupplierRow): SupplierView {
    const prices = this.infra.db
      .prepare("SELECT product_id AS productId, unit_cost_cents AS unitCostCents FROM supplier_products WHERE supplier_id = ? ORDER BY product_id")
      .all(row.id) as SupplierView["prices"];
    return {
      id: row.id,
      name: row.name,
      contactName: row.contact_name,
      contactEmail: row.contact_email,
      contactPhone: row.contact_phone,
      leadDays: row.lead_days,
      minimumOrderCents: row.minimum_order_cents,
      active: row.active === 1,
      prices,
    };
  }

  private validateSupplier(input: SupplierInput) {
    const name = input.name?.trim();
    if (!name) throw errors.validation("Supplier name is required");
    nonNegativeInteger(input.leadDays, "Lead time (days)");
    nonNegativeInteger(input.minimumOrderCents, "Minimum order");
    const contactEmail = optionalText(input.contactEmail);
    if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) throw errors.validation("Supplier contact email is not valid");
    return {
      name,
      contactName: optionalText(input.contactName),
      contactEmail,
      contactPhone: optionalText(input.contactPhone),
      leadDays: input.leadDays,
      minimumOrderCents: input.minimumOrderCents,
    };
  }

  private validatePrices(prices: SupplierPrice[]): void {
    const seen = new Set<string>();
    const exists = this.infra.db.prepare("SELECT 1 FROM products WHERE id = ?");
    for (const p of prices) {
      if (seen.has(p.productId)) throw errors.validation("Each product can have only one supplier price", { productId: p.productId });
      seen.add(p.productId);
      nonNegativeInteger(p.unitCostCents, "Supplier unit cost");
      if (!exists.get(p.productId)) throw errors.validation(`Unknown product ${p.productId}`, { productId: p.productId });
    }
  }

  private replacePrices(supplierId: string, prices: SupplierPrice[]): void {
    const { db } = this.infra;
    db.prepare("DELETE FROM supplier_products WHERE supplier_id = ?").run(supplierId);
    const insert = db.prepare("INSERT INTO supplier_products (id, supplier_id, product_id, unit_cost_cents) VALUES (?, ?, ?, ?)");
    for (const p of prices) insert.run(newId(), supplierId, p.productId, p.unitCostCents);
  }

  // ---- Purchase orders (F13, F14; UC-08) ----------------------------------------

  /** The context pharmacy's orders, newest first. `status` filters on the derived status. */
  listOrders(context: RequestContext, filter: OrderFilter = {}): PurchaseOrderView[] {
    const storeId = contextPharmacy(context);
    if (filter.status && !PURCHASE_ORDER_STATUSES.includes(filter.status)) throw errors.validation("Unknown order status");
    const rows = this.infra.db
      .prepare(`${ORDER_SELECT} WHERE o.store_id = ? ORDER BY o.created_at DESC, o.number DESC`)
      .all(storeId) as OrderRow[];
    const views = rows.map((row) => this.toOrderView(row));
    return (filter.status ? views.filter((v) => v.status === filter.status) : views).slice(0, MAX_LIST);
  }

  cancelRemainder(context: RequestContext, orderId: string, supplierReference: string): PurchaseOrderView {
    const storeId = contextPharmacy(context);
    if (context.role !== "PHARMACIST_MANAGER") throw errors.forbidden();
    const reference = supplierReference.trim();
    if (!reference || reference.length > 200) throw errors.validation("Enter a supplier reference");
    const { db, clock } = this.infra;
    return writeTransaction(db, () => {
      const order = this.toOrderView(this.orderRow(storeId, orderId));
      if (order.status === "CLOSED_FOR_RECEIVING") {
        const saved = db.prepare("SELECT supplier_reference FROM purchase_order_cancellations WHERE order_id = ?")
          .get(orderId) as { supplier_reference: string };
        if (saved.supplier_reference === reference) return order;
      }
      this.requireTransition(order.status, "CLOSED_FOR_RECEIVING");
      db.prepare("INSERT INTO purchase_order_cancellations VALUES (?, ?, ?, ?)")
        .run(orderId, reference, context.actorId, clock.now().toISOString());
      const insert = db.prepare("INSERT INTO purchase_order_cancellation_lines VALUES (?, ?, ?)");
      const canceled = [];
      for (const line of order.lines) {
        const quantity = line.quantity - line.receivedQuantity;
        if (quantity > 0) {
          insert.run(orderId, line.productId, quantity);
          canceled.push({ productId: line.productId, quantity });
        }
      }
      this.audit.record({ context, action: "ORDER_REMAINDER_CANCELED", entityType: "purchase_order", entityId: orderId,
        before: { status: order.status }, after: { status: "CLOSED_FOR_RECEIVING", supplierReference: reference, canceled } });
      return this.toOrderView(this.orderRow(storeId, orderId));
    });
  }

  /** Another pharmacy's order is NOT_FOUND, so IDs can't be probed across pharmacies. */
  getOrder(context: RequestContext, orderId: string): PurchaseOrderView {
    return this.toOrderView(this.orderRow(contextPharmacy(context), orderId));
  }

  /** Design M07: draftOrder(lines) -> PurchaseOrder (DRAFT) for the context pharmacy. Also called by M08. */
  draftOrder(context: RequestContext, input: DraftOrderInput): PurchaseOrderView {
    const storeId = contextPharmacy(context);
    if (input.lines.length === 0) throw errors.validation("An order needs at least one line");
    const seen = new Set<string>();
    for (const line of input.lines) {
      positiveInteger(line.quantity, "Order quantity");
      if (line.unitPriceCents !== undefined) nonNegativeInteger(line.unitPriceCents, "Unit price");
      nonNegativeInteger(line.estimatedTaxCents ?? 0, "Estimated tax");
      if (seen.has(line.productId)) throw errors.validation("Each product can appear only once on an order", { productId: line.productId });
      seen.add(line.productId);
    }

    const { db, clock } = this.infra;
    return writeTransaction(db, () => {
      const supplier = db.prepare("SELECT active FROM suppliers WHERE id = ?").get(input.supplierId) as { active: number } | undefined;
      if (!supplier) throw errors.validation("Unknown supplier", { supplierId: input.supplierId });
      if (!supplier.active) throw errors.validation("This supplier is inactive", { supplierId: input.supplierId });

      const listing = db.prepare(
        `SELECT sp.active AS listed, p.active AS active FROM store_products sp
         JOIN products p ON p.id = sp.product_id WHERE sp.store_id = ? AND sp.product_id = ?`,
      );
      const supplierCost = db.prepare("SELECT unit_cost_cents FROM supplier_products WHERE supplier_id = ? AND product_id = ?");
      const lines = input.lines.map((line) => {
        const l = listing.get(storeId, line.productId) as { listed: number; active: number } | undefined;
        if (!l || !l.listed || !l.active) {
          throw errors.validation(`Product ${line.productId} is not an active product at this pharmacy`, { productId: line.productId });
        }
        let unitPriceCents = line.unitPriceCents;
        if (unitPriceCents === undefined) {
          const cost = supplierCost.get(input.supplierId, line.productId) as { unit_cost_cents: number } | undefined;
          if (!cost) throw errors.validation(`No supplier price for ${line.productId}; enter a unit price`, { productId: line.productId });
          unitPriceCents = cost.unit_cost_cents;
        }
        return { productId: line.productId, quantity: line.quantity, unitPriceCents, estimatedTaxCents: line.estimatedTaxCents ?? 0 };
      });

      const id = newId();
      const number = nextDocumentNumber(db, "purchase_orders");
      db.prepare(
        `INSERT INTO purchase_orders (id, number, store_id, supplier_id, status, source_recommendation_id, created_by, created_at)
         VALUES (?, ?, ?, ?, 'DRAFT', ?, ?, ?)`,
      ).run(
        id,
        number,
        storeId,
        input.supplierId,
        input.sourceRecommendationId ?? null,
        context.actorType === "USER" ? context.actorId : null, // NULL when drafted by the worker (M08)
        clock.now().toISOString(),
      );
      const insertLine = db.prepare(
        "INSERT INTO purchase_order_lines (id, order_id, product_id, qty, unit_price_cents, estimated_tax_cents) VALUES (?, ?, ?, ?, ?, ?)",
      );
      for (const l of lines) insertLine.run(newId(), id, l.productId, l.quantity, l.unitPriceCents, l.estimatedTaxCents);

      const view = this.getOrder(context, id);
      this.audit.record({ context, action: "ORDER_DRAFTED", entityType: "purchase_order", entityId: id, after: { number, supplierId: input.supplierId, lines } });
      return view;
    });
  }

  /** Design M07: approveOrder(id, user) -> PurchaseOrder. */
  approveOrder(context: RequestContext, orderId: string): PurchaseOrderView {
    const storeId = contextPharmacy(context);
    const { db, clock } = this.infra;
    return writeTransaction(db, () => {
      const row = this.orderRow(storeId, orderId);
      this.requireTransition(row.status, "APPROVED");
      const now = clock.now().toISOString();
      db.prepare("UPDATE purchase_orders SET status = 'APPROVED', approved_by = ?, approved_at = ? WHERE id = ?").run(
        context.actorType === "USER" ? context.actorId : null,
        now,
        orderId,
      );
      this.audit.record({
        context,
        action: "ORDER_APPROVED",
        entityType: "purchase_order",
        entityId: orderId,
        before: { status: row.status },
        after: { status: "APPROVED" },
      });
      return this.getOrder(context, orderId);
    });
  }

  /** UC-08 "Order rejected": the manager rejects a draft; nothing is sent to the supplier. */
  rejectOrder(context: RequestContext, orderId: string, input: { reason: string }): PurchaseOrderView {
    const storeId = contextPharmacy(context);
    const reason = input.reason?.trim();
    if (!reason) throw errors.validation("Give a reason for rejecting the order");
    const { db } = this.infra;
    return writeTransaction(db, () => {
      const row = this.orderRow(storeId, orderId);
      this.requireTransition(row.status, "CANCELED");
      db.prepare("UPDATE purchase_orders SET status = 'CANCELED' WHERE id = ?").run(orderId);
      this.audit.record({
        context,
        action: "ORDER_REJECTED",
        entityType: "purchase_order",
        entityId: orderId,
        before: { status: row.status },
        after: { status: "CANCELED", reason },
      });
      return this.getOrder(context, orderId);
    });
  }

  /**
   * Design M07: sendOrder(id) -> DispatchResult. The adapter call happens outside the
   * database transaction (no lock is held during network I/O). The status is checked again
   * before it is set, so two concurrent sends record SENT once; the idempotency key makes
   * the supplier ignore the second dispatch.
   */
  async sendOrder(context: RequestContext, orderId: string): Promise<PurchaseOrderView> {
    const storeId = contextPharmacy(context);
    const { db, clock, adapters } = this.infra;
    const row = this.orderRow(storeId, orderId);
    this.requireTransition(row.status, "SENT"); // T07 C1, D09: the adapter is not called

    const supplier = this.getSupplier(row.supplier_id);
    if (!supplier.contactEmail && !supplier.contactPhone) {
      throw errors.validation("The supplier has no contact email or phone; add one before sending", { supplierId: supplier.id });
    }
    const lines = db
      .prepare(`SELECT product_id AS productId, qty, unit_price_cents AS unitPriceCents,
                       estimated_tax_cents AS estimatedTaxCents FROM purchase_order_lines WHERE order_id = ? ORDER BY rowid`)
      .all(orderId) as Parameters<typeof adapters.supplier.sendOrder>[0]["lines"];

    let confirmationId: string;
    try {
      ({ confirmationId } = await adapters.supplier.sendOrder({ orderId, supplierId: row.supplier_id, lines, idempotencyKey: orderId }));
    } catch {
      writeTransaction(db, () =>
        this.audit.record({ context, action: "ORDER_SEND_FAILED", entityType: "purchase_order", entityId: orderId, after: { status: row.status } }),
      );
      throw errors.dependencyUnavailable("The supplier system");
    }

    return writeTransaction(db, () => {
      const current = this.orderRow(storeId, orderId);
      if (current.status === "APPROVED") {
        db.prepare("UPDATE purchase_orders SET status = 'SENT', supplier_confirmation = ?, sent_at = ? WHERE id = ?").run(
          confirmationId,
          clock.now().toISOString(),
          orderId,
        );
        this.audit.record({
          context,
          action: "ORDER_SENT",
          entityType: "purchase_order",
          entityId: orderId,
          before: { status: "APPROVED" },
          after: { status: "SENT", supplierConfirmation: confirmationId },
        });
      }
      return this.getOrder(context, orderId);
    });
  }

  // ---- Purchase invoices (F14) ---------------------------------------------------

  /** Design M07: recordPurchaseInvoice(orderId, invoice) -> PurchaseInvoice. Never changes stock. */
  recordPurchaseInvoice(context: RequestContext, orderId: string, input: PurchaseInvoiceInput): PurchaseInvoiceView {
    const storeId = contextPharmacy(context);
    const number = input.number?.trim();
    if (!number) throw errors.validation("The supplier invoice number is required");
    if (!isIsoDate(input.invoiceDate)) throw errors.validation("invoiceDate must be a date (YYYY-MM-DD)");
    const currency = input.currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw errors.validation("currency must be a 3-letter code, e.g. USD");
    if (input.lines.length === 0) throw errors.validation("An invoice needs at least one line");
    for (const line of input.lines) {
      positiveInteger(line.quantity, "Invoice quantity");
      nonNegativeInteger(line.unitPriceCents, "Invoice unit price");
      nonNegativeInteger(line.taxCents, "Invoice tax");
    }
    const subtotalCents = input.lines.reduce((sum, l) => sum + l.quantity * l.unitPriceCents, 0);
    const taxCents = input.lines.reduce((sum, l) => sum + l.taxCents, 0);
    const totalCents = subtotalCents + taxCents;
    if (input.totalCents !== undefined && input.totalCents !== totalCents) {
      throw errors.validation("The invoice total does not equal the sum of its lines", { totalCents: input.totalCents, linesTotalCents: totalCents });
    }

    const { db, clock } = this.infra;
    return writeTransaction(db, () => {
      const order = this.toOrderView(this.orderRow(storeId, orderId));
      if (!INVOICEABLE.includes(order.status)) {
        throw errors.conflict(`A purchase invoice can't be linked to a ${order.status} order`, { status: order.status });
      }
      const duplicate = db.prepare("SELECT id FROM purchase_invoices WHERE supplier_id = ? AND number = ?")
        .get(order.supplierId, number);
      if (duplicate) throw errors.conflict(`Invoice ${number} from this supplier was already recorded`, { number });
      this.requireMatchingLines(order, input.lines);

      const ordered = new Map(order.lines.map((l) => [l.productId, l.unitPriceCents]));
      const priceDifferences = input.lines
        .filter((l) => ordered.get(l.productId) !== l.unitPriceCents)
        .map((l) => ({ productId: l.productId, orderedUnitPriceCents: ordered.get(l.productId)!, invoicedUnitPriceCents: l.unitPriceCents }));

      const id = newId();
      try {
        db.prepare(
          `INSERT INTO purchase_invoices
             (id, number, supplier_id, purchase_order_id, invoice_date, currency, subtotal_cents, tax_cents, total_cents, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(id, number, order.supplierId, orderId, input.invoiceDate, currency, subtotalCents, taxCents, totalCents, context.actorId, clock.now().toISOString());
      } catch (err) {
        if (isUniqueViolation(err)) throw errors.conflict(`Invoice ${number} from this supplier was already recorded`, { number });
        throw err;
      }
      const insertLine = db.prepare(
        `INSERT INTO purchase_invoice_lines (id, purchase_invoice_id, product_id, quantity, unit_price_cents, tax_cents, line_total_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const l of input.lines) {
        insertLine.run(newId(), id, l.productId, l.quantity, l.unitPriceCents, l.taxCents, l.quantity * l.unitPriceCents + l.taxCents);
      }

      matchPurchaseReceipts(db, orderId);
      const view: PurchaseInvoiceView = {
        id,
        number,
        purchaseOrderId: orderId,
        supplierId: order.supplierId,
        invoiceDate: input.invoiceDate,
        currency,
        subtotalCents,
        taxCents,
        totalCents,
        priceDifferences,
      };
      this.audit.record({ context, action: "PURCHASE_INVOICE_RECORDED", entityType: "purchase_invoice", entityId: id, after: view });
      return view;
    });
  }

  private requireMatchingLines(order: PurchaseOrderView, lines: PurchaseInvoiceInput["lines"]): void {
    const ordered = new Map(order.lines.map((line) => [line.productId, line]));
    const seen = new Set<string>();
    for (const line of lines) {
      const poLine = ordered.get(line.productId);
      if (!poLine) throw errors.validation("The invoice contains a product absent from the purchase order", { productId: line.productId });
      if (seen.has(line.productId)) throw errors.validation("List each product only once per invoice", { productId: line.productId });
      seen.add(line.productId);
      const available = Math.max(0, poLine.quantity - (poLine.canceledQuantity ?? 0) - poLine.invoicedQuantity);
      if (line.quantity > available) {
        throw errors.validation("The invoice exceeds the quantity still available to bill", {
          productId: line.productId, availableQuantity: available, invoicedQuantity: line.quantity,
        });
      }
    }
  }

  // ---- Shared helpers --------------------------------------------------------------

  private orderRow(storeId: string, orderId: string): OrderRow {
    const row = this.infra.db.prepare(`${ORDER_SELECT} WHERE o.id = ? AND o.store_id = ?`).get(orderId, storeId) as OrderRow | undefined;
    if (!row) throw errors.notFound("Purchase order");
    return row;
  }

  private requireTransition(from: PurchaseOrderStatus, to: PurchaseOrderStatus): void {
    if (!PURCHASE_ORDER_TRANSITIONS[from].includes(to)) {
      throw errors.conflict(`A ${from} order can't become ${to}`, { from, to });
    }
  }

  private toOrderView(row: OrderRow): PurchaseOrderView {
    const { db } = this.infra;
    const lines = db
      .prepare(
        `SELECT l.product_id AS productId, p.ndc, coalesce(p.brand_name, p.generic_name) || ' ' || p.strength AS productName,
                l.qty AS quantity, l.unit_price_cents AS unitPriceCents, l.estimated_tax_cents AS estimatedTaxCents
         FROM purchase_order_lines l JOIN products p ON p.id = l.product_id
         WHERE l.order_id = ? ORDER BY l.rowid`,
      )
      .all(row.id) as Omit<PurchaseOrderView["lines"][number], "receivedQuantity" | "invoicedQuantity">[];
    const receivedRows = db
      .prepare(
        `SELECT gl.product_id AS productId, SUM(gl.quantity) AS quantity
         FROM grn_lines gl JOIN grns g ON g.id = gl.grn_id
         WHERE g.purchase_order_id = ? GROUP BY gl.product_id`,
      )
      .all(row.id) as { productId: string; quantity: number }[];
    const received = new Map(receivedRows.map((r) => [r.productId, r.quantity]));
    const canceledRows = db.prepare("SELECT product_id AS productId, quantity FROM purchase_order_cancellation_lines WHERE order_id = ?")
      .all(row.id) as { productId: string; quantity: number }[];
    const canceled = new Map(canceledRows.map((line) => [line.productId, line.quantity]));
    const ordered = new Map<string, number>();
    for (const l of lines) ordered.set(l.productId, (ordered.get(l.productId) ?? 0) + l.quantity);
    const invoiceHeaders = db.prepare(
      `SELECT id, number, invoice_date AS invoiceDate, currency, subtotal_cents AS subtotalCents,
              tax_cents AS taxCents, total_cents AS totalCents
       FROM purchase_invoices WHERE purchase_order_id = ? ORDER BY created_at, rowid`,
    ).all(row.id) as Omit<PurchaseOrderView["invoices"][number], "lines">[];
    const invoiceLines = db.prepare(
      `SELECT product_id AS productId, quantity, unit_price_cents AS unitPriceCents, tax_cents AS taxCents,
              line_total_cents AS totalCents, COALESCE((SELECT SUM(m.quantity) FROM purchase_invoice_receipt_matches m
                WHERE m.purchase_invoice_line_id = purchase_invoice_lines.id), 0) AS matchedQuantity
       FROM purchase_invoice_lines WHERE purchase_invoice_id = ? ORDER BY rowid`,
    );
    const invoices = invoiceHeaders.map((invoice) => ({
      ...invoice,
      lines: invoiceLines.all(invoice.id) as PurchaseOrderView["invoices"][number]["lines"],
    }));
    const invoiced = new Map<string, number>();
    for (const invoice of invoices) {
      for (const line of invoice.lines) invoiced.set(line.productId, (invoiced.get(line.productId) ?? 0) + line.quantity);
    }
    const subtotalCents = lines.reduce((sum, line) => sum + line.quantity * line.unitPriceCents, 0);
    const estimatedTaxCents = lines.reduce((sum, line) => sum + line.estimatedTaxCents, 0);

    return {
      id: row.id,
      number: row.number,
      storeId: row.store_id,
      supplierId: row.supplier_id,
      supplierName: row.supplier_name,
      status: canceled.size ? "CLOSED_FOR_RECEIVING" : deriveOrderStatus(row.status, ordered, received),
      createdAt: row.created_at,
      approvedAt: row.approved_at,
      sentAt: row.sent_at,
      supplierConfirmation: row.supplier_confirmation,
      subtotalCents,
      estimatedTaxCents,
      totalCents: subtotalCents + estimatedTaxCents,
      lines: lines.map((l) => ({
        ...l,
        receivedQuantity: received.get(l.productId) ?? 0,
        invoicedQuantity: invoiced.get(l.productId) ?? 0,
        ...(canceled.size ? { canceledQuantity: canceled.get(l.productId) ?? 0 } : {}),
      })),
      invoices,
    };
  }
}
