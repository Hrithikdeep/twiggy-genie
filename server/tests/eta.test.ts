// Pure function tests. No database needed.
import { describe, expect, it } from "vitest";
import { distanceKm, travelMinutes } from "../src/commerce/eta.js";
import { matchesAllWords, toSearchWords } from "../src/commerce/text-match.js";

describe("eta", () => {
  it("measures straight-line distance", () => {
    expect(distanceKm({ lat: 12.97, lng: 77.59 }, { lat: 12.97, lng: 77.59 })).toBe(0);
    // Bengaluru to Mumbai is about 840 km in a straight line.
    const km = distanceKm({ lat: 12.9716, lng: 77.5946 }, { lat: 19.076, lng: 72.8777 });
    expect(km).toBeGreaterThan(830);
    expect(km).toBeLessThan(850);
  });

  it("rides at 25 km/h and rounds up to whole minutes", () => {
    expect(travelMinutes(0)).toBe(0);
    expect(travelMinutes(25)).toBe(60);
    expect(travelMinutes(10)).toBe(24);
    expect(travelMinutes(2.07)).toBe(5); // 4.97 minutes -> 5
  });
});

describe("text matching", () => {
  it("splits into lowercase words and drops a trailing s", () => {
    expect(toSearchWords("  Chicken  Biryanis ")).toEqual(["chicken", "biryani"]);
    expect(toSearchWords("glass")).toEqual(["glass"]); // "ss" stays
    expect(toSearchWords(undefined)).toEqual([]);
  });

  it("needs every word, in any order, ignoring case", () => {
    expect(matchesAllWords("Hyderabadi Chicken Biryani", toSearchWords("biryani chicken"))).toBe(true);
    expect(matchesAllWords("Hyderabadi Chicken Biryani", toSearchWords("BIRYANIS"))).toBe(true);
    expect(matchesAllWords("Hyderabadi Chicken Biryani", toSearchWords("mutton biryani"))).toBe(false);
    expect(matchesAllWords("Anything", [])).toBe(true);
  });
});
