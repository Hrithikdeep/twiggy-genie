import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  pool = await prepareTestDatabase();
  app = createApp(pool, { authRateLimit: 1000 });
}, 120_000);

afterAll(async () => {
  await pool?.end();
});

// Signs up and returns an agent that keeps the login cookie.
async function loggedInAgent(email: string) {
  const agent = request.agent(app);
  await agent.post("/api/auth/signup").send({ email, password: "password-123" });
  return agent;
}

const veggieProfile = {
  address: "12 MG Road",
  city: "bangalore",
  diet: "veg",
  allergens: ["Peanuts", "milk", "Sesame"],
  default_budget: 400,
};

describe("profile", () => {
  it("starts empty for a new user", async () => {
    const agent = await loggedInAgent("empty@example.com");
    const response = await agent.get("/api/profile");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      email: "empty@example.com",
      address: null,
      city: null,
      lat: null,
      lng: null,
      diet: null,
      allergens: [],
      default_budget: null,
    });
  });

  it("saves a cleaned profile and fills lat/lng from the city", async () => {
    const agent = await loggedInAgent("saver@example.com");
    const response = await agent.put("/api/profile").send(veggieProfile);

    const centre = await pool.query("SELECT avg(lat) AS lat, avg(lng) AS lng FROM restaurants WHERE city = 'Bengaluru'");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      email: "saver@example.com",
      address: "12 MG Road",
      city: "Bengaluru",
      lat: centre.rows[0].lat,
      lng: centre.rows[0].lng,
      diet: "veg",
      allergens: ["peanut", "dairy", "sesame"],
      default_budget: 400,
    });
    expect((await agent.get("/api/profile")).body).toEqual(response.body);
  });

  it("keeps lat/lng when both are given", async () => {
    const agent = await loggedInAgent("latlng@example.com");
    const response = await agent.put("/api/profile").send({ ...veggieProfile, lat: 12.97, lng: 77.59 });

    expect(response.body.lat).toBe(12.97);
    expect(response.body.lng).toBe(77.59);
  });

  it("rejects only one of lat/lng", async () => {
    const agent = await loggedInAgent("half@example.com");
    const response = await agent.put("/api/profile").send({ ...veggieProfile, lat: 12.97 });

    expect(response.status).toBe(400);
    expect(response.body.issues[0].message).toBe("Send both lat and lng, or neither");
  });

  it("rejects a city we don't serve with a clear message", async () => {
    const agent = await loggedInAgent("kolkata@example.com");
    const response = await agent.put("/api/profile").send({ ...veggieProfile, city: "Kolkata" });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      error: 'We don\'t deliver to "Kolkata" yet. Choose one of: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune.',
    });
  });

  it("rejects an unknown diet", async () => {
    const agent = await loggedInAgent("vegan@example.com");
    const response = await agent.put("/api/profile").send({ ...veggieProfile, diet: "vegan" });
    expect(response.status).toBe(400);
  });

  it("needs a login", async () => {
    expect((await request(app).get("/api/profile")).status).toBe(401);
    expect((await request(app).put("/api/profile").send(veggieProfile)).status).toBe(401);
  });
});

describe("user A and user B", () => {
  it("A can never read or change B's profile", async () => {
    const a = await loggedInAgent("user-a@example.com");
    const b = await loggedInAgent("user-b@example.com");
    await b.put("/api/profile").send({ ...veggieProfile, city: "Mumbai", diet: "jain", address: "B's home" });
    const bBefore = (await b.get("/api/profile")).body;
    const bId = (await pool.query("SELECT id FROM users WHERE email = 'user-b@example.com'")).rows[0].id;

    // A only ever sees A's own profile.
    expect((await a.get("/api/profile")).body.email).toBe("user-a@example.com");

    // Naming B in the body is rejected (strict schema), so nothing is saved.
    for (const extra of [{ user_id: bId }, { id: bId }, { email: "user-b@example.com" }]) {
      const response = await a.put("/api/profile").send({ ...veggieProfile, ...extra });
      expect(response.status).toBe(400);
    }

    // There is no route with a user id in the URL.
    expect((await a.get(`/api/profile/${bId}`)).status).toBe(404);
    expect((await a.put(`/api/profile/${bId}`).send(veggieProfile)).status).toBe(404);

    // A's normal update changes only A.
    await a.put("/api/profile").send({ ...veggieProfile, address: "A's home" });
    expect((await a.get("/api/profile")).body.address).toBe("A's home");
    expect((await b.get("/api/profile")).body).toEqual(bBefore);
  });
});
