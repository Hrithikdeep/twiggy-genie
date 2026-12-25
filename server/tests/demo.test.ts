// POST /api/auth/demo: a fresh demo user with a ready profile and the session cookie.
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { DEMO_RATE_LIMIT } from "../src/auth/routes.js";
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

describe("POST /api/auth/demo", () => {
  it("creates a veg Bengaluru user with a peanut allergy and budget 500, logged in by cookie", async () => {
    const browser = request.agent(app); // keeps cookies like a browser
    const response = await browser.post("/api/auth/demo");
    expect(response.status).toBe(201);
    expect(response.body.user.email).toMatch(/^demo-.+@demo\.twiggy\.local$/);

    const cookie = String(response.headers["set-cookie"]);
    expect(cookie).toContain("tg_session=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");

    const profile = await browser.get("/api/profile");
    expect(profile.status).toBe(200);
    expect(profile.body).toMatchObject({
      city: "Bengaluru",
      diet: "veg",
      allergens: ["peanut"],
      default_budget: 500,
      address: "Demo address, Indiranagar, Bengaluru",
    });
  });

  it("makes a new user every time", async () => {
    const first = await request(app).post("/api/auth/demo");
    const second = await request(app).post("/api/auth/demo");
    expect(first.body.user.id).not.toBe(second.body.user.id);
  });

  it("a demo user cannot log in with a password", async () => {
    const demo = await request(app).post("/api/auth/demo");
    const login = await request(app)
      .post("/api/auth/login")
      .send({ email: demo.body.user.email, password: "!demo-no-login" });
    expect(login.status).toBe(401);
  });

  it("allows 20 demos per IP per 15 minutes", async () => {
    expect(DEMO_RATE_LIMIT).toBe(20);

    const small = createApp(pool, { demoRateLimit: 2 }); // a small limit, to test quickly
    expect((await request(small).post("/api/auth/demo")).status).toBe(201);
    expect((await request(small).post("/api/auth/demo")).status).toBe(201);
    const third = await request(small).post("/api/auth/demo");
    expect(third.status).toBe(429);
    expect(third.headers["retry-after"]).toBeDefined();
  });
});
