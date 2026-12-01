/**
 * M08 Reorder Rules and Suggestions (F13, F15, F17, F18)
 * Subparts: ThresholdEngine, SuggestionComposer
 * Test Plan T08, D10 · planned for Iteration 5
 *
 * ADVISORY ONLY (F18): this module may create recommendations and, after a
 * PHARMACIST_MANAGER accepts or edits one, a DRAFT order via M07. It never
 * changes stock and never approves or sends an order (T10).
 * Missing forecast -> fall back to the manual reorder_point (T66).
 */
import type { RecommendationKind, RecommendationStatus } from "@pharma/shared";
import { notImplemented } from "../../core/errors";
import type { RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";
import type { OrderingService } from "../m07-ordering/service";
import type { ForecastingService } from "../m09-forecasting/service";
import type { AuditPort } from "../../core/audit-port";

export interface RecommendationView {
  id: string;
  storeProductId: string;
  kind: RecommendationKind;
  suggestedQty: number | null;
  /** Human-readable explanation, required for every recommendation (F15). */
  reason: string;
  status: RecommendationStatus;
  modelVersion: string | null;
}

export type ReviewDecision =
  | { decision: "ACCEPT" }
  | { decision: "EDIT"; qty: number }
  | { decision: "REJECT" };

export class ReorderService {
  constructor(
    private readonly infra: Infra,
    private readonly forecasting: ForecastingService,
    private readonly ordering: OrderingService,
    private readonly audit: AuditPort,
  ) {}

  /** DDS: evaluateReorder(storeProductId) -> Suggestion (PROPOSED), or null if above threshold. */
  evaluateReorder(context: RequestContext, storeProductId: string): RecommendationView | null {
    throw notImplemented("M08 evaluate reorder");
  }

  listRecommendations(context: RequestContext): RecommendationView[] {
    throw notImplemented("M08 list recommendations");
  }

  /** DDS: reviewSuggestion(id, decision, qty) -> Result. */
  reviewSuggestion(context: RequestContext, recommendationId: string, review: ReviewDecision): RecommendationView {
    throw notImplemented("M08 review suggestion");
  }
}
