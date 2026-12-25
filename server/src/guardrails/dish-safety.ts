// One place that decides if a dish is safe for a user.
// Search, menu, cart, preview and place order all call this.
import { HttpError } from "../http/errors.js";
import { unsafeAllergens, untrackedAllergenWarnings } from "./allergens.js";
import { type Diet, dietAllows } from "./diet.js";
import { safeName } from "./sanitize.js";

export type SafetyRules = {
  diet: Diet | null; // null = not set: no diet check (adding to cart is refused elsewhere)
  allergens: string[];
};

export type CheckedDish = {
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
};

// allergen: which of the user's allergens it was (only on ALLERGEN_BLOCKED).
export type BlockReason = { code: "DIET_BLOCKED" | "ALLERGEN_BLOCKED"; message: string; allergen?: string };

const VEG_TYPE_LABEL: Record<string, string> = { veg: "vegetarian", egg: "an egg dish", nonveg: "non-vegetarian" };

export function checkDish(dish: CheckedDish, rules: SafetyRules): { allowed: boolean; reasons: BlockReason[] } {
  const name = safeName(dish.name);
  const reasons: BlockReason[] = [];

  // Allergens first: they are the more serious reason.
  for (const allergen of unsafeAllergens(dish, rules.allergens)) {
    reasons.push({
      code: "ALLERGEN_BLOCKED",
      message: `${name} may contain ${allergen}, which is in your allergies.`,
      allergen,
    });
  }

  if (rules.diet !== null && !dietAllows(rules.diet, dish)) {
    const why =
      rules.diet === "jain" && dish.veg_type === "veg"
        ? "is not Jain-friendly"
        : `is ${VEG_TYPE_LABEL[dish.veg_type] ?? dish.veg_type}`;
    reasons.push({ code: "DIET_BLOCKED", message: `${name} ${why}, and your diet is ${rules.diet}.` });
  }

  return { allowed: reasons.length === 0, reasons };
}

// Throws a 409 with ALLERGEN_BLOCKED or DIET_BLOCKED if the dish is not safe.
// There is no override: the only way forward is a different dish.
export function assertDishAllowed(dish: CheckedDish & { id: string }, rules: SafetyRules): void {
  const { allowed, reasons } = checkDish(dish, rules);
  if (allowed) return;
  throw new HttpError(409, reasons.map((reason) => reason.message).join(" "), reasons[0].code, {
    dish_id: dish.id,
    dish_name: safeName(dish.name),
    reasons: reasons.map((reason) => reason.message),
  });
}

// Adding to the cart needs a diet, so the assistant has to ask the user first.
export function assertDietSet(rules: SafetyRules): void {
  if (rules.diet === null) {
    throw new HttpError(
      409,
      "Your diet is not set. Ask the user if they are veg, jain, eggetarian or nonveg, and save it in their profile.",
      "DIET_NOT_SET",
    );
  }
}

// Warnings that go with every list of dishes (search, menu, cart, preview).
export function safetyWarnings(rules: SafetyRules): string[] {
  const warnings = untrackedAllergenWarnings(rules.allergens);
  if (rules.diet === null) {
    warnings.push("Your diet is not set, so dishes are not filtered by diet. Ask the user for their diet.");
  }
  return warnings;
}
