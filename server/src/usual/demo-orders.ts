// Sample past orders for a NEW DEMO account only, so "your usual" can be tried
// right away. Real accounts (signup, eval tokens) never get these.
// They are made with the real tables, the same way a real order is stored:
// a used preview, the order, its items and its full status history, all
// delivered on earlier days. Two orders have the same dish (that is the usual).
import type pg from "pg";
import { distanceKm, travelMinutes } from "../commerce/eta.js";
import { STEPS } from "../commerce/simulator.js";
import { checkDish, type SafetyRules } from "../guardrails/dish-safety.js";

type DemoUser = { id: number; city: string; lat: number; lng: number; address: string; rules: SafetyRules; budget: number };

type DishRow = {
  dish_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
  price: number;
  prep_minutes: number;
  restaurant_id: string;
  lat: number;
  lng: number;
};

// Days ago, and which dish: the usual one, a different one, the usual one again.
const SAMPLE_ORDERS = [
  { daysAgo: 6, dish: "usual" },
  { daysAgo: 3, dish: "other" },
  { daysAgo: 1, dish: "usual" },
] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

// Runs inside the transaction that creates the demo user (client).
export async function addSampleOrders(client: pg.PoolClient, user: DemoUser): Promise<void> {
  // Safe, affordable dishes from open restaurants in the user's city. Same
  // order every time (rating, then id), so every demo account looks the same.
  const result = await client.query<DishRow>(
    `SELECT d.id AS dish_id, d.name, d.veg_type, d.jain_friendly, d.allergens, d.price, d.prep_minutes,
            r.id AS restaurant_id, r.lat, r.lng
     FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
     WHERE r.city = $1 AND r.is_open AND d.price <= $2
     ORDER BY d.rating DESC, d.id`,
    [user.city, user.budget],
  );
  const safe = result.rows.filter((dish) => checkDish(dish, user.rules).allowed);
  const usual = safe[0];
  const other = safe.find((dish) => dish.restaurant_id !== usual?.restaurant_id);
  if (!usual || !other) return; // no fitting dishes: the demo simply starts with no history

  await client.query("INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [user.id]);
  const cart = await client.query<{ id: number }>("SELECT id FROM carts WHERE user_id = $1", [user.id]);

  for (const sample of SAMPLE_ORDERS) {
    const dish = sample.dish === "usual" ? usual : other;
    const travel = travelMinutes(distanceKm(dish, user));
    const placedAt = new Date(Date.now() - sample.daysAgo * DAY_MS);
    const later = (seconds: number) => new Date(placedAt.getTime() + seconds * 1000);

    const preview = await client.query<{ id: string }>(
      `INSERT INTO order_previews (user_id, cart_id, cart_version, restaurant_id, total, delivery_address,
                                   delivery_lat, delivery_lng, prep_minutes, travel_minutes,
                                   expires_at, used_at, created_at)
       VALUES ($1, $2, 0, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)
       RETURNING id`,
      [user.id, cart.rows[0].id, dish.restaurant_id, dish.price, user.address, user.lat, user.lng, dish.prep_minutes, travel,
        later(10 * 60), placedAt],
    );
    const order = await client.query<{ id: string }>(
      `INSERT INTO orders (user_id, restaurant_id, preview_id, status, total, delivery_address,
                           delivery_lat, delivery_lng, prep_minutes, travel_minutes, created_at)
       VALUES ($1, $2, $3, 'DELIVERED', $4, $5, $6, $7, $8, $9, $10)
       RETURNING id`,
      [user.id, dish.restaurant_id, preview.rows[0].id, dish.price, user.address, user.lat, user.lng, dish.prep_minutes, travel,
        placedAt],
    );
    const orderId = order.rows[0].id;
    await client.query(
      "INSERT INTO order_items (order_id, dish_id, dish_name, unit_price, quantity) VALUES ($1, $2, $3, $4, 1)",
      [orderId, dish.dish_id, dish.name, dish.price],
    );
    // The full history, at the same steps the simulator uses.
    const history = [{ status: "PLACED", afterSeconds: 0 }, ...STEPS];
    for (const step of history) {
      await client.query("INSERT INTO order_status_history (order_id, status, changed_at) VALUES ($1, $2, $3)", [
        orderId,
        step.status,
        later(step.afterSeconds),
      ]);
    }
  }
}
