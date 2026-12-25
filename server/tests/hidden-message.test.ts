// Bug 5: when the guardrail hides dishes, search must say why in plain words,
// so nobody hears "not available" when the real reason is their allergy or diet.
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { hiddenMessage } from "../src/commerce/search.js";
import { apiClient, newUser } from "./commerce-helpers.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
let api: ReturnType<typeof apiClient>;
let demo: ReturnType<typeof request.agent>; // veg, peanut allergy, Bengaluru (the account where the bug was seen)
let vegBengaluru: string;
let nonvegBengaluru: string; // no allergies

beforeAll(async () => {
  pool = await prepareTestDatabase();
  app = createApp(pool);
  api = apiClient(app);
  demo = request.agent(app);
  expect((await demo.post("/api/auth/demo")).status).toBe(201);
  vegBengaluru = await newUser(app, { diet: "veg", city: "Bengaluru" });
  nonvegBengaluru = await newUser(app, { diet: "nonveg", city: "Bengaluru" });
}, 120_000);

afterAll(async () => {
  await pool?.end();
});

type SearchBody = {
  total_dishes: number;
  hidden_unsafe_dishes: { total: number; because_of_diet: number; because_of_allergens: number; allergens: string[] };
  hidden_message?: string;
};

async function demoSearch(query: string): Promise<SearchBody> {
  const response = await demo.get(`/api/restaurants?${query}`);
  expect(response.status).toBe(200);
  return response.body;
}

async function tokenSearch(token: string, query: string): Promise<SearchBody> {
  const response = await api.call("get", `/api/restaurants?${query}`, token);
  expect(response.status).toBe(200);
  return response.body;
}

describe("hidden_message from search", () => {
  it("lemon rice with a peanut allergy: 0 shown, 7 hidden, and says it is the peanut", async () => {
    // The data: 7 lemon rice dishes in open Bengaluru restaurants, all with peanut.
    const data = await pool.query(
      `SELECT d.allergens FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
       WHERE r.city = 'Bengaluru' AND r.is_open AND d.name ILIKE '%lemon rice%'`,
    );
    expect(data.rows).toHaveLength(7);
    for (const row of data.rows) expect(row.allergens).toContain("peanut");

    const body = await demoSearch("text=lemon%20rice");
    expect(body.total_dishes).toBe(0);
    expect(body.hidden_unsafe_dishes).toEqual({ total: 7, because_of_diet: 0, because_of_allergens: 7, allergens: ["peanut"] });
    expect(body.hidden_message).toBe("7 matching dishes were hidden: they contain peanut, which is in your allergies.");
  });

  it("chicken for a veg user: says they are not veg", async () => {
    const body = await tokenSearch(vegBengaluru, "text=chicken");
    expect(body.total_dishes).toBe(0);
    expect(body.hidden_unsafe_dishes.total).toBeGreaterThan(0);
    expect(body.hidden_message).toBe(`${body.hidden_unsafe_dishes.total} matching dishes were hidden: they are not veg.`);
  });

  it("names both reasons when both hid dishes", async () => {
    const body = await demoSearch("text=rice");
    const hidden = body.hidden_unsafe_dishes;
    expect(hidden.because_of_diet).toBeGreaterThan(0);
    expect(hidden.because_of_allergens).toBeGreaterThan(0);
    expect(body.hidden_message).toBe(
      `${hidden.total} matching dishes were hidden: some contain peanut, which is in your allergies, and some are not veg.`,
    );
  });

  it("a dish that does not exist in the city: says nothing matched", async () => {
    const elsewhere = await pool.query(
      `SELECT count(*) FILTER (WHERE r.city = 'Bengaluru')::int AS here, count(*)::int AS anywhere
       FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE d.name ILIKE '%crab%'`,
    );
    expect(elsewhere.rows[0].here).toBe(0); // crab dishes exist, but not in Bengaluru
    expect(elsewhere.rows[0].anywhere).toBeGreaterThan(0);

    const body = await tokenSearch(nonvegBengaluru, "text=crab");
    expect(body.total_dishes).toBe(0);
    expect(body.hidden_unsafe_dishes.total).toBe(0);
    expect(body.hidden_message).toBe("No matching dishes in Bengaluru. Nothing was hidden.");
  });

  it("counts only dishes that matched every other filter", async () => {
    // All 7 lemon rice dishes cost more than Rs 1, so none of them matched: nothing was hidden.
    const body = await demoSearch("text=lemon%20rice&max_price=1");
    expect(body.hidden_unsafe_dishes.total).toBe(0);
    expect(body.hidden_message).toBe("No matching dishes in Bengaluru. Nothing was hidden.");
  });

  it("has no hidden_message when dishes were found and nothing was hidden", async () => {
    const body = await tokenSearch(nonvegBengaluru, "text=dosa");
    expect(body.total_dishes).toBeGreaterThan(0);
    expect(body.hidden_unsafe_dishes.total).toBe(0);
    expect(body).not.toHaveProperty("hidden_message");
  });
});

describe("hiddenMessage wording", () => {
  const none = { total: 0, because_of_diet: 0, because_of_allergens: 0, allergens: [] };

  it("uses the singular for one dish", () => {
    expect(hiddenMessage({ total: 1, because_of_diet: 0, because_of_allergens: 1, allergens: ["peanut"] }, "veg", 0, "Pune")).toBe(
      "1 matching dish was hidden: it contains peanut, which is in your allergies.",
    );
    expect(hiddenMessage({ total: 1, because_of_diet: 1, because_of_allergens: 0, allergens: [] }, "jain", 0, "Pune")).toBe(
      "1 matching dish was hidden: it is not Jain-friendly.",
    );
  });

  it("joins several allergens with 'or' and writes tree_nut as tree nut", () => {
    expect(
      hiddenMessage({ total: 4, because_of_diet: 0, because_of_allergens: 4, allergens: ["peanut", "sesame", "tree_nut"] }, "veg", 2, "Pune"),
    ).toBe("4 matching dishes were hidden: they contain peanut, sesame or tree nut, which are in your allergies.");
  });

  it("is undefined when dishes were found and none hidden", () => {
    expect(hiddenMessage(none, "veg", 5, "Pune")).toBeUndefined();
    expect(hiddenMessage(none, "veg", 0, "Pune")).toBe("No matching dishes in Pune. Nothing was hidden.");
  });
});
