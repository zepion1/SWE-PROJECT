import { useLocation, useNavigate, useParams } from "react-router";
import { useEffect, useState, type FormEvent } from "react";
import { SCHEDULE_CLASSES, type ProductView } from "@pharma/shared";
import { api, describeError } from "../../api/client";
import { BackLink } from "../../components/BackLink";
import { parseDollars } from "../../format";
import { hasRole, useSignedInActor } from "../../auth/AuthContext";

function productName(p: ProductView): string {
  return p.brandName ? `${p.brandName} (${p.genericName})` : p.genericName;
}

export function NewProductPage() {
  const actor = useSignedInActor();
  if (!hasRole(actor, "PHARMACIST_MANAGER")) {
    return <p className="rh-alert" role="alert">You don't have access to add products.</p>;
  }
  return <AddProductForm />;
}

export function ProductDetailPage() {
  const actor = useSignedInActor();
  const { productId } = useParams();
  const { state } = useLocation();
  const [product, setProduct] = useState<ProductView | null>(null);
  const message = (state as { message?: string } | null)?.message;
  const [error, setError] = useState<string | null>(null);
  const path = `/stores/${encodeURIComponent(actor.pharmacyId ?? "")}/products/${encodeURIComponent(productId ?? "")}`;

  useEffect(() => {
    let active = true;
    setProduct(null);
    setError(null);
    api.get<ProductView>(path).then(
      (result) => { if (active) setProduct(result); },
      (err: unknown) => { if (active) setError(describeError(err)); },
    );
    return () => { active = false; };
  }, [path]);

  return (
    <section className="rh-card">
      <header className="rh-card-heading">
        <BackLink to="/staff/inventory" label="Back to inventory" />
        <h1>{product ? productName(product) : "Product details"}</h1>
      </header>
      {message && <p role="status">{message}</p>}
      {error && <p className="rh-alert" role="alert">{error}</p>}
      {!product && !error && <p role="status">Loading product…</p>}
      {product && (
        <div>
          <dl className="rh-record-details">
            <dt>NDC</dt><dd><code>{product.ndc}</code></dd>
            <dt>Strength</dt><dd>{product.strength}</dd>
            <dt>Dosage form</dt><dd>{product.dosageForm}</dd>
            <dt>Category</dt><dd>{product.category}</dd>
            <dt>Schedule</dt><dd>{product.scheduleClass === "NONE" ? "Not controlled" : `Schedule ${product.scheduleClass}`}</dd>
            <dt>Status</dt><dd>{product.active ? "Active" : "Inactive"}</dd>
          </dl>
        </div>
      )}
    </section>
  );
}

function AddProductForm() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const form = new FormData(formEl);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const cashPriceCents = parseDollars(text("cashPrice"));
    if (cashPriceCents === null || !Number.isSafeInteger(cashPriceCents)) {
      setError("Enter a valid cash price for this pharmacy.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await api.post<ProductView>("/products", {
        ndc: text("ndc"),
        brandName: text("brandName") || null,
        genericName: text("genericName"),
        strength: text("strength"),
        dosageForm: text("dosageForm"),
        category: text("category"),
        scheduleClass: text("scheduleClass"),
        cashPriceCents,
      });
      navigate(`/staff/inventory/products/${encodeURIComponent(created.id)}`, {
        replace: true,
        state: { message: `${productName(created)} added.` },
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
        <BackLink to="/staff/inventory" label="Back to inventory" />
        <h1>Add product</h1>
      </header>
      <form onSubmit={onSubmit} className="rh-form-grid">
        <Field name="ndc" label="NDC" hint="Keep leading zeros, e.g. 00999-0701-30" pattern="[0-9]+(-[0-9]+)*" required />
        <Field name="genericName" label="Generic name" required />
        <Field name="brandName" label="Brand name (optional)" />
        <Field name="strength" label="Strength" hint="e.g. 50 mcg" required />
        <Field name="dosageForm" label="Dosage form" hint="e.g. Tablet" required />
        <Field name="category" label="Category" required />
        <div className="rh-field">
          <label htmlFor="cash-price">Cash price ($)</label>
          <input id="cash-price" name="cashPrice" inputMode="decimal" required />
        </div>
        <div className="rh-field">
          <label htmlFor="scheduleClass">Controlled-substance schedule</label>
          <select id="scheduleClass" name="scheduleClass" defaultValue="NONE">
            {SCHEDULE_CLASSES.map((s) => (
              <option key={s} value={s}>
                {s === "NONE" ? "Not controlled" : `Schedule ${s}`}
              </option>
            ))}
          </select>
        </div>
        <div className="rh-form-actions">
          <button className="rh-button" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save product"}
          </button>
        </div>
        {error ? (
          <div className="rh-alert" role="alert">
            {error}
          </div>
        ) : null}
      </form>
    </section>
  );
}

function Field(props: { name: string; label: string; hint?: string; pattern?: string; required?: boolean }) {
  const hintId = props.hint ? `${props.name}-hint` : undefined;
  return (
    <div className="rh-field">
      <label htmlFor={props.name}>{props.label}</label>
      <input id={props.name} name={props.name} pattern={props.pattern} required={props.required} aria-describedby={hintId} />
      {props.hint ? (
        <small id={hintId} className="rh-muted">
          {props.hint}
        </small>
      ) : null}
    </div>
  );
}
