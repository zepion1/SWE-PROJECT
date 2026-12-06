import { Link } from "react-router";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { Page, ProductView, StockView } from "@pharma/shared";
import { api, describeError } from "../../api/client";
import { ActivationButton } from "../../components/ActivationButton";
import { hasRole, useSignedInActor } from "../../auth/AuthContext";
import { EXPIRY_LABELS, formatDate, LOT_STATUS_LABELS } from "../../format";

/**
 * Stock on hand (M04: F7). Quantities are calculated by the server from goods
 * received notes minus goods issue notes; this page never edits them. Changes come
 * from deliveries, sales, counts and removals.
 */
export function InventoryPage() {
  const actor = useSignedInActor();
  const canManage = hasRole(actor, "PHARMACIST_MANAGER");
  const [includeInactive, setIncludeInactive] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState("");
  const [includeEmpty, setIncludeEmpty] = useState(false);
  const [items, setItems] = useState<StockView[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const requestVersion = useRef(0);
  const search = query.trim();

  const load = useCallback(
    async (cursor?: string) => {
      const version = ++requestVersion.current;
      setLoading(true);
      setError(null);
      const params = new URLSearchParams({ includeEmpty: String(includeEmpty), includeInactive: String(includeInactive), limit: "25" });
      if (search) params.set("q", search);
      if (cursor) params.set("cursor", cursor);
      try {
        const page = await api.get<Page<StockView>>(`/stores/${actor.pharmacyId}/inventory?${params}`);
        if (version !== requestVersion.current) return;
        setItems((prev) => (cursor ? [...prev, ...page.items] : page.items));
        setNextCursor(page.nextCursor);
      } catch (err) {
        if (version === requestVersion.current) setError(describeError(err));
      } finally {
        if (version === requestVersion.current) setLoading(false);
      }
    },
    [actor.pharmacyId, search, includeEmpty, includeInactive],
  );

  useEffect(() => {
    setLoading(true);
    setError(null);
    setNextCursor(null);
    const timer = setTimeout(() => void load(), search ? 200 : 0);
    return () => {
      clearTimeout(timer);
      requestVersion.current++;
    };
  }, [load, search]);

  const visibleItems = includeInactive ? items : items.filter((item) => item.active);
  const asOf = visibleItems[0]?.asOf;

  async function toggleActive(item: StockView) {
    setError(null);
    try {
      const updated = await api.patch<ProductView>(`/stores/${encodeURIComponent(actor.pharmacyId ?? "")}/products/${encodeURIComponent(item.productId)}`, { active: !item.active });
      setItems((current) => current.map((product) => product.productId === updated.id
        ? { ...product, active: updated.active, sellableQty: updated.active
          ? product.lots.filter((lot) => lot.status === "ACTIVE").reduce((sum, lot) => sum + lot.onHand, 0) : 0 }
        : product));
    } catch (err) {
      setError(describeError(err));
    }
  }

  function toggleLots(productId: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(productId)) next.delete(productId);
      else next.add(productId);
      return next;
    });
  }

  return (
    <section aria-labelledby="page-title">
      <h1 id="page-title">Inventory</h1>
      {canManage && <Link className="rh-button" to="products/new">Add product</Link>}
      <p className="rh-muted">
        Calculated from goods received notes minus goods issue notes.
        {asOf ? ` As of ${new Date(asOf).toLocaleString("en-US")}.` : ""}
      </p>

      <div className="rh-search" role="search">
        <div className="rh-field">
          <label htmlFor="stock-q">Search by brand, generic name or NDC</label>
          <input id="stock-q" type="search" value={query} onChange={(e) => setQuery(e.target.value)} maxLength={100} />
        </div>
        <label className="rh-check">
          <input type="checkbox" checked={includeEmpty} onChange={(e) => setIncludeEmpty(e.target.checked)} />
          Show depleted lots
        </label>
        <label className="rh-check">
          <input type="checkbox" checked={includeInactive} onChange={(e) => setIncludeInactive(e.target.checked)} />
          Show inactive
        </label>
      </div>

      {error ? (
        <div className="rh-alert" role="alert">
          {error}
        </div>
      ) : null}

      <div className="rh-table-wrap" aria-busy={loading}>
        <table className="rh-table">
          <caption className="rh-visually-hidden">Stock on hand by product and lot</caption>
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col">NDC</th>
              <th scope="col" className="rh-num">Sellable</th>
              <th scope="col" className={canManage ? "rh-num" : "rh-num rh-inventory-row-end"}>On hand</th>
              {canManage && <th scope="col">Status</th>}
            </tr>
          </thead>
          <tbody>
            {visibleItems.map((item) => {
              const isExpanded = expanded.has(item.productId);
              const detailId = `lots-${item.productId}`;
              const chevron = (
                <button type="button" className="rh-lot-chevron" aria-expanded={isExpanded}
                  aria-controls={isExpanded ? detailId : undefined}
                  aria-label={`${isExpanded ? "Hide" : "Show"} lots for ${item.name} ${item.strength}`}
                  title={isExpanded ? "Hide lots" : "Show lots"} onClick={() => toggleLots(item.productId)}>
                  <span aria-hidden="true" />
                </button>
              );
              return (
                <Fragment key={item.productId}>
                  <tr>
                    <td>
                      <Link to={`products/${encodeURIComponent(item.productId)}`}>{item.name} {item.strength}</Link>
                      {!item.active && !canManage && <small className="rh-pricing-note">Inactive</small>}
                    </td>
                    <td><code>{item.ndc}</code></td>
                    <td className="rh-num">{item.sellableQty}</td>
                    <td className={canManage ? "rh-num" : "rh-num rh-inventory-row-end"}>
                      {item.onHand}{!canManage && chevron}
                    </td>
                    {canManage && <td className="rh-inventory-row-end">
                      <div className="rh-status-cell">
                        <span>{item.active ? "Active" : "Inactive"}</span>
                        <ActivationButton name={item.name} active={item.active} onToggle={() => toggleActive(item)} />
                      </div>
                      {chevron}
                    </td>}
                  </tr>
                  {isExpanded && (
                    <tr>
                      <td colSpan={canManage ? 5 : 4} id={detailId} className="rh-inventory-lots">
                        <LotDetails item={item} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {!loading && !error && visibleItems.length === 0 ? <p className="rh-muted">No products found.</p> : null}
      {nextCursor ? (
        <button type="button" className="rh-button rh-button--secondary" disabled={loading} onClick={() => void load(nextCursor)}>
          Load more
        </button>
      ) : null}
    </section>
  );
}

function LotDetails({ item }: { item: StockView }) {
  const useFirst = item.active ? item.lots.find((lot) => lot.status === "ACTIVE") : undefined;
  if (!item.lots.length) return <span className="rh-muted">{item.onHand === 0 ? "No lots with stock." : "No lots to show."}</span>;
  return (
    <table className="rh-table">
      <caption className="rh-visually-hidden">Lots for {item.name} {item.strength}, soonest expiration first</caption>
      <thead>
        <tr>
          <th scope="col">Lot number</th>
          <th scope="col" className="rh-num">Quantity</th>
          <th scope="col">Expiration</th>
          <th scope="col">Status</th>
          <th scope="col">Actions</th>
        </tr>
      </thead>
      <tbody>
        {item.lots.map((lot) => (
          <tr key={lot.lotId}>
            <td><strong>{lot.lotNumber}</strong>
              {item.lots.length > 1 && useFirst?.lotId === lot.lotId && <small className="rh-pricing-note">Use first</small>}
            </td>
            <td className="rh-num">{lot.onHand}</td>
            <td>{formatDate(lot.expiresOn)}</td>
            <td>
              <span className="rh-tag" data-status={lot.status}>{LOT_STATUS_LABELS[lot.status]}</span>
              {lot.expiryBucket && lot.expiryBucket !== "EXPIRED" && <span className="rh-muted"> {EXPIRY_LABELS[lot.expiryBucket]}</span>}
            </td>
            <td><div className="rh-actions">
              <Link to={`/staff/adjustments/new?productId=${encodeURIComponent(item.productId)}&lotId=${encodeURIComponent(lot.lotId)}`}>Count</Link>
              {lot.onHand > 0 && <Link to={`/staff/expiring/remove/${encodeURIComponent(lot.lotId)}?productId=${encodeURIComponent(item.productId)}&from=inventory`}>Remove stock</Link>}
            </div></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
