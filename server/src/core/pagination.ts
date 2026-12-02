import { errors } from "./errors";

/** Opaque pagination cursor (Design §4: cursor or bounded page; default 25, max 100). */
export function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset })).toString("base64url");
}

export function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  try {
    const { o } = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { o: unknown };
    if (typeof o === "number" && Number.isInteger(o) && o >= 0) return o;
  } catch {
    // fall through
  }
  throw errors.validation("Invalid cursor");
}

/** Escape LIKE wildcards so user input matches literally (use with ESCAPE '\\'). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * SQL that matches products by brand, generic name or NDC (with or without hyphens).
 * `alias` is the products table alias. Returns the clause and its parameters.
 */
export function productSearchClause(alias: string, q: string): { clause: string; params: string[] } {
  const like = `%${escapeLike(q)}%`;
  const clauses = [
    `${alias}.brand_name LIKE ? ESCAPE '\\'`,
    `${alias}.generic_name LIKE ? ESCAPE '\\'`,
    `${alias}.ndc LIKE ? ESCAPE '\\'`,
  ];
  const params = [like, like, like];
  const digits = q.replace(/-/g, "");
  if (/^\d{3,}$/.test(digits)) {
    clauses.push(`replace(${alias}.ndc, '-', '') LIKE ?`);
    params.push(`%${digits}%`);
  }
  return { clause: `(${clauses.join(" OR ")})`, params };
}
