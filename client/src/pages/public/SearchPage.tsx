import { useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router";
import { PUBLIC_AVAILABILITY, type PublicProductResult } from "@pharma/shared";
import { api, describeError } from "../../api/client";

/**
 * Customer medication search (M10: F19, F20, F22). Wired to GET /api/v1/public/search.
 * Shows availability labels only, never quantities.
 */
export interface MedicationSearchState {
  query: string;
  results: PublicProductResult[];
}

export function SearchPage() {
  const previousSearch = useLocation().state?.search as MedicationSearchState | undefined;
  const [query, setQuery] = useState(previousSearch?.query ?? "");
  const [results, setResults] = useState<PublicProductResult[] | null>(previousSearch?.results ?? null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      setResults(await api.get<PublicProductResult[]>(`/public/search?q=${encodeURIComponent(query)}`));
    } catch (err) {
      setResults(null);
      setMessage(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="page-title">
      <h1 id="page-title">Find your medication</h1>
      <p className="rh-muted">Search by brand name, generic name or NDC. No account needed.</p>

      <form className="rh-search" onSubmit={onSubmit} role="search">
        <div className="rh-field">
          <label htmlFor="q">Medication</label>
          <input
            id="q"
            name="q"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="e.g. Atorvastatin or 09999-0102-30"
            required
          />
        </div>
        <button className="rh-button" type="submit" disabled={busy}>
          {busy ? "Searching…" : "Search"}
        </button>
      </form>

      {message ? (
        <div className="rh-alert" role="alert">
          {message}
        </div>
      ) : null}

      {results?.length === 0 && <p role="status">No medications matched your search.</p>}
      {results?.length ? (
        <ul aria-label="Search results">
          {results.map((r) => (
            <li key={r.productId} className="rh-card" style={{ marginTop: 12 }}>
              <strong>{r.name}</strong> {r.strength} {r.dosageForm} · {r.availability} · ${r.cashPrice}
              <div className="rh-muted">{r.pricingNote}</div>
              {r.availability !== PUBLIC_AVAILABILITY.CONTACT_PHARMACY && (
                <Link to={`/nearby?productId=${encodeURIComponent(r.productId)}`}
                  state={{ productName: r.name, search: { query, results } }}
                  aria-label={`Find a pharmacy for ${r.name}`}>
                  Find a pharmacy
                </Link>
              )}
              {r.availability === PUBLIC_AVAILABILITY.OUT_OF_STOCK && (
                <div><Link to={`/account?productId=${encodeURIComponent(r.productId)}`}
                  state={{ search: { query, results } }}>Notify me when back in stock</Link></div>
              )}
              {r.genericAlternatives.length > 0 && (
                <div>Generic alternatives: {r.genericAlternatives.map((item) => item.name).join(", ")}</div>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
