// The first card on the empty chat: "Your usual" (with how many times it was
// ordered) or "Your last order". Shown only when it can be ordered right now.
// A click sends a normal chat message: Genie adds it, shows a preview and waits
// for a yes. Loading, an error or nothing to offer: the card simply is not there.
import { useEffect, useState } from "react";
import { api, type Usual } from "../api.js";
import { usualMessage } from "../lib/suggestions.js";

export function UsualCard({ onSend, disabled }: { onSend: (message: string) => void; disabled: boolean }) {
  const [usual, setUsual] = useState<Usual | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.usual().then(
      (data) => !cancelled && setUsual(data),
      () => {}, // no card; the ideas and examples are still there
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const message = usual ? usualMessage(usual) : null;
  if (!usual || usual.kind === "none" || !message) return null;

  const isUsual = usual.kind === "usual";
  return (
    <section aria-labelledby="usual-label">
      <h3 className="section-label" id="usual-label">
        {isUsual ? "Your usual" : "Your last order"}
      </h3>
      <button type="button" className="idea-card usual-card" onClick={() => onSend(message)} disabled={disabled}>
        <span className="idea-name">
          {usual.items.map((item) => `${item.quantity} x ${item.name}`).join(", ")}
        </span>
        <span className="muted small">{usual.restaurant.name}</span>
        <span className="small">
          <span className="price">Rs {usual.total}</span>
          {isUsual && ` · ordered ${usual.times_ordered} times`}
        </span>
      </button>
    </section>
  );
}
