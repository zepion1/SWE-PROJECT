import { useState } from "react";

export function ActivationButton({ name, active, onToggle }: {
  name: string;
  active: boolean;
  onToggle: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const label = `${active ? "Deactivate" : "Reactivate"} ${name}`;

  async function toggle() {
    setBusy(true);
    try {
      await onToggle();
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      className="rh-activation-button"
      aria-label={label}
      title={label}
      disabled={busy}
      onClick={() => void toggle()}
    >
      <span aria-hidden="true">{active ? "⊘" : "↻"}</span>
    </button>
  );
}
