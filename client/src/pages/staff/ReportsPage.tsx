import { useState, type FormEvent } from "react";
import { describeError, downloadCsv } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";

const reportTypes = {
  INVENTORY_VALUE: "Inventory value",
  STOCK_MOVEMENT: "Stock movement",
  EXPIRATION_LOSS: "Expiration loss",
  FORECAST_ACCURACY: "Forecast accuracy",
};

export function ReportsPage() {
  const { state } = useAuth();
  const [type, setType] = useState("INVENTORY_VALUE");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function exportReport(event: FormEvent) {
    event.preventDefault();
    const pharmacy = state.status === "signedIn" ? state.actor.pharmacyId : null;
    if (!pharmacy) return;
    setBusy(true);
    setError("");
    try {
      const query = new URLSearchParams({ type, from, to, format: "csv" });
      const file = await downloadCsv(`/stores/${encodeURIComponent(pharmacy)}/reports?${query}`);
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${type.toLowerCase().replaceAll("_", "-")}-${from}-${to}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h1>Reports</h1>
      <form className="rh-search rh-report-form" onSubmit={exportReport}>
        <div className="rh-field">
          <label htmlFor="report-type">Report</label>
          <select className="rh-select" id="report-type" value={type} onChange={event => setType(event.target.value)}>
            {Object.entries(reportTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="rh-field">
          <label htmlFor="report-from">Start date</label>
          <input id="report-from" type="date" max={to || undefined} value={from} required
            onChange={event => setFrom(event.target.value)} />
        </div>
        <div className="rh-field">
          <label htmlFor="report-to">End date</label>
          <input id="report-to" type="date" min={from || undefined} value={to} required
            onChange={event => setTo(event.target.value)} />
        </div>
        <button className="rh-button" disabled={busy}>Download CSV</button>
      </form>
      {error && <p className="rh-alert" role="alert">{error}</p>}
    </section>
  );
}
