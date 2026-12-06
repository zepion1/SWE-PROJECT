/**
 * M12 Dashboard and Alerts (F9, F10, F13, F24)
 * Subparts: DashboardQuery, AlertPublisher
 * Test Plan T12, D15 · planned for Iteration 5
 *
 * - Dashboard reflects committed state only; if analytics (forecasts) fail,
 *   set analyticsUnavailable = true but STILL return inventory panels (T48).
 * - runDailyAlerts upserts into `alerts` (UNIQUE per store/type/resource/day), so
 *   running it twice on the same day creates no duplicates (T15). Alerts go to
 *   that store's Pharmacist/Manager and Technician only (T33).
 */
import type { DashboardSummary } from "@pharma/shared";
import { notImplemented } from "../../core/errors";
import type { RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";
import type { ExpirationService } from "../m06-expiration/service";

export class DashboardService {
  constructor(
    private readonly infra: Infra,
    private readonly expiration: ExpirationService,
  ) {}

  /** Design M12: getDashboard(storeId) -> DashboardDTO, for the context pharmacy. */
  getDashboard(context: RequestContext): DashboardSummary {
    throw notImplemented("M12 dashboard");
  }

  /** Design M12: runDailyAlerts(storeId, date) -> Summary. `date` is the store-local date. */
  runDailyAlerts(storeId: string, date: string): { created: number; existing: number } {
    return this.expiration.runDailyAlerts(storeId, date);
  }
}
