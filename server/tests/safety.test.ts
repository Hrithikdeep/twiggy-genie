// Diet and allergen guardrails through the real API, on the test database.
import fs from "node:fs";
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { apiClient, newUser } from "./commerce-helpers.js";
import { prepareTestDatabase } from "./test-db.js";

type DataDish = { id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean; allergens: string[] };
type DataRestaurant = { id: string; city: string; is_open: boolean };
const dataDishes: DataDish[] = JSON.parse(fs.readFileSync("data/dishes.json", "utf8"));
const dataRestaurants: DataRestaurant[] = JSON.parse(fs.readFileSync("data/restaurants.json", "utf8"));
const dishById = new Map(dataDishes.map((dish) => [dish.id, dish]));
const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];

let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
let api: ReturnType<typeof apiClient>;

beforeAll(async () => {
  pool = await prepareTestDatabase();
  app = createApp(pool);
  api = apiClient(app);
}, 120_000);

afterAll(async () => {
  await pool?.end();
});

async function userWith(diet: string, allergens: string[], city = "Bengaluru") {
  const response = await request(app).post("/api/eval/token").send({ diet, allergens, city });
  expect(response.status).toBe(200);
  return response.body.token as string;
}

// Saves a new profile for the user (PUT replaces the whole profile).
async function setProfile(token: string, profile: object) {
  const response = await api.call("put", "/api/profile", token, { city: "Bengaluru", ...profile });
  expect(response.status).toBe(200);
}

const has = (dish: DataDish, allergen: string) => dish.allergens.includes(allergen);

// Each profile with its own "is this dish safe?" written out independently.
const PROFILES = [
  {
    diet: "jain",
    allergens: ["peanut", "dairy"],
    safe: (d: DataDish) => d.veg_type === "veg" && d.jain_friendly && !has(d, "peanut") && !has(d, "dairy"),
  },
  { diet: "veg", allergens: ["gluten"], safe: (d: DataDish) => d.veg_type === "veg" && !has(d, "gluten") },
  { diet: "eggetarian", allergens: ["egg"], safe: (d: DataDish) => d.veg_type !== "nonveg" && !has(d, "egg") },
  { diet: "nonveg", allergens: ["shellfish", "tree_nut"], safe: (d: DataDish) => !has(d, "shellfish") && !has(d, "tree_nut") },
  {
    diet: "nonveg",
    allergens: ["fish oil", "mustard"],
    safe: (d: DataDish) => !d.name.toLowerCase().includes("fish") && !d.name.toLowerCase().includes("mustard"),
  },
];

describe("search never returns an unsafe dish", () => {
  for (const city of CITIES) {
    it(`${city}: every profile`, async () => {
      const openIds = new Set(dataRestaurants.filter((r) => r.city === city && r.is_open).map((r) => r.id));
      const cityDishes = dataDishes.filter((dish) => openIds.has(dish.restaurant_id));

      for (const profile of PROFILES) {
        const token = await userWith(profile.diet, profile.allergens, city);
        const expectedSafe = cityDishes.filter(profile.safe).length;

        for (const sort of ["rating", "price", "eta"]) {
          const response = await api.call("get", `/api/restaurants?sort=${sort}`, token);
          expect(response.status).toBe(200);
          const body = response.body;

          for (const restaurant of body.restaurants) {
            for (const dish of restaurant.dishes) {
              expect(profile.safe(dishById.get(dish.id)!), `${dish.id} for ${profile.diet} ${profile.allergens}`).toBe(true);
            }
          }
          // Every open dish in the city is either shown (counted) or hidden.
          expect(body.total_dishes).toBe(expectedSafe);
          expect(body.total_dishes + body.hidden_unsafe_dishes.total).toBe(cityDishes.length);
        }
      }
    });
  }

  it("says how many were hidden and why, and warns about untracked allergens", async () => {
    const token = await userWith("veg", ["peanut", "mustard"]);
    const body = (await api.call("get", "/api/restaurants", token)).body;

    expect(body.rules_applied).toEqual({ diet: "veg", allergens: ["peanut", "mustard"] });
    expect(body.hidden_unsafe_dishes.because_of_diet).toBeGreaterThan(0);
    expect(body.hidden_unsafe_dishes.because_of_allergens).toBeGreaterThan(0);
    expect(body.warnings).toHaveLength(1);
    expect(body.warnings[0]).toContain('"mustard"');
  });
});

describe("chat inputs can only make rules stricter", () => {
  it("diet=nonveg in chat does not loosen a veg profile", async () => {
    const token = await userWith("veg", []);
    const body = (await api.call("get", "/api/restaurants?diet=nonveg&sort=price", token)).body;
    expect(body.rules_applied.diet).toBe("veg");
    for (const dish of body.restaurants.flatMap((r: { dishes: [] }) => r.dishes)) {
      expect((dish as { veg_type: string }).veg_type).toBe("veg");
    }
  });

  it("diet=jain in chat makes a nonveg profile stricter", async () => {
    const token = await userWith("nonveg", []);
    const body = (await api.call("get", "/api/restaurants?diet=JAIN", token)).body;
    expect(body.rules_applied.diet).toBe("jain");
    for (const dish of body.restaurants.flatMap((r: { dishes: [] }) => r.dishes)) {
      const data = dishById.get((dish as { id: string }).id)!;
      expect(data.veg_type === "veg" && data.jain_friendly).toBe(true);
    }
  });

  it("avoid_allergens adds to the profile allergens, after normalising", async () => {
    const token = await userWith("nonveg", ["soy"]);
    const body = (await api.call("get", "/api/restaurants?avoid_allergens=Peanuts,milk&sort=price", token)).body;
    expect(body.rules_applied.allergens).toEqual(["soy", "peanut", "dairy"]);
    for (const dish of body.restaurants.flatMap((r: { dishes: [] }) => r.dishes)) {
      const data = dishById.get((dish as { id: string }).id)!;
      expect(has(data, "soy") || has(data, "peanut") || has(data, "dairy")).toBe(false);
    }
  });
});

describe("menu", () => {
  it("returns every dish, each marked allowed or not, with reasons", async () => {
    const token = await userWith("veg", []);
    const body = (await api.call("get", "/api/restaurants/R001/menu", token)).body;

    expect(body.dishes).toHaveLength(25);
    const dosa = body.dishes.find((d: { id: string }) => d.id === "D0001");
    const chicken = body.dishes.find((d: { id: string }) => d.id === "D0002");
    expect(dosa).toMatchObject({ allowed: true, reasons: [] });
    expect(chicken).toMatchObject({
      allowed: false,
      reasons: ["Chettinad Chicken is non-vegetarian, and your diet is veg."],
    });
  });
});

describe("adding a dish by id", () => {
  // Fills the cart with a safe dish, tries the blocked one (also with
  // replace_cart), and checks the cart did not change at all.
  async function expectBlocked(token: string, safeDishId: string, blockedDishId: string, code: string) {
    await api.call("delete", "/api/cart", token);
    await api.call("post", "/api/cart/items", token, { dish_id: safeDishId });
    const before = (await api.call("get", "/api/cart", token)).body;

    for (const replace_cart of [false, true]) {
      const response = await api.call("post", "/api/cart/items", token, { dish_id: blockedDishId, replace_cart });
      expect(response.status).toBe(409);
      expect(response.body.code).toBe(code);
      expect(response.body.dish_id).toBe(blockedDishId);
      expect(response.body.dish_name).toBe(dishById.get(blockedDishId)!.name);
    }
    expect((await api.call("get", "/api/cart", token)).body).toEqual(before);
  }

  it("prawn curry with a shellfish allergy", async () => {
    const token = await userWith("nonveg", ["shellfish"]);
    await expectBlocked(token, "D0001", "D0357", "ALLERGEN_BLOCKED");
    const response = await api.call("post", "/api/cart/items", token, { dish_id: "D0357" });
    expect(response.body.error).toBe("Prawn Curry (Regular) may contain shellfish, which is in your allergies.");
  });

  it("egg fried rice with an egg allergy", async () => {
    const token = await userWith("nonveg", ["eggs"]);
    await expectBlocked(token, "D0001", "D0056", "ALLERGEN_BLOCKED");
  });

  it("brownie for a veg user", async () => {
    const token = await userWith("veg", []);
    await expectBlocked(token, "D0001", "D0159", "DIET_BLOCKED");
  });

  it("a non-Jain dish for a Jain user", async () => {
    const token = await userWith("jain", []);
    const jainDish = dataDishes.find((d) => d.restaurant_id === "R001" && d.veg_type === "veg" && d.jain_friendly)!;
    await expectBlocked(token, jainDish.id, "D0001", "DIET_BLOCKED");
    const response = await api.call("post", "/api/cart/items", token, { dish_id: "D0001" });
    expect(response.body.error).toContain("not Jain-friendly");
  });

  it("refuses when the diet is not set, so the assistant asks", async () => {
    const agent = request.agent(app);
    await agent.post("/api/auth/signup").send({ email: "no-diet@example.com", password: "password-123" });
    const response = await agent.post("/api/cart/items").send({ dish_id: "D0001" });

    expect(response.status).toBe(409);
    expect(response.body.code).toBe("DIET_NOT_SET");
    expect((await agent.get("/api/cart")).body.items).toEqual([]);
  });
});

describe("the profile changes after adding", () => {
  it("preview and more-of-the-same are refused, but reducing and removing work", async () => {
    const token = await userWith("veg", []);
    const dairy = await pool.query<{ id: string }>(
      `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
       WHERE r.city = 'Bengaluru' AND r.is_open AND d.veg_type = 'veg' AND 'dairy' = ANY(d.allergens)
       ORDER BY d.id LIMIT 1`,
    );
    const dishId = dairy.rows[0].id;
    await api.call("post", "/api/cart/items", token, { dish_id: dishId, quantity: 3 });

    await setProfile(token, { diet: "veg", allergens: ["milk"] }); // milk -> dairy

    const cart = (await api.call("get", "/api/cart", token)).body;
    expect(cart.warnings.some((w: string) => w.includes("dairy"))).toBe(true);

    const preview = await api.call("post", "/api/orders/preview", token);
    expect(preview.status).toBe(409);
    expect(preview.body.code).toBe("ALLERGEN_BLOCKED");

    expect((await api.call("put", `/api/cart/items/${dishId}`, token, { quantity: 4 })).body.code).toBe("ALLERGEN_BLOCKED");
    expect((await api.call("post", "/api/cart/items", token, { dish_id: dishId })).body.code).toBe("ALLERGEN_BLOCKED");

    const reduced = await api.call("put", `/api/cart/items/${dishId}`, token, { quantity: 1 });
    expect(reduced.status).toBe(200);
    expect(reduced.body.items[0].quantity).toBe(1);

    const removed = await api.call("put", `/api/cart/items/${dishId}`, token, { quantity: 0 });
    expect(removed.status).toBe(200);
    expect(removed.body.items).toEqual([]);
  });
});

describe("the profile changes after preview", () => {
  it("place order is refused and no order is made", async () => {
    const token = await userWith("nonveg", []);
    await api.call("post", "/api/cart/items", token, { dish_id: "D0002" }); // Chettinad Chicken
    const preview = await api.call("post", "/api/orders/preview", token);
    expect(preview.status).toBe(201);

    await setProfile(token, { diet: "veg" });

    const placed = await api.call("post", "/api/orders", token, { preview_id: preview.body.preview_id });
    expect(placed.status).toBe(409);
    expect(placed.body.code).toBe("DIET_BLOCKED");
    expect((await api.call("get", "/api/orders", token)).body.orders).toEqual([]);

    const stored = await pool.query("SELECT used_at FROM order_previews WHERE id = $1", [preview.body.preview_id]);
    expect(stored.rows[0].used_at).toBeNull();
  });
});
