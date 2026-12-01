/**
 * M14 POS and Offline Synchronization Adapter (F6, F10, Reliability; UC-05, UC-14)
 * Subparts: EventValidator, POSMapper, OfflineQueue, SynchronizationService, ConflictRecorder
 * Test Plan T14, D05, D17 · planned for Iteration 4
 *
 * - Verify the signature over the RAW body before parsing (adapters.posSignature);
 *   a bad signature is rejected and logged (D17).
 * - One POS event (all its lines) becomes one M04.recordSale call under the
 *   POS_ADAPTER service context: one sales invoice and one SALE GIN.
 * - A replayed event ID returns the original result, with no second effect (T14 C1, C4).
 * - Offline queue and /sync/events: the queue location and the meaning of a
 *   conflict are open questions in TODO.md.
 */
import type { SaleResult } from "@pharma/shared";
import { notImplemented } from "../../core/errors";
import type { RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";
import type { StockLedgerService } from "../m04-stock-ledger/service";

export interface PosSaleEvent {
  externalEventId: string;
  soldAt: string;
  lines: { productId: string; quantity: number; unitPriceCents: number; taxCents: number }[];
}

export interface PosAcknowledgment {
  status: "ACCEPTED" | "ALREADY_PROCESSED";
  results: SaleResult[];
}

export class PosAdapterService {
  constructor(
    private readonly infra: Infra,
    private readonly ledger: StockLedgerService,
  ) {}

  /** DDS: ingestSale(externalId, payload) -> Acknowledgment. */
  ingestSale(context: RequestContext, event: PosSaleEvent, rawBody: string, signature: string | undefined): PosAcknowledgment {
    throw notImplemented("M14 POS sale ingestion");
  }
}
