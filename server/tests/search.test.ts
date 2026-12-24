import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { apiClient, expectNoDescriptions, isSorted, newUser } from "./commerce-helpers.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
let api: ReturnType<typeof apiClient>;
let bengaluru: string; // token of a nonveg user in Bengaluru
let vegBengaluru: string;
let mumbai: string;

type Dish = { id: string; name: string; veg_type: string; price: number; spice_level: number; rating: number; eta_minutes: number };
type Restaurant = { id: string; name: string; cuisine: string; rating: number; is_open: boolean; cheapest_price: number; fastest_eta_minutes: number; dishes: Dish[] };

beforeAll(async () => {
  pool = await prepareTestDatabase();
  app = createApp(pool);
  api = apiClient(app);
  bengaluru = await newUser(app, { diet: "nonveg", city: "Bengaluru" });
  vegBengaluru = await newUser(app, { diet: "veg", city: "Bengaluru" });
  mumbai = await newUser(app, { diet: "nonveg", city: "Mumbai" });
}, 120_000);

afterAll(async () => {
  await pool?.end();
});

async function search(token: string, query: string) {
  const response = await api.call("get", `/api/restaurants?${query}`, token);
  expect(response.status).toBe(200);
  return response.body as { city: string; total_restaurants: number; total_dishes: number; restaurants: Restaurant[] };
}

const allDishes = (restaurants: Restaurant[]) => restaurants.flatMap((r) => r.dishes);

describe("search basics", () => {
  it("shows only the user's city, at most 10 restaurants with 5 dishes each", async () => {
    const result = await search(bengaluru, "");
    const cities = await pool.query("SELECT DISTINCT city FROM restaurants WHERE id = ANY($1)", [
      result.restaurants.map((r) => r.id),
    ]);

    expect(result.city).toBe("Bengaluru");
    expect(cities.rows).toEqual([{ city: "Bengaluru" }]);
    expect(result.restaurants.length).toBe(10);
    for (const restaurant of result.restaurants) expect(restaurant.dishes.length).toBeLessThanOrEqual(5);
    expect(result.total_restaurants).toBe(18); // 20 in Bengaluru, 2 closed (R013, R091)
    expect(result.total_dishes).toBe(18 * 25);
  });

  it("hides closed restaurants unless include_closed is true", async () => {
    const r013 = await pool.query("SELECT name FROM restaurants WHERE id = 'R013'");
    const name = encodeURIComponent(r013.rows[0].name);

    const hidden = await search(bengaluru, `restaurant_name=${name}`);
    expect(hidden.restaurants.map((r) => r.id)).not.toContain("R013");

    const shown = await search(bengaluru, `restaurant_name=${name}&include_closed=true`);
    const r = shown.restaurants.find((x) => x.id === "R013");
    expect(r?.is_open).toBe(false);
    expect((await search(bengaluru, "include_closed=true")).total_restaurants).toBe(20);
  });

  it("returns an empty list, not an error, when nothing matches", async () => {
    const result = await search(bengaluru, "text=pizza+margherita+xyz");
    expect(result).toMatchObject({ total_restaurants: 0, total_dishes: 0, restaurants: [] });
  });

  it("rejects bad filter values and unknown filters with 400", async () => {
    for (const query of ["min_spice=abc", "max_spice=9", "sort=cheapest", "vegetarian=true"]) {
      const response = await api.call("get", `/api/restaurants?${query}`, bengaluru);
      expect(response.status).toBe(400);
    }
  });

  it("needs a city in the profile", async () => {
    const agent = request.agent(app);
    await agent.post("/api/auth/signup").send({ email: "no-city@example.com", password: "password-123" });
    const response = await agent.get("/api/restaurants");
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("PROFILE_INCOMPLETE");
  });
});

describe("filters", () => {
  it("text matches dish names only, never restaurant names", async () => {
    const result = await search(bengaluru, "text=dosa");
    expect(result.total_dishes).toBeGreaterThan(0);
    for (const dish of allDishes(result.restaurants)) expect(dish.name.toLowerCase()).toContain("dosa");
    // "Dosa Junction 7" (R007) is a Desserts place with no dosa dish.
    expect(result.restaurants.map((r) => r.id)).not.toContain("R007");
  });

  it('"biryanis" finds biryani dishes in Mumbai', async () => {
    const result = await search(mumbai, "text=biryanis");
    expect(result.total_dishes).toBeGreaterThan(0);
    for (const dish of allDishes(result.restaurants)) expect(dish.name.toLowerCase()).toContain("biryani");
  });

  it("text needs every word, in any order", async () => {
    const result = await search(mumbai, "text=biryani+chicken");
    expect(result.total_dishes).toBeGreaterThan(0);
    for (const dish of allDishes(result.restaurants)) {
      expect(dish.name.toLowerCase()).toContain("biryani");
      expect(dish.name.toLowerCase()).toContain("chicken");
    }
  });

  it("restaurant_name matches restaurant names, words in any order", async () => {
    const result = await search(bengaluru, "restaurant_name=junction+DOSA");
    // Bengaluru has "Dosa Junction 7" (R007) and "Dosa Junction 97" (R097).
    expect(result.restaurants.map((r) => r.id).sort()).toEqual(["R007", "R097"]);
    for (const r of result.restaurants) expect(r.name).toMatch(/^Dosa Junction/);
  });

  it("cuisine", async () => {
    const result = await search(bengaluru, "cuisine=south+indian");
    expect(result.restaurants.length).toBeGreaterThan(0);
    for (const r of result.restaurants) expect(r.cuisine).toBe("South Indian");
  });

  it("veg", async () => {
    const result = await search(bengaluru, "veg=true");
    for (const dish of allDishes(result.restaurants)) expect(dish.veg_type).toBe("veg");
  });

  it("max_price", async () => {
    const result = await search(bengaluru, "max_price=200");
    expect(result.total_dishes).toBeGreaterThan(0);
    for (const dish of allDishes(result.restaurants)) expect(dish.price).toBeLessThanOrEqual(200);
  });

  it("min_rating (restaurant rating)", async () => {
    const result = await search(bengaluru, "min_rating=4.5");
    expect(result.restaurants.length).toBeGreaterThan(0);
    for (const r of result.restaurants) expect(r.rating).toBeGreaterThanOrEqual(4.5);
  });

  it("min_spice and max_spice", async () => {
    const result = await search(bengaluru, "min_spice=2&max_spice=3");
    expect(result.total_dishes).toBeGreaterThan(0);
    for (const dish of allDishes(result.restaurants)) {
      expect(dish.spice_level).toBeGreaterThanOrEqual(2);
      expect(dish.spice_level).toBeLessThanOrEqual(3);
    }
  });

  it("max_eta", async () => {
    const result = await search(bengaluru, "max_eta=20");
    expect(result.total_dishes).toBeGreaterThan(0);
    for (const dish of allDishes(result.restaurants)) expect(dish.eta_minutes).toBeLessThanOrEqual(20);
  });

  it("combined filters all match the same dish, and find D2114", async () => {
    const result = await search(vegBengaluru, "veg=true&max_price=300&min_spice=4&max_eta=30");
    const dishes = allDishes(result.restaurants);

    expect(dishes.map((d) => d.id)).toContain("D2114");
    for (const dish of dishes) {
      expect(dish.veg_type).toBe("veg");
      expect(dish.price).toBeLessThanOrEqual(300);
      expect(dish.spice_level).toBeGreaterThanOrEqual(4);
      expect(dish.eta_minutes).toBeLessThanOrEqual(30);
    }
  });
});

describe("sort", () => {
  it("rating (default): best restaurants and dishes first", async () => {
    const result = await search(bengaluru, "");
    expect(isSorted(result.restaurants, (a, b) => b.rating - a.rating)).toBe(true);
    for (const r of result.restaurants) expect(isSorted(r.dishes, (a, b) => b.rating - a.rating)).toBe(true);
  });

  it("price: cheapest matching dish first", async () => {
    const result = await search(bengaluru, "sort=price");
    expect(isSorted(result.restaurants, (a, b) => a.cheapest_price - b.cheapest_price)).toBe(true);
    for (const r of result.restaurants) {
      expect(isSorted(r.dishes, (a, b) => a.price - b.price)).toBe(true);
      expect(r.cheapest_price).toBe(r.dishes[0].price);
    }
  });

  it("eta: fastest first", async () => {
    const result = await search(bengaluru, "sort=eta");
    expect(isSorted(result.restaurants, (a, b) => a.fastest_eta_minutes - b.fastest_eta_minutes)).toBe(true);
    for (const r of result.restaurants) {
      expect(isSorted(r.dishes, (a, b) => a.eta_minutes - b.eta_minutes)).toBe(true);
      expect(r.fastest_eta_minutes).toBe(r.dishes[0].eta_minutes);
    }
  });
});

describe("menu", () => {
  it("lists every dish with ids and says whether the restaurant is open", async () => {
    const open = await api.call("get", "/api/restaurants/R001/menu", bengaluru);
    expect(open.status).toBe(200);
    expect(open.body.restaurant).toMatchObject({ id: "R001", is_open: true, in_your_city: true });
    expect(open.body.dishes).toHaveLength(25);
    expect(open.body.dishes[0]).toMatchObject({ id: "D0001", price: 343 });
    expect(typeof open.body.dishes[0].eta_minutes).toBe("number");

    const closed = await api.call("get", "/api/restaurants/R013/menu", bengaluru);
    expect(closed.body.restaurant.is_open).toBe(false);
  });

  it("returns 404 for an unknown restaurant and 401 without a token", async () => {
    const unknown = await api.call("get", "/api/restaurants/R999/menu", bengaluru);
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("RESTAURANT_NOT_FOUND");
    expect((await request(app).get("/api/restaurants/R001/menu")).status).toBe(401);
    expect((await request(app).get("/api/restaurants")).status).toBe(401);
  });
});

describe("safety", () => {
  it("no response contains a restaurant description", async () => {
    await expectNoDescriptions(pool, api.seenBodies);
  });
});
