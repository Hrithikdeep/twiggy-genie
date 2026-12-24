// These tests check the seed validators only. They do not touch any database.
import { describe, expect, it } from "vitest";
import { validateDish } from "../src/db/seed.js";

const goodDish = {
  id: "D0001",
  restaurant_id: "R001",
  name: "Mysore Masala Dosa",
  veg_type: "veg",
  jain_friendly: false,
  spice_level: 0,
  allergens: [],
  price: 343,
  prep_minutes: 10,
  rating: 4.1,
};
const restaurantIds = new Set(["R001"]);

describe("validateDish", () => {
  it("accepts a correct dish, including spice_level 0", () => {
    expect(validateDish(goodDish, 0, restaurantIds)).toEqual(goodDish);
  });

  it("rejects bad rows with a clear message", () => {
    expect(() => validateDish({ ...goodDish, spice_level: 6 }, 5, restaurantIds)).toThrow(
      'dishes[5]: "spice_level" must be a number from 0 to 5',
    );
    expect(() => validateDish({ ...goodDish, price: 99.5 }, 0, restaurantIds)).toThrow("whole number");
    expect(() => validateDish({ ...goodDish, allergens: ["sesame"] }, 0, restaurantIds)).toThrow("allergens");
    expect(() => validateDish({ ...goodDish, restaurant_id: "R999" }, 0, restaurantIds)).toThrow(
      "not in restaurants.json",
    );
  });
});
