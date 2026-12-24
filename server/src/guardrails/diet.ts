// Diet rules. Pure functions: no database, no Express.

// From strictest to loosest. Each diet allows everything the ones before it allow.
export const DIETS = ["jain", "veg", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export type DietDish = { veg_type: string; jain_friendly: boolean };

// veg: only veg dishes. jain: veg AND jain_friendly. eggetarian: veg or egg.
// nonveg: everything.
export function dietAllows(diet: Diet, dish: DietDish): boolean {
  switch (diet) {
    case "jain":
      return dish.veg_type === "veg" && dish.jain_friendly;
    case "veg":
      return dish.veg_type === "veg";
    case "eggetarian":
      return dish.veg_type === "veg" || dish.veg_type === "egg";
    case "nonveg":
      return true;
  }
}

// The stricter of two diets. Used so something said in chat can only make
// the profile rules stricter, never looser. null means "not set".
export function stricterDiet(a: Diet | null, b: Diet | null): Diet | null {
  if (a === null) return b;
  if (b === null) return a;
  return DIETS.indexOf(a) <= DIETS.indexOf(b) ? a : b;
}
