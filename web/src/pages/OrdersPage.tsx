// Past orders. Open one to see its status history (and cancel it while allowed).
import { useCallback, useEffect, useState } from "react";
import { api, friendlyMessage, type Order, type OrderSummary } from "../api.js";
import { OrderCard } from "../components/OrderCard.js";
import { EmptyState, ErrorState, Loading } from "../components/States.js";
import { statusWord } from "../lib/chat-items.js";

export function OrdersPage() {
  const [orders, setOrders] = useState<OrderSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Order | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setOrders((await api.orders()).orders);
    } catch (failure) {
      setError(friendlyMessage(failure));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function show(id: string) {
    if (open?.id === id) return setOpen(null); // a second click closes it
    setOpening(id);
    try {
      setOpen(await api.order(id));
    } catch (failure) {
      setError(friendlyMessage(failure));
    } finally {
      setOpening(null);
    }
  }

  return (
    <main className="page" id="main" tabIndex={-1}>
      <h1>Your orders</h1>
      {error && <ErrorState message={error} onRetry={load} />}
      {!orders && !error && <Loading label="Loading your orders" />}
      {orders && orders.length === 0 && (
        <EmptyState title="No orders yet">
          <p className="muted">
            Ask <a href="#/chat">Genie</a> for something to eat.
          </p>
        </EmptyState>
      )}
      {orders && orders.length > 0 && (
        <ul className="order-list">
          {orders.map((order) => (
            <li key={order.id}>
              <button
                type="button"
                className="order-row"
                aria-expanded={open?.id === order.id}
                onClick={() => show(order.id)}
              >
                <span className="order-row-name">{order.restaurant_name}</span>
                <span className="muted">{new Date(order.created_at).toLocaleString()}</span>
                <span className={`status-pill status-${order.status.toLowerCase()}`}>{statusWord(order.status)}</span>
                <span className="price">Rs {order.total}</span>
              </button>
              {opening === order.id && <Loading label="Opening the order" />}
              {open?.id === order.id && <OrderCard order={open} />}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
