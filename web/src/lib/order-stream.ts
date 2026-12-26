// Live order updates for this page: one EventSource on GET /api/events, shared
// by every order card and the chat.
// - The stream breaks: reconnect after 1, 2, 4, 8, 16, then every 30 seconds.
// - While it is broken: ask the server every 15 seconds about the orders on
//   this page that are not finished yet. No such order: no request at all.
// - Back again: the server sends the current state, the asking stops.
import type { Order } from "../api.js";
import { isFinal, newerOrder } from "./order-status.js";

export const RECONNECT_WAITS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
export const FALLBACK_POLL_MS = 15_000;

// The parts of the browser's EventSource we use (tests pass a fake one).
export type EventSourceLike = {
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  close(): void;
};

export type StreamDeps = {
  openEventSource: (url: string) => EventSourceLike;
  fetchOrder: (id: string) => Promise<Order>;
};

export type OrderListener = (order: Order) => void;

export function createOrderStream(deps: StreamDeps) {
  const listeners = new Set<OrderListener>();
  const known = new Map<string, Order>(); // the newest copy of each order on this page
  let source: EventSourceLike | null = null;
  let failures = 0; // breaks in a row, for the growing wait
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  // A copy of an order arrived (stream or poll): keep the newer one, tell everyone.
  function deliver(order: Order) {
    const current = known.get(order.id);
    const newest = current ? newerOrder(current, order) : order;
    known.set(order.id, newest);
    for (const listener of [...listeners]) listener(newest);
  }

  function connect() {
    const next = deps.openEventSource("/api/events");
    source = next;
    next.addEventListener("order", (event) => deliver(JSON.parse(event.data).order));
    next.addEventListener("open", () => {
      failures = 0;
      stopPolling();
    });
    next.addEventListener("error", () => {
      // We do the reconnecting ourselves, with growing waits.
      next.close();
      if (source !== next) return;
      source = null;
      startPolling();
      const wait = RECONNECT_WAITS_MS[Math.min(failures, RECONNECT_WAITS_MS.length - 1)];
      failures += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, wait);
    });
  }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(() => {
      for (const order of known.values()) {
        if (isFinal(order.status)) continue; // finished orders never change
        deps.fetchOrder(order.id).then(deliver, () => {}); // a failed ask: try again in 15 s
      }
    }, FALLBACK_POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  function disconnect() {
    source?.close();
    source = null;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    stopPolling();
    failures = 0;
  }

  return {
    // Listen for updates. The stream opens with the first listener and
    // closes when the last one leaves. Returns "stop listening".
    subscribe(listener: OrderListener): () => void {
      listeners.add(listener);
      if (listeners.size === 1) connect();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) disconnect();
      };
    },
    // An order shown on the page, so the fallback poll knows about it.
    watch(order: Order) {
      const current = known.get(order.id);
      known.set(order.id, current ? newerOrder(current, order) : order);
    },
  };
}

export type OrderStream = ReturnType<typeof createOrderStream>;
