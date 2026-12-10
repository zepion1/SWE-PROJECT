import { addDays, localDate } from "../../core/clock";
import { formatCents } from "../../core/money";
import type { Infra } from "../../context";
import { errors } from "../../core/errors";
import type { ReportType } from "./service";

export function reportRows({ db, clock }: Infra, storeId: string, type: ReportType, from: string, to: string): unknown[][] {
  const store = db.prepare("SELECT timezone FROM stores WHERE id = ?").get(storeId) as { timezone: string } | undefined;
  if (!store) throw errors.notFound("Store");
  const day = (date: string) => localDate(new Date(date), store.timezone);
  const inPeriod = (date: string) => date >= from && date <= to;

  if (type === "EXPIRATION_LOSS") {
    const issues = db.prepare(`
      SELECT g.created_at AS postedAt, g.number, g.source, g.reason, a.after_json AS removal
      FROM gins g JOIN audit_events a ON a.entity_type = 'gin' AND a.entity_id = g.id AND a.action = 'STOCK_REMOVED'
      WHERE g.store_id = ? AND g.source IN ('DISPOSAL', 'SUPPLIER_RETURN') ORDER BY g.created_at, g.number
    `).all(storeId) as { postedAt: string; number: string; source: string; reason: string; removal: string }[];
    const expiry = db.prepare("SELECT expires_on AS date FROM lots WHERE id = ?");
    const rows = issues.flatMap(({ postedAt, number, source, reason, removal }) => {
      const date = day(postedAt);
      if (!inPeriod(date)) return [];
      const audit = JSON.parse(removal) as {
        lostValueCents: number;
        lines: { lotId: string; lostValueCents?: number }[];
      };
      const expired = audit.lines.filter(({ lotId }) => {
        const lot = expiry.get(lotId) as { date: string } | undefined;
        return lot && lot.date <= date;
      });
      if (!expired.length) return [];
      const loss = expired.length === audit.lines.length ? audit.lostValueCents :
        expired.every(line => line.lostValueCents !== undefined)
          ? expired.reduce((sum, line) => sum + (line.lostValueCents ?? 0), 0)
          : null;
      return [[date, number, source, reason, loss === null ? "" : formatCents(loss)]];
    });
    return [["Date", "GIN", "Source", "Reason", "Loss (USD)"], ...rows];
  }

  if (type === "FORECAST_ACCURACY") {
    const forecasts = db.prepare(`
      SELECT f.generated_at AS generatedAt, f.horizon_days AS horizon, f.predicted_units AS predicted,
        f.model_version AS model, sp.product_id AS productId, p.ndc,
        COALESCE(p.brand_name, p.generic_name) AS name
      FROM forecasts f JOIN store_products sp ON sp.id = f.store_product_id
      JOIN products p ON p.id = sp.product_id
      WHERE sp.store_id = ? AND f.insufficient_data = 0
      ORDER BY f.generated_at, p.ndc, f.horizon_days
    `).all(storeId) as { generatedAt: string; horizon: number; predicted: number; model: string; productId: string; ndc: string; name: string }[];
    const actualUnits = db.prepare(`
      SELECT COALESCE(SUM(l.quantity), 0) AS units
      FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.sales_invoice_id
      WHERE i.store_id = ? AND l.product_id = ? AND i.invoice_date BETWEEN ? AND ?
    `);
    const today = localDate(clock.now(), store.timezone);
    const rows = forecasts.flatMap(row => {
      const generated = day(row.generatedAt);
      const horizonEnd = addDays(generated, row.horizon);
      if (!inPeriod(horizonEnd) || horizonEnd >= today) return [];
      const { units } = actualUnits.get(storeId, row.productId, addDays(generated, 1), horizonEnd) as { units: number };
      const error = Math.abs(row.predicted - units);
      return [[row.ndc, row.name, generated, horizonEnd, row.model, row.predicted, units, error,
        units === 0 ? "" : (100 * error / units).toFixed(2)]];
    });
    return [["NDC", "Product", "Forecast date", "Horizon end", "Model", "Predicted units", "Actual units", "Absolute error", "Absolute error (%)"], ...rows];
  }

  const moves = db.prepare(`
    SELECT g.created_at AS postedAt, gl.product_id AS productId,
      gl.quantity AS received, 0 AS issued
    FROM grns g JOIN grn_lines gl ON g.id = gl.grn_id WHERE g.store_id = ?
    UNION ALL
    SELECT g.created_at, gl.product_id, 0, gl.quantity
    FROM gins g JOIN gin_lines gl ON g.id = gl.gin_id WHERE g.store_id = ?
    ORDER BY postedAt
  `).all(storeId, storeId) as { postedAt: string; productId: string; received: number; issued: number }[];
  const listings = db.prepare(`
    SELECT p.id, p.ndc, COALESCE(p.brand_name, p.generic_name) AS name, sp.cash_price_cents AS cents
    FROM store_products sp JOIN products p ON p.id = sp.product_id
    WHERE sp.store_id = ? ORDER BY name, p.ndc
  `).all(storeId) as { id: string; ndc: string; name: string; cents: number }[];

  const balances = new Map<string, { opening: number; closing: number; received: number; issued: number }>();
  for (const row of moves) {
    const date = day(row.postedAt);
    if (date > to) continue;
    const balance = balances.get(row.productId) ?? { opening: 0, closing: 0, received: 0, issued: 0 };
    const movement = row.received - row.issued;
    if (date < from) {
      balance.opening += movement;
    } else {
      balance.received += row.received;
      balance.issued += row.issued;
    }
    balance.closing += movement;
    balances.set(row.productId, balance);
  }
  if (type === "STOCK_MOVEMENT") {
    const rows = listings.flatMap(row => {
      const totals = balances.get(row.id);
      if (!totals?.received && !totals?.issued) return [];
      return [[row.ndc, row.name, totals.opening, totals.received, totals.issued, totals.closing]];
    });
    return [["NDC", "Product", "Opening units", "Units received", "Units issued", "Closing units"], ...rows];
  }
  const values = listings.map(row => {
    const { opening, closing } = balances.get(row.id) ?? { opening: 0, closing: 0, received: 0, issued: 0 };
    return [row.ndc, row.name, opening, closing, formatCents(row.cents), formatCents(closing * row.cents)];
  });
  return [["NDC", "Product", "Opening units", "Closing units", "Current cash price (USD)", "Closing value at current cash price (USD)"], ...values];
}
