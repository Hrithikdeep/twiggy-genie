// Landing: what makes Twiggy Genie different, a true example built from the real
// chat components, "Try the demo" as the main button, and log in or sign up.
import { type FormEvent, useEffect, useRef, useState } from "react";
import { api, friendlyMessage } from "../api.js";
import { PreviewCard } from "../components/PreviewCard.js";
import { ToolSteps } from "../components/ToolStep.js";
import { EXAMPLE_CART, EXAMPLE_MESSAGE, EXAMPLE_PREVIEW, EXAMPLE_REPLY, EXAMPLE_TOOLS } from "../lib/landing-example.js";
import { renderText } from "../lib/render-text.js";

type Mode = "login" | "signup";

const POINTS = [
  {
    title: "Rules checked in code",
    text: "Your diet and allergies are checked on every dish by the server, not left to the AI. Unsafe dishes are never added.",
  },
  {
    title: "A yes before every order",
    text: "Genie shows a preview with the items, total, ETA and address. Nothing is ordered until you clearly confirm.",
  },
  {
    title: "Works in any MCP assistant",
    text: "Use it here, or connect Cursor or another MCP client with a token. The same rules apply there.",
  },
];

const FACTS = ["120 restaurants", "3,000 dishes", "6 cities", "12 MCP tools"];

export function LandingPage({ onLoggedIn, notice }: { onLoggedIn: () => void; notice: string | null }) {
  const [mode, setMode] = useState<Mode | null>(notice ? "login" : null); // null = form hidden
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<"form" | "demo" | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);

  // Opening the form moves focus to the email field.
  useEffect(() => {
    if (mode) emailRef.current?.focus();
  }, [mode]);

  function openForm(next: Mode) {
    setMode(next);
    setError(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setWorking("form");
    setError(null);
    try {
      if (mode === "signup") await api.signup(email, password);
      else await api.login(email, password);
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
    <div className="landing-page">
      <header className="landing-top">
        <p className="brand">
          <img src="/favicon.svg" alt="" width="28" height="28" />
          Twiggy Genie
        </p>
        <div className="landing-top-actions">
          <button type="button" className="button button-ghost" onClick={() => openForm("login")}>
            Log in
          </button>
          <button type="button" className="button button-secondary" onClick={() => openForm("signup")}>
            Sign up
          </button>
        </div>
      </header>

      <main className="landing" id="main" tabIndex={-1}>
        <section className="hero">
          <div className="hero-text">
            <p className="eyebrow">Food ordering by chat and MCP</p>
            <h1>
              Genie orders your food.
              <span className="hero-line">Never against your diet or allergies. Never without your yes.</span>
            </h1>
            <p className="lead">
              Say what you feel like, in English or Hinglish. Genie finds a dish, fills your cart and shows you a
              preview. You decide.
            </p>

            {notice && <p className="notice notice-info">{notice}</p>}

            <div className="hero-cta">
              <button type="button" className="button button-large" onClick={tryDemo} disabled={working !== null}>
                {working === "demo" ? "Starting the demo..." : "Try the demo"}
              </button>
              <p className="muted small">
                A fresh demo account, no sign-up: veg, peanut allergy, Bengaluru, Rs 500 budget. It includes sample past orders.
              </p>
            </div>
            {error && !mode && (
              <p className="error-text" role="alert">
                {error}
              </p>
            )}

            {mode && (
              <section className="card auth-card" aria-label={mode === "login" ? "Log in" : "Sign up"}>
                <div className="tabs" role="tablist">
                  <button type="button" role="tab" aria-selected={mode === "login"} onClick={() => openForm("login")}>
                    Log in
                  </button>
                  <button type="button" role="tab" aria-selected={mode === "signup"} onClick={() => openForm("signup")}>
                    Sign up
                  </button>
                </div>
                <form onSubmit={submit} className="form">
                  <label>
                    Email
                    <input
                      ref={emailRef}
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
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
                  <div className="button-row">
                    <button type="submit" className="button button-secondary" disabled={working !== null}>
                      {working === "form" ? "Please wait..." : mode === "login" ? "Log in" : "Create account"}
                    </button>
                    <button type="button" className="button button-ghost" onClick={() => setMode(null)}>
                      Close
                    </button>
                  </div>
                </form>
              </section>
            )}
          </div>

          {/* A real chat, drawn with the real components. inert: not clickable or focusable. */}
          <figure className="example" aria-label="Example chat">
            <figcaption className="example-label">Example</figcaption>
            <div className="example-chat" inert>
              <div className="chat-items">
                <div className="bubble-user">{EXAMPLE_MESSAGE}</div>
                <ToolSteps tools={EXAMPLE_TOOLS} />
                <PreviewCard
                  preview={EXAMPLE_PREVIEW}
                  isLatest
                  usedForOrder={false}
                  cart={EXAMPLE_CART}
                  busy={false}
                  onAnswer={() => {}}
                />
                <div className="genie-text">{renderText(EXAMPLE_REPLY)}</div>
              </div>
            </div>
          </figure>
        </section>

        <section className="points" aria-label="Why Twiggy Genie">
          {POINTS.map((point) => (
            <div key={point.title} className="point">
              <h2>{point.title}</h2>
              <p className="muted">{point.text}</p>
            </div>
          ))}
        </section>

        <ul className="facts-line" aria-label="In numbers">
          {FACTS.map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
        <p className="muted small landing-foot">Restaurants, dishes and deliveries in this app are simulated.</p>
      </main>
    </div>
  );
}
