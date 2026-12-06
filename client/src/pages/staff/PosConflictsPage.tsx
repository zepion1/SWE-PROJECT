import { useEffect, useState } from "react";
import { api, describeError } from "../../api/client";
import { formatDate } from "../../format";

interface PosConflict {
  externalEventId: string;
  message: string;
  details: { productId: string; requested: number; sellable: number } | null;
  detectedAt: string;
}

export function PosConflictsPage() {
  const [items, setItems] = useState<PosConflict[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    api.get<PosConflict[]>("/sync/conflicts").then(setItems).catch((err) => setError(describeError(err)));
  }, []);

  return (
    <section>
      <h1>Sale sync conflicts</h1>
      {error && <p role="alert" className="rh-alert">{error}</p>}
      {items?.length === 0 && <p className="rh-muted">No sale sync conflicts.</p>}
      {!!items?.length && <div className="rh-table-wrap">
        <table className="rh-table">
          <thead><tr><th>Sale ID</th><th>Detected</th><th>Reason</th><th>Requested</th><th>Sellable at sync</th></tr></thead>
          <tbody>{items.map((item) => <tr key={item.externalEventId}>
            <td><code>{item.externalEventId}</code></td><td>{formatDate(item.detectedAt)}</td><td>{item.message}</td>
            <td>{item.details?.requested ?? "—"}</td><td>{item.details?.sellable ?? "—"}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </section>
  );
}
