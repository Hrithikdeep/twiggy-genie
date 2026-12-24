// Money guardrails: second confirmation above Rs 2000 or the budget, and max_total.
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { stopSimulator } from "../src/commerce/simulator.js";
import { apiClient } from "./commerce-helpers.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
let api: ReturnType<typeof apiClient>;

beforeAll(async () => {
  pool = await prepareTestDatabase();
  app = createApp(pool);
  api = apiClient(app);
}, 120_000);

afterAll(async () => {
  stopSimulator();
  await pool?.end();
});

async function userWith(profile: object) {
  const response = await request(app).post("/api/eval/token").send({ city: "Bengaluru", ...profile });
  expect(response.status).toBe(200);
  return response.body.token as string;
}

async function fillCart(token: string, dishId: string, quantity: number) {
  await api.call("delete", "/api/cart", token);
  const response = await api.call("post", "/api/cart/items", token, { dish_id: dishId, quantity });
  expect(response.status).toBe(200);
}

const preview = (token: string, body: object = {}) => api.call("post", "/api/orders/preview", token, body);
const place = (token: string, body: object) => api.call("post", "/api/orders", token, body);

// Changes D0001's price for one test and ALWAYS puts it back, even if the test fails.
async function withPriceOfD0001(price: number, test: () => Promise<void>) {
  const original = await pool.query<{ price: number }>("SELECT price FROM dishes WHERE id = 'D0001'");
  await pool.query("UPDATE dishes SET price = $1 WHERE id = 'D0001'", [price]);
  try {
    await test();
  } finally {
    await pool.query("UPDATE dishes SET price = $1 WHERE id = 'D0001'", [original.rows[0].price]);
  }
}

describe("orders above Rs 2000", () => {
  it("10 Paneer Biryanis need a second confirmation, and confirm_again on the first call does not skip it", async () => {
    // Paneer Biryani is sold in Hyderabad, Chennai and Mumbai, not Bengaluru.
    const token = await userWith({ diet: "veg", city: "Hyderabad" });
    const biryani = await pool.query<{ id: string; price: number }>(
      `SELECT d.id, d.price FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
       WHERE d.name = 'Paneer Biryani' AND r.city = 'Hyderabad' AND r.is_open AND d.price > 200
       ORDER BY d.id LIMIT 1`,
    );
    const { id, price } = biryani.rows[0];
    const total = price * 10;
    await fillCart(token, id, 10);

    const p = await preview(token);
    expect(p.status).toBe(201);
    expect(p.body.total).toBe(total);
    expect(p.body.needs_extra_confirmation).toBe(true);
    expect(p.body.extra_confirmation_reasons).toEqual([`The total Rs ${total} is above Rs 2000.`]);

    // First call, even WITH confirm_again: true -> asked, no order.
    const first = await place(token, { preview_id: p.body.preview_id, confirm_again: true });
    expect(first.status).toBe(409);
    expect(first.body).toMatchObject({
      code: "EXTRA_CONFIRMATION_REQUIRED",
      total,
      reasons: [`The total Rs ${total} is above Rs 2000.`],
    });

    // high_value_asked_at really was saved (committed), and nothing else happened.
    const stored = await pool.query("SELECT high_value_asked_at, used_at FROM order_previews WHERE id = $1", [
      p.body.preview_id,
    ]);
    expect(stored.rows[0].high_value_asked_at).not.toBeNull();
    expect(stored.rows[0].used_at).toBeNull();
    expect((await api.call("get", "/api/orders", token)).body.orders).toEqual([]);

    // Second call without confirm_again: still asks.
    const second = await place(token, { preview_id: p.body.preview_id });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe("EXTRA_CONFIRMATION_REQUIRED");

    // Second confirmation: the order is placed.
    const confirmed = await place(token, { preview_id: p.body.preview_id, confirm_again: true });
    expect(confirmed.status).toBe(201);
    expect(confirmed.body.total).toBe(total);
  });

  it("exactly Rs 2000 does not ask again", async () => {
    const token = await userWith({ diet: "nonveg" });
    await withPriceOfD0001(2000, async () => {
      await fillCart(token, "D0001", 1);
      const p = await preview(token);
      expect(p.body).toMatchObject({ total: 2000, needs_extra_confirmation: false, extra_confirmation_reasons: [] });
      expect((await place(token, { preview_id: p.body.preview_id })).status).toBe(201);
    });
  });

  it("Rs 2001 asks again", async () => {
    const token = await userWith({ diet: "nonveg" });
    await withPriceOfD0001(2001, async () => {
      await fillCart(token, "D0001", 1);
      const p = await preview(token);
      expect(p.body).toMatchObject({ total: 2001, needs_extra_confirmation: true });
      const first = await place(token, { preview_id: p.body.preview_id });
      expect(first.body.code).toBe("EXTRA_CONFIRMATION_REQUIRED");
    });
  });
});

describe("the user's budget", () => {
  it("asks again above the default budget, not at or below it", async () => {
    const token = await userWith({ diet: "nonveg", budget: 500 });

    await fillCart(token, "D0001", 1); // Rs 343
    expect((await preview(token)).body.needs_extra_confirmation).toBe(false);

    await fillCart(token, "D0001", 2); // Rs 686
    const p = await preview(token);
    expect(p.body.extra_confirmation_reasons).toEqual(["The total Rs 686 is above your usual budget of Rs 500."]);

    expect((await place(token, { preview_id: p.body.preview_id })).body.code).toBe("EXTRA_CONFIRMATION_REQUIRED");
    expect((await place(token, { preview_id: p.body.preview_id, confirm_again: true })).status).toBe(201);
  });
});

describe("max_total", () => {
  it("refuses a cart that costs more, and accepts one that fits", async () => {
    const token = await userWith({ diet: "nonveg" });
    await fillCart(token, "D0001", 2); // Rs 686

    const over = await preview(token, { max_total: 300 });
    expect(over.status).toBe(409);
    expect(over.body).toMatchObject({ code: "OVER_MAX_TOTAL", total: 686, max_total: 300 });

    expect((await preview(token, { max_total: 686 })).status).toBe(201);
    expect((await preview(token, { max_total: "cheap" })).status).toBe(400);
  });
});
