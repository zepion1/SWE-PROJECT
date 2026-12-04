import { Link } from "react-router";

export function BackLink({ to, label }: { to: string; label: string }) {
  return (
    <Link className="rh-back-link" to={to} aria-label={label} title={label}>
      <span aria-hidden="true">‹</span>
    </Link>
  );
}
