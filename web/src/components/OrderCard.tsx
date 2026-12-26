// An order with a progress line. Fetches a fresh copy once when it shows (the
// copy it got may be old). After that the page's live stream updates it.
import { useEffect, useRef, useState } from "react";
import { api, ApiError, friendlyMessage, type Order } from "../api.js";
import { liveOrders } from "../lib/live-orders.js";
import { isFinal, newerOrder, orderProgress, orderTimeFact, statusWord } from "../lib/order-status.js";

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

type Props = {
  order: Order;
  onChange?: (order: Order) => void; // the Orders page updates its list row
};

export function OrderCard({ order: given, onChange }: Props) {
  const [order, setOrderState] = useState(given);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false); // "Cancel this order?" is showing
  const [cancelling, setCancelling] = useState(false);
  const sending = useRef(false); // blocks a second cancel even before React re-renders
  const final = isFinal(order.status);

  // Every new copy goes through "newer wins", so an old copy can never bring back
  // the Cancel button for an order that is already cancelled.
  function setOrder(fresh: Order) {
    setOrderState((current) => newerOrder(current, fresh));
  }

  // A newer copy from the chat (Genie cancelled or tracked it).
  useEffect(() => setOrder(given), [given]);

  // Tell the page (the Orders list row) when the status changes.
  useEffect(() => onChange?.(order), [order, onChange]);

  // One fresh copy right away (the one we were given may be old), then live updates.
  // A finished order never changes, so it neither asks nor listens.
  useEffect(() => {
    if (final) return;
    let stopped = false;
    liveOrders.watch(order);
    const stopListening = liveOrders.subscribe((fresh) => {
      if (fresh.id === order.id) {
        setOrder(fresh);
        setError(null);
      }
    });
    api.order(order.id).then(
      (fresh) => {
        if (stopped) return;
        liveOrders.watch(fresh);
        setOrder(fresh);
      },
      (problem) => {
        if (!stopped) setError(friendlyMessage(problem));
      },
    );
    return () => {
      stopped = true;
      stopListening();
    };
  }, [order.id, final]);

  async function cancel() {
    if (sending.current) return;
    sending.current = true;
    setCancelling(true);
    try {
      setOrder(await api.cancelOrder(order.id));
      setError(null);
    } catch (problem) {
      setError(friendlyMessage(problem));
      // Already cancelled or too late: show what the order really is now.
      if (problem instanceof ApiError && problem.code === "CANNOT_CANCEL") {
        setOrder(await api.order(order.id).catch(() => order));
      }
    } finally {
      sending.current = false;
      setCancelling(false);
      setAsking(false);
    }
  }

  const fact = orderTimeFact(order);
  const steps = orderProgress(order);

  return (
    <section className="card order-card" aria-label={`Order from ${order.restaurant.name}`}>
      <div className="card-head">
        <div>
          <p className="card-kicker">Order</p>
          <h3>{order.restaurant.name}</h3>
        </div>
        <span className={`status-pill status-${order.status.toLowerCase()}`}>{statusWord(order.status)}</span>
      </div>

      <ol className={`progress progress-${steps.length}`} aria-label="Order progress">
        {steps.map((step) => (
          <li key={step.status} className={`progress-step progress-${step.state}`}>
            <span className="progress-dot" aria-hidden="true" />
            <span className="progress-label">{step.label}</span>
            <span className="progress-time">{step.time ? time(step.time) : <span className="visually-hidden">not yet</span>}</span>
          </li>
        ))}
      </ol>

      <ul className="line-items">
        {order.items.map((item) => (
          <li key={item.dish_id}>
            <span>
              {item.quantity} x {item.dish_name}
            </span>
            <span className="price">Rs {item.line_total}</span>
          </li>
        ))}
      </ul>
      <dl className="facts">
        <div>
          <dt>Total</dt>
          <dd className="price">Rs {order.total}</dd>
        </div>
        <div>
          <dt>{fact.label}</dt>
          <dd>{time(fact.time)}</dd>
        </div>
      </dl>

      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {order.can_cancel && !final && (
        <div className="button-row">
          {asking ? (
            <>
              <span className="confirm-question">Cancel this order?</span>
              <button type="button" className="button button-danger" onClick={cancel} disabled={cancelling}>
                {cancelling ? "Cancelling..." : "Yes, cancel"}
              </button>
              <button type="button" className="button button-secondary" onClick={() => setAsking(false)} disabled={cancelling}>
                Keep order
              </button>
            </>
          ) : (
            <button type="button" className="button button-secondary" onClick={() => setAsking(true)}>
              Cancel order
            </button>
          )}
        </div>
      )}
    </section>
  );
}
