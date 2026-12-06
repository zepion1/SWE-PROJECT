import type { MovementDetail, MovementKind, MovementSummary, Page, SaleDetail, SaleSummary } from "@pharma/shared";
import { errors } from "../../core/errors";
import { decodeCursor, encodeCursor, escapeLike } from "../../core/pagination";
import { contextPharmacy, type RequestContext } from "../../core/request-context";
import type { Db } from "../../db/connection";

type ListFilter = { limit: number; cursor?: string; q?: string };
const PRODUCT_LABEL = "COALESCE(p.brand_name, p.generic_name) || ' ' || p.strength AS product";
const SALE_SELECT = `
  SELECT i.id, i.number, s.sold_at AS soldAt, i.total_cents AS totalCents
  FROM sales_invoices i JOIN sales_events s ON s.id = i.sales_event_id`;

function pageOf<T>(rows: T[], limit: number, offset: number): Page<T> {
  return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? encodeCursor(offset + limit) : null };
}

export function listSales(db: Db, context: RequestContext, filter: ListFilter): Page<SaleSummary> {
  const offset = decodeCursor(filter.cursor);
  const rows = db.prepare(`
    ${SALE_SELECT}
    WHERE i.store_id = ? AND i.number LIKE ? ESCAPE '\\'
    ORDER BY s.sold_at DESC, i.id DESC LIMIT ? OFFSET ?
  `).all(contextPharmacy(context), `%${escapeLike(filter.q ?? "")}%`, filter.limit + 1, offset) as SaleSummary[];
  return pageOf(rows, filter.limit, offset);
}

export function getSale(db: Db, context: RequestContext, id: string): SaleDetail {
  const sale = db.prepare(`
    SELECT s.id, s.number, e.sold_at AS soldAt, s.total_cents AS totalCents,
      s.subtotal_cents AS subtotalCents, s.tax_cents AS taxCents, g.id AS ginId, g.number AS ginNumber
    FROM sales_invoices s JOIN sales_events e ON e.id = s.sales_event_id
    LEFT JOIN gins g ON g.sales_invoice_id = s.id AND g.store_id = s.store_id
    WHERE s.id = ? AND s.store_id = ?
  `).get(id, contextPharmacy(context)) as Omit<SaleDetail, "lines"> | undefined;
  if (!sale) throw errors.notFound("Sale");
  const lines = db.prepare(`
    SELECT l.id, ${PRODUCT_LABEL}, p.ndc, l.quantity,
      l.unit_price_cents AS unitPriceCents, l.tax_cents AS taxCents, l.line_total_cents AS totalCents
    FROM sales_invoice_lines l JOIN products p ON p.id = l.product_id
    WHERE l.sales_invoice_id = ? ORDER BY l.rowid
  `).all(id) as SaleDetail["lines"];
  return { ...sale, lines };
}

export function listMovements(db: Db, context: RequestContext, filter: ListFilter & { kind?: MovementKind }): Page<MovementSummary> {
  const storeId = contextPharmacy(context);
  const offset = decodeCursor(filter.cursor);
  const rows = db.prepare(`
    SELECT id, kind, number, source, createdAt FROM (
      SELECT id, 'GRN' AS kind, number, source, created_at AS createdAt FROM grns WHERE store_id = ?
      UNION ALL
      SELECT id, 'GIN', number, source, created_at FROM gins WHERE store_id = ?
    ) WHERE (? IS NULL OR kind = ?) AND number LIKE ? ESCAPE '\\'
    ORDER BY createdAt DESC, kind, id DESC LIMIT ? OFFSET ?
  `).all(storeId, storeId, filter.kind ?? null, filter.kind ?? null,
    `%${escapeLike(filter.q ?? "")}%`, filter.limit + 1, offset) as MovementSummary[];
  return pageOf(rows, filter.limit, offset);
}

export function getMovement(db: Db, context: RequestContext, kind: MovementKind, id: string): MovementDetail {
  const storeId = contextPharmacy(context);
  const received = kind === "GRN";
  const ref = received ? "grn" : "gin";
  const references = received
    ? "NULL AS invoiceId, NULL AS invoiceNumber, po.id AS orderId, po.number AS orderNumber"
    : "i.id AS invoiceId, i.number AS invoiceNumber, NULL AS orderId, NULL AS orderNumber";
  const joins = received
    ? "LEFT JOIN purchase_orders po ON po.id = n.purchase_order_id AND po.store_id = n.store_id LEFT JOIN adjustment_requests a ON a.id = n.adjustment_request_id"
    : "LEFT JOIN sales_invoices i ON i.id = n.sales_invoice_id AND i.store_id = n.store_id";
  const reason = received ? "a.explanation" : "n.reason";
  const note = db.prepare(`
    SELECT n.id, n.number, n.source, n.created_at AS createdAt, COALESCE(u.display_name, n.created_by) AS createdBy,
      ${reason} AS reason, ${references}
    FROM ${ref}s n ${joins} LEFT JOIN users u ON u.id = n.created_by
    WHERE n.id = ? AND n.store_id = ?
  `).get(id, storeId) as Omit<MovementDetail, "kind" | "lines"> | undefined;
  if (!note) throw errors.notFound(kind);
  const lines = db.prepare(`
    SELECT l.id, ${PRODUCT_LABEL}, p.ndc, lot.lot_number AS lotNumber,
      ${received ? "l.expiration_date" : "lot.expires_on"} AS expiresOn, l.quantity
    FROM ${ref}_lines l JOIN products p ON p.id = l.product_id JOIN lots lot ON lot.id = l.lot_id
    WHERE l.${ref}_id = ? ORDER BY l.rowid
  `).all(id) as MovementDetail["lines"];
  return { ...note, kind, lines };
}
