import { Link, useLocation, useNavigate, useParams } from "react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { remainingToReceive, type DeliveryCheckResult, type DeliveryCheckView, type DeliveryEntry, type DiscrepancyType, type PurchaseOrderView } from "@pharma/shared";
import { api, describeError } from "../../api/client";
import { useSignedInActor } from "../../auth/AuthContext";
import { BackLink } from "../../components/BackLink";

const DISCREPANCY_LABELS: Record<DiscrepancyType, string> = {
  EXTRA_PRODUCT: "Extra product",
  MISSING_PRODUCT: "Missing product",
  EXPIRED_PRODUCT: "Expired product",
  QUANTITY_DIFFERENCE: "Quantity difference",
};

const blankEntry = () => ({ key: crypto.randomUUID(), ndc: "", lotNumber: "", expiresOn: "", physicalQuantity: 1 });

const RECEIVABLE_STATUSES = ["APPROVED", "SENT", "PARTIALLY_RECEIVED"];

function checksPath(pharmacyId: string | null) {
  return `/stores/${encodeURIComponent(pharmacyId ?? "")}/delivery-checks`;
}

export function DeliveriesPage() {
  const actor = useSignedInActor();
  const { state } = useLocation();
  const message = (state as { message?: string } | null)?.message;
  return (
    <section>
      <h1>Deliveries</h1>
      {message && <p role="status">{message}</p>}
      {actor.role === "TECHNICIAN" ? <OrdersForInspection /> : <PendingDeliveries path={checksPath(actor.pharmacyId)} />}
    </section>
  );
}

function OrdersForInspection() {
  const [orders, setOrders] = useState<PurchaseOrderView[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    Promise.all(RECEIVABLE_STATUSES.map((status) => api.get<PurchaseOrderView[]>(`/orders?status=${status}`))).then(
      (results) => { if (active) setOrders(results.flat()); },
      (err: unknown) => { if (active) setError(describeError(err)); },
    );
    return () => { active = false; };
  }, []);

  return (
    <>
      <h2>Ready for inspection</h2>
      {error && <p role="alert" className="rh-alert">{error}</p>}
      {!orders && !error && <p role="status">Loading purchase orders…</p>}
      {orders?.length === 0 && <p>No open purchase orders to receive.</p>}
      {orders && orders.length > 0 && (
        <div className="rh-table-wrap">
          <table className="rh-table">
            <thead><tr><th scope="col">Order</th><th scope="col">Supplier</th><th scope="col">Recorded invoices</th></tr></thead>
            <tbody>
              {orders.map((order) => (
                <tr key={order.id}>
                  <td><Link to={`inspect/${encodeURIComponent(order.id)}`}>{order.number}</Link></td>
                  <td>{order.supplierName}</td>
                  <td>{order.invoices.length || "None yet"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function InspectDeliveryPage() {
  const actor = useSignedInActor();
  const { orderId } = useParams();
  if (actor.role !== "TECHNICIAN") return <p className="rh-alert" role="alert">You don't have access to inspect deliveries.</p>;
  return <InspectDelivery key={orderId} path={checksPath(actor.pharmacyId)} orderId={orderId ?? ""} />;
}

function InspectDelivery({ path, orderId }: { path: string; orderId: string }) {
  const navigate = useNavigate();
  const [order, setOrder] = useState<PurchaseOrderView | null>(null);
  const [invoiceId, setInvoiceId] = useState("");
  const [entries, setEntries] = useState([blankEntry()]);
  const [preview, setPreview] = useState<{ lines: DeliveryCheckView["lines"]; entries: DeliveryEntry[]; key: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const openInvoices = order?.invoices.filter((item) => order.lines.some((line) => remainingToReceive(line, item) > 0)) ?? [];
  const invoice = openInvoices.find((item) => item.id === invoiceId);
  const expectedProducts = order?.lines.filter((line) => remainingToReceive(line, invoice) > 0) ?? [];

  useEffect(() => {
    let active = true;
    api.get<PurchaseOrderView>(`/orders/${encodeURIComponent(orderId)}`).then(
      (item) => {
        if (!active) return;
        if (!RECEIVABLE_STATUSES.includes(item.status)) {
          setError("This order is not ready for inspection.");
          return;
        }
        const candidates = item.invoices.filter((inv) => item.lines.some((line) => remainingToReceive(line, inv) > 0));
        setInvoiceId(candidates.length === 1 ? candidates[0]?.id ?? "" : "");
        setOrder(item);
      },
      (err: unknown) => { if (active) setError(describeError(err)); },
    );
    return () => { active = false; };
  }, [orderId]);

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || preview || !order) return;
    setBusy(true);
    setError("");
    try {
      const submittedEntries = entries.map(({ ndc, lotNumber, expiresOn, physicalQuantity }) =>
        ({ ndc, lotNumber, expiresOn, physicalQuantity }));
      const lines = await api.post<DeliveryCheckView["lines"]>(`${path}/preview`, {
        purchaseOrderId: order.id,
        purchaseInvoiceId: invoice?.id ?? null,
        entries: submittedEntries,
      });
      setPreview({ lines, entries: submittedEntries, key: crypto.randomUUID() });
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirmInspection() {
    if (busy || !preview || !order) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.post<DeliveryCheckResult>(path, {
        purchaseOrderId: order.id,
        purchaseInvoiceId: invoice?.id ?? null,
        entries: preview.entries,
      }, { "Idempotency-Key": preview.key });
      navigate("/staff/receive", { replace: true, state: {
        message: result.grnId ? "Delivery recorded. The GRN was posted to stock." : "Delivery saved for manager confirmation.",
      } });
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  function changeEntry(key: string, patch: Partial<DeliveryEntry>) {
    setEntries((current) => current.map((entry) => entry.key === key ? { ...entry, ...patch } : entry));
  }

  return (
    <section className="rh-card">
      <header className="rh-card-heading">
        <BackLink to="/staff/receive" label="Back to deliveries" />
        <h1>{order ? `Inspect delivery for ${order.number}` : "Inspect delivery"}</h1>
      </header>
      {error && !preview && <p role="alert" className="rh-alert">{error}</p>}
      {!order && !error && <p role="status">Loading purchase order…</p>}
      {order && (
        <form onSubmit={review}>
          {openInvoices.length > 0 ? (
            <div className="rh-field">
              <label htmlFor="delivery-invoice">Invoice for this shipment</label>
              <select id="delivery-invoice" value={invoiceId} disabled={busy} onChange={(event) => setInvoiceId(event.target.value)}>
                <option value="">Receive without selecting an invoice</option>
                {openInvoices.map((item) => <option key={item.id} value={item.id}>{item.number}</option>)}
              </select>
            </div>
          ) : <p>The receipt can be matched to an invoice when one is recorded.</p>}
          <ul>
            {expectedProducts.map((line) => (
              <li key={line.productId}>{line.productName} ({line.ndc}) · {remainingToReceive(line, invoice)} expected</li>
            ))}
          </ul>
          <datalist id="inspection-ndc-suggestions">
            {expectedProducts.map((line) => <option key={line.productId} value={line.ndc} label={line.productName} />)}
          </datalist>
          {entries.map((entry, index) => (
            <fieldset className="rh-fieldset" key={entry.key} disabled={busy}>
              <legend>Package {index + 1}</legend>
              <div className="rh-form-grid">
                <div className="rh-field">
                  <label htmlFor={`${entry.key}-ndc`}>NDC</label>
                  <input id={`${entry.key}-ndc`} list="inspection-ndc-suggestions" required maxLength={20} value={entry.ndc}
                    onChange={(event) => changeEntry(entry.key, { ndc: event.target.value })} />
                </div>
                <div className="rh-field">
                  <label htmlFor={`${entry.key}-lot`}>Lot number</label>
                  <input id={`${entry.key}-lot`} required maxLength={64} value={entry.lotNumber}
                    onChange={(event) => changeEntry(entry.key, { lotNumber: event.target.value })} />
                </div>
                <div className="rh-field">
                  <label htmlFor={`${entry.key}-expiration`}>Expiration date</label>
                  <input id={`${entry.key}-expiration`} required type="date" value={entry.expiresOn}
                    onChange={(event) => changeEntry(entry.key, { expiresOn: event.target.value })} />
                </div>
                <div className="rh-field">
                  <label htmlFor={`${entry.key}-quantity`}>Physical count</label>
                  <input id={`${entry.key}-quantity`} required type="number" min={0}
                    value={Number.isNaN(entry.physicalQuantity) ? "" : entry.physicalQuantity}
                    onChange={(event) => changeEntry(entry.key, { physicalQuantity: event.target.valueAsNumber })} />
                </div>
              </div>
              <button type="button" className="rh-button rh-button--secondary"
                onClick={() => setEntries((current) => current.filter((item) => item.key !== entry.key))}>Remove package</button>
            </fieldset>
          ))}
          {entries.length === 0 && <p>No packages entered. Outstanding products will be marked missing.</p>}
          <div className="rh-actions">
            <button type="button" className="rh-button rh-button--secondary" disabled={busy}
              onClick={() => setEntries((current) => [...current, blankEntry()])}>Add package</button>
            <button type="submit" className="rh-button" disabled={busy}>Review delivery</button>
          </div>
        </form>
      )}
      {preview && order && <InspectionDialog lines={preview.lines} orderLines={order.lines} invoice={invoice} busy={busy} error={error}
        onDismiss={() => { setPreview(null); setError(""); }}
        onConfirm={() => void confirmInspection()} />}
    </section>
  );
}

function InspectionDialog({ lines, orderLines, invoice, busy, error, onDismiss, onConfirm }: {
  lines: DeliveryCheckView["lines"];
  orderLines: PurchaseOrderView["lines"];
  invoice: PurchaseOrderView["invoices"][number] | undefined;
  busy: boolean;
  error: string;
  onDismiss: () => void;
  onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);
  const needsReview = lines.some((line) => line.discrepancyType !== null);
  const counted = lines.reduce((sum, line) => sum + line.physicalQuantity, 0);
  const ordered = new Map(orderLines.map((line) => [line.ndc, line]));

  return (
    <dialog ref={dialog} className="rh-dialog" aria-labelledby="inspection-summary" aria-describedby="inspection-confirmation"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onDismiss();
      }}>
      <h2 id="inspection-summary">{needsReview ? "Manager review required" : "Ready to receive"}</h2>
      <p id="inspection-confirmation">
        {needsReview
          ? "Submitting sends this delivery to a manager. Stock stays unchanged until they confirm what to keep."
          : `Confirming creates a GRN and adds ${counted} ${counted === 1 ? "unit" : "units"} to Stock on hand.`}
      </p>
      <div className="rh-table-wrap">
        <table className="rh-table rh-inspection-summary">
          <caption className="rh-visually-hidden">Reviewed delivery counts</caption>
          <thead>
            <tr><th scope="col">Product and lot</th><th scope="col" className="rh-num">Counted</th><th scope="col">Result</th></tr>
          </thead>
          <tbody>
            {lines.map((line) => {
              const product = ordered.get(line.ndc);
              const difference = line.discrepancyType === "QUANTITY_DIFFERENCE" || line.discrepancyType === "MISSING_PRODUCT";
              return (
                <tr key={line.id}>
                  <td>
                    <strong>{product?.productName ?? line.ndc}</strong>
                    {line.lotNumber && <small className="rh-pricing-note">Lot {line.lotNumber} · Expires {line.expiresOn}</small>}
                  </td>
                  <td className="rh-num">{line.physicalQuantity}</td>
                  <td>
                    {line.discrepancyType ? <strong>{DISCREPANCY_LABELS[line.discrepancyType]}</strong> : "Matches"}
                    {difference && product && <small className="rh-pricing-note">Expected {remainingToReceive(product, invoice)}</small>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {error && <p className="rh-alert" role="alert">{error}</p>}
      <div className="rh-row-actions">
        <button type="button" className="rh-button rh-button--secondary" disabled={busy} onClick={onDismiss}>Edit counts</button>
        <button type="button" className="rh-button" disabled={busy} onClick={onConfirm}>
          {needsReview ? "Send for manager review" : "Confirm and receive"}
        </button>
      </div>
    </dialog>
  );
}

function usePendingDeliveries(path: string) {
  const [pending, setPending] = useState<DeliveryCheckView[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    api.get<DeliveryCheckView[]>(`${path}/pending`).then(
      (checks) => { if (active) setPending(checks); },
      (err: unknown) => { if (active) setError(describeError(err)); },
    );
    return () => { active = false; };
  }, [path]);

  return { pending, error };
}

function PendingDeliveries({ path }: { path: string }) {
  const { pending, error } = usePendingDeliveries(path);
  return (
    <>
      <h2>Awaiting confirmation</h2>
      {error && <p role="alert" className="rh-alert">{error}</p>}
      {!pending && !error && <p role="status">Loading pending deliveries…</p>}
      {pending?.length === 0 && <p>No deliveries awaiting confirmation.</p>}
      {pending && pending.length > 0 && (
        <div className="rh-table-wrap">
          <table className="rh-table">
            <thead><tr><th scope="col">Order</th><th scope="col">Invoice</th></tr></thead>
            <tbody>
              {pending.map((check) => (
                <tr key={check.deliveryCheckId}>
                  <td><Link to={`review/${encodeURIComponent(check.deliveryCheckId)}`}>{check.orderNumber}</Link></td>
                  <td>{check.invoiceNumber ?? "No invoice selected"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function ReviewDeliveryPage() {
  const actor = useSignedInActor();
  const { checkId } = useParams();
  if (actor.role !== "PHARMACIST_MANAGER") return <p className="rh-alert" role="alert">You don't have access to confirm deliveries.</p>;
  return <ReviewDelivery path={checksPath(actor.pharmacyId)} checkId={checkId ?? ""} />;
}

function ReviewDelivery({ path, checkId }: { path: string; checkId: string }) {
  const { pending, error } = usePendingDeliveries(path);
  const navigate = useNavigate();
  const check = pending?.find((item) => item.deliveryCheckId === checkId);

  return (
    <section className="rh-card">
      <header className="rh-card-heading">
        <BackLink to="/staff/receive" label="Back to deliveries" />
        <h1>Confirm delivery</h1>
      </header>
      {error && <p className="rh-alert" role="alert">{error}</p>}
      {!pending && !error && <p role="status">Loading delivery…</p>}
      {pending && !check && <p role="alert">Delivery is no longer awaiting confirmation.</p>}
      {check && <ConfirmDelivery key={check.deliveryCheckId} check={check} path={path} onComplete={(result) => {
        navigate("/staff/receive", { replace: true, state: {
          message: result.grnId ? "Delivery confirmed. The GRN was posted to stock." : "Delivery confirmed with zero units kept.",
        } });
      }} />}
    </section>
  );
}

function ConfirmDelivery({ check, path, onComplete }: {
  check: DeliveryCheckView;
  path: string;
  onComplete: (result: DeliveryCheckResult) => void;
}) {
  const [kept, setKept] = useState<Record<string, number>>({});
  const [explanation, setExplanation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      onComplete(await api.post<DeliveryCheckResult>(`${path}/${check.deliveryCheckId}/confirm`, {
        explanation,
        kept: check.lines.map((line) => ({ deliveryCheckLineId: line.id, keptQuantity: kept[line.id] ?? 0 })),
      }));
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <h2>{check.orderNumber}{check.invoiceNumber && ` · Invoice ${check.invoiceNumber}`}</h2>
      {check.lines.map((line) => {
        const canKeep = line.physicalQuantity > 0 && line.discrepancyType !== "EXPIRED_PRODUCT" && line.discrepancyType !== "EXTRA_PRODUCT";
        return (
          <div className="rh-field" key={line.id}>
            <label htmlFor={line.id}>
              {line.ndc}{line.lotNumber ? ` · Lot ${line.lotNumber}` : ""} · {line.physicalQuantity} counted
              {line.discrepancyType && ` · ${DISCREPANCY_LABELS[line.discrepancyType]}`} · Quantity kept
            </label>
            <input id={line.id} type="number" min={0} max={canKeep ? line.physicalQuantity : 0} required
              disabled={!canKeep || busy} value={Number.isNaN(kept[line.id]) ? "" : kept[line.id] ?? 0}
              onChange={(event) => {
                const quantity = event.target.valueAsNumber;
                setKept((current) => ({ ...current, [line.id]: quantity }));
              }} />
          </div>
        );
      })}
      <div className="rh-field">
        <label htmlFor={`explanation-${check.deliveryCheckId}`}>Explanation</label>
        <textarea id={`explanation-${check.deliveryCheckId}`} value={explanation} required maxLength={1000}
          onChange={(event) => setExplanation(event.target.value)} />
      </div>
      {error && <p role="alert" className="rh-alert">{error}</p>}
      <button className="rh-button" disabled={busy}>Confirm kept quantities</button>
    </form>
  );
}
