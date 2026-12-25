// Pure function tests. No database needed.
import { describe, expect, it } from "vitest";
import { normaliseAllergens, normaliseCity } from "../src/profile/normalise.js";

describe("normaliseAllergens", () => {
  it("ignores case, spaces, hyphens and plurals", () => {
    expect(normaliseAllergens(["Peanuts", " PEANUT ", "tree-nuts", "Tree Nut", "tree_nut"])).toEqual([
      "peanut",
      "tree_nut",
    ]);
  });

  it("maps common names to dataset allergens", () => {
    expect(normaliseAllergens(["milk"])).toEqual(["dairy"]);
    expect(normaliseAllergens(["wheat"])).toEqual(["gluten"]);
    expect(normaliseAllergens(["prawns", "Crab"])).toEqual(["shellfish"]);
    expect(normaliseAllergens(["soya"])).toEqual(["soy"]);
    expect(normaliseAllergens(["cashew", "Almonds"])).toEqual(["tree_nut"]);
    expect(normaliseAllergens(["eggs"])).toEqual(["egg"]);
  });

  it("knows Hindi and Hinglish allergy names, in Latin letters and Devanagari", () => {
    expect(normaliseAllergens(["moongfali", "मूंगफली", "मूँगफली"])).toEqual(["peanut"]);
    expect(normaliseAllergens(["doodh", "दूध"])).toEqual(["dairy"]);
    expect(normaliseAllergens(["anda", "Ande", "अंडा", "अंडे"])).toEqual(["egg"]);
    expect(normaliseAllergens(["gehun", "गेहूं", "गेहूँ"])).toEqual(["gluten"]);
    expect(normaliseAllergens(["jhinga", "झींगा"])).toEqual(["shellfish"]);
    expect(normaliseAllergens(["kaju", "badam", "काजू", "बादाम"])).toEqual(["tree_nut"]);
    // The same word typed with a decomposed vowel sign still matches.
    expect(normaliseAllergens(["दूध".normalize("NFD")])).toEqual(["dairy"]);
  });

  it('treats "nuts" as both peanut and tree_nut', () => {
    expect(normaliseAllergens(["nuts"])).toEqual(["peanut", "tree_nut"]);
  });

  it("keeps unknown allergens in lowercase and skips empty ones", () => {
    expect(normaliseAllergens(["Sesame  Seeds", "", "  ", "Mustard"])).toEqual(["sesame seeds", "mustard"]);
  });

  it("does not match built-in object keys", () => {
    expect(normaliseAllergens(["constructor"])).toEqual(["constructor"]);
  });
});

describe("normaliseCity", () => {
  it("accepts our six cities in any case", () => {
    expect(normaliseCity("bengaluru")).toBe("Bengaluru");
    expect(normaliseCity("MUMBAI")).toBe("Mumbai");
    expect(normaliseCity(" Pune ")).toBe("Pune");
  });

  it("accepts old and alternative names", () => {
    expect(normaliseCity("Bangalore")).toBe("Bengaluru");
    expect(normaliseCity("bombay")).toBe("Mumbai");
    expect(normaliseCity("New  Delhi")).toBe("Delhi");
    expect(normaliseCity("Madras")).toBe("Chennai");
  });

  it("returns null for other cities", () => {
    expect(normaliseCity("Kolkata")).toBeNull();
    expect(normaliseCity("constructor")).toBeNull();
  });
});
