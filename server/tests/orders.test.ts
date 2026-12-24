import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { isSimulatorRunning, runSimulatorNow, stopSimulator } from "../src/commerce/simulator.js";
import { apiClient, expectNoDescriptions, newUser, shiftOrderBack } from "./commerce-helpers.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
let api: ReturnType<typeof apiClient>;
let userA: string; // both in Bengaluru
let userB: string;

beforeAll(async () => {
  pool = await prepareTestDatabase();
  const app = createApp(pool);
  api = apiClient(app);
  userA = await newUser(app, { diet: "nonveg", city: "Bengaluru" });
  userB = await newUser(app, { diet: "nonveg", city: "Bengaluru" });
}, 120_000);

afterAll(async () => {
  stopSimulator(); // no timer ticks after the pool is closed
  await pool?.end();
});

// Empties the cart, adds 2 x D0001 (R001, Rs 343) and asks for a preview.
async function previewFor(token: string) {
  await api.call("delete", "/api/cart", token);
  await api.call("post", "/api/cart/items", token, { dish_id: "D0001", quantity: 2 });
  const response = await api.call("post", "/api/orders/preview", token);
  expect(response.status).toBe(201);
  return response.body;
}

const place = (token: string, previewId: string) => api.call("post", "/api/orders", token, { preview_id: previewId });
const track = (token: string, orderId: string) => api.call("get", `/api/orders/${orderId}`, token);
const cancel = (token: string, orderId: string) => api.call("post", `/api/orders/${orderId}/cancel`, token);

async function placeNewOrder(token: string): Promise<string> {
  const preview = await previewFor(token);
  const response = await place(token, preview.preview_id);
  expect(response.status).toBe(201);
  return response.body.id;
}

const statuses = (history: { status: string }[]) => history.map((h) => h.status);

describe("preview", () => {
  it("shows the total, delivery details and expiry", async () => {
    const preview = await previewFor(userA);

    expect(preview).toMatchObject({
      restaurant: { id: "R001" },
      items: [{ dish_id: "D0001", quantity: 2, unit_price: 343, line_total: 686 }],
      subtotal: 686,
      delivery_fee: 0,
      total: 686,
    });
    expect(preview.eta_minutes).toBe(preview.prep_minutes + preview.travel_minutes);
    const minutesLeft = (new Date(preview.expires_at).getTime() - Date.now()) / 60000;
    expect(minutesLeft).toBeGreaterThan(9);
    expect(minutesLeft).toBeLessThanOrEqual(10);
  });

  it("rejects an empty cart", async () => {
    await api.call("delete", "/api/cart", userA);
    const response = await api.call("post", "/api/orders/preview", userA);
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("CART_EMPTY");
  });
});

describe("place order", () => {
  it("creates the order from the preview and empties the cart", async () => {
    const preview = await previewFor(userA);
    const response = await place(userA, preview.preview_id);

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      status: "PLACED",
      can_cancel: true,
      restaurant: { id: "R001" },
      items: [{ dish_id: "D0001", dish_name: "Mysore Masala Dosa", unit_price: 343, quantity: 2, line_total: 686 }],
      total: 686,
      eta_minutes: preview.eta_minutes,
    });
    expect(statuses(response.body.history)).toEqual(["PLACED"]);
    expect((await api.call("get", "/api/cart", userA)).body.items).toEqual([]);

    const list = await api.call("get", "/api/orders", userA);
    expect(list.body.orders.map((o: { id: string }) => o.id)).toContain(response.body.id);
  });

  it("refuses a preview used twice", async () => {
    const preview = await previewFor(userA);
    expect((await place(userA, preview.preview_id)).status).toBe(201);

    const again = await place(userA, preview.preview_id);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("PREVIEW_ALREADY_USED");
  });

  it("refuses an expired preview", async () => {
    const preview = await previewFor(userA);
    await pool.query("UPDATE order_previews SET expires_at = now() - interval '1 minute' WHERE id = $1", [
      preview.preview_id,
    ]);

    const response = await place(userA, preview.preview_id);
    expect(response.status).toBe(410);
    expect(response.body.code).toBe("PREVIEW_EXPIRED");
  });

  it("refuses when the cart changed after the preview", async () => {
    const preview = await previewFor(userA);
    await api.call("post", "/api/cart/items", userA, { dish_id: "D0002" });

    const response = await place(userA, preview.preview_id);
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("CART_CHANGED");
  });

  it("refuses when prices changed after the preview", async () => {
    const preview = await previewFor(userA);
    await pool.query("UPDATE dishes SET price = price + 1 WHERE id = 'D0001'");
    try {
      const response = await place(userA, preview.preview_id);
      expect(response.status).toBe(409);
      expect(response.body.code).toBe("PRICES_CHANGED");
    } finally {
      await pool.query("UPDATE dishes SET price = price - 1 WHERE id = 'D0001'");
    }
  });

  it("treats another user's preview id exactly like an unknown id", async () => {
    const previewOfB = await previewFor(userB);

    const unknown = await place(userA, randomUUID());
    const badlyFormed = await place(userA, "not-a-uuid");
    const othersId = await place(userA, previewOfB.preview_id);

    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("PREVIEW_NOT_FOUND");
    expect(badlyFormed.body).toEqual(unknown.body);
    expect(othersId.status).toBe(404);
    expect(othersId.body).toEqual(unknown.body);

    // B's preview still works for B.
    expect((await place(userB, previewOfB.preview_id)).status).toBe(201);
  });

  it("two place requests at the same time create exactly one order", async () => {
    const preview = await previewFor(userA);
    const [first, second] = await Promise.all([
      place(userA, preview.preview_id),
      place(userA, preview.preview_id),
    ]);

    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const orders = await pool.query("SELECT id FROM orders WHERE preview_id = $1", [preview.preview_id]);
    expect(orders.rows).toHaveLength(1);
  });

  it("closed restaurant R013 cannot be ordered from", async () => {
    // R013 is closed, so its dishes can't even be added. Open it briefly to
    // fill the cart, then close it again before preview and before ordering.
    const dish = await pool.query("SELECT id FROM dishes WHERE restaurant_id = 'R013' LIMIT 1");
    await api.call("delete", "/api/cart", userA);
    await pool.query("UPDATE restaurants SET is_open = true WHERE id = 'R013'");
    try {
      await api.call("post", "/api/cart/items", userA, { dish_id: dish.rows[0].id });
      const preview = await api.call("post", "/api/orders/preview", userA);
      expect(preview.status).toBe(201);

      await pool.query("UPDATE restaurants SET is_open = false WHERE id = 'R013'");
      const placeResponse = await place(userA, preview.body.preview_id);
      expect(placeResponse.status).toBe(409);
      expect(placeResponse.body.code).toBe("RESTAURANT_CLOSED");

      const previewAgain = await api.call("post", "/api/orders/preview", userA);
      expect(previewAgain.status).toBe(409);
      expect(previewAgain.body.code).toBe("RESTAURANT_CLOSED");
    } finally {
      await pool.query("UPDATE restaurants SET is_open = false WHERE id = 'R013'");
      await api.call("delete", "/api/cart", userA);
    }
  });
});

describe("simulator", () => {
  it("moves an order through every status, writing skipped ones to history", async () => {
    const orderId = await placeNewOrder(userA);

    await shiftOrderBack(pool, orderId, 250); // placed 250 seconds ago
    const midway = (await track(userA, orderId)).body;
    expect(midway.status).toBe("OUT_FOR_DELIVERY");
    expect(midway.can_cancel).toBe(false);
    expect(statuses(midway.history)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"]);

    // Skipped steps get the time they were due, not the time we noticed.
    const times = midway.history.map((h: { changed_at: string }) => new Date(h.changed_at).getTime());
    expect(times[1] - times[0]).toBe(30_000);
    expect(times[2] - times[0]).toBe(120_000);
    expect(times[3] - times[0]).toBe(240_000);

    await shiftOrderBack(pool, orderId, 150); // now 400 seconds ago
    const done = (await track(userA, orderId)).body;
    expect(done.status).toBe("DELIVERED");
    expect(statuses(done.history)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
  });

  it("catches up in one go after a long pause", async () => {
    const orderId = await placeNewOrder(userA);
    await shiftOrderBack(pool, orderId, 3600);

    const order = (await track(userA, orderId)).body;
    expect(statuses(order.history)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
  });

  it("SIMULATOR_SPEED makes it faster", async () => {
    const orderId = await placeNewOrder(userA);
    await shiftOrderBack(pool, orderId, 30); // 30 real seconds x 10 = 300 simulated
    process.env.SIMULATOR_SPEED = "10";
    try {
      expect((await track(userA, orderId)).body.status).toBe("OUT_FOR_DELIVERY");
    } finally {
      delete process.env.SIMULATOR_SPEED;
    }
  });
});

describe("cancel", () => {
  it("works while PLACED, and a cancelled order never moves again", async () => {
    const orderId = await placeNewOrder(userA);
    const response = await cancel(userA, orderId);

    expect(response.status).toBe(200);
    expect(response.body.status).toBe("CANCELLED");
    expect(statuses(response.body.history)).toEqual(["PLACED", "CANCELLED"]);

    await shiftOrderBack(pool, orderId, 3600);
    const later = (await track(userA, orderId)).body;
    expect(later.status).toBe("CANCELLED");
    expect(statuses(later.history)).toEqual(["PLACED", "CANCELLED"]);
  });

  it("works while ACCEPTED (40 seconds)", async () => {
    const orderId = await placeNewOrder(userA);
    await shiftOrderBack(pool, orderId, 40);

    const response = await cancel(userA, orderId);
    expect(response.status).toBe(200);
    expect(statuses(response.body.history)).toEqual(["PLACED", "ACCEPTED", "CANCELLED"]);
  });

  it("is refused at 125 seconds, even though the database still says PLACED", async () => {
    const orderId = await placeNewOrder(userA);
    stopSimulator(); // so the background timer can't advance it before cancel does
    await shiftOrderBack(pool, orderId, 125);
    const stored = await pool.query("SELECT status FROM orders WHERE id = $1", [orderId]);
    expect(stored.rows[0].status).toBe("PLACED"); // nobody has advanced it yet

    const response = await cancel(userA, orderId);
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("CANNOT_CANCEL");
    expect(response.body.error).toContain("PREPARING");
    expect((await track(userA, orderId)).body.status).toBe("PREPARING");
  });
});

describe("user A and user B", () => {
  it("B can't see, list or cancel A's order", async () => {
    const orderId = await placeNewOrder(userA);
    const unknown = await track(userB, randomUUID());

    const seen = await track(userB, orderId);
    expect(seen.status).toBe(404);
    expect(seen.body).toEqual(unknown.body);

    const cancelled = await cancel(userB, orderId);
    expect(cancelled.status).toBe(404);
    expect(cancelled.body).toEqual(unknown.body);

    const list = await api.call("get", "/api/orders", userB);
    expect(list.body.orders.map((o: { id: string }) => o.id)).not.toContain(orderId);

    expect((await track(userA, orderId)).body.status).toBe("PLACED");
  });
});

describe("simulator timer", () => {
  it("runs while orders are active and stops when none are left", async () => {
    await placeNewOrder(userA);
    expect(isSimulatorRunning()).toBe(true);

    // Make every order old enough to be delivered (cancelled ones stay cancelled).
    await pool.query("UPDATE orders SET created_at = created_at - interval '1 hour'");
    await runSimulatorNow(pool);

    expect(isSimulatorRunning()).toBe(false);
    const active = await pool.query("SELECT count(*)::int AS n FROM orders WHERE status NOT IN ('DELIVERED', 'CANCELLED')");
    expect(active.rows[0].n).toBe(0);
  });
});

describe("safety", () => {
  it("no response contains a restaurant description", async () => {
    await expectNoDescriptions(pool, api.seenBodies);
  });
});
