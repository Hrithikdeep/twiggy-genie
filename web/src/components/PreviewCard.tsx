// The order preview as a card. Its buttons send a normal chat message, so the
// server's confirmation gate decides, exactly as if the user had typed it.
import { useEffect, useState } from "react";
import type { Cart, Preview } from "../api.js";
import { previewState } from "../lib/chat-items.js";

const STATE_NOTES = {
  active: "",
  old: "A newer preview replaced this one.",
  used: "This preview was used for an order.",
  expired: "Preview expired, ask for a new one.",
  changed: "Cart changed, ask for a new preview.",
};

type Props = {
  preview: Preview;
  isLatest: boolean;
  usedForOrder: boolean;
  cart: Cart | null;
  busy: boolean; // Genie is replying
  onAnswer: (message: string) => void;
};

export function PreviewCard({ preview, isLatest, usedForOrder, cart, busy, onAnswer }: Props) {
  const [now, setNow] = useState(Date.now());

  // Re-check the moment the preview expires, so the buttons turn off on time.
  useEffect(() => {
    const msLeft = Date.parse(preview.expires_at) - Date.now();
    if (!isLatest || msLeft <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), msLeft + 100);
    return () => clearTimeout(timer);
  }, [preview.expires_at, isLatest]);

  const state = previewState({ preview, isLatest, usedForOrder, cart, now });
  const active = state === "active";

  return (
    <section className={`card preview-card${active ? "" : " card-inactive"}`} aria-label="Order preview">
      <div className="card-head">
        <h3>Order preview</h3>
        <span className="muted">{preview.restaurant.name}</span>
      </div>
      <ul className="line-items">
        {preview.items.map((item) => (
          <li key={item.dish_id}>
            <span>
              {item.quantity} x {item.name}
            </span>
            <span className="price">Rs {item.line_total}</span>
          </li>
        ))}
      </ul>
      <dl className="facts">
        <div>
          <dt>Total</dt>
          <dd className="price">Rs {preview.total}</dd>
        </div>
        <div>
          <dt>ETA</dt>
          <dd>{preview.eta_minutes} min</dd>
        </div>
        <div className="facts-wide">
          <dt>Deliver to</dt>
          <dd>{preview.delivery_address ?? "No address in your profile"}</dd>
        </div>
      </dl>
      {preview.needs_extra_confirmation && (
        <p className="warning-text">Needs a second yes: {preview.extra_confirmation_reasons.join(" ")}</p>
      )}
      {preview.warnings.map((warning) => (
        <p key={warning} className="warning-text">
          {warning}
        </p>
      ))}
      {active ? (
        <div className="button-row">
          <button type="button" className="button" disabled={busy} onClick={() => onAnswer("Yes, place order")}>
            Yes, place order
          </button>
          <button type="button" className="button button-secondary" disabled={busy} onClick={() => onAnswer("Not yet")}>
            Not yet
          </button>
        </div>
      ) : (
        <p className="muted card-note">{STATE_NOTES[state]}</p>
      )}
    </section>
  );
}
