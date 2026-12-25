import type { Db } from "../db/transaction.js";
import type { SafetyRules } from "../guardrails/dish-safety.js";
import { type Diet, stricterDiet } from "../guardrails/diet.js";
import { normaliseAllergens } from "../profile/normalise.js";
import { HttpError } from "../http/errors.js";

export type UserLocation = {
  city: string;
  lat: number;
  lng: number;
  address: string | null;
};

// The user's delivery city and point, from their profile. null if not set yet.
export async function getUserLocation(db: Db, userId: number): Promise<UserLocation | null> {
  const result = await db.query<{ city: string | null; lat: number | null; lng: number | null; address: string | null }>(
    "SELECT city, lat, lng, address FROM users WHERE id = $1",
    [userId],
  );
  const row = result.rows[0];
  if (!row || row.city === null || row.lat === null || row.lng === null) return null;
  return { city: row.city, lat: row.lat, lng: row.lng, address: row.address };
}

// Same, but stops with a clear 400 when the profile has no location.
export async function requireUserLocation(db: Db, userId: number): Promise<UserLocation> {
  const location = await getUserLocation(db, userId);
  if (!location) {
    throw new HttpError(400, "Set your delivery city in your profile first.", "PROFILE_INCOMPLETE");
  }
  return location;
}

// The user's safety and money rules, from their profile.
export type UserRules = {
  diet: Diet | null; // null = not set yet
  allergens: string[]; // already normalised when the profile was saved
  defaultBudget: number | null;
};

export async function getUserRules(db: Db, userId: number): Promise<UserRules> {
  const result = await db.query<{ diet: Diet | null; allergens: string[]; default_budget: number | null }>(
    "SELECT diet, allergens, default_budget FROM users WHERE id = $1",
    [userId],
  );
  const row = result.rows[0];
  return { diet: row.diet, allergens: row.allergens, defaultBudget: row.default_budget };
}

// Diet and allergies the user said in chat (search, menu and cart tools take them).
export type ChatRules = {
  diet?: Diet;
  avoid_allergens?: string[];
};

// The safety rules for one request: the profile plus what was said in chat.
// Chat can only make them stricter: a stricter diet, more allergens. Never looser.
export async function getSafetyRules(db: Db, userId: number, chat: ChatRules = {}): Promise<SafetyRules> {
  const profile = await getUserRules(db, userId);
  return {
    diet: stricterDiet(profile.diet, chat.diet ?? null),
    allergens: [...new Set([...profile.allergens, ...normaliseAllergens(chat.avoid_allergens ?? [])])],
  };
}
