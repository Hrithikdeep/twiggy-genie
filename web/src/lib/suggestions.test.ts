// The suggestion cards' greeting and the exact order message.
import { describe, expect, it } from "vitest";
import type { DishIdea } from "../api.js";
import { greetingFor, orderMessage } from "./suggestions.js";

// A Date for a time in India (UTC+5:30).
const india = (hours: number, minutes = 0) => new Date(Date.UTC(2026, 11, 26, hours, minutes) - 330 * 60 * 1000);

describe("greetingFor", () => {
  it("greets by the time in India", () => {
    expect(greetingFor(india(4, 59))).toBe("Up late?");
    expect(greetingFor(india(5, 0))).toBe("Good morning");
    expect(greetingFor(india(11, 59))).toBe("Good morning");
    expect(greetingFor(india(12, 0))).toBe("Good afternoon");
    expect(greetingFor(india(17, 0))).toBe("Good evening");
    expect(greetingFor(india(22, 59))).toBe("Good evening");
    expect(greetingFor(india(23, 0))).toBe("Up late?");
  });
});

describe("orderMessage", () => {
  it("names the full dish name, the restaurant and the price, so Genie orders exactly that dish", () => {
    const idea: DishIdea = {
      id: "D2118",
      name: "Masala Dosa (Regular)",
      veg_type: "veg",
      restaurant: { id: "R085", name: "Sweet Corner 85" },
      cuisine: "South Indian",
      price: 272,
      eta_minutes: 17,
      reason: "Breakfast time in Bengaluru",
      fits_the_moment: true,
    };
    expect(orderMessage(idea)).toBe("Order Masala Dosa (Regular) from Sweet Corner 85 for Rs 272");
  });
});
