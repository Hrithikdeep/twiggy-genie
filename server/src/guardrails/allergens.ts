// Allergen rules. Pure functions: no database, no Express.
import { toSearchWords } from "../commerce/text-match.js";
import { DISH_ALLERGENS } from "../db/seed.js";

export type AllergenDish = { name: string; allergens: string[] };

// Words that say nothing about the food itself ("fish oil" -> "fish").
// toSearchWords has already dropped a final "s", so "seeds" is "seed" here.
const FILLER_WORDS = new Set(["oil", "seed", "sauce", "powder", "allergy", "allergie", "and", "the"]);

// Our data tracks only these 7 allergens on each dish.
export function isTracked(allergen: string): boolean {
  return DISH_ALLERGENS.includes(allergen);
}

// The words of an untracked allergen that we look for in dish names.
// "fish oil" -> ["fish"], "sesame seeds" -> ["sesame"].
// If only filler words are left, use them all: blocking too much is safer.
export function meaningfulWords(allergen: string): string[] {
  const words = toSearchWords(allergen.replace(/[^\p{L}\s]/gu, " "));
  const meaningful = words.filter((word) => word.length >= 3 && !FILLER_WORDS.has(word));
  return meaningful.length > 0 ? meaningful : words;
}

// Which of the user's allergens make this dish unsafe.
// Tracked allergens: checked against the dish's allergens field.
// Untracked allergens: the dish is blocked if ANY meaningful word appears in
// its name. For allergens, blocking too much is safer than too little.
export function unsafeAllergens(dish: AllergenDish, userAllergens: string[]): string[] {
  const lowerName = dish.name.toLowerCase();
  return userAllergens.filter((allergen) => {
    if (isTracked(allergen)) return dish.allergens.includes(allergen);
    return meaningfulWords(allergen).some((word) => lowerName.includes(word));
  });
}

// A warning for each allergen our data can't verify, or none.
export function untrackedAllergenWarnings(userAllergens: string[]): string[] {
  return userAllergens
    .filter((allergen) => !isTracked(allergen))
    .map(
      (allergen) =>
        `We can't verify "${allergen}" from our data. Dishes with "${meaningfulWords(allergen).join('" or "')}" in their name ` +
        "are hidden, but other dishes may still contain it. Please check with the restaurant.",
    );
}
