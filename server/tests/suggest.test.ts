// suggestDishes and GET /api/suggestions on the test database, with a fixed
// clock and fake weather. Open-Meteo is never called.
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { findUserIdByToken } from "../src/auth/tokens.js";
import type { WeatherKind } from "../src/suggest/moment.js";
import { suggestDishes } from "../src/suggest/suggest.js";
import type { CurrentWeather } from "../src/suggest/weather.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
let app: ReturnType<typeof createApp>;

// A Date for a time in India (UTC+5:30) on 26 Dec 2026.
function india(clock: string): Date {
  const [hours, minutes] = clock.split(":").map(Number);
  return new Date(Date.UTC(2026, 11, 26, hours, minutes) - (5 * 60 + 30) * 60 * 1000);
}
const weatherOf = (kind: WeatherKind): CurrentWeather => ({ kind, temperature_c: 28, feels_like_c: 30 });

beforeAll(async () => {
  pool = await prepareTestDatabase();
  app = createApp(pool, { suggest: { now: () => india("19:00"), weather: async () => weatherOf("normal") } });
}, 120_000);

afterAll(async () => {
  await pool?.end();
});

// ---------- Helpers ----------

type Profile = { diet: string; city: string; allergens?: string[]; budget?: number };

async function newUser(profile: Profile) {
  const response = await request(app).post("/api/eval/token").send(profile);
  expect(response.status).toBe(200);
  const token: string = response.body.token;
  return { token, userId: (await findUserIdByToken(pool, token))! };
}

// Ideas for a user at a time in India, with this weather (null = the weather service failed).
async function ideas(profile: Profile, clock: string, weather: WeatherKind | null, chat = {}) {
  const { userId } = await newUser(profile);
  return suggestDishes(pool, userId, chat, {
    now: () => india(clock),
    weather: async () => (weather ? weatherOf(weather) : null),
  });
}

type DishFacts = {
  id: string;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
  spice_level: number;
  price: number;
  cuisine: string;
  city: string;
  is_open: boolean;
  restaurant_id: string;
};

// The truth about the suggested dishes, straight from the database.
async function facts(ids: string[]): Promise<DishFacts[]> {
  const result = await pool.query<DishFacts>(
    `SELECT d.id, d.veg_type, d.jain_friendly, d.allergens, d.spice_level, d.price, r.cuisine, r.city, r.is_open, r.id AS restaurant_id
     FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE d.id = ANY($1)`,
    [ids],
  );
  return result.rows;
}

// ---------- Tests ----------

describe("suggestDishes", () => {
  it("up to 3 real, open dishes in the user's city, from different restaurants, with price, ETA and reason", async () => {
    const result = await ideas({ diet: "veg", city: "Bengaluru" }, "19:00", "normal");
    expect(result).toMatchObject({ city: "Bengaluru", local_time: "19:00", meal: "dinner", weather: { kind: "normal", source: "Open-Meteo" } });
    expect(result.suggestions).toHaveLength(3);
    const rows = await facts(result.suggestions.map((s) => s.id));
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.city === "Bengaluru" && row.is_open)).toBe(true);
    expect(new Set(rows.map((row) => row.restaurant_id)).size).toBe(3);
    for (const idea of result.suggestions) {
      const row = rows.find((r) => r.id === idea.id)!;
      expect(idea.price).toBe(row.price);
      expect(idea.eta_minutes).toBeGreaterThan(0);
      expect(idea.reason).toBe("Dinner time in Bengaluru");
      expect(idea.fits_the_moment).toBe(true);
    }
  });

  it("rainy evening in Mumbai: street food or Chinese, spicy", async () => {
    const result = await ideas({ diet: "nonveg", city: "Mumbai" }, "17:30", "rain");
    const fitting = result.suggestions.filter((s) => s.fits_the_moment);
    expect(fitting.length).toBeGreaterThan(0);
    for (const row of await facts(fitting.map((s) => s.id))) {
      expect(["Street Food", "Chinese"]).toContain(row.cuisine);
      expect(row.spice_level).toBeGreaterThanOrEqual(3);
    }
    expect(fitting[0].reason).toBe("Rainy evening in Mumbai, so something spicy");
  });

  it("a hot afternoon: something light (spice 2 or less)", async () => {
    const result = await ideas({ diet: "veg", city: "Delhi" }, "13:00", "hot");
    const fitting = result.suggestions.filter((s) => s.fits_the_moment);
    expect(fitting.length).toBeGreaterThan(0);
    for (const row of await facts(fitting.map((s) => s.id))) {
      expect(["Healthy", "South Indian", "Desserts"]).toContain(row.cuisine);
      expect(row.spice_level).toBeLessThanOrEqual(2);
    }
    expect(fitting[0].reason).toBe("Hot afternoon in Delhi, so something light");
  });

  it("a cold night: North Indian or Biryani, spicy", async () => {
    const result = await ideas({ diet: "nonveg", city: "Pune" }, "20:00", "cold");
    const fitting = result.suggestions.filter((s) => s.fits_the_moment);
    expect(fitting.length).toBeGreaterThan(0);
    for (const row of await facts(fitting.map((s) => s.id))) {
      expect(["North Indian", "Biryani"]).toContain(row.cuisine);
      expect(row.spice_level).toBeGreaterThanOrEqual(3);
    }
    expect(fitting[0].reason).toBe("Cool night in Pune, so something spicy");
  });

  it("weather failed: only the time counts, and no weather is claimed", async () => {
    const result = await ideas({ diet: "veg", city: "Bengaluru" }, "08:15", null);
    expect(result.weather).toBeNull();
    expect(result.meal).toBe("breakfast");
    for (const idea of result.suggestions.filter((s) => s.fits_the_moment)) expect(idea.reason).toBe("Breakfast time in Bengaluru");
    expect(result.suggestions.map((s) => s.reason).join(" ")).not.toMatch(/rain|hot|cool|cold/i);
  });

  it("a city without the usual cuisines: other safe dishes, never claimed to fit the moment", async () => {
    // Evening snack wants Street Food, Chinese or Desserts; Hyderabad has none of them.
    const result = await ideas({ diet: "veg", city: "Hyderabad" }, "17:00", "normal");
    expect(result.suggestions).toHaveLength(3);
    for (const idea of result.suggestions) {
      expect(idea.fits_the_moment).toBe(false);
      expect(idea.reason).toBe("Top rated in Hyderabad right now");
    }
    for (const row of await facts(result.suggestions.map((s) => s.id))) {
      expect(row.city).toBe("Hyderabad");
      expect(row.veg_type).toBe("veg");
    }
  });

  it.each([
    ["jain", (row: DishFacts) => row.veg_type === "veg" && row.jain_friendly],
    ["veg", (row: DishFacts) => row.veg_type === "veg"],
    ["eggetarian", (row: DishFacts) => row.veg_type !== "nonveg"],
    ["nonveg", () => true],
  ])("follows the %s diet at every meal", async (diet, allowed) => {
    for (const [clock, weather] of [["08:00", "normal"], ["13:00", "rain"], ["17:00", "hot"], ["20:00", "cold"], ["01:00", null]] as const) {
      const result = await ideas({ diet, city: "Bengaluru" }, clock, weather);
      expect(result.suggestions.length, `${diet} ${clock}`).toBeGreaterThan(0);
      for (const row of await facts(result.suggestions.map((s) => s.id))) expect(allowed(row), `${diet} ${clock} ${row.id}`).toBe(true);
    }
  });

  it("never suggests a dish with an allergen from the profile or said in chat", async () => {
    const result = await ideas({ diet: "veg", city: "Bengaluru", allergens: ["peanut", "dairy"] }, "19:00", "normal", {
      avoid_allergens: ["gluten"],
    });
    expect(result.suggestions.length).toBeGreaterThan(0);
    for (const row of await facts(result.suggestions.map((s) => s.id))) {
      expect(row.allergens.filter((a) => ["peanut", "dairy", "gluten"].includes(a))).toEqual([]);
    }
  });

  it("a stricter diet said in chat counts too", async () => {
    const result = await ideas({ diet: "nonveg", city: "Mumbai" }, "13:00", "normal", { diet: "jain" });
    for (const row of await facts(result.suggestions.map((s) => s.id))) expect(row.veg_type === "veg" && row.jain_friendly).toBe(true);
  });

  it("stays within the default budget", async () => {
    const result = await ideas({ diet: "veg", city: "Pune", budget: 150 }, "19:00", "normal");
    expect(result.suggestions.length).toBeGreaterThan(0);
    for (const idea of result.suggestions) expect(idea.price).toBeLessThanOrEqual(150);
  });
});

describe("GET /api/suggestions", () => {
  it("needs a login and returns the ideas", async () => {
    expect((await request(app).get("/api/suggestions")).status).toBe(401);
    const { token } = await newUser({ diet: "veg", city: "Chennai" });
    const response = await request(app).get("/api/suggestions").set("authorization", `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ city: "Chennai", local_time: "19:00", meal: "dinner" });
    expect(response.body.suggestions.length).toBeGreaterThan(0);
  });
});
