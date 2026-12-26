// The pure rules behind suggestions: meal by India time, weather kind, the rule
// table, reasons, and the Open-Meteo client with a fake fetch and a fake clock.
import { describe, expect, it } from "vitest";
import { indiaClock, mealAt, reasonFor, RULES, spiceFits, weatherKind } from "../src/suggest/moment.js";
import {
  openMeteoWeather,
  WEATHER_CACHE_MS,
  WEATHER_FAILURE_CACHE_MS,
  WEATHER_TIMEOUT_MS,
  weatherFrom,
} from "../src/suggest/weather.js";

// A Date for a time in India on 26 Dec 2026. India is UTC+5:30.
function india(clock: string): Date {
  const [hours, minutes] = clock.split(":").map(Number);
  return new Date(Date.UTC(2026, 11, 26, hours, minutes) - (5 * 60 + 30) * 60 * 1000);
}

describe("mealAt: the meal by the time in India", () => {
  it.each([
    ["05:59", "late night"],
    ["06:00", "breakfast"],
    ["10:59", "breakfast"],
    ["11:00", "lunch"],
    ["15:59", "lunch"],
    ["16:00", "evening snack"],
    ["18:59", "evening snack"],
    ["19:00", "dinner"],
    ["22:59", "dinner"],
    ["23:00", "late night"],
    ["00:00", "late night"],
  ])("%s India time is %s", (clock, meal) => {
    expect(mealAt(india(clock))).toBe(meal);
    expect(indiaClock(india(clock))).toBe(clock);
  });

  it("uses India time, not the server's time zone", () => {
    // 18:30 UTC is midnight in India: late night, not evening.
    expect(mealAt(new Date("2026-12-26T18:30:00Z"))).toBe("late night");
    // 02:30 UTC is 08:00 in India: breakfast.
    expect(mealAt(new Date("2026-12-26T02:30:00Z"))).toBe("breakfast");
  });
});

describe("weatherKind", () => {
  it("rain: drizzle, rain, showers and thunderstorm codes, or any precipitation", () => {
    for (const code of [51, 55, 61, 65, 67, 80, 82, 95, 99]) expect(weatherKind(code, 0, 25), String(code)).toBe("rain");
    expect(weatherKind(3, 0.2, 25)).toBe("rain"); // overcast, but it is raining
    expect(weatherKind(61, 0, 40)).toBe("rain"); // rain wins over heat
  });

  it("hot from feels-like 33°C, cold up to 18°C, normal between", () => {
    expect(weatherKind(0, 0, 33)).toBe("hot");
    expect(weatherKind(0, 0, 32.9)).toBe("normal");
    expect(weatherKind(2, 0, 18)).toBe("cold");
    expect(weatherKind(2, 0, 18.1)).toBe("normal");
    expect(weatherKind(45, 0, 25)).toBe("normal"); // fog is not rain
  });
});

describe("the rule table and reasons", () => {
  it("uses only real cuisines, and every meal has all four weather kinds", () => {
    const real = ["Biryani", "Chinese", "Desserts", "Healthy", "North Indian", "Seafood", "South Indian", "Street Food"];
    for (const [meal, kinds] of Object.entries(RULES)) {
      expect(Object.keys(kinds).sort(), meal).toEqual(["cold", "hot", "normal", "rain"]);
      for (const rule of Object.values(kinds)) for (const cuisine of rule.cuisines) expect(real).toContain(cuisine);
    }
  });

  it("spicy is 3 or more, mild is 2 or less", () => {
    expect([spiceFits("spicy", 2), spiceFits("spicy", 3)]).toEqual([false, true]);
    expect([spiceFits("mild", 2), spiceFits("mild", 3)]).toEqual([true, false]);
    expect(spiceFits("any", 5)).toBe(true);
  });

  it("gives one short, true reason", () => {
    expect(reasonFor("evening snack", "rain", "Mumbai")).toBe("Rainy evening in Mumbai, so something spicy");
    expect(reasonFor("lunch", "hot", "Delhi")).toBe("Hot afternoon in Delhi, so something light");
    expect(reasonFor("breakfast", "cold", "Pune")).toBe("Cool morning in Pune");
    expect(reasonFor("breakfast", "normal", "Pune")).toBe("Breakfast time in Pune");
  });
});

// ---------- Open-Meteo, with a fake fetch and clock ----------

const GOOD = { current: { time: "2026-12-26T19:00", interval: 900, temperature_2m: 27.4, apparent_temperature: 30.2, precipitation: 1.5, weather_code: 63 } };

function fakeWeather(answer: () => Response | Promise<Response>) {
  let clock = 1_000_000;
  const urls: string[] = [];
  const source = openMeteoWeather({
    now: () => clock,
    timeoutMs: 50,
    fetch: (async (url: string) => {
      urls.push(url);
      return answer();
    }) as typeof fetch,
  });
  return { source, urls, later: (ms: number) => (clock += ms) };
}

const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });

describe("openMeteoWeather", () => {
  it("asks for the current weather at the city's point and reads it", async () => {
    const { source, urls } = fakeWeather(() => json(200, GOOD));
    expect(await source("Mumbai")).toEqual({ kind: "rain", temperature_c: 27, feels_like_c: 30 });
    expect(urls[0]).toContain("https://api.open-meteo.com/v1/forecast?latitude=19.08&longitude=72.88");
    expect(urls[0]).toContain("current=temperature_2m,apparent_temperature,precipitation,weather_code");
  });

  it("caches a good answer for 30 minutes per city", async () => {
    const { source, urls, later } = fakeWeather(() => json(200, GOOD));
    await source("Mumbai");
    later(WEATHER_CACHE_MS - 1);
    await source("Mumbai");
    expect(urls).toHaveLength(1);
    await source("Pune"); // another city has its own entry
    expect(urls).toHaveLength(2);
    later(2);
    await source("Mumbai");
    expect(urls).toHaveLength(3);
  });

  it("returns null on a failure and remembers the failure for 2 minutes", async () => {
    for (const answer of [() => json(400, { error: true, reason: "bad" }), () => json(200, { current: {} }), () => Promise.reject(new TypeError("fetch failed"))]) {
      const { source, urls, later } = fakeWeather(answer);
      expect(await source("Delhi")).toBeNull();
      later(WEATHER_FAILURE_CACHE_MS - 1);
      expect(await source("Delhi")).toBeNull();
      expect(urls).toHaveLength(1); // no new wait during those 2 minutes
      later(2);
      await source("Delhi");
      expect(urls).toHaveLength(2);
    }
  });

  it("gives up after the timeout (3 seconds in real use)", async () => {
    expect(WEATHER_TIMEOUT_MS).toBe(3000);
    const source = openMeteoWeather({
      now: () => 0,
      timeoutMs: 50,
      fetch: ((_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof fetch,
    });
    const started = Date.now();
    expect(await source("Chennai")).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("an unknown city has no weather and no request", async () => {
    const { source, urls } = fakeWeather(() => json(200, GOOD));
    expect(await source("Atlantis")).toBeNull();
    expect(urls).toEqual([]);
  });

  it("weatherFrom needs every number", () => {
    expect(weatherFrom(GOOD.current)).not.toBeNull();
    expect(weatherFrom({ ...GOOD.current, weather_code: null })).toBeNull();
    expect(weatherFrom(undefined)).toBeNull();
  });
});
