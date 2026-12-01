import { useCallback, useEffect, useState } from "react";
import type { Page, StockView } from "@pharma/shared";
import { api, describeError } from "../../api/client";
import { useSignedInActor } from "../../auth/AuthContext";
import { EXPIRY_LABELS, formatDate, LOT_STATUS_LABELS } from "../../format";

/**
 * Stock on hand (M04: F7). Quantities are calculated by the server from goods
 * received notes minus goods issue notes; this page never edits them. Changes come
 * from deliveries, sales, counts and removals.
 */
export function InventoryPage() {
  const actor = useSignedInActor();
  const [query, setQuery] = useState("");
  const [includeEmpty, setIncludeEmpty] = useState(false);
  const [items, setItems] = useState<StockView[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (cursor?: string) => {
      setLoading(true);
      setError(null);
      const params = new URLSearchParams({ includeEmpty: String(includeEmpty), limit: "25" });
      if (query.trim()) params.set("q", query.trim());
      if (cursor) params.set("cursor", cursor);
      try {
        const page = await api.get<Page<StockView>>(`/stores/${actor.pharmacyId}/inventory?${params}`);
        setItems((prev) => (cursor ? [...prev, ...page.items] : page.items));
        setNextCursor(page.nextCursor);
      } catch (err) {
        setError(describeError(err));
      } finally {
        setLoading(false);
      }
    },
    [actor.pharmacyId, query, includeEmpty],
  );

  useEffect(() => {
    void load();
  }, [includeEmpty]);

  const asOf = items[0]?.asOf;

  return (
    <section aria-labelledby="page-title">
      <h1 id="page-title">Stock on hand</h1>
      <p className="rh-muted">
        Calculated from goods received notes minus goods issue notes.
        {asOf ? ` As of ${new Date(asOf).toLocaleString("en-US")}.` : ""}
      </p>

      <form
        className="rh-search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
      >
        <div className="rh-field">
          <label htmlFor="stock-q">Search by brand, generic name or NDC</label>
          <input id="stock-q" value={query} onChange={(e) => setQuery(e.target.value)} maxLength={100} />
        </div>
        <button className="rh-button" type="submit" disabled={loading}>
          Search
        </button>
        <label className="rh-check">
          <input type="checkbox" checked={includeEmpty} onChange={(e) => setIncludeEmpty(e.target.checked)} />
          Show empty lots
        </label>
      </form>

      {error ? (
        <div className="rh-alert" role="alert">
          {error}
        </div>
      ) : null}

      <div className="rh-table-wrap">
        <table className="rh-table">
          <caption className="rh-visually-hidden">Stock on hand by product and lot</caption>
          <thead>
            <tr>
              <th scope="col">NDC</th>
              <th scope="col">Product</th>
              <th scope="col">Sellable</th>
              <th scope="col">On hand</th>
              <th scope="col">Lots (first to expire first)</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.productId}>
                <td>
                  <code>{item.ndc}</code>
                </td>
                <td>
                  {item.name} {item.strength}
                  <div className="rh-muted">
                    {item.dosageForm}
                    {item.scheduleClass !== "NONE" ? <span className="rh-tag rh-tag--inline">C-{item.scheduleClass}</span> : null}
                  </div>
                </td>
                <td className="rh-num">{item.sellableQty}</td>
                <td className="rh-num">{item.onHand}</td>
                <td>
                  {item.lots.length === 0 ? (
                    <span className="rh-muted">No stock</span>
                  ) : (
                    <ul className="rh-lots">
                      {item.lots.map((lot) => (
                        <li key={lot.lotId}>
                          <strong>{lot.lotNumber}</strong> · {lot.onHand} · expires {formatDate(lot.expiresOn)}{" "}
                          <span className="rh-tag" data-status={lot.status}>
                            {LOT_STATUS_LABELS[lot.status]}
                          </span>
                          {lot.expiryBucket && lot.expiryBucket !== "EXPIRED" ? (
                            <span className="rh-muted"> {EXPIRY_LABELS[lot.expiryBucket]}</span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!loading && !error && items.length === 0 ? <p className="rh-muted">No products found.</p> : null}
      {nextCursor ? (
        <button type="button" className="rh-button rh-button--secondary" disabled={loading} onClick={() => void load(nextCursor)}>
          Load more
        </button>
      ) : null}
    </section>
  );
}
