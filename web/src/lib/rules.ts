// The rules in force for this chat: chips above the chat ("Veg", "No peanut",
// "Budget Rs 500", "Bengaluru") and the hint in the empty cart.
import type { Diet, Profile } from "../api.js";

type ChatRules = { diet: Diet | null; avoid_allergens: string[] };

// Strictest first, like the server (server/src/guardrails/diet.ts).
const DIET_ORDER: Diet[] = ["jain", "veg", "eggetarian", "nonveg"];
const DIET_WORDS: Record<Diet, string> = { jain: "Jain", veg: "Veg", eggetarian: "Eggetarian", nonveg: "Non-veg" };

// Chat rules can only make the profile stricter, never looser.
function strictestDiet(profile: Profile, chat: ChatRules): Diet | undefined {
  const diets = [profile.diet, chat.diet].filter((diet): diet is Diet => diet !== null);
  return diets.sort((a, b) => DIET_ORDER.indexOf(a) - DIET_ORDER.indexOf(b))[0];
}

function allAllergens(profile: Profile, chat: ChatRules): string[] {
  return [...new Set([...profile.allergens, ...chat.avoid_allergens])].map((allergen) => allergen.replace(/_/g, " "));
}

export function rulesInForce(profile: Profile, chat: ChatRules): string[] {
  const diet = strictestDiet(profile, chat);
  const rules: string[] = [];
  rules.push(diet ? DIET_WORDS[diet] : "Diet not set");
  for (const allergen of allAllergens(profile, chat)) rules.push(`No ${allergen}`);
  if (profile.default_budget !== null) rules.push(`Budget Rs ${profile.default_budget}`);
  if (profile.city) rules.push(profile.city);
  return rules;
}

const CART_DIET_WORDS: Record<Diet, string | null> = {
  jain: "Jain-friendly",
  veg: "veg",
  eggetarian: "veg or egg",
  nonveg: null, // every dish fits
};

// "Only veg dishes without peanut can be added." Null when nothing is limited.
export function cartRuleHint(profile: Profile, chat: ChatRules): string | null {
  const diet = strictestDiet(profile, chat);
  const dietWord = diet ? CART_DIET_WORDS[diet] : null;
  const allergens = allAllergens(profile, chat);
  const without = allergens.length > 0 ? ` without ${allergens.join(" or ")}` : "";
  if (!dietWord && !without) return null;
  return `Only ${dietWord ? `${dietWord} ` : ""}dishes${without} can be added.`;
}
