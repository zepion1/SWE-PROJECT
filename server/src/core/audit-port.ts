/**
 * Audit Port (Design §3.2): the small interface command modules use to write audit
 * events. M13 implements it. Modules depend on this interface, never on M13 itself.
 *
 * INVARIANT: call `record` INSIDE the command's db.transaction(...). The audit row
 * and the change it describes then commit or roll back together (fail closed).
 */
import type { RequestContext } from "./request-context";

export interface AuditEntry {
  context: RequestContext;
  /** Defaults to the context's pharmacy. */
  storeId?: string | null;
  action: string; // e.g. "GRN_CREATED", "SALE", "PRODUCT_UPDATED"
  entityType: string; // e.g. "grn", "product", "user"
  entityId: string;
  before?: unknown;
  after?: unknown;
}

export interface AuditPort {
  record(entry: AuditEntry): void;
}
