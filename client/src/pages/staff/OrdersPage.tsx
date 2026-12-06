import { Link, useLocation, useNavigate, useParams } from "react-router";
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
import { BackLink } from "../../components/BackLink";
import { useSignedInActor } from "../../auth/AuthContext";
import { centsToInput, formatCents, formatDate, ORDER_STATUS_LABELS, parseDollars } from "../../format";

/** A purchase invoice can be linked once the order is approved (M07). */
const INVOICEABLE: PurchaseOrderStatus[] = ["APPROVED", "SENT", "PARTIALLY_RECEIVED", "RECEIVED", "CLOSED_FOR_RECEIVING"];

/**
 * Purchase orders (M07: F13, F14; UC-08). The Pharmacist / Manager drafts, approves or
 * rejects, sends, and links the supplier's invoice. Received quantities come from the
 * goods received notes of inspected deliveries, so there is no "mark received" button.
 */
export function OrdersPage() {
  const [filter, setFilter] = useState<PurchaseOrderStatus | "">("");
  const [orders, setOrders] = useState<PurchaseOrderView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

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

  return (
    <section aria-labelledby="page-title">
      <h1 id="page-title">Purchase orders</h1>

      <div className="rh-search">
        <Link to="new" className="rh-button">New purchase order</Link>
        <div className="rh-order-filter">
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

      {loading && <p role="status">Loading orders…</p>}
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
              <th scope="col">Canceled</th>
              <th scope="col">Remaining</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id}>
                <td><Link to={encodeURIComponent(o.id)}>{o.number}</Link></td>
                <td>{o.supplierName}</td>
                <td>
                  <span className="rh-tag" data-status={o.status}>
                    {ORDER_STATUS_LABELS[o.status]}
                  </span>
                </td>
                <td>{formatDate(o.createdAt)}</td>
                <td className="rh-num">{formatCents(o.totalCents)}</td>
                <td className="rh-num">
                  {sum(o.lines.map((l) => l.receivedQuantity))}
                </td>
                <td className="rh-num">{sum(o.lines.map((l) => l.canceledQuantity ?? 0))}</td>
                <td className="rh-num">{sum(o.lines.map((l) => l.quantity - l.receivedQuantity - (l.canceledQuantity ?? 0)))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!loading && !error && orders.length === 0 ? <p className="rh-muted">No purchase orders.</p> : null}

    </section>
  );
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

type OrderNotice = { message: string; error?: string };

export function NewOrderPage() {
  const actor = useSignedInActor();
  const navigate = useNavigate();
  const [referenceData, setReferenceData] = useState<{ suppliers: SupplierView[]; products: StockView[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([
      api.get<SupplierView[]>("/suppliers"),
      api.get<Page<StockView>>(`/stores/${actor.pharmacyId}/inventory?includeEmpty=true&limit=${PAGE_SIZE_MAX}`),
    ]).then(
      ([suppliers, inventory]) => {
        if (active) setReferenceData({ suppliers: suppliers.filter((supplier) => supplier.active), products: inventory.items });
      },
      (err: unknown) => { if (active) setError(describeError(err)); },
    );
    return () => { active = false; };
  }, [actor.pharmacyId]);

  return (
    <section className="rh-card" aria-labelledby="page-title">
      <header className="rh-card-heading">
        <BackLink to="/staff/orders" label="Back to purchase orders" />
        <h1 id="page-title">New purchase order</h1>
      </header>
      {error && <div className="rh-alert" role="alert">{error}</div>}
      {!error && !referenceData && <p role="status">Loading suppliers and products…</p>}
      {referenceData && <DraftOrderForm {...referenceData} pharmacyId={actor.pharmacyId} onCreated={(order, notice) => {
        navigate(`/staff/orders/${encodeURIComponent(order.id)}`, { state: notice, replace: true });
      }} />}
    </section>
  );
}

export function OrderDetailPage() {
  const { orderId } = useParams();
  const { state } = useLocation();
  const notice = state as OrderNotice | null;
  const [order, setOrder] = useState<PurchaseOrderView | null>(null);
  const [status, setStatus] = useState(notice?.message);
  const [error, setError] = useState<string | null>(notice?.error ?? null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setOrder(null);
    api.get<PurchaseOrderView>(`/orders/${encodeURIComponent(orderId ?? "")}`).then(
      (loaded) => {
        if (active) {
          setOrder(loaded);
          setLoading(false);
        }
      },
      (err: unknown) => {
        if (active) {
          setError(describeError(err));
          setLoading(false);
        }
      },
    );
    return () => { active = false; };
  }, [orderId]);

  return (
    <section className="rh-card">
      <header className="rh-card-heading">
        <BackLink to="/staff/orders" label="Back to purchase orders" />
        <h1>{order ? `${order.number} · ${order.supplierName}` : "Order details"}</h1>
      </header>
      {status && <p role="status">{status}</p>}
      {error && <div className="rh-alert" role="alert">{error}</div>}
      {loading && <p role="status">Loading order…</p>}
      {order && <OrderDetail key={order.id} order={order} onError={setError} onChanged={(updated, message) => {
        setOrder(updated);
        setStatus(message);
      }} />}
    </section>
  );
}

// ---- Draft ------------------------------------------------------------------------

interface DraftLine {
  key: number;
  productId: string;
  quantity: string;
  price: string;
  estimatedTax: string;
}

function DraftOrderForm(props: {
  suppliers: SupplierView[];
  products: StockView[];
  pharmacyId: string | null;
  onCreated: (order: PurchaseOrderView, notice: OrderNotice) => void;
}) {
  const [supplierId, setSupplierId] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([{ key: 1, productId: "", quantity: "", price: "", estimatedTax: "" }]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const supplier = props.suppliers.find((s) => s.id === supplierId);
  const supplierPrice = (productId: string) => supplier?.prices.find((p) => p.productId === productId)?.unitCostCents;

  const amounts = lines.map((line) => {
    const quantity = Number(line.quantity);
    const price = line.price.trim() ? parseDollars(line.price) : supplierPrice(line.productId);
    const tax = parseDollars(line.estimatedTax || "0");
    const subtotal = line.productId && Number.isSafeInteger(quantity) && quantity > 0 && price != null ? quantity * price : null;
    return { subtotal, tax, total: subtotal !== null && tax !== null ? subtotal + tax : null };
  });
  const subtotal = amounts.every((line) => line.subtotal !== null) ? sum(amounts.map((line) => line.subtotal ?? 0)) : null;
  const tax = amounts.every((line) => line.tax !== null) ? sum(amounts.map((line) => line.tax ?? 0)) : null;

  const update = (key: number, patch: Partial<DraftLine>) => setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const sendNow = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "send";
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
      const estimatedTaxCents = parseDollars(l.estimatedTax || "0");
      if (estimatedTaxCents === null) {
        setError(`Line ${i + 1}: enter the estimated tax as a dollar amount.`);
        return;
      }
      body.push({
        productId: l.productId,
        quantity,
        ...(unitPriceCents === undefined ? {} : { unitPriceCents }),
        ...(estimatedTaxCents ? { estimatedTaxCents } : {}),
      });
    }
    setBusy(true);
    try {
      let order = await api.post<PurchaseOrderView>("/orders", { supplierId, lines: body });
      setLines([{ key: Date.now(), productId: "", quantity: "", price: "", estimatedTax: "" }]);
      if (!sendNow) {
        props.onCreated(order, { message: `${order.number} drafted. Review it, then approve or reject it.` });
        return;
      }
      try {
        order = await api.post<PurchaseOrderView>(`/orders/${order.id}/approve`);
        order = await api.post<PurchaseOrderView>(`/orders/${order.id}/send`);
        props.onCreated(order, { message: `${order.number} sent to ${order.supplierName}.` });
      } catch (err) {
        // If a response was lost, recover the latest state before offering the next action.
        order = await api.get<PurchaseOrderView>(`/orders/${order.id}`).catch(() => order);
        if (order.status === "SENT") {
          props.onCreated(order, { message: `${order.number} sent to ${order.supplierName}.` });
        } else {
          props.onCreated(order, {
            message: `${order.number} is saved. Check the order details to continue.`,
            error: describeError(err),
          });
        }
      }
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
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
              <OrderProductPicker id={`line-${l.key}-product`} number={i + 1} pharmacyId={props.pharmacyId}
                products={props.products} value={l.productId} onSelect={(productId) => update(l.key, { productId })} />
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
              <div className="rh-field">
                <label htmlFor={`line-${l.key}-tax`}>Estimated line tax {i + 1} ($)</label>
                <input id={`line-${l.key}-tax`} inputMode="decimal" placeholder="0.00" value={l.estimatedTax}
                  onChange={(e) => update(l.key, { estimatedTax: e.target.value })} />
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
              <p className="rh-line-amount">Line {i + 1} total: <strong>{displayAmount(amounts[i]?.total ?? null)}</strong></p>
            </div>
          );
        })}
        <p className="rh-muted">Leave the price blank to use the supplier's price.</p>
        <button
          type="button"
          className="rh-button rh-button--secondary"
          onClick={() => setLines((prev) => [...prev, { key: Date.now() + prev.length, productId: "", quantity: "", price: "", estimatedTax: "" }])}
        >
          Add line
        </button>
      </fieldset>

      <OrderTotals subtotal={subtotal} tax={tax} taxLabel="Estimated tax" totalLabel="Order total" />
      <div className="rh-form-actions rh-row-actions">
        <button className="rh-button rh-button--secondary" type="submit" disabled={busy}>
          Save draft
        </button>
        <button className="rh-button" type="submit" value="send" disabled={busy}>
          Send now
        </button>
        {busy && <span role="status">Processing order…</span>}
      </div>
      {error ? (
        <div className="rh-alert" role="alert">
          {error}
        </div>
      ) : null}
    </form>
  );
}

function OrderProductPicker({ id, number, pharmacyId, products, value, onSelect }: {
  id: string;
  number: number;
  pharmacyId: string | null;
  products: StockView[];
  value: string;
  onSelect: (productId: string) => void;
}) {
  const [search, setSearch] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const [selected, setSelected] = useState<StockView>();
  const [result, setResult] = useState<{ query: string; items: StockView[]; error?: string }>();
  const query = search?.trim() ?? "";
  const listId = `${id}-results`;
  const currentProduct = selected?.productId === value ? selected : undefined;

  useEffect(() => {
    if (!open || !query || !pharmacyId) return;
    let active = true;
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: query, includeEmpty: "true", limit: String(PAGE_SIZE_MAX) });
      api.get<Page<StockView>>(`/stores/${encodeURIComponent(pharmacyId)}/inventory?${params}`).then(
        (page) => { if (active) setResult({ query, items: page.items }); },
        (err: unknown) => { if (active) setResult({ query, items: [], error: describeError(err) }); },
      );
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [open, pharmacyId, query]);

  const current = result?.query === query ? result : undefined;
  const options = query ? current?.items ?? [] : products;
  const activeOption = options[highlighted];
  useEffect(() => {
    if (open && activeOption) document.getElementById(`${id}-option-${highlighted}`)?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeOption, id, highlighted]);

  function close() {
    setOpen(false);
    setSearch(null);
    setHighlighted(-1);
  }

  function select(product: StockView) {
    setSelected(product);
    onSelect(product.productId);
    close();
  }

  return (
    <div className="rh-field rh-product-picker">
      <label htmlFor={id}>Product {number}</label>
      <input
        id={id}
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && activeOption ? `${id}-option-${highlighted}` : undefined}
        value={search ?? (currentProduct ? `${currentProduct.name} ${currentProduct.strength} · ${currentProduct.ndc}` : "")}
        placeholder="Search by name or NDC"
        onFocus={(event) => { setOpen(true); event.currentTarget.select(); }}
        onClick={() => setOpen(true)}
        onBlur={close}
        onChange={(event) => {
          const text = event.target.value;
          setSearch(text.slice(0, 100));
          setOpen(true);
          setHighlighted(-1);
          if (!text) {
            setSelected(undefined);
            onSelect("");
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
            if (options.length > 0) {
              const step = event.key === "ArrowDown" ? 1 : -1;
              setHighlighted((index) => index < 0
                ? (step === 1 ? 0 : options.length - 1)
                : Math.max(0, Math.min(options.length - 1, index + step)));
            }
          } else if (event.key === "Enter" && open) {
            event.preventDefault();
            if (activeOption) select(activeOption);
          } else if (event.key === "Escape" && open) {
            event.preventDefault();
            close();
          }
        }}
      />
      {open && (
        <div className="rh-product-options">
          <ul id={listId} role="listbox" aria-label={`Products for line ${number}`}>
            {options.map((product, index) => (
              <li key={product.productId} id={`${id}-option-${index}`} role="option" aria-selected={product.productId === value}
                data-highlighted={index === highlighted}
                onMouseDown={(event) => event.preventDefault()} onClick={() => select(product)}>
                <strong>{product.name} {product.strength}</strong>
                <small>{product.ndc} · {product.onHand} on hand</small>
              </li>
            ))}
          </ul>
          {query && !current && <p role="status">Searching products…</p>}
          {current?.error && <p role="alert">{current.error}</p>}
          {current && !current.error && options.length === 0 && <p role="status">No products match.</p>}
        </div>
      )}
    </div>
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
  const [supplierReference, setSupplierReference] = useState("");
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
    <div className="rh-detail">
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
        <table className="rh-table rh-pricing-table">
          <caption className="rh-visually-hidden">Order lines</caption>
          <PricingTableHead />
          <tbody>
            {order.lines.map((l) => (
              <tr key={l.productId}>
                <td>
                  {l.productName} <code className="rh-muted">{l.ndc}</code>
                </td>
                <td className="rh-num">
                  {l.quantity}{" "}
                  <small className="rh-pricing-note">
                    {l.receivedQuantity} received · {l.canceledQuantity ?? 0} canceled · {l.quantity - l.receivedQuantity - (l.canceledQuantity ?? 0)} remaining
                    <br />{l.invoicedQuantity} invoiced
                  </small>
                </td>
                <td className="rh-num">{formatCents(l.unitPriceCents)}</td>
                <td className="rh-num">{formatCents(l.estimatedTaxCents)}</td>
                <td className="rh-num">{formatCents(l.quantity * l.unitPriceCents + l.estimatedTaxCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <OrderTotals subtotal={order.subtotalCents} tax={order.estimatedTaxCents} taxLabel="Estimated tax" totalLabel="Order total" />

      {order.invoices.map((invoice) => <InvoiceComparison key={invoice.id} invoice={invoice} order={order} />)}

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

      {(order.status === "SENT" || order.status === "PARTIALLY_RECEIVED") && (
        <details className="rh-details">
          <summary>Cancel undelivered remainder</summary>
          <form onSubmit={(event) => {
            event.preventDefault();
            void act("cancel-remainder", `${order.number} closed for receiving.`, { supplierReference });
          }}>
            <p>Record the supplier’s cancellation of all units still outstanding.</p>
            <div className="rh-field">
              <label htmlFor="cancellation-reference">Supplier reference</label>
              <input id="cancellation-reference" value={supplierReference} onChange={(event) => setSupplierReference(event.target.value)} maxLength={200} required />
            </div>
            <button className="rh-button" disabled={busy || !supplierReference.trim()}>Confirm cancellation</button>
          </form>
        </details>
      )}

      {INVOICEABLE.includes(order.status) && order.lines.some((line) => availableToInvoice(line) > 0) ? (
        <RecordInvoiceForm key={order.invoices.length} order={order} onRecorded={props.onChanged} />
      ) : null}
    </div>
  );
}

function displayAmount(cents: number | null) {
  return cents === null ? "—" : formatCents(cents);
}

function OrderTotals({ subtotal, tax, taxLabel, totalLabel }: {
  subtotal: number | null;
  tax: number | null;
  taxLabel: string;
  totalLabel: string;
}) {
  return (
    <dl className="rh-order-totals" aria-live="polite">
      <dt>Subtotal</dt><dd>{displayAmount(subtotal)}</dd>
      <dt>{taxLabel}</dt><dd>{displayAmount(tax)}</dd>
      <dt><strong>{totalLabel}</strong></dt>
      <dd><strong>{displayAmount(subtotal !== null && tax !== null ? subtotal + tax : null)}</strong></dd>
    </dl>
  );
}

function unitPriceDifference(ordered: number | undefined, invoiced: number | null) {
  if (ordered === undefined || invoiced === null) return "—";
  const difference = invoiced - ordered;
  if (difference === 0) return "Matches";
  return `${formatCents(Math.abs(difference))} ${difference > 0 ? "higher" : "lower"}`;
}

function PricingTableHead() {
  return (
    <>
      <colgroup>
        <col className="rh-price-product" />
        <col className="rh-price-quantity" />
        <col className="rh-price-unit" />
        <col className="rh-price-tax" />
        <col className="rh-price-total" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col">Product</th>
          <th scope="col" className="rh-num">Quantity</th>
          <th scope="col" className="rh-num">Unit price</th>
          <th scope="col" className="rh-num">Tax</th>
          <th scope="col" className="rh-num">Line total</th>
        </tr>
      </thead>
    </>
  );
}

function InvoiceComparison({ order, invoice }: { order: PurchaseOrderView; invoice: PurchaseOrderView["invoices"][number] }) {
  const ordered = new Map(order.lines.map((line) => [line.productId, line]));
  return (
    <section className="rh-detail">
      <h2>Purchase invoice {invoice.number}</h2>
      <p>{formatDate(invoice.invoiceDate)} · {invoice.currency}</p>
      <div className="rh-table-wrap">
        <table className="rh-table rh-pricing-table">
          <caption className="rh-visually-hidden">Invoice and purchase order price comparison</caption>
          <PricingTableHead />
          <tbody>
            {invoice.lines.map((line) => {
              const poLine = ordered.get(line.productId);
              return (
                <tr key={line.productId}>
                  <td>
                    {poLine?.productName ?? line.productId} {poLine && <code className="rh-muted">{poLine.ndc}</code>}
                  </td>
                  <td className="rh-num">
                    {line.quantity}{" "}
                    <small className="rh-pricing-note">
                      {line.matchedQuantity === line.quantity ? "Quantity matched" : `${line.matchedQuantity} matched · ${line.quantity - line.matchedQuantity} awaiting receipt`}
                    </small>
                  </td>
                  <td className="rh-num">
                    {formatCents(line.unitPriceCents)}{" "}
                    {poLine && <small className="rh-pricing-note">
                      PO {formatCents(poLine.unitPriceCents)} · {unitPriceDifference(poLine.unitPriceCents, line.unitPriceCents)}
                    </small>}
                  </td>
                  <td className="rh-num">{formatCents(line.taxCents)}</td>
                  <td className="rh-num">{formatCents(line.totalCents)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {invoice.lines.some((line) => {
        const poLine = ordered.get(line.productId);
        return poLine && poLine.invoicedQuantity > poLine.quantity - (poLine.canceledQuantity ?? 0);
      }) && <p className="rh-alert">The supplier billed more than the order allows after cancellation. Check with the supplier.</p>}
      <OrderTotals subtotal={invoice.subtotalCents} tax={invoice.taxCents} taxLabel="Invoice tax" totalLabel="Invoice total" />
    </section>
  );
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function availableToInvoice(line: PurchaseOrderView["lines"][number]) {
  return Math.max(0, line.quantity - (line.canceledQuantity ?? 0) - line.invoicedQuantity);
}

function RecordInvoiceForm(props: { order: PurchaseOrderView; onRecorded: (order: PurchaseOrderView, message: string) => void }) {
  const { order } = props;
  const [number, setNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(today);
  const [lines, setLines] = useState(() => {
    const billable = order.lines.filter((line) => availableToInvoice(line) > 0);
    const hasUnbilledReceipts = billable.some((line) => line.receivedQuantity > line.invoicedQuantity);
    return billable.map((line) => {
      const available = availableToInvoice(line);
      const unbilledReceipts = Math.max(0, line.receivedQuantity - line.invoicedQuantity);
      return {
        productId: line.productId, productName: line.productName, orderedUnitPrice: line.unitPriceCents, available,
        quantity: String(hasUnbilledReceipts ? Math.min(available, unbilledReceipts) : available),
        price: centsToInput(line.unitPriceCents), tax: "0.00",
      };
    });
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const parsed = useMemo(
    () =>
      lines.map((l) => ({
        productId: l.productId,
        quantity: Number(l.quantity),
        unitPriceCents: parseDollars(l.price),
        taxCents: parseDollars(l.tax || "0"),
      })),
    [lines],
  );
  const billedLines = parsed.filter((line) => line.quantity !== 0);
  const lineSubtotals = parsed.map((line) => {
    if (line.quantity === 0) return 0;
    return Number.isSafeInteger(line.quantity) && line.quantity > 0 && line.unitPriceCents !== null
      ? line.quantity * line.unitPriceCents
      : null;
  });
  const subtotal = lineSubtotals.every((amount) => amount !== null) ? sum(lineSubtotals.map((amount) => amount ?? 0)) : null;
  const tax = billedLines.every((line) => line.taxCents !== null) ? sum(billedLines.map((line) => line.taxCents ?? 0)) : null;
  const totalCents = subtotal !== null && tax !== null ? subtotal + tax : null;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (totalCents === null) {
      setError("Enter whole-number quantities and dollar amounts such as 4.00.");
      return;
    }
    if (billedLines.length === 0 || parsed.some((line, index) => line.quantity > (lines[index]?.available ?? 0))) {
      setError("Enter at least one billed quantity and stay within the units available to invoice.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const invoice = await api.post<PurchaseInvoiceView>(`/orders/${order.id}/purchase-invoices`, { number, invoiceDate, totalCents, lines: billedLines });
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
        <p className="rh-muted">Enter the quantities on this invoice. Use zero for products it does not bill.</p>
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
        {lines.map((l, i) => {
          const lineSubtotal = lineSubtotals[i];
          const lineTax = parsed[i]?.quantity === 0 ? 0 : parsed[i]?.taxCents;
          const lineTotal = lineSubtotal != null && lineTax != null ? lineSubtotal + lineTax : null;
          return (
            <fieldset className="rh-fieldset rh-line" key={l.productId}>
              <legend>{l.productName}</legend>
              <div className="rh-field">
                <label htmlFor={`pi-${i}-qty`}>Invoiced quantity</label>
                <input id={`pi-${i}-qty`} type="number" min={0} max={l.available} value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} />
                <small className="rh-muted">{l.available} available to invoice</small>
              </div>
              <div className="rh-field">
                <label htmlFor={`pi-${i}-price`}>Unit price ($)</label>
                <input id={`pi-${i}-price`} inputMode="decimal" value={l.price} onChange={(e) => set(i, { price: e.target.value })} />
              </div>
              <div className="rh-field">
                <label htmlFor={`pi-${i}-tax`}>Invoice line tax ($)</label>
                <input id={`pi-${i}-tax`} inputMode="decimal" value={l.tax} onChange={(e) => set(i, { tax: e.target.value })} />
              </div>
              <p className="rh-line-amount">
                PO unit price: <strong>{formatCents(l.orderedUnitPrice)}</strong>
                {" · "}{unitPriceDifference(l.orderedUnitPrice, parseDollars(l.price))}
                {" · Invoice line total: "}<strong>{displayAmount(lineTotal)}</strong>
              </p>
            </fieldset>
          );
        })}
        <OrderTotals subtotal={subtotal} tax={tax} taxLabel="Invoice tax" totalLabel="Invoice total" />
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
