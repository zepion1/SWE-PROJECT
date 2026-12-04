import { Link, useLocation, useNavigate, useParams } from "react-router";
import { useEffect, useState, type FormEvent } from "react";
import { PAGE_SIZE_MAX, type Page, type StockView, type SupplierView } from "@pharma/shared";
import { api, describeError } from "../../api/client";
import { ActivationButton } from "../../components/ActivationButton";
import { BackLink } from "../../components/BackLink";
import { useSignedInActor } from "../../auth/AuthContext";
import { centsToInput, formatCents, parseDollars } from "../../format";

/**
 * Suppliers (M07: F12). Suppliers are shared by every RedHawk pharmacy. The
 * Pharmacist / Manager keeps contacts, lead times, minimum orders and unit prices;
 * a draft order line without a price uses the supplier's price.
 */
export function SuppliersPage() {
  const [suppliers, setSuppliers] = useState<SupplierView[] | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api.get<SupplierView[]>("/suppliers").then(
      (items) => { if (active) setSuppliers(items); },
      (err: unknown) => { if (active) setError(describeError(err)); },
    );
    return () => { active = false; };
  }, []);

  async function toggleActive(supplier: SupplierView) {
    setError(null);
    setStatus(null);
    try {
      const updated = await api.patch<SupplierView>(`/suppliers/${encodeURIComponent(supplier.id)}`, { active: !supplier.active });
      setSuppliers((current) => current?.map((item) => item.id === updated.id ? updated : item) ?? null);
      setStatus(`${updated.name} ${updated.active ? "reactivated" : "deactivated"}.`);
    } catch (err) {
      setError(describeError(err));
    }
  }

  return (
    <section aria-labelledby="page-title">
      <h1 id="page-title">Suppliers</h1>
      <p className="rh-muted">Suppliers are shared by all RedHawk pharmacies.</p>

      <Link className="rh-button" to="new">Add supplier</Link>
      {!suppliers && !error && <p role="status">Loading suppliers…</p>}
      {suppliers?.length === 0 && <p>No suppliers.</p>}
      {status && <p role="status">{status}</p>}
      {error ? (
        <div className="rh-alert" role="alert">
          {error}
        </div>
      ) : null}

      <div className="rh-table-wrap">
        <table className="rh-table">
          <caption className="rh-visually-hidden">Suppliers</caption>
          <thead>
            <tr>
              <th scope="col">Supplier</th>
              <th scope="col">Contact</th>
              <th scope="col">Lead time</th>
              <th scope="col">Minimum order</th>
              <th scope="col">Prices</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {suppliers?.map((s) => (
              <tr key={s.id}>
                <td><Link to={encodeURIComponent(s.id)}>{s.name}</Link></td>
                <td>
                  {[s.contactName, s.contactEmail, s.contactPhone].filter(Boolean).join(" · ") || <span className="rh-muted">No contact</span>}
                </td>
                <td className="rh-num">{s.leadDays} days</td>
                <td className="rh-num">{formatCents(s.minimumOrderCents)}</td>
                <td className="rh-num">{s.prices.length}</td>
                <td>
                  <div className="rh-status-cell">
                    <span>{s.active ? "Active" : "Inactive"}</span>
                    <ActivationButton name={s.name} active={s.active} onToggle={() => toggleActive(s)} />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

    </section>
  );
}

export function SupplierDetailPage() {
  const { supplierId } = useParams();
  const { state } = useLocation();
  const actor = useSignedInActor();
  const [supplier, setSupplier] = useState<SupplierView | null>(null);
  const [products, setProducts] = useState<StockView[]>([]);
  const [status, setStatus] = useState<string | null>((state as { message?: string } | null)?.message ?? null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setSupplier(null);
    setError(null);
    Promise.all([
      api.get<SupplierView[]>("/suppliers"),
      api.get<Page<StockView>>(`/stores/${actor.pharmacyId}/inventory?includeEmpty=true&limit=${PAGE_SIZE_MAX}`),
    ]).then(
      ([items, inventory]) => {
        if (!active) return;
        const match = items.find((item) => item.id === supplierId);
        if (!match) {
          setError("Supplier not found.");
          return;
        }
        setProducts([...new Map(inventory.items.map((item) => [item.productId, item])).values()]);
        setSupplier(match);
      },
      (err: unknown) => { if (active) setError(describeError(err)); },
    );
    return () => { active = false; };
  }, [actor.pharmacyId, supplierId]);

  return (
    <section className="rh-card">
      <header className="rh-card-heading">
        <BackLink to="/staff/suppliers" label="Back to suppliers" />
        <h1>{supplier?.name ?? "Supplier details"}</h1>
      </header>
      {status && <p role="status">{status}</p>}
      {error && <p className="rh-alert" role="alert">{error}</p>}
      {!supplier && !error && <p role="status">Loading supplier…</p>}
      {supplier && (
        <>
          <div>
            <dl className="rh-record-details">
              <dt>Contact</dt><dd>{[supplier.contactName, supplier.contactEmail, supplier.contactPhone].filter(Boolean).join(" · ") || "No contact"}</dd>
              <dt>Lead time</dt><dd>{supplier.leadDays} days</dd>
              <dt>Minimum order</dt><dd>{formatCents(supplier.minimumOrderCents)}</dd>
              <dt>Status</dt><dd>{supplier.active ? "Active" : "Inactive"}</dd>
            </dl>
          </div>
          <PriceEditor key={supplier.id} supplier={supplier} products={products} onSaved={(updated) => {
            setSupplier(updated);
            setStatus(`Prices for ${updated.name} saved.`);
          }} />
        </>
      )}
    </section>
  );
}

export function NewSupplierPage() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const form = new FormData(formEl);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const minimumOrderCents = parseDollars(text("minimumOrder") || "0");
    if (minimumOrderCents === null) {
      setError("Enter the minimum order in dollars, e.g. 100.00.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await api.post<SupplierView>("/suppliers", {
        name: text("name"),
        contactName: text("contactName") || null,
        contactEmail: text("contactEmail") || null,
        contactPhone: text("contactPhone") || null,
        leadDays: Number(text("leadDays")),
        minimumOrderCents,
      });
      navigate(`/staff/suppliers/${encodeURIComponent(created.id)}`, {
        replace: true,
        state: { message: `${created.name} added.` },
      });
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rh-card">
      <header className="rh-card-heading">
        <BackLink to="/staff/suppliers" label="Back to suppliers" />
        <h1>Add supplier</h1>
      </header>
      <form onSubmit={onSubmit} className="rh-form-grid">
        <div className="rh-field">
          <label htmlFor="sup-name">Name</label>
          <input id="sup-name" name="name" required maxLength={200} />
        </div>
        <div className="rh-field">
          <label htmlFor="sup-contact">Contact name (optional)</label>
          <input id="sup-contact" name="contactName" maxLength={200} />
        </div>
        <div className="rh-field">
          <label htmlFor="sup-email">Order email</label>
          <input id="sup-email" name="contactEmail" type="email" maxLength={200} />
        </div>
        <div className="rh-field">
          <label htmlFor="sup-phone">Phone</label>
          <input id="sup-phone" name="contactPhone" type="tel" maxLength={200} />
        </div>
        <div className="rh-field">
          <label htmlFor="sup-lead">Lead time (days)</label>
          <input id="sup-lead" name="leadDays" type="number" min={0} max={365} step={1} required />
        </div>
        <div className="rh-field">
          <label htmlFor="sup-min">Minimum order ($)</label>
          <input id="sup-min" name="minimumOrder" inputMode="decimal" placeholder="0.00" />
        </div>
        <p className="rh-muted rh-form-actions">An order can be sent only to a supplier with an email or phone.</p>
        <div className="rh-form-actions">
          <button className="rh-button" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save supplier"}
          </button>
        </div>
        {error ? (
          <div className="rh-alert rh-form-actions" role="alert">
            {error}
          </div>
        ) : null}
      </form>
    </section>
  );
}

/**
 * Unit prices for the products this pharmacy sells. Prices for products sold only at
 * other pharmacies are kept as they are, because the list is replaced as a whole.
 */
function PriceEditor(props: { supplier: SupplierView; products: StockView[]; onSaved: (s: SupplierView) => void }) {
  const { supplier, products } = props;
  const shownIds = new Set(products.map((p) => p.productId));
  const [prices, setPrices] = useState<Record<string, string>>(() =>
    Object.fromEntries(supplier.prices.filter((p) => shownIds.has(p.productId)).map((p) => [p.productId, centsToInput(p.unitCostCents)])),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hidden = supplier.prices.filter((p) => !shownIds.has(p.productId));

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const edited = [];
    for (const p of products) {
      const text = prices[p.productId]?.trim();
      if (!text) continue;
      const unitCostCents = parseDollars(text);
      if (unitCostCents === null) {
        setError(`${p.name} ${p.strength}: enter a dollar amount such as 4.00, or leave it blank.`);
        return;
      }
      edited.push({ productId: p.productId, unitCostCents });
    }
    setBusy(true);
    setError(null);
    try {
      props.onSaved(await api.patch<SupplierView>(`/suppliers/${encodeURIComponent(supplier.id)}`, { prices: [...hidden, ...edited] }));
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="rh-detail" aria-labelledby="prices-title">
      <h2 id="prices-title">Prices from {supplier.name}</h2>
      <form onSubmit={onSubmit}>
        <div className="rh-table-wrap">
          <table className="rh-table">
            <caption className="rh-visually-hidden">Unit price per product</caption>
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col">Unit price ($)</th>
              </tr>
            </thead>
            <tbody>
              {products.map((p) => (
                <tr key={p.productId}>
                  <td>
                    <label htmlFor={`price-${p.productId}`}>
                      {p.name} {p.strength}
                    </label>
                  </td>
                  <td>
                    <input
                      id={`price-${p.productId}`}
                      className="rh-input-small"
                      inputMode="decimal"
                      value={prices[p.productId] ?? ""}
                      onChange={(e) => setPrices((prev) => ({ ...prev, [p.productId]: e.target.value }))}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {hidden.length ? (
          <p className="rh-muted">
            {hidden.length} more price{hidden.length === 1 ? "" : "s"} for products sold at other pharmacies will be kept.
          </p>
        ) : null}
        <button className="rh-button" type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save prices"}
        </button>
        {error ? (
          <div className="rh-alert" role="alert">
            {error}
          </div>
        ) : null}
      </form>
    </article>
  );
}
