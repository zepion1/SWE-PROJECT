import type { SaleResult } from "@pharma/shared";
import type { AuditPort } from "../../core/audit-port";
import { sha256 } from "../../core/crypto";
import { AppError, errors } from "../../core/errors";
import { contextPharmacy, type RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";
import { writeTransaction } from "../../db/connection";
import type { SaleInput, StockLedgerService } from "../m04-stock-ledger/service";

export interface CheckoutProduct {
  id: string;
  ndc: string;
  name: string;
  genericName: string;
  strength: string;
  unitPriceCents: number;
}

export type PosSaleEvent = SaleInput;

export interface PosAcknowledgment {
  status: "ACCEPTED" | "ALREADY_PROCESSED";
  results: SaleResult[];
}

type StockConflictCode = "INSUFFICIENT_STOCK" | "EXPIRED_LOT" | "PRODUCT_UNAVAILABLE";
export interface PosConflict {
  externalEventId: string;
  code: StockConflictCode;
  message: string;
  details: unknown;
  detectedAt: string;
}

type ConflictRow = {
  external_event_id: string;
  payload_hash: string;
  code: StockConflictCode;
  message: string;
  details_json: string | null;
  detected_at: string;
};

function toConflict(row: ConflictRow): PosConflict {
  return {
    externalEventId: row.external_event_id, code: row.code, message: row.message,
    details: row.details_json === null ? null : JSON.parse(row.details_json), detectedAt: row.detected_at,
  };
}

export class PosAdapterService {
  constructor(
    private readonly infra: Infra,
    private readonly ledger: StockLedgerService,
    private readonly audit: AuditPort,
  ) {}

  listProducts(context: RequestContext): CheckoutProduct[] {
    return this.infra.db.prepare(`
      SELECT p.id, p.ndc, COALESCE(p.brand_name, p.generic_name) AS name, p.generic_name AS genericName,
        p.strength, sp.cash_price_cents AS unitPriceCents
      FROM store_products sp JOIN products p ON p.id = sp.product_id
      WHERE sp.store_id = ? AND sp.active = 1 AND p.active = 1
      ORDER BY name COLLATE NOCASE, p.strength, p.id
    `).all(contextPharmacy(context)) as CheckoutProduct[];
  }

  postSale(context: RequestContext, event: PosSaleEvent): PosAcknowledgment {
    const storeId = contextPharmacy(context);
    const { db } = this.infra;
    return writeTransaction(db, () => {
      if (this.findConflict(storeId, event.externalEventId)) {
        throw errors.conflict("This sale is already recorded as a synchronization conflict");
      }
      const result = this.ledger.recordSale(context, event);
      return { status: result.replayed ? "ALREADY_PROCESSED" : "ACCEPTED", results: [result] };
    });
  }

  synchronize(context: RequestContext, event: PosSaleEvent): PosAcknowledgment | { status: "CONFLICT"; conflict: PosConflict } {
    const storeId = contextPharmacy(context);
    const { db, clock } = this.infra;
    const hash = sha256(JSON.stringify(event));
    return writeTransaction(db, () => {
      const prior = this.findConflict(storeId, event.externalEventId);
      if (prior) {
        if (prior.payload_hash !== hash) throw errors.conflict("This event ID belongs to a different sale");
        return { status: "CONFLICT", conflict: toConflict(prior) };
      }

      try {
        return this.postSale(context, event);
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        let code: StockConflictCode;
        if (error.code === "INSUFFICIENT_STOCK" || error.code === "EXPIRED_LOT") {
          code = error.code;
        } else if (error.code === "VALIDATION_ERROR" && typeof (error.details as { productId?: unknown } | undefined)?.productId === "string") {
          code = "PRODUCT_UNAVAILABLE";
        } else throw error;
        const conflict: PosConflict = {
          externalEventId: event.externalEventId, code, message: error.message,
          details: error.details ?? null, detectedAt: clock.now().toISOString(),
        };
        db.prepare(`
          INSERT INTO synchronization_conflicts
            (store_id, external_event_id, payload_hash, code, message, details_json, detected_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(storeId, event.externalEventId, hash, conflict.code, conflict.message,
          JSON.stringify(conflict.details), conflict.detectedAt);
        this.audit.record({
          context, action: "POS_SYNC_CONFLICT", entityType: "pos_event", entityId: event.externalEventId,
          after: { event, conflict },
        });
        return { status: "CONFLICT", conflict };
      }
    });
  }

  listConflicts(context: RequestContext): PosConflict[] {
    const rows = this.infra.db.prepare(
      "SELECT * FROM synchronization_conflicts WHERE store_id = ? ORDER BY detected_at DESC, external_event_id",
    ).all(contextPharmacy(context)) as ConflictRow[];
    return rows.map(toConflict);
  }

  private findConflict(storeId: string, eventId: string): ConflictRow | undefined {
    return this.infra.db.prepare(
      "SELECT * FROM synchronization_conflicts WHERE store_id = ? AND external_event_id = ?",
    ).get(storeId, eventId) as ConflictRow | undefined;
  }
}
