import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ROLES, type AuditEventView, type Role, type StaffUserView, type StoreView } from "@pharma/shared";
import { api, describeError } from "../../api/client";
import { ROLE_LABELS } from "../../auth/AuthContext";

/** System Administrator console (M01: F1, UC-03 staff accounts; M13: F3 audit log). */
export function AdminPage() {
  const [users, setUsers] = useState<StaffUserView[]>([]);
  const [stores, setStores] = useState<StoreView[]>([]);
  const [audit, setAudit] = useState<AuditEventView[]>([]);
  const [created, setCreated] = useState<StaffUserView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [u, s, a] = await Promise.all([
        api.get<StaffUserView[]>("/admin/users"),
        api.get<StoreView[]>("/stores"),
        api.get<AuditEventView[]>("/audit?limit=25"),
      ]);
      setUsers(u);
      setStores(s);
      setAudit(a);
    } catch (err) {
      setError(describeError(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function unlock(user: StaffUserView) {
    try {
      await api.post(`/admin/users/${user.userId}/unlock`);
      await refresh();
    } catch (err) {
      setError(describeError(err));
    }
  }

  const storeName = (id: string | null) => (id === null ? "All pharmacies" : (stores.find((s) => s.id === id)?.name ?? id));

  return (
    <section aria-labelledby="page-title">
      <h1 id="page-title">Administration</h1>
      {error ? (
        <div className="rh-alert" role="alert">
          {error}
        </div>
      ) : null}

      <CreateUserForm
        stores={stores}
        onCreated={(result) => {
          setCreated(result);
          void refresh();
        }}
      />

      {created ? (
        <div className="rh-card rh-secret" role="status">
          <p>
            Account <strong>{created.username}</strong> created for {created.email}. They sign in with their username
            and the temporary password, then a code emailed to that address.
          </p>
          <button type="button" className="rh-button rh-button--secondary" onClick={() => setCreated(null)}>
            Done
          </button>
        </div>
      ) : null}

      <h2>Staff accounts</h2>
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
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.userId}>
                <td>{u.username}</td>
                <td>{u.displayName}</td>
                <td>{u.email}</td>
                <td>{ROLE_LABELS[u.role]}</td>
                <td>{storeName(u.pharmacyId)}</td>
                <td>{u.status}</td>
                <td>
                  {u.status === "LOCKED" ? (
                    <button type="button" className="rh-button rh-button--secondary" onClick={() => void unlock(u)}>
                      Unlock<span className="rh-visually-hidden"> {u.email}</span>
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Recent audit events</h2>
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
            {audit.map((e) => (
              <tr key={e.id}>
                <td>{e.at.replace("T", " ").slice(0, 19)}</td>
                <td>{users.find((u) => u.userId === e.actorId)?.username ?? e.actorId}</td>
                <td>{e.action}</td>
                <td>
                  {e.entityType} <code>{e.entityId}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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
    <details className="rh-card rh-details">
      <summary>Create staff account</summary>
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
    </details>
  );
}
