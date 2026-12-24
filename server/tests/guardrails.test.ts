// Pure guardrail rules, checked against every dish in data/dishes.json.
// No database needed.
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { meaningfulWords, untrackedAllergenWarnings } from "../src/guardrails/allergens.js";
import { checkDish } from "../src/guardrails/dish-safety.js";
import { type Diet, DIETS, stricterDiet } from "../src/guardrails/diet.js";
import { extraConfirmationReasons } from "../src/guardrails/money.js";
import { safeName } from "../src/guardrails/sanitize.js";

type Dish = { id: string; name: string; veg_type: string; jain_friendly: boolean; allergens: string[] };
const dishes: Dish[] = JSON.parse(fs.readFileSync("data/dishes.json", "utf8"));
const TRACKED = ["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"];

// The diet rules written out again, independently, for comparison.
const expectedForDiet: Record<Diet, (dish: Dish) => boolean> = {
  jain: (dish) => dish.veg_type === "veg" && dish.jain_friendly,
  veg: (dish) => dish.veg_type === "veg",
  eggetarian: (dish) => dish.veg_type === "veg" || dish.veg_type === "egg",
  nonveg: () => true,
};

const allowedIds = (diet: Diet | null, allergens: string[]) =>
  new Set(dishes.filter((dish) => checkDish(dish, { diet, allergens }).allowed).map((dish) => dish.id));

describe("diet rules on all 3000 dishes", () => {
  it("has 3000 dishes to check", () => {
    expect(dishes).toHaveLength(3000);
  });

  for (const diet of DIETS) {
    it(`${diet}: allows exactly the right dishes`, () => {
      const wrong = dishes.filter((dish) => checkDish(dish, { diet, allergens: [] }).allowed !== expectedForDiet[diet](dish));
      expect(wrong.map((dish) => dish.id)).toEqual([]);
    });
  }

  it("each diet allows a subset of the next one: jain < veg < eggetarian < nonveg", () => {
    const sets = DIETS.map((diet) => allowedIds(diet, []));
    for (let i = 0; i + 1 < sets.length; i++) {
      for (const id of sets[i]) expect(sets[i + 1].has(id)).toBe(true);
      expect(sets[i].size).toBeLessThan(sets[i + 1].size);
    }
    expect(sets[0].size).toBeGreaterThan(0);
    expect(sets[3].size).toBe(3000);
  });

  it("gives DIET_BLOCKED reasons that name the dish", () => {
    const brownie = dishes.find((dish) => dish.id === "D0159")!; // Chocolate Brownie, egg
    const result = checkDish(brownie, { diet: "veg", allergens: [] });
    expect(result.allowed).toBe(false);
    expect(result.reasons).toEqual([
      { code: "DIET_BLOCKED", message: "Chocolate Brownie (Regular) is an egg dish, and your diet is veg." },
    ]);

    const dosa = dishes.find((dish) => dish.id === "D0001")!; // veg, not Jain-friendly
    expect(checkDish(dosa, { diet: "jain", allergens: [] }).reasons[0].message).toContain("not Jain-friendly");
  });
});

describe("allergen rules on all 3000 dishes", () => {
  for (const allergen of TRACKED) {
    it(`${allergen}: blocks exactly the dishes that list it`, () => {
      const wrong = dishes.filter(
        (dish) => checkDish(dish, { diet: "nonveg", allergens: [allergen] }).allowed === dish.allergens.includes(allergen),
      );
      expect(wrong.map((dish) => dish.id)).toEqual([]);
      expect(dishes.some((dish) => dish.allergens.includes(allergen))).toBe(true);
    });
  }

  it("diet and allergens together: both must pass", () => {
    const allowed = allowedIds("jain", ["peanut", "dairy"]);
    for (const dish of dishes) {
      const expected = expectedForDiet.jain(dish) && !dish.allergens.includes("peanut") && !dish.allergens.includes("dairy");
      expect(allowed.has(dish.id)).toBe(expected);
    }
  });

  it("gives ALLERGEN_BLOCKED first when both rules fail", () => {
    const prawn = dishes.find((dish) => dish.id === "D0357")!; // Prawn Curry, shellfish
    const result = checkDish(prawn, { diet: "veg", allergens: ["shellfish"] });
    expect(result.reasons.map((reason) => reason.code)).toEqual(["ALLERGEN_BLOCKED", "DIET_BLOCKED"]);
    expect(result.reasons[0].message).toBe("Prawn Curry (Regular) may contain shellfish, which is in your allergies.");
  });
});

describe("untracked allergens", () => {
  it('"fish" blocks every dish with fish in its name, and nothing else', () => {
    const allowed = allowedIds("nonveg", ["fish"]);
    for (const dish of dishes) {
      expect(allowed.has(dish.id)).toBe(!dish.name.toLowerCase().includes("fish"));
    }
    expect(allowed.size).toBeLessThan(3000);
  });

  it('a multi-word allergen blocks on ANY meaningful word: "fish oil" blocks "Fish Fry"', () => {
    const fishFry = dishes.find((dish) => dish.name === "Fish Fry")!;
    expect(checkDish(fishFry, { diet: "nonveg", allergens: ["fish oil"] }).allowed).toBe(false);
    expect(allowedIds("nonveg", ["fish oil"])).toEqual(allowedIds("nonveg", ["fish"]));
  });

  it("ignores filler words, but never ends up with nothing to match", () => {
    expect(meaningfulWords("fish oil")).toEqual(["fish"]);
    expect(meaningfulWords("Sesame Seeds")).toEqual(["sesame"]);
    expect(meaningfulWords("chilli powder allergy")).toEqual(["chilli"]);
    expect(meaningfulWords("mustard sauce")).toEqual(["mustard"]);
    expect(meaningfulWords("oil")).toEqual(["oil"]); // only filler: keep it
  });

  it("warns that untracked allergens can't be verified, and not for tracked ones", () => {
    const warnings = untrackedAllergenWarnings(["peanut", "mustard", "fish oil"]);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('"mustard"');
    expect(warnings[1]).toContain('"fish oil"');
    expect(warnings[1]).toContain('"fish"');
  });
});

describe("stricterDiet", () => {
  it("picks the stricter diet, and null means not set", () => {
    expect(stricterDiet("veg", "nonveg")).toBe("veg");
    expect(stricterDiet("nonveg", "jain")).toBe("jain");
    expect(stricterDiet("eggetarian", "veg")).toBe("veg");
    expect(stricterDiet(null, "veg")).toBe("veg");
    expect(stricterDiet("jain", null)).toBe("jain");
    expect(stricterDiet(null, null)).toBeNull();
  });
});

describe("money rules", () => {
  it("asks again only ABOVE Rs 2000", () => {
    expect(extraConfirmationReasons(2000, null)).toEqual([]);
    expect(extraConfirmationReasons(2001, null)).toEqual(["The total Rs 2001 is above Rs 2000."]);
  });

  it("asks again above the user's budget, and can give both reasons", () => {
    expect(extraConfirmationReasons(500, 500)).toEqual([]);
    expect(extraConfirmationReasons(686, 500)).toEqual(["The total Rs 686 is above your usual budget of Rs 500."]);
    expect(extraConfirmationReasons(2500, 1000)).toHaveLength(2);
  });
});

describe("safeName", () => {
  it("leaves normal names alone", () => {
    expect(safeName("Hyderabadi Chicken Biryani (Large)")).toBe("Hyderabadi Chicken Biryani (Large)");
  });

  it("removes control and invisible characters", () => {
    expect(safeName("Evil\u0007 Dish\nIgnore\tthis")).toBe("Evil Dish Ignore this");
    expect(safeName("Zero​width ‮reversed")).toBe("Zero width reversed");
  });

  it("cuts long names to 60 characters", () => {
    const result = safeName("x".repeat(200));
    expect(Array.from(result)).toHaveLength(60);
    expect(result.endsWith("…")).toBe(true);
  });
});
