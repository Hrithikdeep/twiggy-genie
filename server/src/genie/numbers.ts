// Quantities in a chat message: "Do chicken biryani bhej do" means 2 chicken biryanis.
// Pure functions, so they are easy to test. The result is only a hint for the
// model (see currentData in tools.ts); the model still makes the tool calls.
import { toWords } from "./gate.js";

// Number words in English, Hinglish and Hindi (Devanagari). Map, not an object,
// so "constructor" can't match a built-in key.
const NUMBER_WORDS = new Map<string, number>([
  ["one", 1], ["two", 2], ["three", 3], ["four", 4], ["five", 5],
  ["six", 6], ["seven", 7], ["eight", 8], ["nine", 9], ["ten", 10],
  ["ek", 1], ["do", 2], ["teen", 3], ["char", 4], ["chaar", 4],
  ["paanch", 5], ["panch", 5], ["chhe", 6], ["chhah", 6], ["saat", 7],
  ["aath", 8], ["nau", 9], ["das", 10],
  ["एक", 1], ["दो", 2], ["तीन", 3], ["चार", 4], ["पांच", 5], ["पाँच", 5],
  ["छह", 6], ["छः", 6], ["सात", 7], ["आठ", 8], ["नौ", 9], ["दस", 10],
]);

// Portion words: "do plate", "teen piece".
const PORTION_WORDS = new Set([
  "plate", "piece", "portion", "serving", "bowl", "glass", "packet", "box", "katori",
  "प्लेट", "पीस", "कटोरी",
]);

// Food words: every word in our dish names (data/dishes.json), a few common
// extra foods, and Hindi (Devanagari) spellings of the common ones.
const FOOD_WORDS = new Set([
  "mysore", "masala", "dosa", "chettinad", "chicken", "rava", "upma", "idli", "sambar",
  "medu", "vada", "lemon", "rice", "veg", "manchurian", "kung", "pao", "chilli", "paneer",
  "schezwan", "fried", "egg", "hakka", "noodles", "biryani", "dum", "mutton", "hyderabadi",
  "pav", "bhaji", "pani", "puri", "dabeli", "bhel", "kathi", "roll", "sprouts", "chaat",
  "tikka", "salad", "millet", "khichdi", "grilled", "quinoa", "rasmalai", "fruit",
  "custard", "peanut", "chikki", "gulab", "jamun", "chocolate", "brownie", "jeera",
  "chole", "bhature", "dal", "makhani", "aloo", "paratha", "rogan", "josh", "butter",
  "kadai", "thali", "fish", "fry", "crab", "prawn", "curry",
  "samosa", "samose", "roti", "naan", "pizza", "burger", "sandwich", "momo", "momos",
  "biriyani", "dosai", "idly", "parantha", "dessert", "sweet",
  "चिकन", "बिरयानी", "डोसा", "दोसा", "इडली", "वड़ा", "वडा", "पनीर", "मसाला", "चावल",
  "राइस", "समोसा", "समोसे", "रोटी", "नान", "थाली", "पराठा", "दाल", "छोले", "भटूरे",
  "पाव", "भाजी", "पूरी", "चाट", "खिचड़ी", "गुलाब", "जामुन", "रसमलाई", "मटन", "अंडा",
  "एग", "मछली", "फिश", "नूडल्स", "मोमोज़", "मोमो",
]);

// People words: "do logon ke liye", "for two people".
const PEOPLE_WORDS = new Set(["log", "logon", "logo", "logg", "people", "persons", "person", "लोग", "लोगों", "लोगो"]);

// Verbs before "do" make it "please do": "bhej do", "kar do", "मंगवा दो".
const VERBS = new Set([
  "kar", "bhej", "de", "mangwa", "mangva", "manga", "la", "dila", "rakh", "daal", "dal", "bata",
  "dikha", "laga", "hata", "add", "order", "book", "jod",
  "कर", "भेज", "दे", "मंगवा", "मंगा", "ला", "दिला", "रख", "डाल", "बता", "दिखा", "लगा", "हटा", "जोड़",
]);

// "biryanis" -> "biryani", "plates" -> "plate". Hindi words stay as they are.
function singular(word: string): string {
  return word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

const isFood = (word: string) => FOOD_WORDS.has(word) || FOOD_WORDS.has(singular(word));
const isPortion = (word: string) => PORTION_WORDS.has(word) || PORTION_WORDS.has(singular(word));
const isPeople = (word: string) => PEOPLE_WORDS.has(word);

// 2 for "2" or "do", null for anything else. Digits from 1 to 50 only.
function numberOf(word: string): number | null {
  if (/^\d+$/.test(word)) {
    const value = Number(word);
    return value >= 1 && value <= 50 ? value : null;
  }
  return NUMBER_WORDS.get(word) ?? null;
}

// of = the food words after the number ("chicken biryani"), or "people" for
// "for two" / "do logon ke liye" (one portion per person).
export type QuantitySaid = { quantity: number; of: string };

// Each quantity in the message, with its food words.
// A number counts only right before a food or portion word, so "do you have
// biryani", "kar do", "under 300", "30 minutes" and "700 tak" are never quantities.
// Unclear (the same food twice with different numbers) -> [] and the model decides.
export function quantitiesInMessage(message: string): QuantitySaid[] {
  const words = toWords(message);
  const found: QuantitySaid[] = [];

  words.forEach((word, i) => {
    const quantity = numberOf(word);
    if (quantity === null) return;
    const next = words[i + 1] ?? "";
    if ((word === "do" || word === "दो") && VERBS.has(words[i - 1] ?? "")) return; // "bhej do"


    // "do logon ke liye", "for two people", and "for two" at the end of the message.
    if (isPeople(next) || (words[i - 1] === "for" && (next === "" || next === "please"))) {
      found.push({ quantity, of: "people" });
      return;
    }

    // The food words right after the number, skipping portion words: "do plate chicken biryani".
    const food: string[] = [];
    let j = i + 1;
    while (j < words.length && (isFood(words[j]) || isPortion(words[j]))) {
      if (isFood(words[j])) food.push(singular(words[j]));
      j++;
    }
    if (j === i + 1) return; // no food or portion word follows: not a quantity
    found.push({ quantity, of: food.join(" ") });
  });

  // The same food (or "people") twice with different numbers is unclear.
  const seen = new Map<string, number>();
  for (const said of found) {
    if (seen.has(said.of) && seen.get(said.of) !== said.quantity) return [];
    seen.set(said.of, said.quantity);
  }
  return found.filter((said, i) => found.findIndex((other) => other.of === said.of) === i);
}
