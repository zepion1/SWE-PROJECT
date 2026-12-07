import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { ROLES, type AuditEventView, type Role, type StaffUserView, type StoreView } from "@pharma/shared";
import { api, describeError } from "../../api/client";
import { ROLE_LABELS } from "../../auth/AuthContext";
import { BackLink } from "../../components/BackLink";

function useAdminRecords(includeStores: boolean, includeAudit = false) {
  const [records, setRecords] = useState<{ users: StaffUserView[]; stores: StoreView[]; audit: AuditEventView[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([
      api.get<StaffUserView[]>("/admin/users"),
      includeStores ? api.get<StoreView[]>("/stores") : Promise.resolve([]),
      includeAudit ? api.get<AuditEventView[]>("/audit?limit=25") : Promise.resolve([]),
    ]).then(
      ([users, stores, audit]) => { if (active) setRecords({ users, stores, audit }); },
      (err: unknown) => { if (active) setError(describeError(err)); },
    );
    return () => { active = false; };
  }, [includeStores, includeAudit]);

  return { records, error, setRecords, setError };
}

function pharmacyName(id: string | null, stores: StoreView[]) {
  return id === null ? "All pharmacies" : stores.find((store) => store.id === id)?.name ?? id;
}

export function AdminPage() {
  const { records, error } = useAdminRecords(true);

  return (
    <section>
      <h1>Administration</h1>
      <div className="rh-row-actions">
        <Link className="rh-button" to="new">Create staff account</Link>
        <Link className="rh-button rh-button--secondary" to="audit">Audit log</Link>
      </div>
      <h2>Staff accounts</h2>
      {error && <p className="rh-alert" role="alert">{error}</p>}
      {!records && !error && <p role="status">Loading staff accounts…</p>}
      {records && (
        <div className="rh-table-wrap">
          <table className="rh-table">
            <thead>
              <tr>
                <th scope="col">Username</th>
                <th scope="col">Name</th>
                <th scope="col">Email</th>
                <th scope="col">Role</th>
                <th scope="col">Pharmacy</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {records.users.map((user) => (
                <tr key={user.userId}>
                  <td><Link to={encodeURIComponent(user.userId)}>{user.username}</Link></td>
                  <td>{user.displayName}</td>
                  <td>{user.email}</td>
                  <td>{ROLE_LABELS[user.role]}</td>
                  <td>{pharmacyName(user.pharmacyId, records.stores)}</td>
                  <td>{user.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function StaffAccountPage() {
  const { userId } = useParams();
  const { state } = useLocation();
  const { records, error, setRecords, setError } = useAdminRecords(true);
  const [message, setMessage] = useState<string | null>((state as { message?: string } | null)?.message ?? null);
  const [busy, setBusy] = useState(false);
  const user = records?.users.find((item) => item.userId === userId);

  async function unlock(account: StaffUserView) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await api.post(`/admin/users/${encodeURIComponent(account.userId)}/unlock`);
      const users = await api.get<StaffUserView[]>("/admin/users");
      setRecords((current) => current && { ...current, users });
      setMessage(`${account.username} unlocked.`);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rh-card">
      <header className="rh-card-heading">
        <BackLink to="/staff/admin" label="Back to administration" />
        <h1>{user?.displayName ?? "Staff account"}</h1>
      </header>
      {message && <p role="status">{message}</p>}
      {error && <p className="rh-alert" role="alert">{error}</p>}
      {!records && !error && <p role="status">Loading staff account…</p>}
      {records && !user && <p role="alert">Staff account not found.</p>}
      {records && user && (
        <div>
          <dl className="rh-record-details">
            <dt>Username</dt><dd>{user.username}</dd>
            <dt>Email</dt><dd>{user.email}</dd>
            <dt>Role</dt><dd>{ROLE_LABELS[user.role]}</dd>
            <dt>Pharmacy</dt><dd>{pharmacyName(user.pharmacyId, records.stores)}</dd>
            <dt>Status</dt><dd>{user.status}</dd>
          </dl>
          {user.status === "LOCKED" && (
            <button className="rh-button" disabled={busy} onClick={() => void unlock(user)}>Unlock account</button>
          )}
        </div>
      )}
    </section>
  );
}

export function AuditLogPage() {
  const { records, error } = useAdminRecords(false, true);
  return (
    <section className="rh-card">
      <header className="rh-card-heading">
        <BackLink to="/staff/admin" label="Back to administration" />
        <h1>Recent audit events</h1>
      </header>
      {error && <p className="rh-alert" role="alert">{error}</p>}
      {!records && !error && <p role="status">Loading audit events…</p>}
      {records?.audit.length === 0 && <p>No audit events.</p>}
      {records && records.audit.length > 0 && (
        <div className="rh-table-wrap">
          <table className="rh-table">
            <thead>
              <tr>
                <th scope="col">When (UTC)</th>
                <th scope="col">Actor</th>
                <th scope="col">Action</th>
                <th scope="col">Entity</th>
              </tr>
            </thead>
            <tbody>
              {records.audit.map((event) => (
                <tr key={event.id}>
                  <td>{event.at.replace("T", " ").slice(0, 19)}</td>
                  <td>{records.users.find((user) => user.userId === event.actorId)?.username ?? event.actorId}</td>
                  <td>{event.action}</td>
                  <td>{event.entityType} <code>{event.entityId}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function NewStaffAccountPage() {
  const navigate = useNavigate();
  const [stores, setStores] = useState<StoreView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    api.get<StoreView[]>("/stores").then(
      (items) => { if (active) setStores(items); },
      (err: unknown) => { if (active) setError(describeError(err)); },
    );
    return () => { active = false; };
  }, []);

  return (
    <section className="rh-card">
      <header className="rh-card-heading">
        <BackLink to="/staff/admin" label="Back to administration" />
        <h1>Create staff account</h1>
      </header>
      {error && <p className="rh-alert" role="alert">{error}</p>}
      {!stores && !error && <p role="status">Loading pharmacies…</p>}
      {stores && <CreateUserForm stores={stores} onCreated={(user) => {
        navigate(`/staff/admin/${encodeURIComponent(user.userId)}`, {
          replace: true,
          state: { message: `Account ${user.username} created for ${user.email}. They can sign in with their temporary password and one-time code.` },
        });
      }} />}
    </section>
  );
}

function CreateUserForm({ stores, onCreated }: { stores: StoreView[]; onCreated: (u: StaffUserView) => void }) {
  const [role, setRole] = useState<Role>("TECHNICIAN");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const form = new FormData(formEl);
    setBusy(true);
    setError(null);
    try {
      const result = await api.post<StaffUserView>("/admin/users", {
        username: String(form.get("username") ?? ""),
        email: String(form.get("email") ?? ""),
        displayName: String(form.get("displayName") ?? ""),
        password: String(form.get("password") ?? ""),
        role,
        pharmacyId: role === "SYSTEM_ADMIN" ? null : String(form.get("pharmacyId") ?? ""),
      });
      formEl.reset();
      setRole("TECHNICIAN");
      onCreated(result);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="rh-form-grid">
      <div className="rh-field">
        <label htmlFor="new-username">Username</label>
        <input id="new-username" name="username" autoComplete="off" autoCapitalize="none" pattern="[a-z0-9][a-z0-9._\-]{2,31}" aria-describedby="new-username-help" required />
        <small id="new-username-help" className="rh-muted">3–32 lowercase letters, digits, dots, dashes or underscores.</small>
      </div>
      <div className="rh-field">
        <label htmlFor="new-email">Email (receives sign-in codes)</label>
        <input id="new-email" name="email" type="email" autoComplete="off" required />
      </div>
      <div className="rh-field">
        <label htmlFor="new-name">Display name</label>
        <input id="new-name" name="displayName" required />
      </div>
      <div className="rh-field">
        <label htmlFor="new-password">Temporary password</label>
        <input id="new-password" name="password" type="password" minLength={12} autoComplete="new-password" required />
      </div>
      <div className="rh-field">
        <label htmlFor="new-role">Role</label>
        <select id="new-role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </select>
      </div>
      {role !== "SYSTEM_ADMIN" ? (
        <div className="rh-field">
          <label htmlFor="new-store">Pharmacy</label>
          <select id="new-store" name="pharmacyId" required>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="rh-form-actions">
        <button className="rh-button" type="submit" disabled={busy}>
          {busy ? "Creating…" : "Create account"}
        </button>
      </div>
      {error ? (
        <div className="rh-alert" role="alert">
          {error}
        </div>
      ) : null}
    </form>
  );
}
