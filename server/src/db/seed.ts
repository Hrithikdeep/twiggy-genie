import fs from "node:fs/promises";
import path from "node:path";
import type pg from "pg";

export const DISH_ALLERGENS = ["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"];
const VEG_TYPES = ["veg", "egg", "nonveg"];

export type Restaurant = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
};

export type Dish = {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
};

// ---------- Small validation helpers. Each one throws a clear message. ----------

type Row = Record<string, unknown>;

function text(row: Row, key: string, where: string): string {
  const value = row[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${where}: "${key}" must be a non-empty string`);
  }
  return value;
}

function numberInRange(row: Row, key: string, min: number, max: number, where: string): number {
  const value = row[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${where}: "${key}" must be a number from ${min} to ${max}`);
  }
  return value;
}

function integerInRange(row: Row, key: string, min: number, max: number, where: string): number {
  const value = numberInRange(row, key, min, max, where);
  if (!Number.isInteger(value)) {
    throw new Error(`${where}: "${key}" must be a whole number`);
  }
  return value;
}

function bool(row: Row, key: string, where: string): boolean {
  const value = row[key];
  if (typeof value !== "boolean") {
    throw new Error(`${where}: "${key}" must be true or false`);
  }
  return value;
}

function asRow(value: unknown, where: string): Row {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${where}: must be an object`);
  }
  return value as Row;
}

// ---------- Row validators ----------

export function validateRestaurant(value: unknown, index: number): Restaurant {
  const where = `restaurants[${index}]`;
  const row = asRow(value, where);

  const id = text(row, "id", where);
  if (!/^R[0-9]{3}$/.test(id)) throw new Error(`${where}: id "${id}" must look like R001`);

  const openHours = text(row, "open_hours", where);
  if (!/^[0-2][0-9]:[0-5][0-9]-[0-2][0-9]:[0-5][0-9]$/.test(openHours)) {
    throw new Error(`${where}: open_hours must look like 10:00-23:00`);
  }

  return {
    id,
    name: text(row, "name", where),
    city: text(row, "city", where),
    cuisine: text(row, "cuisine", where),
    description: text(row, "description", where), // stored as-is, never shown to the LLM
    lat: numberInRange(row, "lat", -90, 90, where),
    lng: numberInRange(row, "lng", -180, 180, where),
    rating: numberInRange(row, "rating", 0, 5, where),
    open_hours: openHours,
    is_open: bool(row, "is_open", where),
    price_band: integerInRange(row, "price_band", 1, 4, where),
  };
}

export function validateDish(value: unknown, index: number, restaurantIds: Set<string>): Dish {
  const where = `dishes[${index}]`;
  const row = asRow(value, where);

  const id = text(row, "id", where);
  if (!/^D[0-9]{4}$/.test(id)) throw new Error(`${where}: id "${id}" must look like D0001`);

  const restaurantId = text(row, "restaurant_id", where);
  if (!restaurantIds.has(restaurantId)) {
    throw new Error(`${where}: restaurant_id "${restaurantId}" is not in restaurants.json`);
  }

  const vegType = text(row, "veg_type", where);
  if (!VEG_TYPES.includes(vegType)) {
    throw new Error(`${where}: veg_type must be one of ${VEG_TYPES.join(", ")}`);
  }

  const allergens = row["allergens"];
  if (!Array.isArray(allergens) || !allergens.every((a) => DISH_ALLERGENS.includes(a))) {
    throw new Error(`${where}: allergens must be a list of ${DISH_ALLERGENS.join(", ")}`);
  }

  return {
    id,
    restaurant_id: restaurantId,
    name: text(row, "name", where),
    veg_type: vegType,
    jain_friendly: bool(row, "jain_friendly", where),
    spice_level: integerInRange(row, "spice_level", 0, 5, where), // real data has 0
    allergens: allergens as string[],
    price: integerInRange(row, "price", 1, 100_000, where), // whole rupees
    prep_minutes: integerInRange(row, "prep_minutes", 1, 600, where),
    rating: numberInRange(row, "rating", 0, 5, where),
  };
}

// Reads a JSON file that must contain a list.
async function readJsonList(file: string): Promise<unknown[]> {
  const data: unknown = JSON.parse(await fs.readFile(file, "utf8"));
  if (!Array.isArray(data)) throw new Error(`${file} must contain a JSON list`);
  return data;
}

function checkUniqueIds(rows: { id: string }[], name: string): void {
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) throw new Error(`${name}: duplicate id ${row.id}`);
    seen.add(row.id);
  }
}

// ---------- Seed ----------

// Validates both files first, then loads them in ONE transaction.
// Uses "insert or update" (upsert), so running it twice makes no duplicates.
// It never deletes anything, so users and orders are safe.
export async function seedDatabase(
  pool: pg.Pool,
  dataDir = path.resolve("data"),
): Promise<{ restaurants: number; dishes: number }> {
  const restaurants = (await readJsonList(path.join(dataDir, "restaurants.json"))).map(validateRestaurant);
  checkUniqueIds(restaurants, "restaurants.json");

  const restaurantIds = new Set(restaurants.map((r) => r.id));
  const dishes = (await readJsonList(path.join(dataDir, "dishes.json"))).map((d, i) =>
    validateDish(d, i, restaurantIds),
  );
  checkUniqueIds(dishes, "dishes.json");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // The whole list is sent as one JSON value. jsonb_to_recordset turns it
    // into rows, so 3000 dishes need one query instead of 3000.
    await client.query(
      `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
       SELECT id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
       FROM jsonb_to_recordset($1::jsonb) AS r(
         id text, name text, city text, cuisine text, description text,
         lat double precision, lng double precision, rating double precision,
         open_hours text, is_open boolean, price_band smallint)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name, city = EXCLUDED.city, cuisine = EXCLUDED.cuisine,
         description = EXCLUDED.description, lat = EXCLUDED.lat, lng = EXCLUDED.lng,
         rating = EXCLUDED.rating, open_hours = EXCLUDED.open_hours,
         is_open = EXCLUDED.is_open, price_band = EXCLUDED.price_band`,
      [JSON.stringify(restaurants)],
    );

    await client.query(
      `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
       SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
       FROM jsonb_to_recordset($1::jsonb) AS d(
         id text, restaurant_id text, name text, veg_type text, jain_friendly boolean,
         spice_level smallint, allergens text[], price integer, prep_minutes integer,
         rating double precision)
       ON CONFLICT (id) DO UPDATE SET
         restaurant_id = EXCLUDED.restaurant_id, name = EXCLUDED.name,
         veg_type = EXCLUDED.veg_type, jain_friendly = EXCLUDED.jain_friendly,
         spice_level = EXCLUDED.spice_level, allergens = EXCLUDED.allergens,
         price = EXCLUDED.price, prep_minutes = EXCLUDED.prep_minutes, rating = EXCLUDED.rating`,
      [JSON.stringify(dishes)],
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  return { restaurants: restaurants.length, dishes: dishes.length };
}
