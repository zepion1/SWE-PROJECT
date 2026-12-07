import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import type { MovementDetail, MovementKind, MovementSummary, Page, SaleDetail, SaleSummary } from "@pharma/shared";
import { api, describeError } from "../../api/client";
import { BackLink } from "../../components/BackLink";
import { formatCents, formatDate } from "../../format";

const sources: Record<MovementSummary["source"], string> = {
  DELIVERY: "Delivery", SALE: "Sale", CORRECTION: "Count correction",
  DISPOSAL: "Disposal", SUPPLIER_RETURN: "Supplier return",
};
const salePath = (id: string) => `/staff/sales/${encodeURIComponent(id)}`;
const movePath = (kind: MovementKind, id: string) => `/staff/inventory-movements/${kind}/${encodeURIComponent(id)}`;

function useDocument<T>(path: string) {
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>();
  useEffect(() => {
    let active = true;
    api.get<T>(path).then((data) => { if (active) setResult({ path, data }); })
      .catch((err) => { if (active) setResult({ path, error: describeError(err) }); });
    return () => { active = false; };
  }, [path]);
  return result?.path === path ? result : undefined;
}

export function SalesHistoryPage() {
  const [search, setSearch] = useState("");
  const [cursor, setCursor] = useState<string | null>(null);
  const params = new URLSearchParams({ q: search });
  if (cursor) params.set("cursor", cursor);
  const result = useDocument<Page<SaleSummary>>(`/sales?${params}`);

  return <section>
    <div className="rh-checkout-heading"><h1>Sales history</h1><Link to="/staff/checkout" className="rh-button">Checkout</Link></div>
    <div className="rh-field">
      <label htmlFor="sale-search">Find by invoice number</label>
      <input id="sale-search" type="search" maxLength={100} value={search}
        onChange={(event) => { setSearch(event.target.value); setCursor(null); }} />
    </div>
    {result?.error && <p className="rh-alert" role="alert">{result.error}</p>}
    {result?.data && <>
      <div className="rh-table-wrap"><table className="rh-table">
        <thead><tr><th>Sales invoice</th><th>Sold at</th><th className="rh-num">Total</th></tr></thead>
        <tbody>{result.data.items.map((sale) => <tr key={sale.id}>
          <td><Link to={salePath(sale.id)}>{sale.number}</Link></td>
          <td>{new Date(sale.soldAt).toLocaleString()}</td><td className="rh-num">{formatCents(sale.totalCents)}</td>
        </tr>)}</tbody>
      </table></div>
      {!result.data.items.length && <p>No sales found.</p>}
      <PageActions cursor={cursor} next={result.data.nextCursor} onChange={setCursor} />
    </>}
  </section>;
}

export function SaleDetailPage() {
  const { saleId = "" } = useParams();
  const result = useDocument<SaleDetail>(`/sales/${encodeURIComponent(saleId)}`);
  const sale = result?.data;

  return <section className="rh-card">
    <header className="rh-card-heading">
      <BackLink to="/staff/sales" label="Back to sales history" />
      <h1>{sale?.number ?? "Sales invoice"}</h1>
    </header>
    {result?.error && <p className="rh-alert" role="alert">{result.error}</p>}
    {sale && <>
      <p>Sold {new Date(sale.soldAt).toLocaleString()}</p>
      {sale.ginId && sale.ginNumber && <p>Goods issue note <Link to={movePath("GIN", sale.ginId)}>{sale.ginNumber}</Link></p>}
      <div className="rh-table-wrap"><table className="rh-table">
        <thead><tr><th>Product</th><th>NDC</th><th className="rh-num">Quantity</th><th className="rh-num">Unit price</th><th className="rh-num">Tax</th><th className="rh-num">Line total</th></tr></thead>
        <tbody>{sale.lines.map((line) => <tr key={line.id}>
          <td>{line.product}</td><td>{line.ndc}</td><td className="rh-num">{line.quantity}</td>
          <td className="rh-num">{formatCents(line.unitPriceCents)}</td><td className="rh-num">{formatCents(line.taxCents)}</td>
          <td className="rh-num">{formatCents(line.totalCents)}</td>
        </tr>)}</tbody>
        <tfoot>
          <tr><th colSpan={5} className="rh-num">Subtotal</th><td className="rh-num">{formatCents(sale.subtotalCents)}</td></tr>
          <tr><th colSpan={5} className="rh-num">Tax</th><td className="rh-num">{formatCents(sale.taxCents)}</td></tr>
          <tr><th colSpan={5} className="rh-num">Total</th><td className="rh-num"><strong>{formatCents(sale.totalCents)}</strong></td></tr>
        </tfoot>
      </table></div>
    </>}
  </section>;
}

export function InventoryMovementsPage() {
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [cursor, setCursor] = useState<string | null>(null);
  const params = new URLSearchParams({ q: search });
  if (kind) params.set("kind", kind);
  if (cursor) params.set("cursor", cursor);
  const result = useDocument<Page<MovementSummary>>(`/inventory-movements?${params}`);

  return <section>
    <h1>Inventory movements</h1>
    <div className="rh-search">
      <div className="rh-field">
        <label htmlFor="movement-search">Find by document number</label>
        <input id="movement-search" type="search" maxLength={100} value={search}
          onChange={(event) => { setSearch(event.target.value); setCursor(null); }} />
      </div>
      <div className="rh-field">
        <label htmlFor="movement-kind">Document type</label>
        <select id="movement-kind" value={kind} onChange={(event) => { setKind(event.target.value); setCursor(null); }}>
          <option value="">All movements</option>
          <option value="GRN">Goods received notes (GRNs)</option>
          <option value="GIN">Goods issue notes (GINs)</option>
        </select>
      </div>
    </div>
    {result?.error && <p className="rh-alert" role="alert">{result.error}</p>}
    {result?.data && <>
      <div className="rh-table-wrap"><table className="rh-table">
        <thead><tr><th>Document</th><th>Direction</th><th>Source</th><th>Posted at</th></tr></thead>
        <tbody>{result.data.items.map((note) => <tr key={`${note.kind}-${note.id}`}>
          <td><Link to={movePath(note.kind, note.id)}>{note.number}</Link></td>
          <td>{note.kind === "GRN" ? "Stock in" : "Stock out"}</td><td>{sources[note.source]}</td>
          <td>{new Date(note.createdAt).toLocaleString()}</td>
        </tr>)}</tbody>
      </table></div>
      {!result.data.items.length && <p>No movement documents found.</p>}
      <PageActions cursor={cursor} next={result.data.nextCursor} onChange={setCursor} />
    </>}
  </section>;
}

export function InventoryMovementDetailPage() {
  const { kind = "", movementId = "" } = useParams();
  const result = useDocument<MovementDetail>(`/inventory-movements/${encodeURIComponent(kind)}/${encodeURIComponent(movementId)}`);
  const note = result?.data;

  return <section className="rh-card">
    <header className="rh-card-heading">
      <BackLink to="/staff/inventory-movements" label="Back to inventory movements" />
      <h1>{note?.number ?? "Inventory movement"}</h1>
    </header>
    {result?.error && <p className="rh-alert" role="alert">{result.error}</p>}
    {note && <>
      <p>{note.kind === "GRN" ? "Goods received note" : "Goods issue note"} · {sources[note.source]}</p>
      <p>Posted {new Date(note.createdAt).toLocaleString()} by {note.createdBy}</p>
      {note.reason && <p>{note.reason}</p>}
      {note.invoiceId && note.invoiceNumber && <p>Sales invoice <Link to={salePath(note.invoiceId)}>{note.invoiceNumber}</Link></p>}
      {note.orderId && note.orderNumber && <p>Purchase order {note.orderNumber}</p>}
      <div className="rh-table-wrap"><table className="rh-table">
        <thead><tr><th>Product</th><th>NDC</th><th>Lot</th><th>Expiration</th><th className="rh-num">Quantity</th></tr></thead>
        <tbody>{note.lines.map((line) => <tr key={line.id}>
          <td>{line.product}</td><td>{line.ndc}</td><td>{line.lotNumber}</td><td>{formatDate(line.expiresOn)}</td>
          <td className="rh-num">{note.kind === "GRN" ? "+" : "−"}{line.quantity}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
  </section>;
}

function PageActions({ cursor, next, onChange }: { cursor: string | null; next: string | null; onChange: (cursor: string | null) => void }) {
  if (!cursor && !next) return null;
  return <div className="rh-actions">
    {cursor && <button type="button" className="rh-button rh-button--secondary" onClick={() => onChange(null)}>First page</button>}
    {next && <button type="button" className="rh-button rh-button--secondary" onClick={() => onChange(next)}>Next page</button>}
  </div>;
}
