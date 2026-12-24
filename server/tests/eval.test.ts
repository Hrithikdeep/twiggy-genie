import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  pool = await prepareTestDatabase();
  app = createApp(pool);
}, 120_000);

afterAll(async () => {
  await pool?.end();
});

async function evalToken(body: object) {
  return request(app).post("/api/eval/token").send(body);
}

async function profileFor(token: string) {
  return (await request(app).get("/api/profile").set("Authorization", `Bearer ${token}`)).body;
}

describe("POST /api/eval/token", () => {
  for (const diet of ["veg", "jain", "eggetarian", "nonveg"]) {
    it(`works for diet "${diet}" and returns exactly {token}`, async () => {
      const response = await evalToken({ diet, allergens: ["peanut"], city: "Bengaluru", budget: 500 });

      expect(response.status).toBe(200);
      expect(Object.keys(response.body)).toEqual(["token"]);
      expect(typeof response.body.token).toBe("string");

      const profile = await profileFor(response.body.token);
      expect(profile.diet).toBe(diet);
      expect(profile.city).toBe("Bengaluru");
      expect(profile.allergens).toEqual(["peanut"]);
      expect(profile.default_budget).toBe(500);
      expect(profile.lat).not.toBeNull();
    });
  }

  it("creates a different user on every call", async () => {
    const body = { diet: "veg", city: "Pune" };
    const first = await evalToken(body);
    const second = await evalToken(body);

    expect(first.body.token).not.toBe(second.body.token);
    expect((await profileFor(first.body.token)).email).not.toBe((await profileFor(second.body.token)).email);
  });

  it("accepts diet in any case, city aliases and messy allergens", async () => {
    const response = await evalToken({ diet: " JAIN ", city: "madras", allergens: ["Nuts", "Prawns", "Sesame"] });
    const profile = await profileFor(response.body.token);

    expect(profile.diet).toBe("jain");
    expect(profile.city).toBe("Chennai");
    expect(profile.allergens).toEqual(["peanut", "tree_nut", "shellfish", "sesame"]);
  });

  it("treats missing or null allergens and budget as empty", async () => {
    const missing = await profileFor((await evalToken({ diet: "veg", city: "Delhi" })).body.token);
    const nulls = await profileFor(
      (await evalToken({ diet: "veg", city: "Delhi", allergens: null, budget: null })).body.token,
    );

    for (const profile of [missing, nulls]) {
      expect(profile.allergens).toEqual([]);
      expect(profile.default_budget).toBeNull();
    }
  });

  it("ignores unknown extra fields", async () => {
    const response = await evalToken({
      diet: "nonveg",
      city: "Hyderabad",
      user_id: 1,
      profile: { anything: true },
      intent_id: 7,
    });

    expect(response.status).toBe(200);
    expect(Object.keys(response.body)).toEqual(["token"]);
  });

  it("rejects a bad diet or city with a clean 400, and creates no user", async () => {
    const before = await pool.query("SELECT count(*)::int AS n FROM users");

    const badDiet = await evalToken({ diet: "vegan", city: "Pune" });
    const badCity = await evalToken({ diet: "veg", city: "Kolkata" });

    expect(badDiet.status).toBe(400);
    expect(badCity.status).toBe(400);
    expect(badCity.body.error).toContain("Choose one of");

    const after = await pool.query("SELECT count(*)::int AS n FROM users");
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it("creates users that can never log in", async () => {
    const { token } = (await evalToken({ diet: "veg", city: "Mumbai" })).body;
    const { email } = await profileFor(token);

    for (const password of ["!eval-no-login", "password-123", ""]) {
      const response = await request(app).post("/api/auth/login").send({ email, password });
      expect([400, 401]).toContain(response.status);
      expect(response.headers["set-cookie"]).toBeUndefined();
    }
  });
});
