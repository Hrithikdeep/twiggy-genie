// An order with its status and history. Checks the server every 5 seconds
// until the order is delivered or cancelled. Cancel shows only while allowed.
import { useEffect, useState } from "react";
import { api, friendlyMessage, type Order } from "../api.js";
import { statusWord } from "../lib/chat-items.js";

const FINAL = ["DELIVERED", "CANCELLED"];
const POLL_MS = 5_000;

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function OrderCard({ order: first }: { order: Order }) {
  const [order, setOrder] = useState(first);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const isFinal = FINAL.includes(order.status);
  const delivered = order.status === "DELIVERED";

  useEffect(() => {
    if (isFinal) return;
    const timer = setInterval(async () => {
      try {
        setOrder(await api.order(order.id));
        setError(null);
      } catch (problem) {
        setError(friendlyMessage(problem)); // keep trying
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [order.id, isFinal]);

  async function cancel() {
    setCancelling(true);
    try {
      setOrder(await api.cancelOrder(order.id));
      setError(null);
    } catch (problem) {
      setError(friendlyMessage(problem));
    } finally {
      setCancelling(false);
    }
  }

  return (
    <section className="card order-card" aria-label={`Order from ${order.restaurant.name}`}>
      <div className="card-head">
        <h3>{order.restaurant.name}</h3>
        <span className={`status-pill status-${order.status.toLowerCase()}`}>{statusWord(order.status)}</span>
      </div>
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
          <dt>{delivered ? "Delivered at" : "Expected by"}</dt>
          <dd>{time(delivered ? (order.history.at(-1)?.changed_at ?? order.estimated_delivery_at) : order.estimated_delivery_at)}</dd>
        </div>
      </dl>
      <ol className="history" aria-label="Status history">
        {order.history.map((step) => (
          <li key={`${step.status}-${step.changed_at}`}>
            <span>{statusWord(step.status)}</span>
            <span className="muted">{time(step.changed_at)}</span>
          </li>
        ))}
      </ol>
      {error && <p className="error-text" role="alert">{error}</p>}
      {order.can_cancel && (
        <div className="button-row">
          <button type="button" className="button button-danger" onClick={cancel} disabled={cancelling}>
            {cancelling ? "Cancelling..." : "Cancel order"}
          </button>
        </div>
      )}
      {!isFinal && <p className="muted card-note">Updates every 5 seconds.</p>}
    </section>
  );
}
