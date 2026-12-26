// The suggestion cards' greeting and the exact order message.
import { describe, expect, it } from "vitest";
import type { DishIdea, Usual } from "../api.js";
import { type ToolItem, toolLabel } from "./chat-items.js";
import { greetingFor, orderMessage, usualMessage } from "./suggestions.js";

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

describe("usualMessage (the Your usual card)", () => {
  const base = {
    times_ordered: 2,
    note: "",
    last_ordered_at: "2026-12-25T13:00:00Z",
    restaurant: { id: "R085", name: "Sweet Corner 85" },
    total: 544,
    available: true,
    problems: [],
  };
  const dosa = { dish_id: "D1", name: "Masala Dosa (Regular)", quantity: 2, price: 272, line_total: 544 };
  const vada = { dish_id: "D2", name: "Medu Vada", quantity: 1, price: 90, line_total: 90 };

  it("a usual names its one dish exactly: full name, restaurant and price", () => {
    const usual: Usual = { ...base, kind: "usual", items: [dosa] };
    expect(usualMessage(usual)).toBe("Order my usual: Masala Dosa (Regular) from Sweet Corner 85 for Rs 272");
  });

  it("a last order (even with several items) asks for the whole order again", () => {
    const last: Usual = { ...base, kind: "last_order", times_ordered: null, items: [dosa, vada], total: 634 };
    expect(usualMessage(last)).toBe("Order my last order again");
  });

  it("no card when there is nothing to offer right now", () => {
    expect(usualMessage({ kind: "none", message: "No orders." })).toBeNull();
    expect(usualMessage({ ...base, kind: "usual", items: [dosa], available: false, problems: ["Closed."] })).toBeNull();
  });

  it("the tool step says usual or last order plainly", () => {
    const step = (result: Record<string, unknown>): ToolItem => ({ kind: "tool", id: "t", name: "get_my_usual", input: {}, status: "done", result });
    expect(toolLabel(step({ kind: "usual", times_ordered: 3 }))).toBe("Found your usual: ordered 3 times");
    expect(toolLabel(step({ kind: "last_order" }))).toBe("Found your last order");
    expect(toolLabel(step({ kind: "none" }))).toBe("No past orders yet");
  });
});
