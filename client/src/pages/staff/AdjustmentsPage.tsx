import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import type { Page, StockView } from "@pharma/shared";
import { api, describeError } from "../../api/client";
import { useSignedInActor } from "../../auth/AuthContext";
import { BackLink } from "../../components/BackLink";
import { formatDate } from "../../format";

interface Adjustment {
  id: string;
  lotId: string;
  lotNumber: string;
  productName: string;
  calculatedQuantity: number;
  countedQuantity: number;
  explanation: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  version: number;
  requestedBy: string;
  resultingDocument: { type: "GRN" | "GIN"; id: string } | null;
}

const reasons = {
  DAMAGED: "Damaged",
  MISCOUNT: "Miscount",
  THEFT_LOSS: "Theft or loss",
  FOUND: "Found stock",
  DATA_ENTRY_ERROR: "Data entry error",
  OTHER: "Other",
};

export function AdjustmentsPage() {
  const [requests, setRequests] = useState<Adjustment[]>([]);
  const [error, setError] = useState("");
  const [params] = useSearchParams();
  useEffect(() => { api.get<Adjustment[]>("/adjustments").then(setRequests).catch((err) => setError(describeError(err))); }, []);

  return (
    <section>
      <h1>Counts &amp; corrections</h1>
      <Link className="rh-button" to="new">Record count</Link>
      {params.get("recorded") === "equal" && <p role="status">Count recorded. The quantity matched Inventory.</p>}
      {params.get("recorded") === "pending" && <p role="status">Count recorded. The correction is pending review.</p>}
      {error && <p role="alert" className="rh-alert">{error}</p>}
      <div className="rh-table-wrap">
        <table className="rh-table">
          <thead><tr><th>Product</th><th>Lot</th><th>On hand at count</th><th>Counted</th><th>Status</th></tr></thead>
          <tbody>{requests.map((item) => (
            <tr key={item.id}>
              <td><Link to={encodeURIComponent(item.id)}>{item.productName}</Link></td>
              <td>{item.lotNumber}</td><td>{item.calculatedQuantity}</td><td>{item.countedQuantity}</td>
              <td>{item.status === "PENDING" ? "Pending review" : item.status === "APPROVED" ? "Approved" : "Rejected"}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {!requests.length && !error && <p className="rh-muted">No correction requests.</p>}
    </section>
  );
}

export function RecordCountPage() {
  const actor = useSignedInActor();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const productId = params.get("productId");
  const [query, setQuery] = useState("");
  const [products, setProducts] = useState<StockView[]>([]);
  const [lotId, setLotId] = useState(params.get("lotId") ?? "");
  const [count, setCount] = useState("");
  const [reasonCode, setReasonCode] = useState("");
  const [explanation, setExplanation] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let canceled = false;
    const filters = new URLSearchParams({ includeEmpty: "true", includeInactive: "true" });
    if (productId) filters.set("productId", productId);
    if (query.trim()) filters.set("q", query.trim());
    api.get<Page<StockView>>(`/stores/${actor.pharmacyId}/inventory?${filters}`)
      .then((page) => { if (!canceled) setProducts(page.items); })
      .catch((err) => { if (!canceled) setError(describeError(err)); });
    return () => { canceled = true; };
  }, [actor.pharmacyId, productId, query]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setPending(true);
    try {
      const result = await api.post<Adjustment | null>("/adjustments", {
        lotId, countedQuantity: Number(count), reasonCode, explanation,
      });
      navigate(`/staff/adjustments?recorded=${result ? "pending" : "equal"}`);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="rh-card">
      <BackLink to="/staff/adjustments" label="Back to counts and corrections" />
      <h1>Record physical count</h1>
      {error && <p role="alert" className="rh-alert">{error}</p>}
      <form onSubmit={submit}>
        {!productId && <div className="rh-field"><label htmlFor="count-search">Find product by name or NDC</label>
          <input id="count-search" type="search" value={query} onChange={(e) => { setQuery(e.target.value); setLotId(""); }} /></div>}
        <div className="rh-field"><label htmlFor="count-lot">Lot</label>
          <select id="count-lot" required value={lotId} onChange={(e) => setLotId(e.target.value)}>
            <option value="">Select a lot</option>
            {products.map((product) => product.lots.length ? (
              <optgroup key={product.productId} label={`${product.name} ${product.strength}`}>
                {product.lots.map((lot) => <option key={lot.lotId} value={lot.lotId}>{lot.lotNumber} · {formatDate(lot.expiresOn)}</option>)}
              </optgroup>
            ) : null)}
          </select></div>
        <div className="rh-field"><label htmlFor="physical-count">Counted quantity</label>
          <input id="physical-count" type="number" min="0" step="1" required value={count} onChange={(e) => setCount(e.target.value)} /></div>
        <div className="rh-field"><label htmlFor="count-reason">Reason</label>
          <select id="count-reason" required value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}>
            <option value="">Select a reason</option>
            {Object.entries(reasons).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></div>
        <div className="rh-field"><label htmlFor="count-explanation">Explanation</label>
          <textarea id="count-explanation" required maxLength={500} value={explanation} onChange={(e) => setExplanation(e.target.value)} /></div>
        <button className="rh-button" disabled={pending}>Record count</button>
      </form>
    </section>
  );
}

export function AdjustmentDetailPage() {
  const actor = useSignedInActor();
  const { adjustmentId } = useParams();
  const [item, setItem] = useState<Adjustment | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const path = `/adjustments/${encodeURIComponent(adjustmentId ?? "")}`;
  useEffect(() => { api.get<Adjustment>(path).then(setItem).catch((err) => setError(describeError(err))); }, [path]);

  async function decide(decision: "APPROVE" | "REJECT") {
    if (!item) return;
    setPending(true);
    setError("");
    try {
      setItem(await api.post<Adjustment>(`${path}/approve`, { decision, expectedVersion: item.version }));
    } catch (err) {
      setError(describeError(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="rh-card">
      <BackLink to="/staff/adjustments" label="Back to counts and corrections" />
      <h1>Review stock correction</h1>
      {error && <p role="alert" className="rh-alert">{error}</p>}
      {item && <>
        <h2>{item.productName} · Lot {item.lotNumber}</h2>
        <dl>
          <dt>On hand at count</dt><dd>{item.calculatedQuantity}</dd>
          <dt>Counted</dt><dd>{item.countedQuantity}</dd>
          <dt>Explanation</dt><dd>{item.explanation}</dd>
          <dt>Status</dt><dd>{item.status === "PENDING" ? "Pending review" : item.status === "APPROVED" ? "Approved" : "Rejected"}</dd>
          {item.resultingDocument && <><dt>Correction document</dt><dd>{item.resultingDocument.type}</dd></>}
        </dl>
        {item.status === "PENDING" && actor.role === "PHARMACIST_MANAGER" && (
          item.requestedBy === actor.userId ? <p>A different manager must review this correction.</p> :
            <div className="rh-actions">
              <button className="rh-button" disabled={pending} onClick={() => void decide("APPROVE")}>Approve correction</button>
              <button className="rh-button rh-button--secondary" disabled={pending} onClick={() => void decide("REJECT")}>Reject correction</button>
            </div>
        )}
      </>}
    </section>
  );
}
