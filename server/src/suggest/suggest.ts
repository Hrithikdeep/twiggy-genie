// Up to 3 dish ideas for right now, from different restaurants, each with one
// short true reason. Used by GET /api/suggestions and the MCP tool suggest_dishes
// (and so by Genie). The same safety rules as search: diet, allergens (profile
// + chat), open restaurants in the user's own city, and the default budget.
import type { Db } from "../db/transaction.js";
import { distanceKm, travelMinutes } from "../commerce/eta.js";
import { type ChatRules, getSafetyRules, getUserRules, requireUserLocation } from "../commerce/location.js";
import { checkDish } from "../guardrails/dish-safety.js";
import { safeName } from "../guardrails/sanitize.js";
import { indiaClock, mealAt, RULES, reasonFor, spiceFits } from "./moment.js";
import { openMeteoWeather, type WeatherSource } from "./weather.js";

const MAX_IDEAS = 3;

// One weather source for the whole server, so its cache is shared.
const sharedWeather = openMeteoWeather();

// Tests pass a fixed clock and fake weather.
export type SuggestOptions = { now?: () => Date; weather?: WeatherSource };

type Row = {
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
  spice_level: number;
  price: number;
  prep_minutes: number;
  rating: number;
};

export async function suggestDishes(db: Db, userId: number, chat: ChatRules = {}, options: SuggestOptions = {}) {
  const user = await requireUserLocation(db, userId);
  const rules = await getSafetyRules(db, userId, chat);
  const { defaultBudget } = await getUserRules(db, userId);
  const now = options.now ? options.now() : new Date();
  const meal = mealAt(now);
  const weather = await (options.weather ?? sharedWeather)(user.city);
  const kind = weather?.kind ?? "normal"; // unknown weather: only the time counts
  const rule = RULES[meal][kind];

  // Open restaurants in the user's own city only.
  const result = await db.query<Row>(
    `SELECT r.id AS restaurant_id, r.name AS restaurant_name, r.cuisine, r.lat, r.lng,
            d.id AS dish_id, d.name AS dish_name, d.veg_type, d.jain_friendly, d.allergens,
            d.spice_level, d.price, d.prep_minutes, d.rating
     FROM restaurants r
     JOIN dishes d ON d.restaurant_id = r.id
     WHERE r.city = $1 AND r.is_open
     ORDER BY d.rating DESC, d.id`,
    [user.city],
  );

  // Safe for this user and within the default budget (there is no delivery fee).
  const safe = result.rows.filter(
    (row) =>
      checkDish({ ...row, name: row.dish_name }, rules).allowed && (defaultBudget === null || row.price <= defaultBudget),
  );
  const fitsRule = (row: Row) => rule.cuisines.includes(row.cuisine) && spiceFits(rule.spice, row.spice_level);

  // Pick dishes from different restaurants: first the best dish of each
  // preferred cuisine, then other fitting dishes, then (only if needed) other
  // safe dishes, which never claim to fit the weather.
  const picked: { row: Row; fits: boolean }[] = [];
  const usedRestaurants = new Set<string>();
  const pick = (row: Row | undefined, fits: boolean) => {
    if (!row || picked.length >= MAX_IDEAS || usedRestaurants.has(row.restaurant_id)) return;
    picked.push({ row, fits });
    usedRestaurants.add(row.restaurant_id);
  };
  const isFree = (row: Row) => !usedRestaurants.has(row.restaurant_id);
  for (const cuisine of rule.cuisines) pick(safe.find((row) => fitsRule(row) && row.cuisine === cuisine && isFree(row)), true);
  for (const row of safe.filter(fitsRule)) pick(row, true);
  for (const row of safe) pick(row, false);

  return {
    city: user.city,
    local_time: indiaClock(now),
    meal,
    weather: weather ? { ...weather, source: "Open-Meteo" } : null,
    suggestions: picked.map(({ row, fits }) => ({
      id: row.dish_id,
      name: safeName(row.dish_name),
      veg_type: row.veg_type,
      restaurant: { id: row.restaurant_id, name: safeName(row.restaurant_name) },
      cuisine: row.cuisine,
      price: row.price,
      eta_minutes: row.prep_minutes + travelMinutes(distanceKm(row, user)),
      reason: fits ? reasonFor(meal, kind, user.city) : `Top rated in ${user.city} right now`,
      fits_the_moment: fits,
    })),
  };
}

export type SuggestResult = Awaited<ReturnType<typeof suggestDishes>>;
