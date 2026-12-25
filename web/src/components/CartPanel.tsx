// The live cart: quantity buttons, remove, subtotal, ETA and warnings.
// Chat events update it (use-chat.ts), and so do its own buttons.
import { useState } from "react";
import { api, type Cart, friendlyMessage } from "../api.js";
import { ErrorState, Loading } from "./States.js";

type Props = {
  cart: Cart | null;
  error: string | null;
  busy: boolean; // Genie is replying: wait, so both don't change the cart at once
  onChange: (cart: Cart) => void;
  onReload: () => void;
  ruleHint: string | null; // "Only veg dishes without peanut can be added."
};

export function CartPanel({ cart, error, busy, onChange, onReload, ruleHint }: Props) {
  const [working, setWorking] = useState<string | null>(null); // dish id being changed
  const [problem, setProblem] = useState<string | null>(null);

  async function setQuantity(dishId: string, quantity: number) {
    setWorking(dishId);
    setProblem(null);
    try {
      onChange(await api.setQuantity(dishId, quantity));
    } catch (failure) {
      setProblem(friendlyMessage(failure));
    } finally {
      setWorking(null);
    }
  }

  if (error && !cart) return <ErrorState message={error} onRetry={onReload} />;
  if (!cart) return <Loading label="Loading your cart" />;

  const count = cart.items.reduce((sum, item) => sum + item.quantity, 0);
  const disabled = busy || working !== null;

  return (
    <div className="cart">
      <h2 className="cart-title">Your cart</h2>
      {cart.items.length === 0 ? (
        <div className="empty-card">
          <p className="empty-title">Your cart is empty</p>
          <p className="muted small">Genie adds dishes here as you chat. You can change quantities here too.</p>
          {ruleHint && <p className="rule-hint small">{ruleHint}</p>}
        </div>
      ) : (
        <>
          {cart.restaurant && <p className="muted">{cart.restaurant.name}</p>}
          <ul className="cart-items">
            {cart.items.map((item) => (
              <li key={item.dish_id} className="cart-item">
                <div className="cart-item-name">
                  <span>{item.name}</span>
                  <span className="price">Rs {item.line_total}</span>
                </div>
                <div className="cart-item-actions">
                  <div className="stepper" role="group" aria-label={`Quantity of ${item.name}`}>
                    <button
                      type="button"
                      onClick={() => setQuantity(item.dish_id, item.quantity - 1)}
                      disabled={disabled}
                      aria-label={`One less ${item.name}`}
                    >
                      −
                    </button>
                    <span aria-live="polite">{item.quantity}</span>
                    <button
                      type="button"
                      onClick={() => setQuantity(item.dish_id, item.quantity + 1)}
                      disabled={disabled || item.quantity >= 20}
                      aria-label={`One more ${item.name}`}
                    >
                      +
                    </button>
                  </div>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => setQuantity(item.dish_id, 0)}
                    disabled={disabled}
                  >
                    Remove<span className="visually-hidden"> {item.name}</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <dl className="facts cart-totals">
            <div>
              <dt>Subtotal ({count} {count === 1 ? "item" : "items"})</dt>
              <dd className="price">Rs {cart.subtotal}</dd>
            </div>
            <div>
              <dt>ETA</dt>
              <dd>{cart.eta_minutes === null ? "Unknown" : `${cart.eta_minutes} min`}</dd>
            </div>
          </dl>
          <p className="muted small">Ask Genie to preview and place the order.</p>
        </>
      )}
      {cart.warnings.map((warning) => (
        <p key={warning} className="warning-text">
          {warning}
        </p>
      ))}
      {busy && <p className="muted small">Genie is replying. Cart buttons are paused.</p>}
      {problem && (
        <p className="error-text" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
