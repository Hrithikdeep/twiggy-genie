// When a search shows nothing, it returns up to 3 real, safe dishes to offer
// instead ("suggestions"), so Genie never has to invent one.
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { apiClient } from "./commerce-helpers.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
let api: ReturnType<typeof apiClient>;

type Suggestion = {
  id: string;
  name: string;
  restaurant: { id: string; name: string };
  price: number;
  eta_minutes: number;
  within_limits: boolean;
};
type SearchBody = { total_dishes: number; suggestions: Suggestion[]; restaurants: unknown[] };

beforeAll(async () => {
  pool = await prepareTestDatabase();
  app = createApp(pool);
  api = apiClient(app);
}, 120_000);

afterAll(async () => {
  await pool?.end();
});

async function user(profile: object): Promise<string> {
  const response = await request(app).post("/api/eval/token").send(profile);
  expect(response.status).toBe(200);
  return response.body.token;
}

async function search(token: string, query: string): Promise<SearchBody> {
  const response = await api.call("get", `/api/restaurants?${query}`, token);
  expect(response.status).toBe(200);
  return response.body;
}

// The real dish and restaurant behind each suggestion, from the database.
async function truth(suggestions: Suggestion[]) {
  const result = await pool.query(
    `SELECT d.id, d.name, d.veg_type, d.allergens, d.price, r.id AS restaurant_id, r.city, r.is_open
     FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE d.id = ANY($1)`,
    [suggestions.map((s) => s.id)],
  );
  return result.rows;
}

describe("search suggestions", () => {
  it("nothing shown: up to 3 real dishes, open, in the user's city, one per name", async () => {
    const token = await user({ diet: "nonveg", city: "Bengaluru" });
    const body = await search(token, "text=crab"); // crab exists, but not in Bengaluru
    expect(body.total_dishes).toBe(0);
    expect(body.suggestions.length).toBeGreaterThan(0);
    expect(body.suggestions.length).toBeLessThanOrEqual(3);

    const rows = await truth(body.suggestions);
    expect(rows).toHaveLength(body.suggestions.length);
    for (const suggestion of body.suggestions) {
      const row = rows.find((r) => r.id === suggestion.id)!;
      expect(row.city).toBe("Bengaluru");
      expect(row.is_open).toBe(true);
      expect(suggestion.price).toBe(row.price);
      expect(suggestion.restaurant.id).toBe(row.restaurant_id);
      expect(suggestion.within_limits).toBe(true);
    }
    const plainNames = body.suggestions.map((s) => s.name.replace(/\s*\(.*\)$/, ""));
    expect(new Set(plainNames).size).toBe(plainNames.length);
  });

  it("follows the profile and the diet and allergies said in chat", async () => {
    const token = await user({ diet: "nonveg", city: "Bengaluru", allergens: ["peanut"] });
    const body = await search(token, "text=crab&diet=veg&avoid_allergens=dairy");
    expect(body.suggestions.length).toBeGreaterThan(0);
    for (const row of await truth(body.suggestions)) {
      expect(row.veg_type).toBe("veg");
      expect(row.allergens).not.toContain("peanut");
      expect(row.allergens).not.toContain("dairy");
    }
  });

  it("veg=true gives only veg suggestions", async () => {
    const token = await user({ diet: "nonveg", city: "Bengaluru" });
    const body = await search(token, "text=crab&veg=true");
    for (const row of await truth(body.suggestions)) expect(row.veg_type).toBe("veg");
  });

  it("prefers dishes inside the price limit", async () => {
    const token = await user({ diet: "nonveg", city: "Bengaluru" });
    const body = await search(token, "text=crab&max_price=150");
    expect(body.suggestions.length).toBeGreaterThan(0);
    for (const s of body.suggestions) {
      expect(s.price).toBeLessThanOrEqual(150);
      expect(s.within_limits).toBe(true);
    }
  });

  it("nothing fits the price: the cheapest ones, with the real price and within_limits false", async () => {
    const token = await user({ diet: "nonveg", city: "Bengaluru" });
    const body = await search(token, "max_price=1");
    expect(body.total_dishes).toBe(0);
    const cheapest = await pool.query(
      `SELECT min(d.price)::int AS price FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
       WHERE r.city = 'Bengaluru' AND r.is_open`,
    );
    expect(body.suggestions[0].price).toBe(cheapest.rows[0].price);
    for (const s of body.suggestions) expect(s.within_limits).toBe(false);
  });

  it("nothing fits max_eta: the fastest ones, with the real ETA and within_limits false", async () => {
    const token = await user({ diet: "nonveg", city: "Bengaluru" });
    const fastest = await search(token, "sort=eta");
    const body = await search(token, "max_eta=1");
    expect(body.total_dishes).toBe(0);
    expect(body.suggestions.length).toBeGreaterThan(0);
    const fastestEta = (fastest.restaurants as { fastest_eta_minutes: number }[])[0].fastest_eta_minutes;
    expect(body.suggestions[0].eta_minutes).toBe(fastestEta);
    for (const s of body.suggestions) expect(s.within_limits).toBe(false);
  });

  it("prefers dishes with the same words: egg fried rice with an egg allergy offers a rice dish", async () => {
    const token = await user({ diet: "nonveg", city: "Hyderabad", allergens: ["egg"] });
    const body = await search(token, "text=egg%20fried%20rice");
    expect(body.total_dishes).toBe(0);
    expect(body.suggestions[0].name.toLowerCase()).toMatch(/rice|fried/);
    for (const row of await truth(body.suggestions)) expect(row.allergens).not.toContain("egg");
  });

  it("is empty when dishes were found", async () => {
    const token = await user({ diet: "nonveg", city: "Bengaluru" });
    const body = await search(token, "text=dosa");
    expect(body.total_dishes).toBeGreaterThan(0);
    expect(body.suggestions).toEqual([]);
  });
});
