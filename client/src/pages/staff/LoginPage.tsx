import { useState, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import type { SignInChallengeView } from "@pharma/shared";
import { describeError } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { Brand } from "../../components/Brand";

/**
 * Staff sign-in (M01: F1, UC-02):
 *   1. username + password; the server emails a 6-digit code;
 *   2. the code field appears only after the server confirms the email was sent;
 *   3. the code starts a session scoped to the account's pharmacy.
 */
export function LoginPage() {
  const { state, login, verify } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? "/staff";
  const [challenge, setChallenge] = useState<SignInChallengeView | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (state.status === "signedIn") return <Navigate to={from} replace />;

  async function submitCredentials(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setMessage(null);
    try {
      setChallenge(
        await login({ username: String(form.get("username") ?? ""), password: String(form.get("password") ?? "") }),
      );
    } catch (err) {
      setMessage(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!challenge) return;
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setMessage(null);
    try {
      await verify({ challengeId: challenge.challengeId, code: String(form.get("code") ?? "") });
      navigate(from, { replace: true });
    } catch (err) {
      setMessage(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  const error = message ? (
    <div id="login-error" className="rh-alert" role="alert">
      {message}
    </div>
  ) : null;

  return (
    <>
      <header className="rh-header">
        <div className="rh-header__inner">
          <Brand />
        </div>
      </header>
      <main id="main" className="rh-main" style={{ maxWidth: 420 }}>
        <h1>Staff sign-in</h1>
        {challenge === null ? (
          <form key="credentials" onSubmit={submitCredentials} className="rh-card" aria-describedby={message ? "login-error" : undefined}>
            <div className="rh-field">
              <label htmlFor="username">Username</label>
              <input id="username" name="username" autoComplete="username" autoCapitalize="none" required />
            </div>
            <div className="rh-field">
              <label htmlFor="password">Password</label>
              <input id="password" name="password" type="password" autoComplete="current-password" required />
            </div>
            <button className="rh-button" type="submit" disabled={busy}>
              {busy ? "Checking…" : "Continue"}
            </button>
            {error}
          </form>
        ) : (
          <form key="verification" onSubmit={submitCode} className="rh-card" aria-describedby={message ? "login-error" : undefined}>
            <p role="status">
              We emailed a 6-digit sign-in code to <strong>{challenge.sentTo}</strong>. It expires in 10 minutes.
            </p>
            <div className="rh-field">
              <label htmlFor="code">One-time code</label>
              <input
                id="code"
                name="code"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                autoComplete="one-time-code"
                aria-describedby="code-help"
                required
                autoFocus
              />
              <small id="code-help" className="rh-muted">
                {import.meta.env.DEV
                  ? "Development: the email is printed in the server console, and with MFA_MODE=dev the code is 123456."
                  : "Check your email for the code."}
              </small>
            </div>
            <button className="rh-button" type="submit" disabled={busy}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
            <button
              type="button"
              className="rh-button rh-button--secondary"
              style={{ marginLeft: 8 }}
              onClick={() => {
                setChallenge(null);
                setMessage(null);
              }}
            >
              Start over
            </button>
            {error}
          </form>
        )}
      </main>
    </>
  );
}
