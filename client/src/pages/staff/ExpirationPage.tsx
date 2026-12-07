import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import type { ExpiryWindow, LotView, Page, StockView } from "@pharma/shared";
import { api, describeError } from "../../api/client";
import { useSignedInActor } from "../../auth/AuthContext";
import { BackLink } from "../../components/BackLink";
import { EXPIRY_LABELS, formatCents, formatDate } from "../../format";

interface ExpiringLot extends LotView {
  productId: string;
  productName: string;
  strength: string;
  useFirst: boolean;
}

interface Alert {
  id: string;
  lotId: string;
  message: string;
}

export function ExpirationPage() {
  const actor = useSignedInActor();
  const [params, setParams] = useSearchParams();
  const alertLotId = params.get("lot");
  const [days, setDays] = useState<ExpiryWindow>(30);
  const [lots, setLots] = useState<ExpiringLot[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [error, setError] = useState("");
  const storePath = `/stores/${actor.pharmacyId}`;
  const windowDays = alertLotId ? 90 : days;
  const visibleLots = alertLotId ? lots.filter((lot) => lot.lotId === alertLotId) : lots;
  useEffect(() => {
    let canceled = false;
    api.get<ExpiringLot[]>(`${storePath}/expiring?days=${windowDays}`)
      .then((result) => { if (!canceled) setLots(result); })
      .catch((err) => { if (!canceled) setError(describeError(err)); });
    return () => { canceled = true; };
  }, [storePath, windowDays]);
  useEffect(() => {
    api.get<Alert[]>(`${storePath}/expiration-alerts`).then(setAlerts).catch((err) => setError(describeError(err)));
  }, [storePath]);

  return (
    <section>
      <h1>Expiring items</h1>
      {error && <p role="alert" className="rh-alert">{error}</p>}
      {alerts.length > 0 && <details>
        <summary>Today's expiration alerts ({alerts.length})</summary>
        <ul>{alerts.map((alert) => <li key={alert.id}><Link to={`?lot=${encodeURIComponent(alert.lotId)}`}>{alert.message}</Link></li>)}</ul>
      </details>}
      {alertLotId ? <button type="button" className="rh-button rh-button--secondary" onClick={() => setParams({})}>Show all expiring lots</button> :
      <div className="rh-field">
        <label htmlFor="expiry-window">Show expired lots and lots expiring within</label>
        <select id="expiry-window" value={days} onChange={(e) => { setError(""); setDays(Number(e.target.value) as ExpiryWindow); }}>
          <option value={30}>30 days</option><option value={60}>60 days</option><option value={90}>90 days</option>
        </select>
      </div>}
      <div className="rh-table-wrap">
        <table className="rh-table">
          <thead><tr><th>Product</th><th>Lot</th><th>Expiration</th><th>On hand</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>{visibleLots.map((lot) => (
            <tr key={lot.lotId}>
              <td>{lot.productName} {lot.strength}</td><td>{lot.lotNumber}{lot.useFirst && <small className="rh-pricing-note">Use first</small>}</td><td>{formatDate(lot.expiresOn)}</td>
              <td>{lot.onHand}</td><td>{lot.expiryBucket && EXPIRY_LABELS[lot.expiryBucket]}</td>
              <td><Link to={`/staff/expiring/remove/${encodeURIComponent(lot.lotId)}?productId=${encodeURIComponent(lot.productId)}`}>Record removal</Link></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {!visibleLots.length && !error && <p className="rh-muted">{alertLotId ? "This lot has no stock to show." : "No stocked lots in this window."}</p>}
    </section>
  );
}

export function StockRemovalPage() {
  const actor = useSignedInActor();
  const { lotId } = useParams();
  const [params] = useSearchParams();
  const productId = params.get("productId") ?? "";
  const [stock, setStock] = useState<StockView>();
  const [source, setSource] = useState("SUPPLIER_RETURN");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<{ ginNumber: string; lostValueCents: number }>();
  const lot = stock?.lots.find((candidate) => candidate.lotId === lotId);
  const storePath = `/stores/${actor.pharmacyId}`;
  useEffect(() => {
    const filters = new URLSearchParams({ productId, includeInactive: "true", includeEmpty: "true" });
    api.get<Page<StockView>>(`${storePath}/inventory?${filters}`).then((page) => {
      const item = page.items.find((candidate) => candidate.lots.some((entry) => entry.lotId === lotId));
      if (item) {
        setStock(item);
        if (item.lots.find((entry) => entry.lotId === lotId)?.expiryBucket === "EXPIRED") {
          setSource("DISPOSAL");
          setReason("Expired");
        }
      } else setError("Lot not found");
    }).catch((err) => setError(describeError(err)));
  }, [storePath, productId, lotId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setPending(true);
    try {
      setResult(await api.post(`${storePath}/inventory-issues`, { lotId, quantity: Number(quantity), source, reason }));
    } catch (err) {
      setError(describeError(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="rh-card">
      <header className="rh-card-heading">
        <BackLink to={params.get("from") === "inventory" ? "/staff/inventory" : "/staff/expiring"} label="Back to lot list" />
        <h1>Record stock removal</h1>
      </header>
      {lot && <p>{stock?.name} {stock?.strength} · Lot {lot.lotNumber}</p>}
      {error && <p role="alert" className="rh-alert">{error}</p>}
      {result ? <p role="status">Recorded {result.ginNumber}. Stock value removed: {formatCents(result.lostValueCents)}.</p> :
        lot && <form onSubmit={submit}>
          <div className="rh-field"><label htmlFor="removal-source">Removal type</label>
            <select id="removal-source" value={source} onChange={(event) => {
              const next = event.target.value;
              setSource(next);
              if (lot.expiryBucket === "EXPIRED") {
                if (next === "DISPOSAL" && !reason) setReason("Expired");
                if (next === "SUPPLIER_RETURN" && reason === "Expired") setReason("");
              }
            }}>
              <option value="DISPOSAL">Disposal</option><option value="SUPPLIER_RETURN">Supplier return</option>
            </select></div>
          <div className="rh-field"><label htmlFor="removal-quantity">Quantity ({lot.onHand} on hand)</label>
            <input id="removal-quantity" type="number" required min="1" max={lot.onHand} step="1" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></div>
          <div className="rh-field">
            <label htmlFor="removal-reason">Reason</label>
            <textarea id="removal-reason" className="rh-removal-reason" rows={3} required
              maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <button className="rh-button" disabled={pending || lot.onHand === 0}>Record removal</button>
        </form>}
    </section>
  );
}
