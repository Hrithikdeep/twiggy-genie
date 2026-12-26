// Live order updates inside this one server process: when the simulator or a
// cancel changes an order's status, the user's open pages (GET /api/events)
// get the new order. Always published AFTER the database commit, so a page
// never sees a status that could still be rolled back.
// In memory: fine for one server. Several servers would need a shared channel.
import type { Db } from "../db/transaction.js";
import { readOrder } from "./order-read.js";

export type LiveOrder = Awaited<ReturnType<typeof readOrder>>;
export type OrderListener = (order: LiveOrder) => void;
export type OrderChange = { orderId: string; userId: number };

const listeners = new Map<number, Set<OrderListener>>(); // by user id

// Returns the function that stops listening.
export function subscribeToOrders(userId: number, listener: OrderListener): () => void {
  let set = listeners.get(userId);
  if (!set) {
    set = new Set();
    listeners.set(userId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(userId);
  };
}

// How many pages of this user listen right now (for tests and the stream limit).
export function listenerCount(userId: number): number {
  return listeners.get(userId)?.size ?? 0;
}

// Sends the new state of changed orders to their owners only. Call it after
// the transaction has committed. Nobody listening = no database read at all.
export async function publishOrderChanges(db: Db, changes: OrderChange[]): Promise<void> {
  for (const { orderId, userId } of changes) {
    const set = listeners.get(userId);
    if (!set || set.size === 0) continue;
    const order = await readOrder(db, userId, orderId);
    for (const listener of [...set]) listener(order);
  }
}
