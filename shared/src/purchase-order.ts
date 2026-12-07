import type { PurchaseOrderView } from "./dto";

export function remainingToReceive(
  line: PurchaseOrderView["lines"][number],
  invoice?: PurchaseOrderView["invoices"][number],
): number {
  const outstanding = Math.max(0, line.quantity - line.receivedQuantity - (line.canceledQuantity ?? 0));
  if (!invoice) return outstanding;
  const billed = invoice.lines.find((invoiceLine) => invoiceLine.productId === line.productId);
  return billed ? Math.min(outstanding, Math.max(0, billed.quantity - billed.matchedQuantity)) : 0;
}
