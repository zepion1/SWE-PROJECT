import { Link } from "react-router";
import { useEffect, useRef, useState } from "react";
import type { SaleResult } from "@pharma/shared";
import { api, ApiClientError, describeError } from "../../api/client";
import { useSignedInActor } from "../../auth/AuthContext";
import { formatCents } from "../../format";

interface Product {
  id: string;
  ndc: string;
  name: string;
  genericName: string;
  strength: string;
  unitPriceCents: number;
}

interface Line { product: Product; quantity: number }
interface Sale {
  externalEventId: string;
  soldAt: string;
  lines: { productId: string; quantity: number; unitPriceCents: number; taxCents: number }[];
}
type Acknowledgement =
  | { status: "ACCEPTED" | "ALREADY_PROCESSED"; results: SaleResult[] }
  | { status: "CONFLICT"; conflict: { message: string } };

function pendingSales(prefix: string): Sale[] {
  return Object.keys(localStorage).filter((key) => key.startsWith(prefix)).map((key) =>
    JSON.parse(localStorage.getItem(key) ?? "null") as Sale | null
  ).filter((sale): sale is Sale => sale !== null)
    .sort((a, b) => a.soldAt.localeCompare(b.soldAt) || a.externalEventId.localeCompare(b.externalEventId));
}

const isUnavailable = (err: unknown) => err instanceof ApiClientError && err.code === "DEPENDENCY_UNAVAILABLE";
const digits = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "Clear", "0", "⌫"];

export function CheckoutPage() {
  const { pharmacyId, userId } = useSignedInActor();
  const apiPath = `/stores/${encodeURIComponent(pharmacyId ?? "")}`;
  const key = `redhawk.checkout.${encodeURIComponent(pharmacyId ?? "")}.${encodeURIComponent(userId)}.`;
  const prefix = key + "sale.";
  const [products, setProducts] = useState<Product[]>([]);
  const [query, setQuery] = useState("");
  const [cart, setCart] = useState<Line[]>([]);
  const [selected, setSelected] = useState<string>();
  const [replaceQuantity, setReplaceQuantity] = useState(true);
  const [online, setOnline] = useState(navigator.onLine);
  const [pending, setPending] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [invoiceId, setInvoiceId] = useState<string>();
  const [error, setError] = useState("");
  const operation = useRef(false);
  const search = query.trim().toLowerCase();
  const matches = products.filter((p) => `${p.name} ${p.genericName} ${p.strength} ${p.ndc}`.toLowerCase().includes(search));
  const total = cart.reduce((sum, { product, quantity }) => sum + product.unitPriceCents * quantity, 0);
  const canComplete = cart.length > 0 && cart.every((line) => line.quantity > 0) && !busy;

  useEffect(() => {
    let active = true;
    try {
      setPending(pendingSales(prefix).length);
      const cached = localStorage.getItem(key + "products");
      if (cached) setProducts(JSON.parse(cached) as Product[]);
    } catch (err) {
      setError(describeError(err));
    }
    api.get<Product[]>("/checkout/products").then((items) => {
      if (!active) return;
      setProducts(items);
      try { localStorage.setItem(key + "products", JSON.stringify(items)); }
      catch { setError("This browser could not save the product list for offline checkout."); }
    }).catch((err) => {
      if (!active) return;
      if (isUnavailable(err)) setOnline(false);
      else setError(describeError(err));
    });
    return () => { active = false; };
  }, [key, prefix]);

  useEffect(() => {
    function connectivity() { setOnline(navigator.onLine); }
    window.addEventListener("online", connectivity);
    window.addEventListener("offline", connectivity);
    return () => {
      window.removeEventListener("online", connectivity);
      window.removeEventListener("offline", connectivity);
    };
  }, []);

  async function synchronize() {
    if (operation.current || !navigator.onLine) return;
    operation.current = true;
    setBusy(true);
    setError("");
    try {
      let posted = 0;
      let conflicts = 0;
      for (const sale of pendingSales(prefix)) {
        const result = await api.post<Acknowledgement>(apiPath + "/sync/events", sale, undefined, AbortSignal.timeout(8000));
        localStorage.removeItem(prefix + sale.externalEventId);
        setPending(pendingSales(prefix).length);
        if (result.status === "CONFLICT") conflicts++;
        else posted++;
      }
      setOnline(true);
      if (posted || conflicts) setMessage(`Synchronized: ${posted}. Conflicts: ${conflicts}.`);
    } catch (err) {
      if (isUnavailable(err)) setOnline(false);
      setError(describeError(err));
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    function reconnect() { void synchronize(); }
    window.addEventListener("online", reconnect);
    return () => window.removeEventListener("online", reconnect);
  });

  async function completeSale() {
    if (!canComplete || operation.current) return;
    operation.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    setInvoiceId(undefined);
    try {
      const sale: Sale = {
        externalEventId: crypto.randomUUID(),
        soldAt: new Date().toISOString(),
        lines: cart.map(({ product, quantity }) => ({
          productId: product.id, quantity, unitPriceCents: product.unitPriceCents, taxCents: 0,
        })),
      };
      const saleKey = prefix + sale.externalEventId;
      localStorage.setItem(saleKey, JSON.stringify(sale));
      if (navigator.onLine) {
        try {
          const result = await api.post<Acknowledgement>(apiPath + "/sales-events", sale, undefined, AbortSignal.timeout(8000));
          localStorage.removeItem(saleKey);
          setMessage(result.status === "CONFLICT" ? result.conflict.message :
            `Sale complete. Invoice ${result.results[0]?.salesInvoiceNumber}.`);
          if (result.status !== "CONFLICT") setInvoiceId(result.results[0]?.salesInvoiceId);
          setOnline(true);
        } catch (err) {
          if (!isUnavailable(err) && err instanceof ApiClientError && ["INSUFFICIENT_STOCK", "EXPIRED_LOT", "VALIDATION_ERROR", "FORBIDDEN", "UNAUTHENTICATED"].includes(err.code)) {
            localStorage.removeItem(saleKey);
            throw err;
          }
          setMessage("Sale is pending synchronization.");
          if (isUnavailable(err)) setOnline(false);
        }
      } else setMessage("Sale is pending synchronization.");
      setCart([]);
      setSelected(undefined);
      setPending(pendingSales(prefix).length);
    } catch (err) {
      setError(describeError(err));
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }

  function add(product: Product) {
    setCart((items) => items.some((line) => line.product.id === product.id)
      ? items.map((line) => line.product.id === product.id ? { ...line, quantity: Math.min(9999, line.quantity + 1) } : line)
      : [...items, { product, quantity: 1 }]);
    setSelected(product.id);
    setReplaceQuantity(true);
  }

  function changeQuantity(button: string) {
    setCart((items) => items.map((line) => {
      if (line.product.id !== selected) return line;
      const current = String(line.quantity);
      const next = button === "Clear" ? "" : button === "⌫" ? current.slice(0, -1) : replaceQuantity ? button : current + button;
      return { ...line, quantity: Math.min(9999, Number(next)) };
    }));
    setReplaceQuantity(false);
  }

  return (
    <section className="rh-checkout">
      <header className="rh-checkout-heading">
        <h1>Checkout</h1>
        <div className="rh-actions">
          <Link to="/staff/sales">Sales history</Link>
          <span>{online ? "Online" : "Offline"}</span>
          {pending > 0 && <button type="button" className="rh-button rh-button--secondary" disabled={busy}
            onClick={() => void synchronize()}>Sync pending sales ({pending})</button>}
        </div>
      </header>
      {error && <p role="alert" className="rh-alert">{error}</p>}
      {message && <p role="status">{message} {invoiceId && <Link to={`/staff/sales/${encodeURIComponent(invoiceId)}`}>Open invoice</Link>}</p>}
      <div className="rh-checkout-workspace">
        <div className="rh-card">
          <div className="rh-field">
            <label htmlFor="checkout-search">Find a product</label>
            <input id="checkout-search" type="search" placeholder="Name or NDC" value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && matches.length === 1 && !busy && matches[0]) add(matches[0]); }} />
          </div>
          <div className="rh-checkout-products">
            {matches.map((product) => <button type="button" className="rh-checkout-product" key={product.id}
              disabled={busy} onClick={() => add(product)}>
              <span>{product.name} {product.strength}<small>{product.ndc}</small></span>
              <strong>{formatCents(product.unitPriceCents)}</strong>
            </button>)}
          </div>
          {!matches.length && <p className="rh-muted">{online ? "No products found." : "No matching products in the offline catalog."}</p>}
        </div>
        <div className="rh-card">
          <div className="rh-checkout-cart">
            <div>
              <h2>Current sale</h2>
              {cart.length === 0 && <p className="rh-muted">Add a product to start.</p>}
              {cart.map(({ product, quantity }) => <div className="rh-checkout-line" key={product.id}>
                <button type="button" className="rh-checkout-product" aria-pressed={selected === product.id}
                  disabled={busy} onClick={() => { setSelected(product.id); setReplaceQuantity(true); }}>
                  <span>{product.name}<span className="rh-checkout-line-price">{quantity} × {formatCents(product.unitPriceCents)}</span></span>
                  <strong>{formatCents(quantity * product.unitPriceCents)}</strong>
                </button>
                <button className="rh-checkout-remove" type="button" disabled={busy} aria-label={`Remove ${product.name}`}
                  onClick={() => {
                    setCart((items) => items.filter((line) => line.product.id !== product.id));
                    if (selected === product.id) setSelected(undefined);
                  }}>×</button>
              </div>)}
            </div>
            <div className="rh-checkout-keypad" role="group" aria-label="Quantity keypad">
              {digits.map((digit) => <button type="button" key={digit} aria-label={digit === "⌫" ? "Backspace" : digit}
                disabled={!selected || busy} onClick={() => changeQuantity(digit)}>{digit}</button>)}
            </div>
          </div>
          <div className="rh-checkout-heading rh-checkout-total"><span>Total</span><strong>{formatCents(total)}</strong></div>
          <button type="button" className="rh-button rh-checkout-complete" disabled={!canComplete}
            onClick={() => void completeSale()}>Complete sale</button>
        </div>
      </div>
    </section>
  );
}
