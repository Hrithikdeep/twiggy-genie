import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { apiClient, expectNoDescriptions, newUser } from "./commerce-helpers.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
let api: ReturnType<typeof apiClient>;
let user: string; // Bengaluru user

beforeAll(async () => {
  pool = await prepareTestDatabase();
  const app = createApp(pool);
  api = apiClient(app);
  user = await newUser(app, { diet: "nonveg", city: "Bengaluru" });
}, 120_000);

afterAll(async () => {
  await pool?.end();
});

beforeEach(async () => {
  await api.call("delete", "/api/cart", user);
});

const add = (body: object) => api.call("post", "/api/cart/items", user, body);
const setQty = (dishId: string, quantity: number) => api.call("put", `/api/cart/items/${dishId}`, user, { quantity });
const view = async () => (await api.call("get", "/api/cart", user)).body;

describe("cart", () => {
  it("starts empty", async () => {
    expect(await view()).toMatchObject({ restaurant: null, items: [], subtotal: 0, eta_minutes: null, warnings: [] });
  });

  it("adds a dish with totals and an ETA", async () => {
    const response = await add({ dish_id: "D0001", quantity: 2 });

    expect(response.status).toBe(200);
    expect(response.body.restaurant).toMatchObject({ id: "R001", city: "Bengaluru", is_open: true });
    expect(response.body.items).toEqual([
      { dish_id: "D0001", name: "Mysore Masala Dosa", quantity: 2, unit_price: 343, line_total: 686 },
    ]);
    expect(response.body.subtotal).toBe(686);
    expect(typeof response.body.eta_minutes).toBe("number");
    expect(response.body.warnings).toEqual([]);
  });

  it("adding a dish already in the cart increases its quantity", async () => {
    await add({ dish_id: "D0001", quantity: 2 });
    const response = await add({ dish_id: "D0001", quantity: 3 });
    expect(response.body.items[0].quantity).toBe(5);
    expect((await add({ dish_id: "D0001" })).body.items[0].quantity).toBe(6); // default quantity 1
  });

  it("never lets one dish go above 20", async () => {
    await add({ dish_id: "D0001", quantity: 15 });

    const tooMany = await add({ dish_id: "D0001", quantity: 6 });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.code).toBe("QUANTITY_LIMIT");
    expect((await view()).items[0].quantity).toBe(15);

    expect((await add({ dish_id: "D0001", quantity: 5 })).body.items[0].quantity).toBe(20);
    expect((await add({ dish_id: "D0002", quantity: 21 })).status).toBe(400);
    expect((await add({ dish_id: "D0002", quantity: 0 })).status).toBe(400);
    expect((await setQty("D0001", 21)).status).toBe(400);
  });

  it("sets a quantity, and 0 removes the item", async () => {
    await add({ dish_id: "D0001", quantity: 2 });
    await add({ dish_id: "D0002", quantity: 1 });

    expect((await setQty("D0001", 7)).body.items[0].quantity).toBe(7);

    const removed = await setQty("D0001", 0);
    expect(removed.body.items.map((i: { dish_id: string }) => i.dish_id)).toEqual(["D0002"]);

    const empty = await setQty("D0002", 0);
    expect(empty.body).toMatchObject({ restaurant: null, items: [] });

    const missing = await setQty("D0003", 2);
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe("ITEM_NOT_IN_CART");
  });

  it("raises the version on every change", async () => {
    const v0 = (await view()).version;
    const v1 = (await add({ dish_id: "D0001" })).body.version;
    const v2 = (await setQty("D0001", 3)).body.version;
    const v3 = (await api.call("delete", "/api/cart", user)).body.version;
    expect([v1, v2, v3]).toEqual([v0 + 1, v0 + 2, v0 + 3]);
  });

  it("rejects a dish from another restaurant unless replace_cart is true", async () => {
    await add({ dish_id: "D0001", quantity: 2 }); // R001
    const before = await view();

    const mixed = await add({ dish_id: "D2114" }); // R085
    expect(mixed.status).toBe(409);
    expect(mixed.body.code).toBe("CART_HAS_OTHER_RESTAURANT");
    expect(mixed.body.error).toContain("replace_cart");
    expect(await view()).toEqual(before); // nothing changed

    const replaced = await add({ dish_id: "D2114", replace_cart: true });
    expect(replaced.status).toBe(200);
    expect(replaced.body.restaurant.id).toBe("R085");
    expect(replaced.body.items.map((i: { dish_id: string }) => i.dish_id)).toEqual(["D2114"]);
  });

  it("rejects dishes from closed restaurant R013", async () => {
    const dish = await pool.query("SELECT id FROM dishes WHERE restaurant_id = 'R013' LIMIT 1");
    const response = await add({ dish_id: dish.rows[0].id });

    expect(response.status).toBe(409);
    expect(response.body.code).toBe("RESTAURANT_CLOSED");
    expect((await view()).items).toEqual([]);
  });

  it("allows a dish from another city with a warning, but preview rejects it", async () => {
    const dish = await pool.query("SELECT id FROM dishes WHERE restaurant_id = 'R002' LIMIT 1"); // Mumbai
    const response = await add({ dish_id: dish.rows[0].id });

    expect(response.status).toBe(200);
    expect(response.body.warnings).toHaveLength(1);
    expect(response.body.warnings[0]).toContain("Mumbai");
    expect(response.body.warnings[0]).toContain("Bengaluru");

    const preview = await api.call("post", "/api/orders/preview", user);
    expect(preview.status).toBe(400);
    expect(preview.body.code).toBe("WRONG_CITY");
  });

  it("clears the cart", async () => {
    await add({ dish_id: "D0001" });
    const response = await api.call("delete", "/api/cart", user);
    expect(response.body).toMatchObject({ restaurant: null, items: [], subtotal: 0 });
  });

  it("returns 404 for an unknown dish", async () => {
    const response = await add({ dish_id: "D9999" });
    expect(response.status).toBe(404);
    expect(response.body.code).toBe("DISH_NOT_FOUND");
  });

  it("no response contains a restaurant description", async () => {
    await expectNoDescriptions(pool, api.seenBodies);
  });
});
