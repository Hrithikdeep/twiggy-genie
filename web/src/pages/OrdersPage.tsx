// Past orders. Open one to see its status history (and cancel it while allowed).
import { useCallback, useEffect, useState } from "react";
import { api, friendlyMessage, type Order, type OrderSummary } from "../api.js";
import { OrderCard } from "../components/OrderCard.js";
import { ErrorState, Loading } from "../components/States.js";
import { statusWord } from "../lib/order-status.js";

// "25 Dec, 14:14"
function whenPlaced(iso: string): string {
  return new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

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

  // The open card changed (cancelled, delivered...): update its row too.
  const updateRow = useCallback((order: Order) => {
    setOrders((rows) => rows?.map((row) => (row.id === order.id ? { ...row, status: order.status } : row)) ?? null);
  }, []);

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
      <div className="page-head">
        <h1>Your orders</h1>
        <p className="muted">Open an order to see its progress. Orders can be cancelled until the kitchen starts preparing.</p>
      </div>
      {error && <ErrorState message={error} onRetry={load} />}
      {!orders && !error && <Loading label="Loading your orders" />}
      {orders && orders.length === 0 && (
        <div className="empty-card">
          <p className="empty-title">No orders yet</p>
          <p className="muted">Orders you place with Genie show up here, with their progress and times.</p>
          <a className="button button-secondary" href="#/chat">
            Ask Genie for something to eat
          </a>
        </div>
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
                <span className="muted">{whenPlaced(order.created_at)}</span>
                <span className={`status-pill status-${order.status.toLowerCase()}`}>{statusWord(order.status)}</span>
                <span className="price">Rs {order.total}</span>
              </button>
              {opening === order.id && <Loading label="Opening the order" />}
              {open?.id === order.id && <OrderCard order={open} onChange={updateRow} />}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
