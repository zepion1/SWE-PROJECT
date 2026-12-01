import type { Db } from "./connection";

/**
 * Human-readable document numbers: PREFIX-000001, PREFIX-000002, ...
 *
 * Iteration 3 default (the format is an open question in TODO.md): one sequence per
 * document type, shared by all pharmacies. Call inside the write transaction that
 * inserts the document. SQLite serializes writers, so the next number can't be
 * taken twice; each table's UNIQUE(number) is the backstop.
 */
export const DOCUMENT_PREFIXES = {
  grns: "GRN",
  gins: "GIN",
  sales_invoices: "SI",
  purchase_orders: "PO",
} as const;

export type NumberedTable = keyof typeof DOCUMENT_PREFIXES;

export function nextDocumentNumber(db: Db, table: NumberedTable): string {
  const prefix = DOCUMENT_PREFIXES[table];
  // Only numbers in this format count; seed documents (e.g. GRN-SEED-1) are ignored.
  const row = db
    .prepare(
      `SELECT MAX(CAST(substr(number, ${prefix.length + 2}) AS INTEGER)) AS n
       FROM ${table} WHERE number GLOB '${prefix}-[0-9][0-9][0-9][0-9][0-9][0-9]'`,
    )
    .get() as { n: number | null };
  return `${prefix}-${String((row.n ?? 0) + 1).padStart(6, "0")}`;
}
