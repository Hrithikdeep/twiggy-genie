// Order previews (the confirmation id), placing, listing, tracking and cancelling.
import type pg from "pg";
import { withTransaction } from "../db/transaction.js";
import { type SafetyRules, assertDietSet, assertDishAllowed, safetyWarnings } from "../guardrails/dish-safety.js";
import { assertWithinMaxTotal, extraConfirmationReasons } from "../guardrails/money.js";
import { safeName } from "../guardrails/sanitize.js";
import { HttpError } from "../http/errors.js";
import { lockCart } from "./cart.js";
import { travelMinutesBetween } from "./eta.js";
import { getUserRules, requireUserLocation, type UserLocation } from "./location.js";
import { isUuid, type PlaceOrderInput, type PreviewInput } from "./schemas.js";
import { publishOrderChanges } from "./order-events.js";
import { CANCELLABLE, orderNotFound, readOrder } from "./order-read.js";
import { advanceAndPublish, advanceOrders, ensureSimulatorRunning } from "./simulator.js";

const PREVIEW_MINUTES = 10;
const DELIVERY_FEE = 0;

type CartLine = {
  dish_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
  price: number;
  prep_minutes: number;
  quantity: number;
};

// The cart's items with today's prices and the fields the safety check needs.
async function cartLines(client: pg.PoolClient, cartId: number): Promise<CartLine[]> {
  const result = await client.query<CartLine>(
    `SELECT ci.dish_id, d.name, d.veg_type, d.jain_friendly, d.allergens, d.price, d.prep_minutes, ci.quantity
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

// Every dish in the cart must still be safe under the CURRENT profile:
// the profile can change between adding, preview and place order.
function assertCartSafe(lines: CartLine[], rules: SafetyRules): void {
  assertDietSet(rules);
  for (const line of lines) {
    assertDishAllowed({ ...line, id: line.dish_id }, rules);
  }
}

// ---------- Shared by cart orders and group orders (groups/) ----------
// One copy of each check, so a group order can never skip one.

// The restaurant must be open and in the user's delivery city.
export async function restaurantForPreview(client: pg.PoolClient, restaurantId: string, user: UserLocation) {
  const result = await client.query<{ id: string; name: string; city: string; is_open: boolean; lat: number; lng: number }>(
    "SELECT id, name, city, is_open, lat, lng FROM restaurants WHERE id = $1",
    [restaurantId],
  );
  const restaurant = result.rows[0];
  const restaurantName = safeName(restaurant.name);
  if (!restaurant.is_open) {
    throw new HttpError(409, `${restaurantName} is closed right now. Choose another restaurant.`, "RESTAURANT_CLOSED");
  }
  if (restaurant.city !== user.city) {
    throw new HttpError(
      400,
      `${restaurantName} is in ${restaurant.city}, but your delivery city is ${user.city}. Choose a restaurant in ${user.city}.`,
      "WRONG_CITY",
    );
  }
  return { ...restaurant, name: restaurantName };
}

// Saves a preview (the confirmation id). It lasts PREVIEW_MINUTES. The address
// comes only from the profile. version = the cart's or the group's version now.
export async function insertPreview(
  client: pg.PoolClient,
  values: {
    userId: number;
    cartId: number | null;
    groupId: string | null;
    version: number;
    restaurantId: string;
    total: number;
    user: UserLocation;
    prepMinutes: number;
    travelMinutes: number;
  },
): Promise<{ id: string; expires_at: Date }> {
  const { user } = values;
  const inserted = await client.query<{ id: string; expires_at: Date }>(
    `INSERT INTO order_previews
       (user_id, cart_id, group_id, cart_version, restaurant_id, total,
        delivery_address, delivery_lat, delivery_lng, prep_minutes, travel_minutes, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now() + make_interval(mins => $12))
     RETURNING id, expires_at`,
    [
      values.userId, values.cartId, values.groupId, values.version, values.restaurantId, values.total,
      user.address, user.lat, user.lng, values.prepMinutes, values.travelMinutes, PREVIEW_MINUTES,
    ],
  );
  return inserted.rows[0];
}

type LockedPreview = {
  id: string;
  cart_version: number;
  restaurant_id: string;
  total: number;
  asked_before: boolean;
};

// Locks the preview until the transaction ends, so two place requests run one
// after the other. "AND user_id" means another user's preview simply isn't
// found. groupId null = a cart preview; a group's id = that group's preview.
// So a group preview is never found by the cart's place order, and the other
// way round. Stops if it was already used or has expired.
export async function lockPreview(
  client: pg.PoolClient,
  previewId: string,
  userId: number,
  groupId: string | null,
): Promise<LockedPreview> {
  const result = await client.query<LockedPreview & { used: boolean; expired: boolean }>(
    `SELECT id, cart_version, restaurant_id, total,
            used_at IS NOT NULL AS used, expires_at <= now() AS expired,
            high_value_asked_at IS NOT NULL AS asked_before
     FROM order_previews
     WHERE id = $1 AND user_id = $2 AND group_id IS NOT DISTINCT FROM $3
     FOR UPDATE`,
    [previewId, userId, groupId],
  );
  const preview = result.rows[0];
  if (!preview) throw previewNotFound();
  if (preview.used) {
    throw new HttpError(409, "This preview was already used to place an order.", "PREVIEW_ALREADY_USED");
  }
  if (preview.expired) {
    throw new HttpError(410, `This preview has expired (they last ${PREVIEW_MINUTES} minutes). Create a new preview.`, "PREVIEW_EXPIRED");
  }
  return preview;
}

// The restaurant may have closed since the preview.
export async function assertStillOpen(client: pg.PoolClient, restaurantId: string): Promise<void> {
  const restaurant = await client.query<{ name: string; is_open: boolean }>(
    "SELECT name, is_open FROM restaurants WHERE id = $1",
    [restaurantId],
  );
  if (!restaurant.rows[0].is_open) {
    throw new HttpError(409, `${safeName(restaurant.rows[0].name)} has closed since the preview.`, "RESTAURANT_CLOSED");
  }
}

// A high total needs a second yes. Returns what to ask, or null to go on.
export async function secondConfirmation(
  client: pg.PoolClient,
  preview: LockedPreview,
  reasons: string[],
  confirmAgain: boolean | undefined,
): Promise<AskAgain | null> {
  if (reasons.length === 0) return null;
  if (!preview.asked_before) {
    // First call: remember that we asked, and stop. confirm_again on this
    // first call is ignored on purpose, so it can't skip the question.
    await client.query("UPDATE order_previews SET high_value_asked_at = now() WHERE id = $1", [preview.id]);
    return { total: preview.total, reasons };
  }
  if (!confirmAgain) return { total: preview.total, reasons };
  return null; // asked before, and the user confirmed again: go on
}

// Claims the preview (it can never be used again) and creates the order with
// exactly what the user confirmed in the preview, including the address.
// The caller adds the order's items.
export async function claimPreviewAndCreateOrder(
  client: pg.PoolClient,
  previewId: string,
  groupId: string | null,
): Promise<string> {
  await client.query("UPDATE order_previews SET used_at = now() WHERE id = $1", [previewId]);
  const order = await client.query<{ id: string }>(
    `INSERT INTO orders
       (user_id, restaurant_id, preview_id, total,
        delivery_address, delivery_lat, delivery_lng, prep_minutes, travel_minutes, group_id)
     SELECT user_id, restaurant_id, id, total,
            delivery_address, delivery_lat, delivery_lng, prep_minutes, travel_minutes, $2
     FROM order_previews WHERE id = $1
     RETURNING id`,
    [previewId, groupId],
  );
  const orderId = order.rows[0].id;
  // now() is the transaction's start time, the same as orders.created_at.
  await client.query("INSERT INTO order_status_history (order_id, status) VALUES ($1, 'PLACED')", [orderId]);
  return orderId;
}

// Thrown only AFTER the commit, so high_value_asked_at stays saved.
export function askAgainError(askAgain: AskAgain): HttpError {
  return new HttpError(
    409,
    `Please confirm again: ${askAgain.reasons.join(" ")} ` +
      "Ask the user to confirm this total, then place the order again with confirm_again: true.",
    "EXTRA_CONFIRMATION_REQUIRED",
    { total: askAgain.total, reasons: askAgain.reasons },
  );
}

// ---------- Preview ----------

export async function createPreview(pool: pg.Pool, userId: number, input: PreviewInput) {
  return withTransaction(pool, async (client) => {
    // The address comes only from the profile. No request can set it.
    const user = await requireUserLocation(client, userId);
    const rules = await getUserRules(client, userId);
    const cart = await lockCart(client, userId); // the cart can't change while we read it
    const lines = await cartLines(client, cart.id);
    if (lines.length === 0 || cart.restaurant_id === null) {
      throw new HttpError(400, "Your cart is empty. Add dishes before asking for a preview.", "CART_EMPTY");
    }

    const restaurant = await restaurantForPreview(client, cart.restaurant_id, user);
    assertCartSafe(lines, rules);

    const total = totalOf(lines);
    assertWithinMaxTotal(total, input.max_total);
    const extraReasons = extraConfirmationReasons(total, rules.defaultBudget);

    const prepMinutes = Math.max(...lines.map((line) => line.prep_minutes));
    const travelMinutes = travelMinutesBetween(restaurant, user);

    const inserted = await insertPreview(client, {
      userId,
      cartId: cart.id,
      groupId: null,
      version: cart.version,
      restaurantId: restaurant.id,
      total,
      user,
      prepMinutes,
      travelMinutes,
    });

    return {
      preview_id: inserted.id,
      expires_at: inserted.expires_at,
      restaurant: { id: restaurant.id, name: restaurant.name },
      items: lines.map((line) => ({
        dish_id: line.dish_id,
        name: safeName(line.name),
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
      needs_extra_confirmation: extraReasons.length > 0,
      extra_confirmation_reasons: extraReasons,
      warnings: safetyWarnings(rules),
    };
  });
}

// ---------- Place order ----------

export const previewNotFound = () =>
  new HttpError(404, "No order preview with this id. Create a new preview.", "PREVIEW_NOT_FOUND");

// What the transaction decided: an order was made, or the user must confirm again.
type AskAgain = { total: number; reasons: string[] };
export type PlaceResult = { orderId: string } | { askAgain: AskAgain };

export async function placeOrder(pool: pg.Pool, userId: number, input: PlaceOrderInput) {
  // Same error for a badly formed id, an unknown id and another user's id.
  if (!isUuid(input.preview_id)) throw previewNotFound();

  const result = await withTransaction(pool, async (client): Promise<PlaceResult> => {
    const cart = await lockCart(client, userId);

    const preview = await lockPreview(client, input.preview_id, userId, null);
    if (cart.version !== preview.cart_version) {
      throw new HttpError(409, "Your cart changed after this preview. Create a new preview and confirm again.", "CART_CHANGED");
    }
    await assertStillOpen(client, preview.restaurant_id);

    const lines = await cartLines(client, cart.id);
    if (totalOf(lines) !== preview.total) {
      throw new HttpError(409, "Prices changed since the preview. Create a new preview and confirm again.", "PRICES_CHANGED");
    }

    // Safety again: the profile may have changed after the preview.
    const rules = await getUserRules(client, userId);
    assertCartSafe(lines, rules);

    // High total: the user must confirm a second time.
    const askAgain = await secondConfirmation(
      client,
      preview,
      extraConfirmationReasons(preview.total, rules.defaultBudget),
      input.confirm_again,
    );
    if (askAgain) return { askAgain };

    const newOrderId = await claimPreviewAndCreateOrder(client, preview.id, null);

    // Dish name and price as they are right now, kept with the order forever.
    await client.query(
      `INSERT INTO order_items (order_id, dish_id, dish_name, unit_price, quantity)
       SELECT $1, ci.dish_id, d.name, d.price, ci.quantity
       FROM cart_items ci JOIN dishes d ON d.id = ci.dish_id
       WHERE ci.cart_id = $2`,
      [newOrderId, cart.id],
    );
    // Empty the cart.
    await client.query("DELETE FROM cart_items WHERE cart_id = $1", [cart.id]);
    await client.query(
      "UPDATE carts SET restaurant_id = NULL, version = version + 1, updated_at = now() WHERE id = $1",
      [cart.id],
    );
    return { orderId: newOrderId };
  });

  // Thrown only AFTER the commit, so high_value_asked_at stays saved.
  // (Throwing inside the transaction would roll it back.)
  if ("askAgain" in result) throw askAgainError(result.askAgain);

  ensureSimulatorRunning(pool); // there is now at least one active order
  return readOrder(pool, userId, result.orderId);
}

// ---------- Read, list, track, cancel ----------

export async function trackOrder(pool: pg.Pool, userId: number, orderId: string) {
  if (!isUuid(orderId)) throw orderNotFound();
  // Bring this order up to date first, so the status is never stale.
  await advanceAndPublish(pool, { orderId, userId });
  return readOrder(pool, userId, orderId);
}

// Tracks the user's newest order. Used when no order id is given.
export async function trackLatestOrder(pool: pg.Pool, userId: number) {
  const result = await pool.query<{ id: string }>(
    "SELECT id FROM orders WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1",
    [userId],
  );
  const latest = result.rows[0];
  if (!latest) throw new HttpError(404, "You have no orders yet.", "ORDER_NOT_FOUND");
  return trackOrder(pool, userId, latest.id);
}

export async function listOrders(pool: pg.Pool, userId: number) {
  await advanceAndPublish(pool, { userId });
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
  return { orders: result.rows.map((row) => ({ ...row, restaurant_name: safeName(row.restaurant_name) })) };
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

  // After the commit: the open pages get the order once, now CANCELLED.
  await publishOrderChanges(pool, [{ orderId, userId }]);
  return readOrder(pool, userId, orderId);
}
