import type pg from "pg";
import { z } from "zod";
import { HttpError } from "../http/errors.js";
import { DIETS } from "../guardrails/diet.js";
import { CITIES, normaliseAllergens, normaliseCity } from "./normalise.js";

export const dietSchema = z.enum(DIETS);

// What a caller gives us (before cleaning).
export type ProfileInput = {
  address?: string;
  city: string;
  lat?: number;
  lng?: number;
  diet: (typeof DIETS)[number];
  allergens: string[];
  defaultBudget?: number;
};

// What we save: city and allergens cleaned, lat/lng always filled.
export type CleanProfile = {
  address: string | null;
  city: string;
  lat: number;
  lng: number;
  diet: (typeof DIETS)[number];
  allergens: string[];
  defaultBudget: number | null;
};

// Cleans a profile without saving it. Throws a 400 for a city we don't serve.
export async function cleanProfile(pool: pg.Pool, input: ProfileInput): Promise<CleanProfile> {
  const city = normaliseCity(input.city);
  if (!city) {
    throw new HttpError(400, `We don't deliver to "${input.city}" yet. Choose one of: ${CITIES.join(", ")}.`);
  }

  let lat = input.lat;
  let lng = input.lng;
  if (lat === undefined || lng === undefined) {
    // No location given: use the middle of that city's restaurants.
    const centre = await pool.query<{ lat: number; lng: number }>(
      "SELECT avg(lat) AS lat, avg(lng) AS lng FROM restaurants WHERE city = $1",
      [city],
    );
    lat = centre.rows[0].lat;
    lng = centre.rows[0].lng;
  }

  return {
    address: input.address ?? null,
    city,
    lat,
    lng,
    diet: input.diet,
    allergens: normaliseAllergens(input.allergens),
    defaultBudget: input.defaultBudget ?? null,
  };
}

// The profile fields sent back to the user. Never includes password_hash.
const PROFILE_COLUMNS = "email, address, city, lat, lng, diet, allergens, default_budget";

export async function getProfile(pool: pg.Pool, userId: number) {
  const result = await pool.query(`SELECT ${PROFILE_COLUMNS} FROM users WHERE id = $1`, [userId]);
  return result.rows[0];
}

// The cuisines that open restaurants in this city really have, A to Z.
export async function cuisinesInCity(pool: pg.Pool, city: string | null): Promise<string[]> {
  if (city === null) return [];
  const result = await pool.query<{ cuisine: string }>(
    "SELECT DISTINCT cuisine FROM restaurants WHERE city = $1 AND is_open ORDER BY cuisine",
    [city],
  );
  return result.rows.map((row) => row.cuisine);
}

export async function saveProfile(pool: pg.Pool, userId: number, profile: CleanProfile) {
  const result = await pool.query(
    `UPDATE users
     SET address = $2, city = $3, lat = $4, lng = $5, diet = $6, allergens = $7, default_budget = $8
     WHERE id = $1
     RETURNING ${PROFILE_COLUMNS}`,
    [userId, profile.address, profile.city, profile.lat, profile.lng, profile.diet, profile.allergens, profile.defaultBudget],
  );
  return result.rows[0];
}
