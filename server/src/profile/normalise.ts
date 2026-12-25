// Turns what people type into the names our data uses.
// Map (not a plain object) so inputs like "constructor" can't match built-in keys.

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];

const CITY_NAMES = new Map<string, string>([
  ["bengaluru", "Bengaluru"],
  ["bangalore", "Bengaluru"],
  ["mumbai", "Mumbai"],
  ["bombay", "Mumbai"],
  ["delhi", "Delhi"],
  ["new delhi", "Delhi"],
  ["hyderabad", "Hyderabad"],
  ["chennai", "Chennai"],
  ["madras", "Chennai"],
  ["pune", "Pune"],
]);

// "  new   DELHI " -> "Delhi". Returns null for a city we don't serve.
export function normaliseCity(input: string): string | null {
  const key = input.trim().toLowerCase().replace(/\s+/g, " ");
  return CITY_NAMES.get(key) ?? null;
}

// Keys are written the way toKey() makes them: lowercase, no spaces, hyphens,
// underscores or plural "s". Each key maps to one or more dataset allergens.
const ALLERGEN_NAMES = new Map<string, string[]>([
  ["peanut", ["peanut"]],
  ["groundnut", ["peanut"]],
  ["treenut", ["tree_nut"]],
  ["cashew", ["tree_nut"]],
  ["almond", ["tree_nut"]],
  ["walnut", ["tree_nut"]],
  ["pistachio", ["tree_nut"]],
  ["hazelnut", ["tree_nut"]],
  ["nut", ["peanut", "tree_nut"]], // "nuts" means both kinds
  ["dairy", ["dairy"]],
  ["milk", ["dairy"]],
  ["lactose", ["dairy"]],
  ["cheese", ["dairy"]],
  ["paneer", ["dairy"]],
  ["curd", ["dairy"]],
  ["yogurt", ["dairy"]],
  ["butter", ["dairy"]],
  ["ghee", ["dairy"]],
  ["gluten", ["gluten"]],
  ["wheat", ["gluten"]],
  ["maida", ["gluten"]],
  ["shellfish", ["shellfish"]],
  ["prawn", ["shellfish"]],
  ["shrimp", ["shellfish"]],
  ["crab", ["shellfish"]],
  ["lobster", ["shellfish"]],
  ["soy", ["soy"]],
  ["soya", ["soy"]],
  ["soybean", ["soy"]],
  ["soyabean", ["soy"]],
  ["egg", ["egg"]],
  // Hindi and Hinglish names, in Latin letters and in Devanagari.
  ["moongfali", ["peanut"]],
  ["mungfali", ["peanut"]],
  ["moongphali", ["peanut"]],
  ["मूंगफली", ["peanut"]],
  ["मूँगफली", ["peanut"]],
  ["doodh", ["dairy"]],
  ["dudh", ["dairy"]],
  ["दूध", ["dairy"]],
  ["anda", ["egg"]],
  ["ande", ["egg"]],
  ["अंडा", ["egg"]],
  ["अंडे", ["egg"]],
  ["gehun", ["gluten"]],
  ["gehu", ["gluten"]],
  ["gehoon", ["gluten"]],
  ["गेहूं", ["gluten"]],
  ["गेहूँ", ["gluten"]],
  ["jhinga", ["shellfish"]],
  ["jheenga", ["shellfish"]],
  ["झींगा", ["shellfish"]],
  ["झींगे", ["shellfish"]],
  ["kaju", ["tree_nut"]],
  ["काजू", ["tree_nut"]],
  ["badam", ["tree_nut"]],
  ["baadam", ["tree_nut"]],
  ["बादाम", ["tree_nut"]],
]);

// "Tree-Nuts" -> "treenut". Drops a final "s" (but not "ss"), so plurals match.
function toKey(name: string): string {
  let key = name.normalize("NFC").toLowerCase().replace(/[\s_-]/g, "");
  if (key.length > 3 && key.endsWith("s") && !key.endsWith("ss")) {
    key = key.slice(0, -1);
  }
  return key;
}

// ["Peanuts", "milk", "Sesame Seeds"] -> ["peanut", "dairy", "sesame seeds"].
// Unknown allergens are kept in lowercase, never dropped. No duplicates.
export function normaliseAllergens(names: string[]): string[] {
  const result = new Set<string>();
  for (const name of names) {
    const cleaned = name.trim().toLowerCase().replace(/\s+/g, " ");
    if (cleaned === "") continue;

    const known = ALLERGEN_NAMES.get(toKey(cleaned));
    if (known) {
      for (const allergen of known) result.add(allergen);
    } else {
      result.add(cleaned);
    }
  }
  return [...result];
}
