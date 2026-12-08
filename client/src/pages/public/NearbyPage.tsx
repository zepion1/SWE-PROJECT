import { useState, type FormEvent } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import type { NearbyPharmacy } from "@pharma/shared";
import { api, describeError } from "../../api/client";
import type { MedicationSearchState } from "./SearchPage";

export function NearbyPage() {
  const [params] = useSearchParams();
  const productId = params.get("productId");
  const context = useLocation().state as { productName?: string; search?: MedicationSearchState } | null;
  const [zip, setZip] = useState("");
  const [results, setResults] = useState<NearbyPharmacy[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function find(origin: { zip: string } | { lat: string; lng: string }) {
    if (!productId) return;
    setBusy(true);
    setError(null);
    setResults(null);
    try {
      const query = new URLSearchParams({ productId, ...origin });
      setResults(await api.get<NearbyPharmacy[]>(`/public/nearby?${query}`));
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  function byZip(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void find({ zip: zip.trim() });
  }

  function byDevice() {
    setError(null);
    setResults(null);
    if (!navigator.geolocation) {
      setError("Device location is unavailable. Enter a ZIP code instead.");
      return;
    }
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => void find({ lat: String(coords.latitude), lng: String(coords.longitude) }),
      () => {
        setBusy(false);
        setError("Your location could not be used. Enter a ZIP code instead.");
      },
      { timeout: 10_000 },
    );
  }

  return (
    <section aria-labelledby="nearby-title">
      <Link to="/" state={{ search: context?.search }}>Back to medication search</Link>
      <h1 id="nearby-title">Find a pharmacy{context?.productName ? ` for ${context.productName}` : ""}</h1>
      {!productId ? <p>Choose a medication from search results to find pharmacies that have it.</p> : <>
        <p>Enter a ZIP code or allow device location to find pharmacies with this medication in stock.</p>
        <form className="rh-search" onSubmit={byZip}>
          <div className="rh-field">
            <label htmlFor="nearby-zip">ZIP code</label>
            <input id="nearby-zip" value={zip} onChange={(event) => setZip(event.target.value)}
              inputMode="numeric" autoComplete="postal-code" pattern="[0-9]{5}" maxLength={5} required />
          </div>
          <button className="rh-button" disabled={busy}>Find pharmacies</button>
          <button className="rh-button rh-button--secondary" type="button" disabled={busy}
            onClick={byDevice}>Use my location</button>
        </form>
        {error && <p className="rh-alert" role="alert">{error}</p>}
        {results?.length === 0 && <p role="status">No participating pharmacies have this medication in stock.</p>}
        {!!results?.length && <div className="rh-table-wrap">
          <table className="rh-table">
            <thead><tr><th scope="col">Pharmacy</th><th scope="col">Address</th><th scope="col">Distance</th><th scope="col">Directions</th></tr></thead>
            <tbody>{results.map((store) => (
              <tr key={store.storeId}>
                <td>{store.name}</td>
                <td>{store.address}</td>
                <td>{store.distanceMiles.toFixed(1)} mi</td>
                <td>{store.directionsUrl && <a href={store.directionsUrl} rel="noreferrer"
                  aria-label={`Directions to ${store.name}`}>Directions</a>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>}
      </>}
    </section>
  );
}
