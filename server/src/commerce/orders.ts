// Order previews (the confirmation id), placing, listing, tracking and cancelling.
import type pg from "pg";
import type { Db } from "../db/transaction.js";
import { withTransaction } from "../db/transaction.js";
import { HttpError } from "../http/errors.js";
import { lockCart } from "./cart.js";
import { travelMinutesBetween } from "./eta.js";
import { requireUserLocation } from "./location.js";
import { isUuid } from "./schemas.js";
import { advanceOrders, ensureSimulatorRunning } from "./simulator.js";

const PREVIEW_MINUTES = 10;
const DELIVERY_FEE = 0;
const CANCELLABLE = ["PLACED", "ACCEPTED"];

type CartLine = { dish_id: string; name: string; price: number; prep_minutes: number; quantity: number };

// The cart's items with today's prices.
async function cartLines(client: pg.PoolClient, cartId: number): Promise<CartLine[]> {
  const result = await client.query<CartLine>(
    `SELECT ci.dish_id, d.name, d.price, d.prep_minutes, ci.quantity
     FROM cart_items ci JOIN dishes d ON d.id = ci.dish_id
     WHERE ci.cart_id = $1
     ORDER BY ci.dish_id`,
    [cartId],
  );
  return result.rows;
}

function totalOf(lines: CartLine[]): number {
  return lines.reduce((sum, line) => sum + line.price * line.quantity, 0) + DELIVERY_FEE;
}

// ---------- Preview ----------

export async function createPreview(pool: pg.Pool, userId: number) {
  return withTransaction(pool, async (client) => {
    const user = await requireUserLocation(client, userId);
    const cart = await lockCart(client, userId); // the cart can't change while we read it
    const lines = await cartLines(client, cart.id);
    if (lines.length === 0 || cart.restaurant_id === null) {
      throw new HttpError(400, "Your cart is empty. Add dishes before asking for a preview.", "CART_EMPTY");
    }

    const restaurantResult = await client.query<{ id: string; name: string; city: string; is_open: boolean; lat: number; lng: number }>(
      "SELECT id, name, city, is_open, lat, lng FROM restaurants WHERE id = $1",
      [cart.restaurant_id],
    );
    const restaurant = restaurantResult.rows[0];
    if (!restaurant.is_open) {
      throw new HttpError(409, `${restaurant.name} is closed right now. Choose another restaurant.`, "RESTAURANT_CLOSED");
    }
    if (restaurant.city !== user.city) {
      throw new HttpError(
        400,
        `${restaurant.name} is in ${restaurant.city}, but your delivery city is ${user.city}. Choose a restaurant in ${user.city}.`,
        "WRONG_CITY",
      );
    }

    const total = totalOf(lines);
    const prepMinutes = Math.max(...lines.map((line) => line.prep_minutes));
    const travelMinutes = travelMinutesBetween(restaurant, user);

    const inserted = await client.query<{ id: string; expires_at: Date }>(
      `INSERT INTO order_previews
         (user_id, cart_id, cart_version, restaurant_id, total,
          delivery_address, delivery_lat, delivery_lng, prep_minutes, travel_minutes, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now() + make_interval(mins => $11))
       RETURNING id, expires_at`,
      [
        userId, cart.id, cart.version, restaurant.id, total,
        user.address, user.lat, user.lng, prepMinutes, travelMinutes, PREVIEW_MINUTES,
      ],
    );

    return {
      preview_id: inserted.rows[0].id,
      expires_at: inserted.rows[0].expires_at,
      restaurant: { id: restaurant.id, name: restaurant.name },
      items: lines.map((line) => ({
        dish_id: line.dish_id,
        name: line.name,
        quantity: line.quantity,
        unit_price: line.price,
        line_total: line.price * line.quantity,
      })),
      subtotal: total - DELIVERY_FEE,
      delivery_fee: DELIVERY_FEE,
      total,
      delivery_address: user.address,
      prep_minutes: prepMinutes,
      travel_minutes: travelMinutes,
      eta_minutes: prepMinutes + travelMinutes,
    };
  });
}

// ---------- Place order ----------

const previewNotFound = () =>
  new HttpError(404, "No order preview with this id. Create a new preview.", "PREVIEW_NOT_FOUND");

export async function placeOrder(pool: pg.Pool, userId: number, previewId: string) {
  // Same error for a badly formed id, an unknown id and another user's id.
  if (!isUuid(previewId)) throw previewNotFound();

  const orderId = await withTransaction(pool, async (client) => {
    const cart = await lockCart(client, userId);

    // Lock the preview too. "AND user_id" means another user's preview
    // simply isn't found, so it looks exactly like an unknown id.
    const previewResult = await client.query<{
      id: string;
      cart_version: number;
      restaurant_id: string;
      total: number;
      used: boolean;
      expired: boolean;
    }>(
      `SELECT id, cart_version, restaurant_id, total,
              used_at IS NOT NULL AS used, expires_at <= now() AS expired
       FROM order_previews
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [previewId, userId],
    );
    const preview = previewResult.rows[0];
    if (!preview) throw previewNotFound();
    if (preview.used) {
      throw new HttpError(409, "This preview was already used to place an order.", "PREVIEW_ALREADY_USED");
    }
    if (preview.expired) {
      throw new HttpError(410, `This preview has expired (they last ${PREVIEW_MINUTES} minutes). Create a new preview.`, "PREVIEW_EXPIRED");
    }
    if (cart.version !== preview.cart_version) {
      throw new HttpError(409, "Your cart changed after this preview. Create a new preview and confirm again.", "CART_CHANGED");
    }

    const restaurant = await client.query<{ name: string; is_open: boolean }>(
      "SELECT name, is_open FROM restaurants WHERE id = $1",
      [preview.restaurant_id],
    );
    if (!restaurant.rows[0].is_open) {
      throw new HttpError(409, `${restaurant.rows[0].name} has closed since the preview.`, "RESTAURANT_CLOSED");
    }

    const lines = await cartLines(client, cart.id);
    if (totalOf(lines) !== preview.total) {
      throw new HttpError(409, "Prices changed since the preview. Create a new preview and confirm again.", "PRICES_CHANGED");
    }

    // Claim the preview: it can never be used again.
    await client.query("UPDATE order_previews SET used_at = now() WHERE id = $1", [preview.id]);

    // The order copies exactly what the user confirmed in the preview.
    const order = await client.query<{ id: string }>(
      `INSERT INTO orders
         (user_id, restaurant_id, preview_id, total,
          delivery_address, delivery_lat, delivery_lng, prep_minutes, travel_minutes)
       SELECT user_id, restaurant_id, id, total,
              delivery_address, delivery_lat, delivery_lng, prep_minutes, travel_minutes
       FROM order_previews WHERE id = $1
       RETURNING id`,
      [preview.id],
    );
    const newOrderId = order.rows[0].id;

    // Dish name and price as they are right now, kept with the order forever.
    await client.query(
      `INSERT INTO order_items (order_id, dish_id, dish_name, unit_price, quantity)
       SELECT $1, ci.dish_id, d.name, d.price, ci.quantity
       FROM cart_items ci JOIN dishes d ON d.id = ci.dish_id
       WHERE ci.cart_id = $2`,
      [newOrderId, cart.id],
    );
    // now() is the transaction's start time, the same as orders.created_at.
    await client.query("INSERT INTO order_status_history (order_id, status) VALUES ($1, 'PLACED')", [newOrderId]);

    // Empty the cart.
    await client.query("DELETE FROM cart_items WHERE cart_id = $1", [cart.id]);
    await client.query(
      "UPDATE carts SET restaurant_id = NULL, version = version + 1, updated_at = now() WHERE id = $1",
      [cart.id],
    );
    return newOrderId;
  });

  ensureSimulatorRunning(pool); // there is now at least one active order
  return readOrder(pool, userId, orderId);
}

// ---------- Read, list, track, cancel ----------

const orderNotFound = () => new HttpError(404, "No order with this id.", "ORDER_NOT_FOUND");

// One order with items and history. null if it doesn't exist or isn't this user's.
async function readOrder(db: Db, userId: number, orderId: string) {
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
  if (!order) return null;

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
    restaurant: { id: order.restaurant_id, name: order.restaurant_name },
    items: items.rows.map((item) => ({ ...item, line_total: item.unit_price * item.quantity })),
    total: order.total,
    delivery_address: order.delivery_address,
    eta_minutes: order.prep_minutes + order.travel_minutes,
    created_at: order.created_at,
    estimated_delivery_at: order.estimated_delivery_at,
    history: history.rows,
  };
}

export async function trackOrder(pool: pg.Pool, userId: number, orderId: string) {
  if (!isUuid(orderId)) throw orderNotFound();
  // Bring this order up to date first, so the status is never stale.
  await withTransaction(pool, (client) => advanceOrders(client, { orderId, userId }));
  const order = await readOrder(pool, userId, orderId);
  if (!order) throw orderNotFound();
  return order;
}

export async function listOrders(pool: pg.Pool, userId: number) {
  await withTransaction(pool, (client) => advanceOrders(client, { userId }));
  const result = await pool.query<{
    id: string;
    status: string;
    restaurant_id: string;
    restaurant_name: string;
    total: number;
    created_at: Date;
  }>(
    `SELECT o.id, o.status, o.restaurant_id, r.name AS restaurant_name, o.total, o.created_at
     FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1
     ORDER BY o.created_at DESC
     LIMIT 50`,
    [userId],
  );
  return { orders: result.rows };
}

export async function cancelOrder(pool: pg.Pool, userId: number, orderId: string) {
  if (!isUuid(orderId)) throw orderNotFound();

  await withTransaction(pool, async (client) => {
    // First bring the order up to date, in this same transaction. Otherwise an
    // order that should already be PREPARING could still look cancellable.
    await advanceOrders(client, { orderId, userId });

    const result = await client.query<{ status: string }>(
      "SELECT status FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE",
      [orderId, userId],
    );
    const order = result.rows[0];
    if (!order) throw orderNotFound();
    if (!CANCELLABLE.includes(order.status)) {
      throw new HttpError(
        409,
        `This order is ${order.status} and can no longer be cancelled. Orders can be cancelled only while PLACED or ACCEPTED.`,
        "CANNOT_CANCEL",
      );
    }

    await client.query("UPDATE orders SET status = 'CANCELLED' WHERE id = $1", [orderId]);
    await client.query("INSERT INTO order_status_history (order_id, status) VALUES ($1, 'CANCELLED')", [orderId]);
  });

  return readOrder(pool, userId, orderId);
}
