// Restaurant search and menus. Never selects the restaurant description:
// it is untrusted text that must not reach users, the LLM or MCP clients.
import type { Db } from "../db/transaction.js";
import { checkDish, type SafetyRules, safetyWarnings } from "../guardrails/dish-safety.js";
import { safeName } from "../guardrails/sanitize.js";
import { HttpError } from "../http/errors.js";
import { distanceKm, travelMinutes } from "./eta.js";
import { type ChatRules, getSafetyRules, getUserLocation, requireUserLocation, type UserLocation } from "./location.js";
import type { SearchInput } from "./schemas.js";
import { matchesAllWords, toSearchWords } from "./text-match.js";

const MAX_RESTAURANTS = 10;
const MAX_DISHES_PER_RESTAURANT = 5;
const MAX_SUGGESTIONS = 3;

// allergens: which of the user's allergens hid at least one dish (sorted).
type Hidden = { total: number; because_of_diet: number; because_of_allergens: number; allergens: string[] };

const DIET_WORD: Record<string, string> = { jain: "Jain-friendly", veg: "veg", eggetarian: "eggetarian", nonveg: "nonveg" };

// "peanut", "peanut or sesame", "peanut, sesame or tree nut"
function joinWithOr(words: string[]): string {
  const clean = words.map((word) => word.replaceAll("_", " "));
  return clean.length < 2 ? clean.join("") : `${clean.slice(0, -1).join(", ")} or ${clean.at(-1)}`;
}

// One plain sentence saying why the user sees fewer (or no) dishes.
// Undefined when dishes were found and nothing was hidden: nothing to explain.
export function hiddenMessage(
  hidden: Hidden,
  diet: string | null,
  shown: number,
  city: string,
): string | undefined {
  // "Nothing was hidden." is for the AI: then the dish is really not in this city.
  if (hidden.total === 0) return shown === 0 ? `No matching dishes in ${city}. Nothing was hidden.` : undefined;

  const { allergens } = hidden;
  const one = hidden.total === 1;
  const count = `${hidden.total} matching ${one ? "dish was" : "dishes were"} hidden`;
  const allergy =
    allergens.length > 0 ? `${joinWithOr(allergens)}, which ${allergens.length === 1 ? "is" : "are"} in your allergies` : null;
  const dietWord = DIET_WORD[diet ?? ""] ?? "allowed by your diet";

  if (allergy && hidden.because_of_diet > 0) return `${count}: some contain ${allergy}, and some are not ${dietWord}.`;
  if (allergy) return `${count}: ${one ? "it contains" : "they contain"} ${allergy}.`;
  return `${count}: ${one ? "it is" : "they are"} not ${dietWord}.`;
}

type SearchRow = {
  restaurant_id: string;
  restaurant_name: string;
  cuisine: string;
  restaurant_rating: number;
  is_open: boolean;
  open_hours: string;
  price_band: number;
  lat: number;
  lng: number;
  dish_id: string;
  dish_name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  dish_rating: number;
};

type DishResult = {
  id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
  eta_minutes: number;
};

type RestaurantResult = {
  id: string;
  name: string;
  cuisine: string;
  rating: number;
  is_open: boolean;
  open_hours: string;
  price_band: number;
  distance_km: number;
  travel_minutes: number;
  matching_dishes: number;
  cheapest_price: number;
  fastest_eta_minutes: number;
  dishes: DishResult[];
};

// Sort rules. Each compares two items; ties fall through to the next rule,
// and the id comes last so the order is always the same.
const dishSorts = {
  rating: (a: DishResult, b: DishResult) => b.rating - a.rating || a.price - b.price || a.id.localeCompare(b.id),
  price: (a: DishResult, b: DishResult) => a.price - b.price || b.rating - a.rating || a.id.localeCompare(b.id),
  eta: (a: DishResult, b: DishResult) => a.eta_minutes - b.eta_minutes || b.rating - a.rating || a.id.localeCompare(b.id),
};

const restaurantSorts = {
  rating: (a: RestaurantResult, b: RestaurantResult) =>
    b.rating - a.rating || a.travel_minutes - b.travel_minutes || a.id.localeCompare(b.id),
  price: (a: RestaurantResult, b: RestaurantResult) =>
    a.cheapest_price - b.cheapest_price || b.rating - a.rating || a.id.localeCompare(b.id),
  eta: (a: RestaurantResult, b: RestaurantResult) =>
    a.fastest_eta_minutes - b.fastest_eta_minutes || b.rating - a.rating || a.id.localeCompare(b.id),
};

// A real dish offered when a search shows nothing.
// within_limits: false = it is over the asked price or max_eta (the closest we have).
export type Suggestion = {
  id: string;
  name: string;
  restaurant: { id: string; name: string };
  price: number;
  eta_minutes: number;
  within_limits: boolean;
};

type SuggestionRow = {
  restaurant_id: string;
  restaurant_name: string;
  cuisine: string;
  lat: number;
  lng: number;
  dish_id: string;
  dish_name: string;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
  price: number;
  prep_minutes: number;
  dish_rating: number;
};

// Up to 3 safe dishes from open restaurants in the user's city, for a search
// that showed nothing. The same safety rules as the search (profile + chat),
// and veg: true if it was asked. Dishes inside the price and max_eta limits
// come first; if none fit, the closest ones (least over the limits) come back.
// Among those: more words like the search text, or the same cuisine, first.
async function findSuggestions(
  db: Db,
  user: UserLocation,
  rules: SafetyRules,
  filters: SearchInput,
): Promise<Suggestion[]> {
  const result = await db.query<SuggestionRow>(
    `SELECT r.id AS restaurant_id, r.name AS restaurant_name, r.cuisine, r.lat, r.lng,
            d.id AS dish_id, d.name AS dish_name, d.veg_type, d.jain_friendly, d.allergens,
            d.price, d.prep_minutes, d.rating AS dish_rating
     FROM restaurants r
     JOIN dishes d ON d.restaurant_id = r.id
     WHERE r.city = $1 AND r.is_open
       AND ($2::boolean IS NOT TRUE OR d.veg_type = 'veg')`,
    [user.city, filters.veg ?? null],
  );

  const words = toSearchWords(filters.text);
  const candidates = result.rows
    .filter((row) => checkDish({ ...row, name: row.dish_name }, rules).allowed)
    .map((row) => {
      const eta = row.prep_minutes + travelMinutes(distanceKm(row, user));
      // How far over the limits, in rupees plus minutes. 0 = inside both.
      const over =
        Math.max(0, row.price - (filters.max_price ?? row.price)) + Math.max(0, eta - (filters.max_eta ?? eta));
      const likeness =
        words.filter((word) => matchesAllWords(row.dish_name, [word])).length +
        (filters.cuisine && row.cuisine.toLowerCase() === filters.cuisine.toLowerCase() ? 1 : 0);
      return { row, eta, over, likeness };
    });

  candidates.sort(
    (a, b) =>
      a.over - b.over ||
      b.likeness - a.likeness ||
      b.row.dish_rating - a.row.dish_rating ||
      a.row.dish_id.localeCompare(b.row.dish_id),
  );

  // One dish per name: "Lemon Rice (Large)" and "Lemon Rice (Regular)" count once.
  const seen = new Set<string>();
  const suggestions: Suggestion[] = [];
  for (const { row, eta, over } of candidates) {
    const plainName = row.dish_name.replace(/\s*\(.*\)$/, "").toLowerCase();
    if (seen.has(plainName)) continue;
    seen.add(plainName);
    suggestions.push({
      id: row.dish_id,
      name: safeName(row.dish_name),
      restaurant: { id: row.restaurant_id, name: safeName(row.restaurant_name) },
      price: row.price,
      eta_minutes: eta,
      within_limits: over === 0,
    });
    if (suggestions.length === MAX_SUGGESTIONS) break;
  }
  return suggestions;
}

export async function searchRestaurants(db: Db, userId: number, filters: SearchInput) {
  const user = await requireUserLocation(db, userId);

  // Profile rules plus what the user said in chat (only ever stricter).
  const rules = await getSafetyRules(db, userId, filters);

  // Step 1, SQL: the user's city, plus the simple filters. Every dish filter is
  // on the same row (d), so they all have to match the same dish.
  // "$n IS NULL OR ..." means: if this filter was not given, skip it.
  const result = await db.query<SearchRow>(
    `SELECT r.id AS restaurant_id, r.name AS restaurant_name, r.cuisine, r.rating AS restaurant_rating,
            r.is_open, r.open_hours, r.price_band, r.lat, r.lng,
            d.id AS dish_id, d.name AS dish_name, d.veg_type, d.jain_friendly, d.spice_level,
            d.allergens, d.price, d.prep_minutes, d.rating AS dish_rating
     FROM restaurants r
     JOIN dishes d ON d.restaurant_id = r.id
     WHERE r.city = $1
       AND ($2::boolean OR r.is_open)
       AND ($3::text IS NULL OR lower(r.cuisine) = lower($3))
       AND ($4::boolean IS NOT TRUE OR d.veg_type = 'veg')
       AND ($5::int IS NULL OR d.price <= $5)
       AND ($6::float8 IS NULL OR r.rating >= $6)
       AND ($7::int IS NULL OR d.spice_level >= $7)
       AND ($8::int IS NULL OR d.spice_level <= $8)`,
    [
      user.city,
      filters.include_closed ?? false,
      filters.cuisine || null,
      filters.veg ?? null,
      filters.max_price ?? null,
      filters.min_rating ?? null,
      filters.min_spice ?? null,
      filters.max_spice ?? null,
    ],
  );

  // Step 2, JavaScript: word matching, ETA and safety, then group by restaurant.
  const dishWords = toSearchWords(filters.text);
  const restaurantWords = toSearchWords(filters.restaurant_name);
  const byRestaurant = new Map<string, RestaurantResult>();
  const hidden: Hidden = { total: 0, because_of_diet: 0, because_of_allergens: 0, allergens: [] };

  for (const row of result.rows) {
    if (!matchesAllWords(row.dish_name, dishWords)) continue;
    if (!matchesAllWords(row.restaurant_name, restaurantWords)) continue;

    const km = distanceKm(row, user);
    const travel = travelMinutes(km);
    const eta = row.prep_minutes + travel;
    if (filters.max_eta !== undefined && eta > filters.max_eta) continue;

    // Unsafe dishes are never returned, only counted.
    const safety = checkDish({ ...row, name: row.dish_name }, rules);
    if (!safety.allowed) {
      hidden.total += 1;
      if (safety.reasons.some((reason) => reason.code === "DIET_BLOCKED")) hidden.because_of_diet += 1;
      if (safety.reasons.some((reason) => reason.code === "ALLERGEN_BLOCKED")) hidden.because_of_allergens += 1;
      for (const reason of safety.reasons) {
        if (reason.allergen && !hidden.allergens.includes(reason.allergen)) hidden.allergens.push(reason.allergen);
      }
      continue;
    }

    let restaurant = byRestaurant.get(row.restaurant_id);
    if (!restaurant) {
      restaurant = {
        id: row.restaurant_id,
        name: safeName(row.restaurant_name),
        cuisine: row.cuisine,
        rating: row.restaurant_rating,
        is_open: row.is_open,
        open_hours: row.open_hours,
        price_band: row.price_band,
        distance_km: Math.round(km * 10) / 10,
        travel_minutes: travel,
        matching_dishes: 0,
        cheapest_price: row.price,
        fastest_eta_minutes: eta,
        dishes: [],
      };
      byRestaurant.set(row.restaurant_id, restaurant);
    }

    restaurant.matching_dishes += 1;
    restaurant.cheapest_price = Math.min(restaurant.cheapest_price, row.price);
    restaurant.fastest_eta_minutes = Math.min(restaurant.fastest_eta_minutes, eta);
    restaurant.dishes.push({
      id: row.dish_id,
      name: safeName(row.dish_name),
      veg_type: row.veg_type,
      jain_friendly: row.jain_friendly,
      spice_level: row.spice_level,
      allergens: row.allergens,
      price: row.price,
      prep_minutes: row.prep_minutes,
      rating: row.dish_rating,
      eta_minutes: eta,
    });
  }

  // Step 3: sort, then keep the top 10 restaurants and the top 5 dishes each.
  const all = [...byRestaurant.values()];
  const totalDishes = all.reduce((sum, restaurant) => sum + restaurant.matching_dishes, 0);
  all.sort(restaurantSorts[filters.sort]);
  const top = all.slice(0, MAX_RESTAURANTS).map((restaurant) => ({
    ...restaurant,
    dishes: restaurant.dishes.sort(dishSorts[filters.sort]).slice(0, MAX_DISHES_PER_RESTAURANT),
  }));

  hidden.allergens.sort(); // the same order every time

  return {
    city: user.city,
    sort: filters.sort,
    rules_applied: { diet: rules.diet, allergens: rules.allergens },
    total_restaurants: all.length,
    total_dishes: totalDishes,
    hidden_unsafe_dishes: hidden,
    // Left out when nothing needs explaining (dishes found, none hidden).
    hidden_message: hiddenMessage(hidden, rules.diet, totalDishes, user.city),
    warnings: safetyWarnings(rules),
    restaurants: top,
    // Only when nothing was shown: real, safe dishes to offer instead.
    suggestions: totalDishes === 0 ? await findSuggestions(db, user, rules, filters) : [],
  };
}

export async function getMenu(db: Db, userId: number, restaurantId: string, chat: ChatRules = {}) {
  const restaurantResult = await db.query<{
    id: string;
    name: string;
    city: string;
    cuisine: string;
    rating: number;
    is_open: boolean;
    open_hours: string;
    price_band: number;
    lat: number;
    lng: number;
  }>(
    "SELECT id, name, city, cuisine, rating, is_open, open_hours, price_band, lat, lng FROM restaurants WHERE id = $1",
    [restaurantId],
  );
  const restaurant = restaurantResult.rows[0];
  if (!restaurant) {
    throw new HttpError(404, `Restaurant ${restaurantId} does not exist`, "RESTAURANT_NOT_FOUND");
  }

  // ETA only when the user has a location in their profile.
  const user = await getUserLocation(db, userId);
  const travel = user ? travelMinutes(distanceKm(restaurant, user)) : null;
  const rules = await getSafetyRules(db, userId, chat);

  const dishes = await db.query<{
    id: string;
    name: string;
    veg_type: string;
    jain_friendly: boolean;
    spice_level: number;
    allergens: string[];
    price: number;
    prep_minutes: number;
    rating: number;
  }>(
    `SELECT id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
     FROM dishes WHERE restaurant_id = $1 ORDER BY id`,
    [restaurantId],
  );

  return {
    restaurant: {
      id: restaurant.id,
      name: safeName(restaurant.name),
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      rating: restaurant.rating,
      is_open: restaurant.is_open,
      open_hours: restaurant.open_hours,
      price_band: restaurant.price_band,
      in_your_city: user ? user.city === restaurant.city : null,
      travel_minutes: travel,
    },
    warnings: safetyWarnings(rules),
    // The menu shows every dish, each marked allowed or not, with the reasons.
    dishes: dishes.rows.map((dish) => {
      const safety = checkDish(dish, rules);
      return {
        ...dish,
        name: safeName(dish.name),
        eta_minutes: travel === null ? null : dish.prep_minutes + travel,
        allowed: safety.allowed,
        reasons: safety.reasons.map((reason) => reason.message),
      };
    }),
  };
}
