// Reads one order with its items and status history. Its own file, so the
// order events and the simulator can use it too (orders.ts imports the simulator).
import type { Db } from "../db/transaction.js";
import { safeName } from "../guardrails/sanitize.js";
import { HttpError } from "../http/errors.js";

export const CANCELLABLE = ["PLACED", "ACCEPTED"];

export const orderNotFound = () => new HttpError(404, "No order with this id.", "ORDER_NOT_FOUND");

// One order with items and history. ORDER_NOT_FOUND if it doesn't exist or isn't this user's.
export async function readOrder(db: Db, userId: number, orderId: string) {
  const orderResult = await db.query<{
    id: string;
    status: string;
    restaurant_id: string;
    restaurant_name: string;
    total: number;
    delivery_address: string | null;
    prep_minutes: number;
    travel_minutes: number;
    created_at: Date;
    estimated_delivery_at: Date;
  }>(
    `SELECT o.id, o.status, o.restaurant_id, r.name AS restaurant_name, o.total, o.delivery_address,
            o.prep_minutes, o.travel_minutes, o.created_at,
            o.created_at + make_interval(mins => o.prep_minutes + o.travel_minutes) AS estimated_delivery_at
     FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.id = $1 AND o.user_id = $2`,
    [orderId, userId],
  );
  const order = orderResult.rows[0];
  if (!order) throw orderNotFound();

  const items = await db.query<{ dish_id: string; dish_name: string; unit_price: number; quantity: number }>(
    "SELECT dish_id, dish_name, unit_price, quantity FROM order_items WHERE order_id = $1 ORDER BY dish_id",
    [orderId],
  );
  const history = await db.query<{ status: string; changed_at: Date }>(
    "SELECT status, changed_at FROM order_status_history WHERE order_id = $1 ORDER BY changed_at, id",
    [orderId],
  );

  return {
    id: order.id,
    status: order.status,
    can_cancel: CANCELLABLE.includes(order.status),
    restaurant: { id: order.restaurant_id, name: safeName(order.restaurant_name) },
    items: items.rows.map((item) => ({
      ...item,
      dish_name: safeName(item.dish_name),
      line_total: item.unit_price * item.quantity,
    })),
    total: order.total,
    delivery_address: order.delivery_address,
    eta_minutes: order.prep_minutes + order.travel_minutes,
    created_at: order.created_at,
    estimated_delivery_at: order.estimated_delivery_at,
    history: history.rows,
  };
}
