/**
 * M03 Stock Receiving and Lot Registry (F5, F7; UC-01; Test Plan T03, D01, D02) · planned for Iteration 4
 * Subparts: DeliveryCheckValidator, PurchaseLineMatcher, GRNGenerator
 *
 * inspectDelivery compares each entered package (NDC, lot, expiration date,
 * physical count) with the purchase order and its linked purchase invoice:
 * - every entry matches                  -> delivery check CORRECT and one GRN at once (T03 C1)
 * - extra, missing or expired product, or a confirmed quantity difference
 *                                        -> delivery check INCORRECT with named discrepancies (T03 C2–C5)
 * confirmDelivery (Pharmacist / Manager) records the kept quantities and an
 * explanation, then generates one GRN for the kept, ordered, unexpired quantities.
 * The same idempotency key and payload return the original result and create no
 * second check or GRN (T03 C6). The order must belong to the context pharmacy and
 * be APPROVED, SENT or PARTIALLY_RECEIVED. Check, GRN, lots and audit commit together.
 */
import type { DeliveryCheckResult, DeliveryEntry } from "@pharma/shared";
import type { AuditPort } from "../../core/audit-port";
import { notImplemented } from "../../core/errors";
import type { RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";

export interface InspectDeliveryInput {
  purchaseOrderId: string;
  purchaseInvoiceId: string;
  entries: DeliveryEntry[];
}

export interface ConfirmDeliveryInput {
  kept: { deliveryCheckLineId: string; keptQuantity: number }[];
  explanation: string;
}

export class ReceivingService {
  constructor(
    private readonly infra: Infra,
    private readonly audit: AuditPort,
  ) {}

  /** Design M03: inspectDelivery(purchaseOrderId, purchaseInvoiceId, entries, technicianId, idempotencyKey). */
  inspectDelivery(context: RequestContext, input: InspectDeliveryInput, idempotencyKey: string): DeliveryCheckResult {
    throw notImplemented("M03 delivery inspection");
  }

  /** UC-01 completion of an incorrect delivery (Pharmacist / Manager). */
  confirmDelivery(context: RequestContext, deliveryCheckId: string, input: ConfirmDeliveryInput): DeliveryCheckResult {
    throw notImplemented("M03 delivery confirmation");
  }
}
