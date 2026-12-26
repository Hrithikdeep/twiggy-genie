// "Your usual", from the user's OWN past orders. Cancelled orders never count,
// and group orders never count (friends' dishes are not the user's taste).
//   usual      = a dish ordered at least twice: the most often, then the most recent.
//   last_order = no dish twice yet: the newest order, all its items. Not a usual.
//   none       = no past orders.
// Before it is offered, it is checked again for right now: safe for today's
// diet and allergies (profile + chat), restaurant open, and in the user's city.
// If not, available is false and problems says the true reasons.
// Used by GET /api/usual and the MCP tool get_my_usual (and so by Genie).
import type { Db } from "../db/transaction.js";
import { type ChatRules, getSafetyRules, getUserLocation } from "../commerce/location.js";
import { checkDish } from "../guardrails/dish-safety.js";
import { safeName } from "../guardrails/sanitize.js";

type DishNow = {
  dish_id: string;
  quantity: number; // as in the user's newest order with this dish
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
  price: number; // today's price
  restaurant_id: string;
  restaurant_name: string;
  restaurant_city: string;
  is_open: boolean;
};

// Today's details of dishes from one past order (the price may have changed).
async function dishesNow(db: Db, orderId: string, dishIds: string[] | null): Promise<DishNow[]> {
  const result = await db.query<DishNow>(
    `SELECT oi.dish_id, oi.quantity, d.name, d.veg_type, d.jain_friendly, d.allergens, d.price,
            r.id AS restaurant_id, r.name AS restaurant_name, r.city AS restaurant_city, r.is_open
     FROM order_items oi
     JOIN dishes d ON d.id = oi.dish_id
     JOIN restaurants r ON r.id = d.restaurant_id
     WHERE oi.order_id = $1 AND ($2::text[] IS NULL OR oi.dish_id = ANY ($2))
     ORDER BY oi.dish_id`,
    [orderId, dishIds],
  );
  return result.rows;
}

export async function getMyUsual(db: Db, userId: number, chat: ChatRules = {}) {
  // How many orders had each dish (an order lists a dish once), and when the newest was.
  const counts = await db.query<{ dish_id: string; times: number; last_at: string }>(
    `SELECT oi.dish_id, count(*)::int AS times, max(o.created_at) AS last_at
     FROM orders o JOIN order_items oi ON oi.order_id = o.id
     WHERE o.user_id = $1 AND o.status <> 'CANCELLED' AND o.group_id IS NULL
     GROUP BY oi.dish_id
     ORDER BY times DESC, last_at DESC, oi.dish_id
     LIMIT 1`,
    [userId],
  );
  const top = counts.rows[0];

  let kind: "usual" | "last_order";
  let orderId: string;
  let dishes: DishNow[];
  let lastOrderedAt: string;
  if (top && top.times >= 2) {
    kind = "usual";
    // The newest order with this dish, for the quantity the user usually takes.
    const newest = await db.query<{ id: string }>(
      `SELECT o.id FROM orders o JOIN order_items oi ON oi.order_id = o.id
       WHERE o.user_id = $1 AND o.status <> 'CANCELLED' AND o.group_id IS NULL AND oi.dish_id = $2
       ORDER BY o.created_at DESC LIMIT 1`,
      [userId, top.dish_id],
    );
    orderId = newest.rows[0].id;
    dishes = await dishesNow(db, orderId, [top.dish_id]);
    lastOrderedAt = top.last_at;
  } else {
    const last = await db.query<{ id: string; created_at: string }>(
      `SELECT id, created_at FROM orders WHERE user_id = $1 AND status <> 'CANCELLED' AND group_id IS NULL
       ORDER BY created_at DESC LIMIT 1`,
      [userId],
    );
    if (!last.rows[0]) {
      return { kind: "none" as const, message: "You have no past orders yet, so there is no usual." };
    }
    kind = "last_order";
    orderId = last.rows[0].id;
    dishes = await dishesNow(db, orderId, null);
    lastOrderedAt = last.rows[0].created_at;
  }

  // Check again for right now. One order is always from one restaurant.
  const restaurant = dishes[0];
  const rules = await getSafetyRules(db, userId, chat);
  const location = await getUserLocation(db, userId);
  const problems: string[] = [];
  for (const dish of dishes) {
    problems.push(...checkDish(dish, rules).reasons.map((reason) => reason.message));
  }
  const restaurantName = safeName(restaurant.restaurant_name);
  if (!restaurant.is_open) problems.push(`${restaurantName} is closed right now.`);
  if (!location) problems.push("Your delivery city is not set in your profile.");
  else if (location.city !== restaurant.restaurant_city) {
    problems.push(`${restaurantName} is in ${restaurant.restaurant_city}, and your delivery city is ${location.city}.`);
  }

  const items = dishes.map((dish) => ({
    dish_id: dish.dish_id,
    name: safeName(dish.name),
    quantity: dish.quantity,
    price: dish.price,
    line_total: dish.price * dish.quantity,
  }));
  return {
    kind,
    // Only a usual has a count; a last order is just the newest order.
    times_ordered: kind === "usual" ? top.times : null,
    note:
      kind === "usual"
        ? `Ordered in ${top.times} past orders. This is the user's usual.`
        : "No dish was ordered twice yet, so this is the user's last order, not a usual.",
    last_ordered_at: new Date(lastOrderedAt).toISOString(),
    restaurant: { id: restaurant.restaurant_id, name: restaurantName },
    items,
    total: items.reduce((sum, item) => sum + item.line_total, 0),
    available: problems.length === 0,
    problems,
  };
}

export type UsualResult = Awaited<ReturnType<typeof getMyUsual>>;
