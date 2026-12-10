import { Link } from "react-router";
import logo from "../assets/redhawk-logo.png";

export const APP_NAME = "RedHawk Pharmacy";

/** Wordmark: the RedHawk logo on a white tile + name, for use on the red header. */
export function Brand({ to = "/", suffix }: { to?: string; suffix?: string }) {
  return (
    <Link to={to} className="rh-brand">
      <span className="rh-brand__mark" aria-hidden="true">
        <img src={logo} alt="" width="276" height="348" />
      </span>
      <span>
        {APP_NAME}
        {suffix ? <span style={{ fontWeight: 400 }}> · {suffix}</span> : null}
      </span>
    </Link>
  );
}
