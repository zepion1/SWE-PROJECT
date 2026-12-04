import type { Db } from "./connection";

interface OpenLine {
  id: string;
  productId: string;
  purchaseInvoiceId: string | null;
  remaining: number;
}

/** Reconcile newly available quantities inside the transaction that posts either document. */
export function matchPurchaseReceipts(db: Db, orderId: string): void {
  const invoices = db.prepare(
    `SELECT il.id, il.product_id AS productId, i.id AS purchaseInvoiceId,
            il.quantity - COALESCE((SELECT SUM(m.quantity) FROM purchase_invoice_receipt_matches m
              WHERE m.purchase_invoice_line_id = il.id), 0) AS remaining
     FROM purchase_invoices i JOIN purchase_invoice_lines il ON il.purchase_invoice_id = i.id
     WHERE i.purchase_order_id = ? AND remaining > 0
     ORDER BY i.created_at, i.rowid, il.rowid`,
  ).all(orderId) as OpenLine[];

  if (invoices.length === 0) return;
  const receipts = db.prepare(
    `SELECT gl.id, gl.product_id AS productId, g.purchase_invoice_id AS purchaseInvoiceId,
            gl.quantity - COALESCE((SELECT SUM(m.quantity) FROM purchase_invoice_receipt_matches m
              WHERE m.grn_line_id = gl.id), 0) AS remaining
     FROM grns g JOIN grn_lines gl ON gl.grn_id = g.id
     WHERE g.purchase_order_id = ? AND remaining > 0
     ORDER BY g.created_at, g.rowid, gl.rowid`,
  ).all(orderId) as OpenLine[];

  const byProduct = new Map<string, OpenLine[]>();
  for (const receipt of receipts) {
    const lines = byProduct.get(receipt.productId) ?? [];
    lines.push(receipt);
    byProduct.set(receipt.productId, lines);
  }
  const insert = db.prepare(
    "INSERT INTO purchase_invoice_receipt_matches (purchase_invoice_line_id, grn_line_id, quantity) VALUES (?, ?, ?)",
  );
  // Explicit shipment invoices take priority. Receipts with no invoice are allocated oldest-first.
  for (const invoice of invoices) {
    const available = byProduct.get(invoice.productId) ?? [];
    const candidates = [
      ...available.filter((receipt) => receipt.purchaseInvoiceId === invoice.purchaseInvoiceId),
      ...available.filter((receipt) => receipt.purchaseInvoiceId === null),
    ];
    for (const receipt of candidates) {
      if (invoice.remaining === 0) break;
      const quantity = Math.min(invoice.remaining, receipt.remaining);
      if (quantity === 0) continue;
      insert.run(invoice.id, receipt.id, quantity);
      invoice.remaining -= quantity;
      receipt.remaining -= quantity;
    }
  }
}
