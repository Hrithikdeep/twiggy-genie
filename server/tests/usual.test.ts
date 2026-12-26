// "Your usual": the service (through GET /api/usual) and the demo's sample
// past orders. Runs on the test database.
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { findUserIdByToken } from "../src/auth/tokens.js";
import { getMyUsual } from "../src/usual/usual.js";
import { type Dish, newUser, pastOrder as storePastOrder } from "./commerce-helpers.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
let dosa: Dish; // two dishes of one Bengaluru restaurant (R001)
let second: Dish;
let elsewhere: Dish; // a dish of another open Bengaluru restaurant
let dairyDish: Dish; // a veg Bengaluru dish with dairy

beforeAll(async () => {
  pool = await prepareTestDatabase();
  app = createApp(pool);
  const pick = async (where: string, params: unknown[] = []) =>
    (
      await pool.query<Dish>(
        `SELECT d.id, d.name, d.price, d.restaurant_id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.city = 'Bengaluru' AND r.is_open AND ${where} ORDER BY d.id LIMIT 1`,
        params,
      )
    ).rows[0];
  dosa = await pick("d.id = 'D0001'");
  second = await pick("d.restaurant_id = 'R001' AND d.id <> 'D0001'");
  elsewhere = await pick("d.restaurant_id <> 'R001'");
  dairyDish = await pick("d.veg_type = 'veg' AND 'dairy' = ANY (d.allergens)");
}, 120_000);

afterAll(async () => {
  await pool?.end();
});

// ---------- Helpers ----------

async function user(diet = "nonveg") {
  const token = await newUser(app, { diet, city: "Bengaluru" });
  return { token, id: (await findUserIdByToken(pool, token))! };
}

const pastOrder = (userId: number, lines: { dish: Dish; quantity: number }[], options: { daysAgo: number; status?: "DELIVERED" | "CANCELLED" }) =>
  storePastOrder(pool, userId, lines, options);

const usualOf = async (token: string) => {
  const response = await request(app).get("/api/usual").set("Authorization", `Bearer ${token}`);
  expect(response.status).toBe(200);
  return response.body;
};

// ---------- The service ----------

describe("GET /api/usual", () => {
  it("needs a login", async () => {
    expect((await request(app).get("/api/usual")).status).toBe(401);
  });

  it("no past orders: says so", async () => {
    const u = await user();
    expect(await usualOf(u.token)).toEqual({ kind: "none", message: "You have no past orders yet, so there is no usual." });
  });

  it("usual = a dish ordered at least twice, with the count and the newest quantity", async () => {
    const u = await user();
    await pastOrder(u.id, [{ dish: dosa, quantity: 1 }], { daysAgo: 9 });
    await pastOrder(u.id, [{ dish: elsewhere, quantity: 1 }], { daysAgo: 5 });
    await pastOrder(u.id, [{ dish: dosa, quantity: 3 }, { dish: second, quantity: 1 }], { daysAgo: 2 });

    const usual = await usualOf(u.token);
    expect(usual).toMatchObject({
      kind: "usual",
      times_ordered: 2,
      restaurant: { id: "R001" },
      items: [{ dish_id: dosa.id, quantity: 3, price: dosa.price, line_total: dosa.price * 3 }],
      total: dosa.price * 3,
      available: true,
      problems: [],
    });
    expect(usual.items).toHaveLength(1); // only the usual dish, not the rest of that order
  });

  it("the most often wins; on a tie, the most recent", async () => {
    const u = await user();
    await pastOrder(u.id, [{ dish: dosa, quantity: 1 }], { daysAgo: 9 });
    await pastOrder(u.id, [{ dish: dosa, quantity: 1 }], { daysAgo: 8 });
    await pastOrder(u.id, [{ dish: elsewhere, quantity: 1 }], { daysAgo: 4 });
    await pastOrder(u.id, [{ dish: elsewhere, quantity: 2 }], { daysAgo: 3 });
    expect(await usualOf(u.token)).toMatchObject({ kind: "usual", times_ordered: 2, items: [{ dish_id: elsewhere.id, quantity: 2 }] });

    await pastOrder(u.id, [{ dish: dosa, quantity: 1 }], { daysAgo: 7 }); // dosa now 3 times
    expect(await usualOf(u.token)).toMatchObject({ kind: "usual", times_ordered: 3, items: [{ dish_id: dosa.id }] });
  });

  it("no dish twice: the last order with ALL its items, clearly not a usual", async () => {
    const u = await user();
    await pastOrder(u.id, [{ dish: elsewhere, quantity: 1 }], { daysAgo: 6 });
    await pastOrder(u.id, [{ dish: dosa, quantity: 2 }, { dish: second, quantity: 1 }], { daysAgo: 1 });

    const last = await usualOf(u.token);
    expect(last).toMatchObject({
      kind: "last_order",
      times_ordered: null,
      note: "No dish was ordered twice yet, so this is the user's last order, not a usual.",
      restaurant: { id: "R001" },
      total: dosa.price * 2 + second.price,
      available: true,
    });
    expect(last.items.map((item: { dish_id: string; quantity: number }) => [item.dish_id, item.quantity]).sort()).toEqual(
      [
        [dosa.id, 2],
        [second.id, 1],
      ].sort(),
    );
  });

  it("cancelled orders never count", async () => {
    const u = await user();
    await pastOrder(u.id, [{ dish: dosa, quantity: 1 }], { daysAgo: 5 });
    await pastOrder(u.id, [{ dish: dosa, quantity: 1 }], { daysAgo: 3, status: "CANCELLED" });
    await pastOrder(u.id, [{ dish: elsewhere, quantity: 1 }], { daysAgo: 2 });
    await pastOrder(u.id, [{ dish: second, quantity: 1 }], { daysAgo: 1, status: "CANCELLED" });

    // Dosa only once for real, and the newest real order is "elsewhere".
    expect(await usualOf(u.token)).toMatchObject({ kind: "last_order", items: [{ dish_id: elsewhere.id }] });

    const onlyCancelled = await user();
    await pastOrder(onlyCancelled.id, [{ dish: dosa, quantity: 1 }], { daysAgo: 1, status: "CANCELLED" });
    expect((await usualOf(onlyCancelled.token)).kind).toBe("none");
  });

  it("never uses other users' orders", async () => {
    const someone = await user();
    await pastOrder(someone.id, [{ dish: dosa, quantity: 1 }], { daysAgo: 3 });
    await pastOrder(someone.id, [{ dish: dosa, quantity: 1 }], { daysAgo: 2 });
    const me = await user();
    expect((await usualOf(me.token)).kind).toBe("none");
  });
});

describe("checked again for right now", () => {
  it("not safe today (diet or allergies, also said in chat): not available, with the true reason", async () => {
    const u = await user("veg");
    await pastOrder(u.id, [{ dish: dairyDish, quantity: 1 }], { daysAgo: 4 });
    await pastOrder(u.id, [{ dish: dairyDish, quantity: 1 }], { daysAgo: 2 });
    expect(await usualOf(u.token)).toMatchObject({ kind: "usual", available: true });

    // Said in chat today: no dairy.
    const inChat = await getMyUsual(pool, u.id, { avoid_allergens: ["dairy"] });
    expect(inChat).toMatchObject({ kind: "usual", available: false });
    expect(inChat.kind === "none" ? "" : inChat.problems.join(" ")).toContain("dairy, which is in your allergies");

    // The profile changed: a dairy allergy now.
    await pool.query("UPDATE users SET allergens = '{dairy}' WHERE id = $1", [u.id]);
    expect(await usualOf(u.token)).toMatchObject({ available: false });
  });

  it("the restaurant is closed now", async () => {
    const u = await user();
    await pastOrder(u.id, [{ dish: dosa, quantity: 1 }], { daysAgo: 4 });
    await pastOrder(u.id, [{ dish: dosa, quantity: 1 }], { daysAgo: 2 });
    await pool.query("UPDATE restaurants SET is_open = false WHERE id = 'R001'");
    try {
      const usual = await usualOf(u.token);
      expect(usual.available).toBe(false);
      expect(usual.problems).toEqual([expect.stringMatching(/ is closed right now\.$/)]);
    } finally {
      await pool.query("UPDATE restaurants SET is_open = true WHERE id = 'R001'");
    }
  });

  it("the user's city changed", async () => {
    const u = await user();
    await pastOrder(u.id, [{ dish: dosa, quantity: 1 }], { daysAgo: 4 });
    await pastOrder(u.id, [{ dish: dosa, quantity: 1 }], { daysAgo: 2 });
    await pool.query("UPDATE users SET city = 'Mumbai' WHERE id = $1", [u.id]);
    const usual = await usualOf(u.token);
    expect(usual.available).toBe(false);
    expect(usual.problems).toEqual([expect.stringMatching(/ is in Bengaluru, and your delivery city is Mumbai\.$/)]);
  });
});

// ---------- Demo accounts ----------

describe("sample past orders", () => {
  it("a new demo account gets three delivered past orders (two of the same safe dish): its usual works", async () => {
    const browser = request.agent(app);
    const demo = await browser.post("/api/auth/demo");
    expect(demo.status).toBe(201);
    const userId = demo.body.user.id;

    const orders = await pool.query<{ id: string; status: string; days_ago: number; used: boolean }>(
      `SELECT o.id, o.status, round(extract(epoch FROM now() - o.created_at) / 86400)::int AS days_ago,
              p.used_at IS NOT NULL AS used
       FROM orders o JOIN order_previews p ON p.id = o.preview_id
       WHERE o.user_id = $1 ORDER BY o.created_at`,
      [userId],
    );
    expect(orders.rows.map((o) => [o.status, o.days_ago, o.used])).toEqual([
      ["DELIVERED", 6, true],
      ["DELIVERED", 3, true],
      ["DELIVERED", 1, true],
    ]);
    // Every order has its full history, in order.
    for (const order of orders.rows) {
      const history = await pool.query<{ status: string }>(
        "SELECT status FROM order_status_history WHERE order_id = $1 ORDER BY changed_at",
        [order.id],
      );
      expect(history.rows.map((h) => h.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    }
    // The dishes are safe for the demo profile (veg, no peanut), cheap enough and from open Bengaluru restaurants.
    const dishes = await pool.query<{ veg_type: string; allergens: string[]; price: number; city: string; is_open: boolean }>(
      `SELECT d.veg_type, d.allergens, d.price, r.city, r.is_open
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
       JOIN dishes d ON d.id = oi.dish_id JOIN restaurants r ON r.id = d.restaurant_id
       WHERE o.user_id = $1`,
      [userId],
    );
    for (const dish of dishes.rows) {
      expect(dish).toMatchObject({ veg_type: "veg", city: "Bengaluru", is_open: true });
      expect(dish.allergens).not.toContain("peanut");
      expect(dish.price).toBeLessThanOrEqual(500);
    }

    const usual = await browser.get("/api/usual");
    expect(usual.body).toMatchObject({ kind: "usual", times_ordered: 2, available: true });
    // The orders page shows them like real orders.
    expect((await browser.get("/api/orders")).body.orders).toHaveLength(3);
  });

  it("real accounts never get sample orders (signup and eval tokens)", async () => {
    const browser = request.agent(app);
    const signup = await browser
      .post("/api/auth/signup")
      .send({ email: `usual-${Date.now()}@example.com`, password: "a good password" });
    expect(signup.status).toBe(201);
    expect((await browser.get("/api/usual")).body.kind).toBe("none");

    const u = await user();
    const count = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE user_id = $1", [u.id]);
    expect(count.rows[0].n).toBe(0);
  });
});
