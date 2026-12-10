import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import type { DashboardSummary, ForecastHorizon, ForecastProduct, ForecastView, PurchaseOrderView, RecommendationView } from "@pharma/shared";
import { api, describeError } from "../../api/client";
import { useSignedInActor } from "../../auth/AuthContext";
import { BackLink } from "../../components/BackLink";
import { SearchPicker } from "../../components/SearchPicker";
import { EXPIRY_LABELS, formatDate, ORDER_STATUS_LABELS } from "../../format";

export function DashboardPage() {
  const { pharmacyId, role } = useSignedInActor();
  const [summary, setSummary] = useState<DashboardSummary>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!pharmacyId) return;
    let current = true;
    api.get<DashboardSummary>(`/stores/${pharmacyId}/dashboard`).then(
      (data) => { if (current) setSummary(data); },
      (err) => { if (current) setError(describeError(err)); },
    );
    return () => { current = false; };
  }, [pharmacyId]);

  const [params] = useSearchParams();
  const categories = [
    { id: "stock", label: "Low stock" },
    { id: "expiration", label: "Expiring and expired lots" },
    { id: "orders", label: "Pending orders" },
    ...(role === "PHARMACIST_MANAGER" ? [
      { id: "recommendations", label: "Reorder recommendations" },
      { id: "warnings", label: "Inventory warnings" },
    ] : []),
  ];
  const selected = categories.find((category) => category.id === params.get("view"))?.id ?? "stock";

  return <>
    <h1>Dashboard</h1>
    <nav className="rh-actions" aria-label="Dashboard views">
      {categories.map(({ id, label }) => <Link key={id}
        className={`rh-button${id === selected ? "" : " rh-button--secondary"}`}
        aria-current={id === selected ? "page" : undefined}
        to={id === "stock" ? "/staff" : `/staff?view=${id}`}>
        {label}
      </Link>)}
    </nav>
    {error && <p role="alert" className="rh-alert">{error}</p>}
    {summary && <>
      {selected === "stock" && <section className="rh-card">
        <h2><Link to="/staff/inventory">Low stock</Link></h2>
        {summary.lowStock.length ? <div className="rh-table-wrap">
          <table className="rh-table">
            <thead><tr><th scope="col">Product</th><th scope="col">Sellable units</th><th scope="col">Low-stock threshold</th></tr></thead>
            <tbody>{summary.lowStock.map((item) => (
              <tr key={item.productId}>
                <td><Link to={`/staff/inventory/products/${item.productId}`}>{item.name}</Link></td>
                <td>{item.sellableQty}</td>
                <td>{item.lowStockThreshold}</td>
              </tr>
            ))}</tbody>
          </table>
        </div> : <p>No low-stock products.</p>}
      </section>}
      {selected === "expiration" && <section className="rh-card">
        <h2><Link to="/staff/expiring">Expiring and expired lots</Link></h2>
        {summary.expiring.length ? <ul>{summary.expiring.map((item) => (
          <li key={item.lotId}>{item.productName} · {EXPIRY_LABELS[item.bucket]}</li>
        ))}</ul> : <p>No expiring or expired lots.</p>}
      </section>}
      {selected === "orders" && <section className="rh-card">
        <h2><Link to={role === "PHARMACIST_MANAGER" ? "/staff/orders" : "/staff/receive"}>Pending orders</Link></h2>
        {summary.pendingOrders.length ? <ul>{summary.pendingOrders.map((item) => (
          <li key={item.orderId}>{role === "PHARMACIST_MANAGER" ?
            <Link to={`/staff/orders/${item.orderId}`}>{ORDER_STATUS_LABELS[item.status]}</Link> :
            ORDER_STATUS_LABELS[item.status]}</li>
        ))}</ul> : <p>No pending orders.</p>}
      </section>}
      {(selected === "recommendations" || selected === "warnings") &&
        <DashboardAlerts summary={summary} reorder={selected === "recommendations"} />}
    </>}
  </>;
}

function DashboardAlerts({ summary, reorder }: { summary: DashboardSummary; reorder: boolean }) {
  const rows = summary.aiAlerts.filter((item) => (item.type === "REORDER") === reorder);
  const headings = reorder ? ["Sellable units", "Reorder at", "Target stock", "Suggested order"] :
    ["Date", "Units moved", "Prior 30-day average"];
  return <section className="rh-card">
    <h2><Link to={FORECASTS_PATH}>{reorder ? "Reorder recommendations" : "Inventory warnings"}</Link></h2>
    {summary.analyticsUnavailable ? <p>Analytics are currently unavailable.</p> : rows.length ?
      <div className="rh-table-wrap">
        <table className="rh-table">
          <thead><tr><th scope="col">Product</th>{headings.map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{rows.map((item) => {
            const separator = item.message.indexOf(": ");
            const product = separator < 0 ? "—" : item.message.slice(0, separator);
            const reason = separator < 0 ? item.message : item.message.slice(separator + 2);
            const fields = recommendationFields(reason);
            return <tr key={item.alertId}>
              <td><Link to={`${FORECASTS_PATH}/recommendations/${item.alertId}`}>{product}</Link></td>
              {fields ? fields.map(({ label, value }) => <td key={label}>{value}</td>) :
                <td colSpan={headings.length}>{reason}</td>}
            </tr>;
          })}</tbody>
        </table>
      </div> : <p>{reorder ? "No open reorder recommendations." : "No open inventory warnings."}</p>}
  </section>;
}

function recommendationFields(reason: string) {
  const reorder = reason.match(/^Sellable stock: (\d+)\. Configured reorder point: (\d+)\. (?:Forecast during supplier lead time: (\d+) units\. |Using the configured reorder point\. )Recommended reorder point: (\d+)\. Target stock: (\d+)\. Suggested order: (\d+) units\.$/);
  const activity = reason.match(/^(\d+) units received or issued on (\d{4}-\d{2}-\d{2}) · Prior 30-day average: ([\d.]+) units\/day$/);
  let fields: { label: string; value: string }[];
  if (reorder) {
    const [, stock, configured, , point, target, order] = reorder;
    fields = [
      { label: "Sellable units", value: stock! },
      { label: "Reorder at", value: point === configured ? point! : `${point} (forecast)` },
      { label: "Target stock", value: target! },
    ];
    fields.push({ label: "Suggested order", value: order! });
  } else if (activity) {
    const [, units, date, average] = activity;
    fields = [
      { label: "Date", value: formatDate(date!) },
      { label: "Units moved", value: units! },
      { label: "Prior 30-day average", value: `${average} units/day` },
    ];
  } else {
    return null;
  }
  return fields;
}

function RecommendationDetails({ reason }: { reason: string }) {
  const fields = recommendationFields(reason);
  if (!fields) return <p>{reason}</p>;
  return <dl className="rh-recommendation-facts">
    {fields.filter(({ label }) => label !== "Suggested order").map(({ label, value }) => <div key={label}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>)}
  </dl>;
}

type ForecastScreen = "list" | "forecast" | "settings" | "review";

const FORECASTS_PATH = "/staff/forecasts";

const recommendationKind = { REORDER: "Reorder", EXPIRY_RISK: "Expiration risk", UNUSUAL_ACTIVITY: "Unusual activity" };
function recommendationStatus(row: RecommendationView): string {
  if (row.orderStatus === "DRAFT") return "Draft created";
  if (row.orderStatus === "APPROVED") return "Approved for sending";
  if (row.orderStatus) return ORDER_STATUS_LABELS[row.orderStatus];
  if (row.draftOrderId) return "Order created";
  if (row.status === "PROPOSED") return "Pending";
  return row.status === "REJECTED" ? "Dismissed" : "Acknowledged";
}

export function ForecastsPage({ screen = "list" }: { screen?: ForecastScreen }) {
  const { recommendationId } = useParams();
  const { pharmacyId, role } = useSignedInActor();
  const [products, setProducts] = useState<ForecastProduct[]>([]);
  const [recommendations, setRecommendations] = useState<RecommendationView[]>();
  const [product, setProduct] = useState("");
  const [productQuery, setProductQuery] = useState<string | null>(null);
  const [days, setDays] = useState<ForecastHorizon>(30);
  const [forecast, setForecast] = useState<ForecastView>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  useEffect(() => {
    if (!pharmacyId || role !== "PHARMACIST_MANAGER") return;
    let current = true;
    const showProducts = screen === "forecast" || screen === "settings";
    Promise.all([
      showProducts ? api.get<ForecastProduct[]>(`/stores/${pharmacyId}/forecast-products`) : Promise.resolve([]),
      showProducts ? Promise.resolve(undefined) : api.get<RecommendationView[]>(`/stores/${pharmacyId}/recommendations`),
    ]).then(([items, rows]) => {
      if (current) { setProducts(items); setRecommendations(rows); }
    }, (err) => { if (current) setError(describeError(err)); });
    return () => { current = false; };
  }, [pharmacyId, role, screen]);

  if (role !== "PHARMACIST_MANAGER") return <p role="alert">Forecasts are available to pharmacy managers.</p>;

  async function requestForecast(event: FormEvent) {
    event.preventDefault();
    if (!product || busy) return;
    setBusy(true);
    setError(undefined);
    try { setForecast(await api.get<ForecastView>(`/forecast/${product}?days=${days}`)); }
    catch (err) { setError(describeError(err)); }
    finally { setBusy(false); }
  }

  async function review(id: string, decision: "ACCEPT" | "EDIT" | "REJECT", qty?: number, sendNow = false) {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      let result = await api.post<RecommendationView>(`/recommendations/${id}/review`, { decision, qty });
      if (sendNow && result.draftOrderId) {
        const orderPath = `/orders/${result.draftOrderId}`;
        try {
          const approved = await api.post<PurchaseOrderView>(`${orderPath}/approve`);
          result = { ...result, orderStatus: approved.status };
          const sent = await api.post<PurchaseOrderView>(`${orderPath}/send`);
          result = { ...result, orderStatus: sent.status };
        } catch (err) {
          const order = await api.get<PurchaseOrderView>(orderPath).catch(() => undefined);
          if (order) result = { ...result, orderStatus: order.status };
          if (order?.status !== "SENT") setError(`The order was saved. ${describeError(err)}`);
        }
      }
      setRecommendations((rows) => rows?.map((row) => row.id === id ? result : row));
    } catch (err) { setError(describeError(err)); }
    finally { setBusy(false); }
  }

  async function refreshRecommendations() {
    setBusy(true);
    setError(undefined);
    try {
      setRecommendations(await api.post<RecommendationView[]>(`/stores/${pharmacyId}/recommendations/refresh`));
    } catch (err) { setError(describeError(err)); }
    finally { setBusy(false); }
  }

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const settings = {
      reorderPoint: Number(form.get("point")),
      lowStockThreshold: Number(form.get("low")),
      reorderTarget: form.get("target") === "" ? null : Number(form.get("target")),
    };
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await api.patch(`/reorder-settings/${product}`, settings);
      setProducts((items) => items.map((item) => item.id === product ? { ...item, ...settings } : item));
      await api.post(`/stores/${pharmacyId}/recommendations/refresh`);
      setNotice("Stock thresholds saved.");
    } catch (err) { setError(describeError(err)); }
    finally { setBusy(false); }
  }

  const selected = products.find((item) => item.id === product);
  const row = recommendations?.find((item) => item.id === recommendationId);
  const title = screen === "forecast" ? "Demand forecast" : screen === "settings" ? "Stock thresholds" :
    screen === "review" ? (row ? row.productName : "Recommendation") : "Forecasts & recommendations";
  const productSearch = productQuery?.trim().toLowerCase() ?? "";
  const productOptions = products
    .filter((item) => item.name.toLowerCase().includes(productSearch) || item.ndc.includes(productSearch))
    .map((item) => ({ id: item.id, title: item.name, detail: item.ndc }));
  function selectProduct(id: string) {
    setProduct(id);
    setForecast(undefined);
    setNotice(undefined);
  }
  const productPicker = (
    <SearchPicker id="forecast-product" label="Product" listLabel="Products" placeholder="Search by name or NDC"
      query={productQuery} options={productOptions}
      selected={selected && { id: selected.id, title: selected.name, detail: selected.ndc }}
      message={productSearch && !productOptions.length ? "No products match." : undefined}
      onQuery={(query) => {
        setProductQuery(query);
        if (query === "") selectProduct("");
      }}
      onSelect={(option) => selectProduct(option.id)}
    />
  );

  return <section className="rh-card">
    <div className="rh-card-heading">
      {screen !== "list" && <BackLink to={FORECASTS_PATH} label="Back to forecasts and recommendations" />}
      <h1>{title}</h1>
    </div>
    {error && <p role="alert" className="rh-alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {screen === "forecast" && <>
      <form className="rh-search" onSubmit={requestForecast}>
        {productPicker}
        <div className="rh-field">
          <label htmlFor="forecast-days">Forecast period</label>
          <select id="forecast-days" value={days} onChange={(event) => { setDays(Number(event.target.value) as ForecastHorizon); setForecast(undefined); }}>
            <option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option>
          </select>
        </div>
        <button className="rh-button" disabled={busy || !product}>View forecast</button>
      </form>
      {forecast && <p role="status">
        Estimated demand is <strong>{forecast.predictedUnits} units</strong> over {forecast.horizonDays} days.
        {forecast.insufficientData ? " Limited sales history. Treat this baseline estimate as provisional." : " Based on recent sales."}
      </p>}
    </>}
    {screen === "settings" && <>
      {productPicker}
      {selected && (
        <form className="rh-search" key={selected.id} onSubmit={saveSettings}>
          <div className="rh-field">
            <label htmlFor="threshold-low">Low-stock threshold</label>
            <input id="threshold-low" name="low" type="number" min="0" max="1000000" defaultValue={selected.lowStockThreshold} required />
          </div>
          <div className="rh-field">
            <label htmlFor="threshold-reorder">Reorder point</label>
            <input id="threshold-reorder" name="point" type="number" min="0" max="1000000" defaultValue={selected.reorderPoint} required />
          </div>
          <div className="rh-field">
            <label htmlFor="threshold-target">Target stock (optional)</label>
            <input id="threshold-target" name="target" type="number" min="0" max="1000000" defaultValue={selected.reorderTarget ?? ""} />
          </div>
          <button className="rh-button" disabled={busy}>Save thresholds</button>
        </form>
      )}
    </>}
    {screen === "list" && <>
      <div className="rh-search">
        <Link className="rh-button rh-button--secondary" to={`${FORECASTS_PATH}/demand`}>Demand forecast</Link>
        <Link className="rh-button rh-button--secondary" to={`${FORECASTS_PATH}/thresholds`}>Stock thresholds</Link>
        <button className="rh-button" type="button" disabled={busy} onClick={() => void refreshRecommendations()}>
          Refresh recommendations
        </button>
      </div>
      {recommendations?.length === 0 && <p>No recommendations or warnings.</p>}
      {!!recommendations?.length && <div className="rh-table-wrap">
        <table className="rh-table">
          <thead><tr><th scope="col">Product</th><th scope="col">Type</th><th scope="col">Suggested units</th><th scope="col">Status</th></tr></thead>
          <tbody>{recommendations.map((item) => <tr key={item.id}>
            <td><Link to={`${FORECASTS_PATH}/recommendations/${item.id}`}>{item.productName}</Link></td>
            <td>{recommendationKind[item.kind]}</td>
            <td>{item.suggestedQty ?? "—"}</td>
            <td>{recommendationStatus(item)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </>}
    {screen === "review" && row && <>
      <h2>{recommendationKind[row.kind]}</h2>
      <RecommendationDetails reason={row.reason} />
      {row.status === "PROPOSED" ? <form className="rh-search" onSubmit={(event) => {
        event.preventDefault();
        const qty = Number(new FormData(event.currentTarget).get("quantity"));
        const sendNow = row.kind === "REORDER" && (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "send";
        void review(row.id, qty === row.suggestedQty || row.kind !== "REORDER" ? "ACCEPT" : "EDIT", qty, sendNow);
      }}>
        {row.suggestedQty !== null && <div className="rh-field">
          <label htmlFor={`qty-${row.id}`}>Order quantity</label>
          <input id={`qty-${row.id}`} name="quantity" type="number" min="1" step="1" defaultValue={row.suggestedQty} required />
        </div>}
        <div className="rh-actions">
          <button className={row.kind === "REORDER" ? "rh-button rh-button--secondary" : "rh-button"} disabled={busy}>
            {row.kind === "REORDER" ? "Save draft" : "Acknowledge"}
          </button>
          {row.kind === "REORDER" && <>
            <button className="rh-button" value="send" disabled={busy}>Send now</button>
            <button type="button" className="rh-button rh-button--secondary" disabled={busy} onClick={() => void review(row.id, "REJECT")}>Dismiss</button>
          </>}
        </div>
      </form> : <p>{recommendationStatus(row)}
        {row.draftOrderId && <> · <Link to={`/staff/orders/${row.draftOrderId}`}>View purchase order</Link></>}</p>}
    </>}
    {screen === "review" && recommendations && !row && <p>Recommendation not found.</p>}
  </section>;
}
