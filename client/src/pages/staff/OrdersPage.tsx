import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  PURCHASE_ORDER_STATUSES,
  PAGE_SIZE_MAX,
  type Page,
  type PurchaseInvoiceView,
  type PurchaseOrderStatus,
  type PurchaseOrderView,
  type StockView,
  type SupplierView,
} from "@pharma/shared";
import { api, describeError } from "../../api/client";
import { useSignedInActor } from "../../auth/AuthContext";
import { centsToInput, formatCents, formatDate, ORDER_STATUS_LABELS, parseDollars } from "../../format";

/** A purchase invoice can be linked once the order is approved (M07). */
const INVOICEABLE: PurchaseOrderStatus[] = ["APPROVED", "SENT", "PARTIALLY_RECEIVED", "RECEIVED"];

/**
 * Purchase orders (M07: F13, F14; UC-08). The Pharmacist / Manager drafts, approves or
 * rejects, sends, and links the supplier's invoice. Received quantities come from the
 * goods received notes of inspected deliveries, so there is no "mark received" button.
 */
export function OrdersPage() {
  const actor = useSignedInActor();
  const [filter, setFilter] = useState<PurchaseOrderStatus | "">("");
  const [orders, setOrders] = useState<PurchaseOrderView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [suppliers, setSuppliers] = useState<SupplierView[]>([]);
  const [products, setProducts] = useState<StockView[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setOrders(await api.get<PurchaseOrderView[]>(filter ? `/orders?status=${filter}` : "/orders"));
    } catch (err) {
      setError(describeError(err));
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  // Reference data for the draft form: suppliers and the products this pharmacy sells.
  useEffect(() => {
    api
      .get<SupplierView[]>("/suppliers")
      .then(setSuppliers)
      .catch((err: unknown) => setError(describeError(err)));
    api
      .get<Page<StockView>>(`/stores/${actor.pharmacyId}/inventory?includeEmpty=true&limit=${PAGE_SIZE_MAX}`)
      .then((page) => setProducts(page.items))
      .catch((err: unknown) => setError(describeError(err)));
  }, [actor.pharmacyId]);

  const selected = orders.find((o) => o.id === selectedId) ?? null;

  function replace(order: PurchaseOrderView, message: string) {
    setOrders((prev) => (prev.some((o) => o.id === order.id) ? prev.map((o) => (o.id === order.id ? order : o)) : [order, ...prev]));
    setStatus(message);
  }

  return (
    <section aria-labelledby="page-title">
      <h1 id="page-title">Purchase orders</h1>

      <DraftOrderForm
        suppliers={suppliers.filter((s) => s.active)}
        products={products}
        onCreated={(order) => {
          replace(order, `${order.number} drafted. Review it, then approve or reject it.`);
          setSelectedId(order.id);
        }}
      />

      <div className="rh-search">
        <div className="rh-field">
          <label htmlFor="order-status">Status</label>
          <select id="order-status" value={filter} onChange={(e) => setFilter(e.target.value as PurchaseOrderStatus | "")}>
            <option value="">All orders</option>
            {PURCHASE_ORDER_STATUSES.map((s) => (
              <option key={s} value={s}>
                {ORDER_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </div>
      </div>

      <p role="status" className="rh-muted">
        {status}
      </p>
      {error ? (
        <div className="rh-alert" role="alert">
          {error}
        </div>
      ) : null}

      <div className="rh-table-wrap">
        <table className="rh-table">
          <caption className="rh-visually-hidden">Purchase orders, newest first</caption>
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Supplier</th>
              <th scope="col">Status</th>
              <th scope="col">Created</th>
              <th scope="col">Total</th>
              <th scope="col">Received</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id} aria-selected={o.id === selectedId}>
                <td>
                  <button type="button" className="rh-link" onClick={() => setSelectedId(o.id)}>
                    {o.number}
                  </button>
                </td>
                <td>{o.supplierName}</td>
                <td>
                  <span className="rh-tag" data-status={o.status}>
                    {ORDER_STATUS_LABELS[o.status]}
                  </span>
                </td>
                <td>{formatDate(o.createdAt)}</td>
                <td className="rh-num">{formatCents(o.totalCents)}</td>
                <td className="rh-num">
                  {sum(o.lines.map((l) => l.receivedQuantity))} / {sum(o.lines.map((l) => l.quantity))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!loading && !error && orders.length === 0 ? <p className="rh-muted">No purchase orders.</p> : null}

      {selected ? <OrderDetail key={selected.id} order={selected} onChanged={replace} onError={setError} /> : null}
    </section>
  );
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

// ---- Draft ------------------------------------------------------------------------

interface DraftLine {
  key: number;
  productId: string;
  quantity: string;
  price: string;
}

function DraftOrderForm(props: { suppliers: SupplierView[]; products: StockView[]; onCreated: (order: PurchaseOrderView) => void }) {
  const [supplierId, setSupplierId] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([{ key: 1, productId: "", quantity: "", price: "" }]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const supplier = props.suppliers.find((s) => s.id === supplierId);
  const supplierPrice = (productId: string) => supplier?.prices.find((p) => p.productId === productId)?.unitCostCents;

  const update = (key: number, patch: Partial<DraftLine>) => setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const body = [];
    for (const [i, l] of lines.entries()) {
      const quantity = Number(l.quantity);
      if (!l.productId || !Number.isInteger(quantity) || quantity <= 0) {
        setError(`Line ${i + 1}: choose a product and a whole-number quantity above 0.`);
        return;
      }
      const unitPriceCents = l.price.trim() ? parseDollars(l.price) : undefined;
      if (unitPriceCents === null) {
        setError(`Line ${i + 1}: enter the unit price in dollars, e.g. 4.00, or leave it blank for the supplier's price.`);
        return;
      }
      body.push({ productId: l.productId, quantity, ...(unitPriceCents === undefined ? {} : { unitPriceCents }) });
    }
    setBusy(true);
    try {
      const order = await api.post<PurchaseOrderView>("/orders", { supplierId, lines: body });
      setLines([{ key: Date.now(), productId: "", quantity: "", price: "" }]);
      props.onCreated(order);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="rh-card rh-details">
      <summary>New purchase order</summary>
      <form onSubmit={onSubmit}>
        <div className="rh-field">
          <label htmlFor="draft-supplier">Supplier</label>
          <select id="draft-supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} required>
            <option value="">Choose a supplier</option>
            {props.suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.leadDays}-day lead time)
              </option>
            ))}
          </select>
        </div>

        <fieldset className="rh-fieldset">
          <legend>Lines</legend>
          {lines.map((l, i) => {
            const known = supplierPrice(l.productId);
            return (
              <div className="rh-line" key={l.key}>
                <div className="rh-field">
                  <label htmlFor={`line-${l.key}-product`}>Product {i + 1}</label>
                  <select id={`line-${l.key}-product`} value={l.productId} onChange={(e) => update(l.key, { productId: e.target.value })}>
                    <option value="">Choose a product</option>
                    {props.products.map((p) => (
                      <option key={p.productId} value={p.productId}>
                        {p.name} {p.strength} · on hand {p.onHand}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="rh-field">
                  <label htmlFor={`line-${l.key}-qty`}>Quantity {i + 1}</label>
                  <input id={`line-${l.key}-qty`} inputMode="numeric" value={l.quantity} onChange={(e) => update(l.key, { quantity: e.target.value })} />
                </div>
                <div className="rh-field">
                  <label htmlFor={`line-${l.key}-price`}>Unit price {i + 1} ($)</label>
                  <input
                    id={`line-${l.key}-price`}
                    inputMode="decimal"
                    value={l.price}
                    placeholder={known === undefined ? "" : centsToInput(known)}
                    onChange={(e) => update(l.key, { price: e.target.value })}
                  />
                </div>
                {lines.length > 1 ? (
                  <button
                    type="button"
                    className="rh-button rh-button--secondary"
                    aria-label={`Remove line ${i + 1}`}
                    onClick={() => setLines((prev) => prev.filter((x) => x.key !== l.key))}
                  >
                    Remove
                  </button>
                ) : null}
              </div>
            );
          })}
          <p className="rh-muted">Leave the price blank to use the supplier's price.</p>
          <button
            type="button"
            className="rh-button rh-button--secondary"
            onClick={() => setLines((prev) => [...prev, { key: Date.now() + prev.length, productId: "", quantity: "", price: "" }])}
          >
            Add line
          </button>
        </fieldset>

        <div className="rh-form-actions">
          <button className="rh-button" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save draft"}
          </button>
        </div>
        {error ? (
          <div className="rh-alert" role="alert">
            {error}
          </div>
        ) : null}
      </form>
    </details>
  );
}

// ---- Detail and decisions -----------------------------------------------------------

function OrderDetail(props: {
  order: PurchaseOrderView;
  onChanged: (order: PurchaseOrderView, message: string) => void;
  onError: (message: string | null) => void;
}) {
  const { order } = props;
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  async function act(path: string, message: string, body?: unknown) {
    setBusy(true);
    props.onError(null);
    try {
      props.onChanged(await api.post<PurchaseOrderView>(`/orders/${order.id}/${path}`, body), message);
    } catch (err) {
      props.onError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="rh-card rh-detail" aria-labelledby="order-title">
      <h2 id="order-title">
        {order.number} · {order.supplierName}
      </h2>
      <p>
        <span className="rh-tag" data-status={order.status}>
          {ORDER_STATUS_LABELS[order.status]}
        </span>
        Created {formatDate(order.createdAt)}
        {order.approvedAt ? ` · approved ${formatDate(order.approvedAt)}` : ""}
        {order.sentAt ? ` · sent ${formatDate(order.sentAt)}` : ""}
        {order.supplierConfirmation ? ` · supplier confirmation ${order.supplierConfirmation}` : ""}
      </p>

      <div className="rh-table-wrap">
        <table className="rh-table">
          <caption className="rh-visually-hidden">Order lines</caption>
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col">Ordered</th>
              <th scope="col">Unit price</th>
              <th scope="col">Line total</th>
              <th scope="col">Received</th>
            </tr>
          </thead>
          <tbody>
            {order.lines.map((l) => (
              <tr key={l.productId}>
                <td>
                  {l.productName} <code className="rh-muted">{l.ndc}</code>
                </td>
                <td className="rh-num">{l.quantity}</td>
                <td className="rh-num">{formatCents(l.unitPriceCents)}</td>
                <td className="rh-num">{formatCents(l.quantity * l.unitPriceCents)}</td>
                <td className="rh-num">{l.receivedQuantity}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={3}>
                Total
              </th>
              <td className="rh-num">{formatCents(order.totalCents)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>

      {order.invoices.map((inv) => (
        <p key={inv.id}>
          Purchase invoice <strong>{inv.number}</strong> dated {formatDate(inv.invoiceDate)}, {formatCents(inv.totalCents)}.
        </p>
      ))}

      {order.status === "DRAFT" ? (
        <div className="rh-actions">
          <button type="button" className="rh-button" disabled={busy} onClick={() => void act("approve", `${order.number} approved.`)}>
            Approve
          </button>
          <div className="rh-field">
            <label htmlFor="reject-reason">Reason for rejecting</label>
            <input id="reject-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          </div>
          <button
            type="button"
            className="rh-button rh-button--secondary"
            disabled={busy || !reason.trim()}
            onClick={() => void act("reject", `${order.number} rejected. Nothing was sent to the supplier.`, { reason })}
          >
            Reject
          </button>
        </div>
      ) : null}

      {order.status === "APPROVED" ? (
        <div className="rh-actions">
          <button type="button" className="rh-button" disabled={busy} onClick={() => void act("send", `${order.number} sent to ${order.supplierName}.`)}>
            Send to supplier
          </button>
        </div>
      ) : null}

      {INVOICEABLE.includes(order.status) && order.invoices.length === 0 ? (
        <RecordInvoiceForm order={order} onRecorded={props.onChanged} />
      ) : null}
    </article>
  );
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function RecordInvoiceForm(props: { order: PurchaseOrderView; onRecorded: (order: PurchaseOrderView, message: string) => void }) {
  const { order } = props;
  const [number, setNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(today);
  const [lines, setLines] = useState(() =>
    order.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: String(l.quantity), price: centsToInput(l.unitPriceCents), tax: "0.00" })),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const parsed = useMemo(
    () =>
      lines.map((l) => ({
        productId: l.productId,
        quantity: Number(l.quantity),
        unitPriceCents: parseDollars(l.price),
        taxCents: parseDollars(l.tax),
      })),
    [lines],
  );
  const valid = parsed.every((l) => Number.isInteger(l.quantity) && l.quantity > 0 && l.unitPriceCents !== null && l.taxCents !== null);
  const totalCents = valid ? sum(parsed.map((l) => l.quantity * l.unitPriceCents! + l.taxCents!)) : null;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!valid) {
      setError("Enter whole-number quantities and dollar amounts such as 4.00.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const invoice = await api.post<PurchaseInvoiceView>(`/orders/${order.id}/purchase-invoices`, { number, invoiceDate, totalCents, lines: parsed });
      const refreshed = await api.get<PurchaseOrderView>(`/orders/${order.id}`);
      const differences = invoice.priceDifferences.length;
      props.onRecorded(
        refreshed,
        `Invoice ${invoice.number} linked to ${order.number}.` +
          (differences ? ` ${differences === 1 ? "1 price differs" : `${differences} prices differ`} from the order; check with the supplier.` : ""),
      );
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  const set = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((prev) => prev.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  return (
    <details className="rh-details">
      <summary>Record purchase invoice</summary>
      <form onSubmit={onSubmit}>
        <p className="rh-muted">The invoice must list the same products and quantities as the order. It does not change stock.</p>
        <div className="rh-form-grid">
          <div className="rh-field">
            <label htmlFor="pi-number">Supplier invoice number</label>
            <input id="pi-number" value={number} onChange={(e) => setNumber(e.target.value)} required maxLength={64} />
          </div>
          <div className="rh-field">
            <label htmlFor="pi-date">Invoice date</label>
            <input id="pi-date" type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} required />
          </div>
        </div>
        {lines.map((l, i) => (
          <fieldset className="rh-fieldset rh-line" key={l.productId}>
            <legend>{l.productName}</legend>
            <div className="rh-field">
              <label htmlFor={`pi-${i}-qty`}>Invoiced quantity</label>
              <input id={`pi-${i}-qty`} inputMode="numeric" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} />
            </div>
            <div className="rh-field">
              <label htmlFor={`pi-${i}-price`}>Unit price ($)</label>
              <input id={`pi-${i}-price`} inputMode="decimal" value={l.price} onChange={(e) => set(i, { price: e.target.value })} />
            </div>
            <div className="rh-field">
              <label htmlFor={`pi-${i}-tax`}>Tax ($)</label>
              <input id={`pi-${i}-tax`} inputMode="decimal" value={l.tax} onChange={(e) => set(i, { tax: e.target.value })} />
            </div>
          </fieldset>
        ))}
        <p>
          Invoice total: <strong>{totalCents === null ? "—" : formatCents(totalCents)}</strong>
        </p>
        <button className="rh-button" type="submit" disabled={busy}>
          {busy ? "Saving…" : "Link invoice"}
        </button>
        {error ? (
          <div className="rh-alert" role="alert">
            {error}
          </div>
        ) : null}
      </form>
    </details>
  );
}
