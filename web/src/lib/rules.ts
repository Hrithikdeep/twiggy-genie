// The rules in force for this chat, for the strip above it:
// "Veg | No peanut | Budget Rs 500 | Bengaluru".
import type { Diet, Profile } from "../api.js";

// Strictest first, like the server (server/src/guardrails/diet.ts).
const DIET_ORDER: Diet[] = ["jain", "veg", "eggetarian", "nonveg"];
const DIET_WORDS: Record<Diet, string> = { jain: "Jain", veg: "Veg", eggetarian: "Eggetarian", nonveg: "Non-veg" };

// Chat rules can only make the profile stricter, never looser.
export function rulesInForce(profile: Profile, chat: { diet: Diet | null; avoid_allergens: string[] }): string[] {
  const diets = [profile.diet, chat.diet].filter((diet): diet is Diet => diet !== null);
  const diet = diets.sort((a, b) => DIET_ORDER.indexOf(a) - DIET_ORDER.indexOf(b))[0];
  const allergens = [...new Set([...profile.allergens, ...chat.avoid_allergens])];

  const rules: string[] = [];
  rules.push(diet ? DIET_WORDS[diet] : "Diet not set");
  for (const allergen of allergens) rules.push(`No ${allergen.replace(/_/g, " ")}`);
  if (profile.default_budget !== null) rules.push(`Budget Rs ${profile.default_budget}`);
  if (profile.city) rules.push(profile.city);
  return rules;
}
