import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { api, describeError } from "../../api/client";
import type { MedicationSearchState } from "./SearchPage";

const sessionKey = "redhawk.customerSession";
const sessionHeaders = (token: string) => ({ "X-Customer-Session": token });

interface Customer { email: string }
interface Subscription { id: string; product: string; pharmacy: string; status: "ACTIVE" | "NOTIFIED" | "UNSUBSCRIBED" }
interface NoticeOption { storeProductId: string; product: string; pharmacy: string }
const statuses = { ACTIVE: "Waiting for stock", NOTIFIED: "Notice sent", UNSUBSCRIBED: "Canceled" };

export function CustomerAccountPage() {
  const [params] = useSearchParams();
  const productId = params.get("productId");
  const search = useLocation().state?.search as MedicationSearchState | undefined;
  const [token, setToken] = useState(() => sessionStorage.getItem(sessionKey) ?? "");
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [mode, setMode] = useState<"login" | "register" | "verify">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [options, setOptions] = useState<NoticeOption[] | null>(null);
  const [pharmacy, setPharmacy] = useState("");
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    let active = true;
    api.get<Customer>("/customers/me", sessionHeaders(token)).then(result => {
      if (active) setCustomer(result);
    }).catch(cause => {
      if (!active) return;
      sessionStorage.removeItem(sessionKey);
      setToken("");
      setCustomer(null);
      setError(describeError(cause));
    });
    return () => { active = false; };
  }, [token]);

  useEffect(() => {
    if (!token || !customer) return;
    let active = true;
    api.get<Subscription[]>("/subscriptions", sessionHeaders(token)).then(result => {
      if (active) setSubscriptions(result);
    }).catch(cause => { if (active) setError(describeError(cause)); });
    return () => { active = false; };
  }, [token, customer]);

  useEffect(() => {
    setOptions(null);
    setPharmacy("");
    if (!productId || !customer) return;
    let active = true;
    api.get<NoticeOption[]>(`/public/products/${encodeURIComponent(productId)}/notice-pharmacies`).then(result => {
      if (active) setOptions(result);
    }).catch(cause => { if (active) setError(describeError(cause)); });
    return () => { active = false; };
  }, [productId, customer]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function signIn() {
    const result = await api.post<{ token: string }>("/customers/login", { email, password });
    sessionStorage.setItem(sessionKey, result.token);
    setToken(result.token);
    setPassword("");
    setCode("");
  }

  function submitAccount(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      if (mode === "register") {
        await api.post("/customers/register", { email, password });
        setMode("verify");
      } else if (mode === "verify") {
        await api.post("/customers/verify", { email, code });
        setCode("");
        setMode("login");
      } else {
        await signIn();
      }
    });
  }

  function subscribe(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const subscription = await api.post<Subscription>("/subscriptions", { storeProductId: pharmacy }, sessionHeaders(token));
      setSubscriptions(previous => [subscription, ...previous.filter(item => item.id !== subscription.id)]);
      setPharmacy("");
    });
  }

  return (
    <section>
      {productId && <Link to="/" state={{ search }}>Back to medication search</Link>}
      <h1>{customer ? "Back-in-stock notices" : "Customer account"}</h1>
      {error && <p className="rh-alert" role="alert">{error}</p>}
      {!customer && !token && <>
        <p>{mode === "verify" ? "Enter the verification code from your email, then sign in." :
          "Use a customer account to request a back-in-stock email."}</p>
        <form className="rh-search" onSubmit={submitAccount}>
          <div className="rh-field">
            <label htmlFor="customer-email">Email</label>
            <input id="customer-email" type="email" autoComplete="email" required value={email}
              onChange={event => setEmail(event.target.value)} />
          </div>
          <div className="rh-field">
            {mode === "verify" ? <>
              <label htmlFor="customer-code">Verification code</label>
              <input id="customer-code" autoComplete="one-time-code" required value={code}
                onChange={event => setCode(event.target.value)} />
            </> : <>
              <label htmlFor="customer-password">Password</label>
              <input id="customer-password" type="password" minLength={12} maxLength={128}
                autoComplete={mode === "register" ? "new-password" : "current-password"} required value={password}
                onChange={event => setPassword(event.target.value)} />
            </>}
          </div>
          <button className="rh-button" disabled={busy}>
            {mode === "register" ? "Create account" : mode === "verify" ? "Verify email" : "Sign in"}
          </button>
        </form>
        <p>
          <button type="button" className="rh-button rh-button--secondary" disabled={busy}
            onClick={() => { setMode(mode === "login" ? "register" : "login"); setError(""); }}>
            {mode === "login" ? "Create a customer account" : "Back to sign-in"}
          </button>
          {mode === "login" && <>{" "}<button type="button" className="rh-button rh-button--secondary" disabled={busy}
            onClick={() => { setMode("verify"); setError(""); }}>Verify email</button></>}
        </p>
      </>}
      {customer && <>
        <p>{customer.email}{" "}
          <button className="rh-button rh-button--secondary" disabled={busy} onClick={() => void run(async () => {
            await api.post("/customers/logout", {}, sessionHeaders(token));
            sessionStorage.removeItem(sessionKey);
            setCustomer(null);
            setToken("");
            setSubscriptions([]);
            setOptions(null);
            setMode("login");
          })}>Sign out</button>
        </p>
        {options && options.length > 0 && <form className="rh-search" onSubmit={subscribe}>
          <div className="rh-field">
            <label htmlFor="notice-pharmacy">Pharmacy for {options[0]?.product}</label>
            <select className="rh-select" id="notice-pharmacy" value={pharmacy} required onChange={event => setPharmacy(event.target.value)}>
              <option value="">Select a pharmacy</option>
              {options.map(option => <option key={option.storeProductId} value={option.storeProductId}>{option.pharmacy}</option>)}
            </select>
          </div>
          <button className="rh-button" disabled={busy}>Request notice</button>
        </form>}
        {options?.length === 0 && <p>No pharmacies are accepting notices for this medication.</p>}
        {subscriptions.length === 0 && <p>You have no notices. Search for a medication to request one.</p>}
        {subscriptions.length > 0 && <div className="rh-table-wrap"><table className="rh-table">
          <thead><tr><th scope="col">Medication</th><th scope="col">Pharmacy</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
          <tbody>{subscriptions.map(item => <tr key={item.id}>
            <td>{item.product}</td><td>{item.pharmacy}</td><td>{statuses[item.status]}</td>
            <td>{item.status === "ACTIVE" && <button className="rh-button rh-button--secondary" disabled={busy}
              onClick={() => void run(async () => {
                const canceled = await api.delete<Subscription>(`/subscriptions/${item.id}`, sessionHeaders(token));
                setSubscriptions(previous => previous.map(row => row.id === item.id ? canceled : row));
              })}>Cancel notice</button>}</td>
          </tr>)}</tbody>
        </table></div>}
      </>}
    </section>
  );
}
