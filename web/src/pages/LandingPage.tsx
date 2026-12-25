// Landing: what Twiggy Genie is, log in or sign up, or try a demo account.
import { type FormEvent, useState } from "react";
import { api, friendlyMessage } from "../api.js";

export function LandingPage({ onLoggedIn, notice }: { onLoggedIn: () => void; notice: string | null }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<"form" | "demo" | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setWorking("form");
    setError(null);
    try {
      if (mode === "login") await api.login(email, password);
      else await api.signup(email, password);
      onLoggedIn();
    } catch (failure) {
      setError(friendlyMessage(failure));
      setWorking(null);
    }
  }

  async function tryDemo() {
    setWorking("demo");
    setError(null);
    try {
      await api.demo();
      onLoggedIn();
    } catch (failure) {
      setError(friendlyMessage(failure));
      setWorking(null);
    }
  }

  return (
    <main className="landing" id="main" tabIndex={-1}>
      <section className="landing-intro">
        <p className="brand brand-large">
          <img src="/favicon.svg" alt="" width="40" height="40" />
          Twiggy Genie
        </p>
        <h1>Order food by chatting.</h1>
        <ul className="landing-points">
          <li>Say what you feel like eating. Genie finds it, fills your cart and shows a preview.</li>
          <li>Your diet and allergies are checked on every dish, in code, not just by the AI.</li>
          <li>Nothing is ordered until you clearly say yes.</li>
          <li>Use it here, or from Cursor and other AI assistants over MCP.</li>
        </ul>
      </section>

      <section className="card landing-card" aria-label="Log in or sign up">
        {notice && <p className="notice notice-info">{notice}</p>}
        <div className="tabs" role="tablist">
          <button type="button" role="tab" aria-selected={mode === "login"} onClick={() => setMode("login")}>
            Log in
          </button>
          <button type="button" role="tab" aria-selected={mode === "signup"} onClick={() => setMode("signup")}>
            Sign up
          </button>
        </div>
        <form onSubmit={submit} className="form">
          <label>
            Email
            <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              required
              minLength={mode === "signup" ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            {mode === "signup" && <span className="muted small">At least 8 characters.</span>}
          </label>
          {error && (
            <p className="error-text" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="button" disabled={working !== null}>
            {working === "form" ? "Please wait..." : mode === "login" ? "Log in" : "Create account"}
          </button>
        </form>
        <div className="divider">
          <span>or</span>
        </div>
        <button type="button" className="button button-secondary button-wide" onClick={tryDemo} disabled={working !== null}>
          {working === "demo" ? "Starting demo..." : "Try demo"}
        </button>
        <p className="muted small">The demo account is veg, allergic to peanuts, in Bengaluru, with a Rs 500 budget.</p>
      </section>
    </main>
  );
}
