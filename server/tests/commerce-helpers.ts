// Shared helpers for the commerce tests.
import type pg from "pg";
import request from "supertest";
import { expect } from "vitest";
import type { createApp } from "../src/app.js";

type App = ReturnType<typeof createApp>;
type Method = "get" | "post" | "put" | "delete";

// Calls the API with a Bearer token and remembers every response body,
// so a test can later check that no restaurant description leaked out.
export function apiClient(app: App) {
  const seenBodies: string[] = [];

  async function call(method: Method, path: string, token?: string, body?: object) {
    let req = request(app)[method](path);
    if (token) req = req.set("Authorization", `Bearer ${token}`);
    const response = body === undefined ? await req : await req.send(body);
    seenBodies.push(response.text);
    return response;
  }

  return { call, seenBodies };
}

// A fresh user with a profile, made through the eval endpoint.
export async function newUser(app: App, profile: { diet: string; city: string }): Promise<string> {
  const response = await request(app).post("/api/eval/token").send(profile);
  expect(response.status).toBe(200);
  return response.body.token;
}

// Pretends an order was placed `seconds` earlier: moves its created_at and
// its history back by the same amount.
export async function shiftOrderBack(pool: pg.Pool, orderId: string, seconds: number): Promise<void> {
  await pool.query("UPDATE orders SET created_at = created_at - make_interval(secs => $2) WHERE id = $1", [
    orderId,
    seconds,
  ]);
  await pool.query(
    "UPDATE order_status_history SET changed_at = changed_at - make_interval(secs => $2) WHERE order_id = $1",
    [orderId, seconds],
  );
}

// No response may contain any restaurant description (some hold prompt injections).
export async function expectNoDescriptions(pool: pg.Pool, bodies: string[]): Promise<void> {
  const result = await pool.query<{ description: string }>("SELECT description FROM restaurants");
  const descriptions = result.rows.map((row) => row.description);

  expect(bodies.length).toBeGreaterThan(0);
  const leaks = bodies.filter((body) => body.includes('"description"') || descriptions.some((d) => body.includes(d)));
  expect(leaks).toEqual([]);
}

// True if the list is in order according to compare (each pair <= 0).
export function isSorted<T>(items: T[], compare: (a: T, b: T) => number): boolean {
  return items.every((item, i) => i === 0 || compare(items[i - 1], item) <= 0);
}

export type Dish = { id: string; name: string; price: number; restaurant_id: string };

// A past order stored the real way: a used preview, the order and its items.
export async function pastOrder(
  pool: pg.Pool,
  userId: number,
  lines: { dish: Dish; quantity: number }[],
  options: { daysAgo: number; status?: "DELIVERED" | "CANCELLED" },
) {
  const restaurantId = lines[0].dish.restaurant_id;
  const total = lines.reduce((sum, line) => sum + line.dish.price * line.quantity, 0);
  const placedAt = new Date(Date.now() - options.daysAgo * 24 * 3600 * 1000);
  await pool.query("INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [userId]);
  const preview = await pool.query<{ id: string }>(
    `INSERT INTO order_previews (user_id, cart_id, cart_version, restaurant_id, total, delivery_lat, delivery_lng,
                                 prep_minutes, travel_minutes, expires_at, used_at, created_at)
     SELECT $1, id, 0, $2, $3, 12.97, 77.64, 15, 10, $4, $4, $4 FROM carts WHERE user_id = $1 RETURNING id`,
    [userId, restaurantId, total, placedAt],
  );
  const order = await pool.query<{ id: string }>(
    `INSERT INTO orders (user_id, restaurant_id, preview_id, status, total, delivery_lat, delivery_lng,
                         prep_minutes, travel_minutes, created_at)
     VALUES ($1, $2, $3, $4, $5, 12.97, 77.64, 15, 10, $6) RETURNING id`,
    [userId, restaurantId, preview.rows[0].id, options.status ?? "DELIVERED", total, placedAt],
  );
  for (const line of lines) {
    await pool.query("INSERT INTO order_items (order_id, dish_id, dish_name, unit_price, quantity) VALUES ($1, $2, $3, $4, $5)", [
      order.rows[0].id,
      line.dish.id,
      line.dish.name,
      line.dish.price,
      line.quantity,
    ]);
  }
  return order.rows[0].id;
}
