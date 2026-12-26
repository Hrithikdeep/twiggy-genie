// The one live order stream of this page (see order-stream.ts), with the
// browser's EventSource. It sends the login cookie, like every API call here.
import { api } from "../api.js";
import { createOrderStream } from "./order-stream.js";

export const liveOrders = createOrderStream({
  openEventSource: (url) => new EventSource(url, { withCredentials: true }),
  fetchOrder: (id) => api.order(id),
});

// Which status lines this browser already showed ("orderId:STATUS"), so a
// refresh or a reconnect never shows the same one twice.
const SEEN_KEY = "tg_seen_status";
const MAX_SEEN = 300; // the oldest are forgotten; their orders are long finished

export function loadSeenStatus(): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.map(String) : []);
  } catch {
    return new Set();
  }
}

export function rememberSeenStatus(seen: Set<string>, key: string) {
  seen.add(key);
  localStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-MAX_SEEN)));
}
