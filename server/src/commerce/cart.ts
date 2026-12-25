// The cart: one per user, dishes from one restaurant only.
// Every change locks the cart row and adds 1 to cart.version, so an order
// preview can tell later whether the cart changed.
import type pg from "pg";
import type { Db } from "../db/transaction.js";
import { withTransaction } from "../db/transaction.js";
import { assertDietSet, assertDishAllowed, checkDish, safetyWarnings } from "../guardrails/dish-safety.js";
import { safeName } from "../guardrails/sanitize.js";
import { HttpError } from "../http/errors.js";
import { travelMinutesBetween } from "./eta.js";
import { type ChatRules, getSafetyRules, getUserLocation, getUserRules } from "./location.js";
import { type AddItemInput, MAX_QUANTITY, type SetQuantityInput } from "./schemas.js";

type LockedCart = { id: number; restaurant_id: string | null; version: number };

// The dish columns the safety check needs.
type DishForCheck = {
  id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
};

// Makes sure the user has a cart row, then locks it until the transaction ends.
// Two requests for the same cart therefore run one after the other.
export async function lockCart(client: pg.PoolClient, userId: number): Promise<LockedCart> {
  await client.query("INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [userId]);
  const result = await client.query<LockedCart>(
    "SELECT id, restaurant_id, version FROM carts WHERE user_id = $1 FOR UPDATE",
    [userId],
  );
  return result.rows[0];
}

// Records a change: points the cart at a restaurant (or null when empty)
// and adds 1 to the version.
async function touchCart(client: pg.PoolClient, cartId: number, restaurantId: string | null): Promise<void> {
  await client.query(
    "UPDATE carts SET restaurant_id = $2, version = version + 1, updated_at = now() WHERE id = $1",
    [cartId, restaurantId],
  );
}

// Refuses a dish the user may not eat: diet must be set, and the dish must
// pass the diet and allergen rules from the CURRENT profile, plus any
// stricter diet or allergies the user said in chat.
async function assertSafeForUser(client: pg.PoolClient, userId: number, dish: DishForCheck, chat: ChatRules): Promise<void> {
  const rules = await getSafetyRules(client, userId, chat);
  assertDietSet(rules);
  assertDishAllowed(dish, rules);
}

export async function getCart(db: Db, userId: number) {
  const cartResult = await db.query<{ version: number }>("SELECT version FROM carts WHERE user_id = $1", [userId]);
  const version = cartResult.rows[0]?.version ?? 0;
  const rules = await getUserRules(db, userId);

  const itemsResult = await db.query<
    DishForCheck & {
      dish_id: string;
      quantity: number;
      price: number;
      prep_minutes: number;
      restaurant_id: string;
      restaurant_name: string;
      city: string;
      is_open: boolean;
      lat: number;
      lng: number;
    }
  >(
    `SELECT ci.dish_id, d.id, d.name, d.veg_type, d.jain_friendly, d.allergens, ci.quantity, d.price, d.prep_minutes,
            r.id AS restaurant_id, r.name AS restaurant_name, r.city, r.is_open, r.lat, r.lng
     FROM carts c
     JOIN cart_items ci ON ci.cart_id = c.id
     JOIN dishes d ON d.id = ci.dish_id
     JOIN restaurants r ON r.id = ci.restaurant_id
     WHERE c.user_id = $1
     ORDER BY ci.dish_id`,
    [userId],
  );
  const rows = itemsResult.rows;

  if (rows.length === 0) {
    return { restaurant: null, items: [], subtotal: 0, eta_minutes: null, version, warnings: safetyWarnings(rules) };
  }

  const first = rows[0]; // all items share one restaurant
  const restaurantName = safeName(first.restaurant_name);
  const user = await getUserLocation(db, userId);
  const warnings = safetyWarnings(rules);
  if (user && first.city !== user.city) {
    warnings.push(
      `${restaurantName} is in ${first.city}, but your delivery city is ${user.city}. This cart can't be ordered.`,
    );
  }
  if (!first.is_open) {
    warnings.push(`${restaurantName} is closed right now. This cart can't be ordered.`);
  }
  // The profile may have changed since a dish was added.
  for (const row of rows) {
    const safety = checkDish(row, rules);
    if (!safety.allowed) {
      warnings.push(
        `${safety.reasons.map((reason) => reason.message).join(" ")} Remove it (set its quantity to 0) before ordering.`,
      );
    }
  }

  // Cart ETA = the slowest dish to prepare + travel time.
  const prepMinutes = Math.max(...rows.map((row) => row.prep_minutes));
  const etaMinutes = user ? prepMinutes + travelMinutesBetween(first, user) : null;

  return {
    restaurant: { id: first.restaurant_id, name: restaurantName, city: first.city, is_open: first.is_open },
    items: rows.map((row) => ({
      dish_id: row.dish_id,
      name: safeName(row.name),
      quantity: row.quantity,
      unit_price: row.price,
      line_total: row.price * row.quantity,
    })),
    subtotal: rows.reduce((sum, row) => sum + row.price * row.quantity, 0),
    eta_minutes: etaMinutes,
    version,
    warnings,
  };
}

// Adds a dish. If it is already in the cart, its quantity goes up.
export async function addItem(pool: pg.Pool, userId: number, input: AddItemInput, chat: ChatRules = {}) {
  await withTransaction(pool, async (client) => {
    const cart = await lockCart(client, userId);

    const dishResult = await client.query<DishForCheck & { restaurant_id: string; restaurant_name: string; is_open: boolean }>(
      `SELECT d.id, d.name, d.veg_type, d.jain_friendly, d.allergens,
              d.restaurant_id, r.name AS restaurant_name, r.is_open
       FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
       WHERE d.id = $1`,
      [input.dish_id],
    );
    const dish = dishResult.rows[0];
    if (!dish) {
      throw new HttpError(404, `Dish ${input.dish_id} does not exist`, "DISH_NOT_FOUND");
    }

    // Safety comes before ANY change to the cart, so a blocked dish never
    // changes it, not even with replace_cart.
    await assertSafeForUser(client, userId, dish, chat);

    if (!dish.is_open) {
      throw new HttpError(
        409,
        `${safeName(dish.restaurant_name)} is closed right now, so its dishes can't be added.`,
        "RESTAURANT_CLOSED",
      );
    }

    // The cart holds another restaurant's dishes.
    if (cart.restaurant_id !== null && cart.restaurant_id !== dish.restaurant_id) {
      if (!input.replace_cart) {
        const current = await client.query<{ name: string }>("SELECT name FROM restaurants WHERE id = $1", [
          cart.restaurant_id,
        ]);
        throw new HttpError(
          409,
          `Your cart has dishes from ${safeName(current.rows[0].name)}. A cart can hold dishes from one restaurant only. ` +
            "Send replace_cart: true to empty the cart and add this dish.",
          "CART_HAS_OTHER_RESTAURANT",
        );
      }
      await client.query("DELETE FROM cart_items WHERE cart_id = $1", [cart.id]);
    }

    const existing = await client.query<{ quantity: number }>(
      "SELECT quantity FROM cart_items WHERE cart_id = $1 AND dish_id = $2",
      [cart.id, dish.id],
    );
    const alreadyInCart = existing.rows[0]?.quantity ?? 0;
    const newQuantity = alreadyInCart + input.quantity;
    if (newQuantity > MAX_QUANTITY) {
      throw new HttpError(
        400,
        `You can have at most ${MAX_QUANTITY} of one dish. The cart already has ${alreadyInCart}.`,
        "QUANTITY_LIMIT",
      );
    }

    // Point the cart at this restaurant first: cart_items' foreign key checks it.
    await touchCart(client, cart.id, dish.restaurant_id);
    await client.query(
      `INSERT INTO cart_items (cart_id, dish_id, restaurant_id, quantity) VALUES ($1, $2, $3, $4)
       ON CONFLICT (cart_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [cart.id, dish.id, dish.restaurant_id, newQuantity],
    );
  });
  return getCart(pool, userId);
}

// Sets the quantity of a dish already in the cart. 0 removes it.
export async function setQuantity(
  pool: pg.Pool,
  userId: number,
  dishId: string,
  input: SetQuantityInput,
  chat: ChatRules = {},
) {
  await withTransaction(pool, async (client) => {
    const cart = await lockCart(client, userId);

    const existing = await client.query<DishForCheck & { quantity: number }>(
      `SELECT d.id, d.name, d.veg_type, d.jain_friendly, d.allergens, ci.quantity
       FROM cart_items ci JOIN dishes d ON d.id = ci.dish_id
       WHERE ci.cart_id = $1 AND ci.dish_id = $2`,
      [cart.id, dishId],
    );
    const item = existing.rows[0];
    if (!item) {
      throw new HttpError(404, `Dish ${dishId} is not in your cart`, "ITEM_NOT_IN_CART");
    }

    // Asking for MORE of a dish is checked again (the profile may have
    // changed). Reducing or removing an unsafe dish must always work.
    if (input.quantity > item.quantity) {
      await assertSafeForUser(client, userId, item, chat);
    }

    if (input.quantity === 0) {
      await client.query("DELETE FROM cart_items WHERE cart_id = $1 AND dish_id = $2", [cart.id, dishId]);
    } else {
      await client.query("UPDATE cart_items SET quantity = $3 WHERE cart_id = $1 AND dish_id = $2", [
        cart.id,
        dishId,
        input.quantity,
      ]);
    }

    // If that was the last item, the cart no longer belongs to any restaurant.
    const left = await client.query("SELECT dish_id FROM cart_items WHERE cart_id = $1 LIMIT 1", [cart.id]);
    await touchCart(client, cart.id, left.rows.length > 0 ? cart.restaurant_id : null);
  });
  return getCart(pool, userId);
}

export async function clearCart(pool: pg.Pool, userId: number) {
  await withTransaction(pool, async (client) => {
    const cart = await lockCart(client, userId);
    await client.query("DELETE FROM cart_items WHERE cart_id = $1", [cart.id]);
    await touchCart(client, cart.id, null);
  });
  return getCart(pool, userId);
}
