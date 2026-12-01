/**
 * M07 Suppliers and Purchase Orders (F12, F13, F14; UC-04, UC-08; Test Plan T07, D09, D19) · planned for Iteration 3
 * Subparts: SupplierRepository, OrderStateMachine, PurchaseInvoiceService, SupplierAdapter
 *
 * - Transitions follow PURCHASE_ORDER_TRANSITIONS (@pharma/shared); anything else is CONFLICT.
 * - Only an APPROVED order is sent (T07 C1, D09). Sending uses the order ID as the
 *   idempotency key, so a retry never dispatches twice.
 * - A purchase invoice references its order and supplier. A duplicate supplier
 *   invoice number, or lines that don't match the order, are rejected (T07 C3).
 *   Invoices never change stock.
 * - PARTIALLY_RECEIVED and RECEIVED come from the total of the order's linked GRNs
 *   (T07 C4, C5). There is no "receive order" command.
 */
import type { PurchaseOrderView } from "@pharma/shared";
import type { AuditPort } from "../../core/audit-port";
import { notImplemented } from "../../core/errors";
import type { RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";

export interface SupplierInput {
  name: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  leadDays: number;
  minimumOrderCents: number;
}

export interface SupplierView extends SupplierInput {
  id: string;
  active: boolean;
}

export interface DraftOrderInput {
  supplierId: string;
  lines: { productId: string; quantity: number; unitPriceCents: number }[];
  sourceRecommendationId?: string;
}

export interface PurchaseInvoiceInput {
  number: string;
  invoiceDate: string;
  currency: string;
  lines: { productId: string; quantity: number; unitPriceCents: number; taxCents: number }[];
}

export class OrderingService {
  constructor(
    private readonly infra: Infra,
    private readonly audit: AuditPort,
  ) {}

  listSuppliers(context: RequestContext): SupplierView[] {
    throw notImplemented("M07 list suppliers");
  }

  createSupplier(context: RequestContext, input: SupplierInput): SupplierView {
    throw notImplemented("M07 create supplier");
  }

  /** Design M07: draftOrder(lines) -> PurchaseOrder (DRAFT) for the context pharmacy. Also called by M08. */
  draftOrder(context: RequestContext, input: DraftOrderInput): PurchaseOrderView {
    throw notImplemented("M07 draft order");
  }

  /** Design M07: approveOrder(id, user) -> PurchaseOrder. */
  approveOrder(context: RequestContext, orderId: string): PurchaseOrderView {
    throw notImplemented("M07 approve order");
  }

  /** Design M07: sendOrder(id) -> DispatchResult. */
  async sendOrder(context: RequestContext, orderId: string): Promise<PurchaseOrderView> {
    throw notImplemented("M07 send order");
  }

  /** Design M07: recordPurchaseInvoice(orderId, invoice) -> PurchaseInvoice. */
  recordPurchaseInvoice(context: RequestContext, orderId: string, input: PurchaseInvoiceInput): { purchaseInvoiceId: string } {
    throw notImplemented("M07 record purchase invoice");
  }
}
