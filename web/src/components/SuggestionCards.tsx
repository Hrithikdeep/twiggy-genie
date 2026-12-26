// Up to 3 dish ideas for right now, on the empty chat. A click sends a normal
// chat message, so Genie shows a preview and waits for a yes as always.
// Loading or an error never blocks typing: they are just a line of text.
import { useEffect, useState } from "react";
import { api, type Suggestions } from "../api.js";
import { orderMessage } from "../lib/suggestions.js";
import { DishMeta } from "./DishMeta.js";

type State = { status: "loading" } | { status: "error" } | { status: "ready"; data: Suggestions };

export function SuggestionCards({ onSend, disabled }: { onSend: (message: string) => void; disabled: boolean }) {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    api.suggestions().then(
      (data) => !cancelled && setState({ status: "ready", data }),
      () => !cancelled && setState({ status: "error" }),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (state.status === "loading") {
    return (
      <p className="muted small" role="status">
        Finding ideas for right now…
      </p>
    );
  }
  if (state.status === "error" || state.data.suggestions.length === 0) {
    return (
      <p className="muted small" role="status">
        {state.status === "error" ? "Ideas are not available right now." : "No ideas fit your rules right now."} You can
        still type, or try an example below.
      </p>
    );
  }

  const { data } = state;
  return (
    <section aria-labelledby="ideas-label">
      <h3 className="section-label" id="ideas-label">
        Ideas for right now
      </h3>
      <ul className="idea-cards">
        {data.suggestions.map((idea) => (
          <li key={idea.id}>
            <button type="button" className="idea-card" onClick={() => onSend(orderMessage(idea))} disabled={disabled}>
              <span className="idea-name">{idea.name}</span>
              <span className="muted small">{idea.restaurant.name}</span>
              <DishMeta vegType={idea.veg_type} eta={idea.eta_minutes} price={idea.price} />
              <span className="idea-reason small">{idea.reason}</span>
            </button>
          </li>
        ))}
      </ul>
      {data.weather && (
        <p className="muted small idea-credit">
          Weather: <a href="https://open-meteo.com/">Open-Meteo.com</a>
        </p>
      )}
    </section>
  );
}
