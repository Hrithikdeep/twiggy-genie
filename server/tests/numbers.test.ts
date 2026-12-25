// Quantities in chat messages: Hindi, Hinglish and English number words.
import { describe, expect, it } from "vitest";
import { quantitiesInMessage } from "../src/genie/numbers.js";

describe("quantitiesInMessage", () => {
  it('"do" before a dish is 2; "bhej do" and "kar do" are not numbers', () => {
    expect(quantitiesInMessage("Do chicken biryani bhej do, 700 tak")).toEqual([{ quantity: 2, of: "chicken biryani" }]);
    expect(quantitiesInMessage("masala dosa order kar do")).toEqual([]);
    expect(quantitiesInMessage("bhej do chicken biryani")).toEqual([]);
  });

  it.each([
    ["ek masala dosa mangwa do", 1, "masala dosa"],
    ["teen samose", 3, "samose"],
    ["char plate pav bhaji", 4, "pav bhaji"],
    ["paanch idli", 5, "idli"],
    ["das paneer tikka", 10, "paneer tikka"],
    ["order two chicken biryanis", 2, "chicken biryani"],
    ["10 paneer biryanis for the office", 10, "paneer biryani"],
    ["दो चिकन बिरयानी भेज दो", 2, "चिकन बिरयानी"],
    ["तीन प्लेट इडली", 3, "इडली"],
  ])("%s -> %i x %s", (message, quantity, of) => {
    expect(quantitiesInMessage(message)).toEqual([{ quantity, of }]);
  });

  it("a portion word alone is enough", () => {
    expect(quantitiesInMessage("do plate bhej do")).toEqual([{ quantity: 2, of: "" }]);
  });

  it("English 'do' and other numbers without a food word are never quantities", () => {
    for (const message of [
      "do you have biryani",
      "do not add onions",
      "Do you deliver to Pune?",
      "something spicy under 300",
      "arrives in 30 minutes",
      "chicken biryani, 700 tak",
      "2000 se upar",
      "कर दो",
      "हाँ, ऑर्डर कर दो",
    ]) {
      expect(quantitiesInMessage(message), message).toEqual([]);
    }
  });

  it("gives each dish its own number", () => {
    expect(quantitiesInMessage("ek dosa aur do idli")).toEqual([
      { quantity: 1, of: "dosa" },
      { quantity: 2, of: "idli" },
    ]);
  });

  it('"for two" and "do logon ke liye" still mean 2 people', () => {
    expect(quantitiesInMessage("chicken biryani for two")).toEqual([{ quantity: 2, of: "people" }]);
    expect(quantitiesInMessage("do logon ke liye biryani")).toEqual([{ quantity: 2, of: "people" }]);
    expect(quantitiesInMessage("दो लोगों के लिए खाना")).toEqual([{ quantity: 2, of: "people" }]);
  });

  it("returns nothing when it is unclear", () => {
    expect(quantitiesInMessage("do dosa, nahi teen dosa")).toEqual([]);
    expect(quantitiesInMessage("for two, do logon ke liye")).toEqual([{ quantity: 2, of: "people" }]); // same number: fine
    expect(quantitiesInMessage("do logon ke liye, nahi teen logon ke liye")).toEqual([]);
  });
});
