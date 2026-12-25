import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../src/db/migrate.js";
import { seedDatabase } from "../src/db/seed.js";
import { connectToTestDatabase, resetTestDatabase } from "./test-db.js";

// Postgres error codes we expect when a rule is broken.
const CHECK_VIOLATION = "23514";
const FOREIGN_KEY_VIOLATION = "23503";

let pool: pg.Pool;

// Counts rows in a table. ::int makes pg return a number instead of a string.
async function count(table: string): Promise<number> {
  const result = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
  return result.rows[0].n;
}

async function createUser(email: string): Promise<number> {
  const result = await pool.query<{ id: number }>(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'test-hash') RETURNING id",
    [email],
  );
  return result.rows[0].id;
}

describe("database", () => {
  beforeAll(async () => {
    pool = await connectToTestDatabase();
    await resetTestDatabase(pool);
    await runMigrations(pool);
    await seedDatabase(pool);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
  });

  it("runs migrations only once", async () => {
    expect(await runMigrations(pool)).toEqual([]);
    expect(await count("schema_migrations")).toBe(5); // 001 to 005
  });

  it("seeds 120 restaurants and 3000 dishes, with the dataset ids", async () => {
    expect(await count("restaurants")).toBe(120);
    expect(await count("dishes")).toBe(3000);

    const dish = await pool.query("SELECT id, restaurant_id, price, rating FROM dishes WHERE id = 'D0001'");
    expect(dish.rows[0]).toEqual({ id: "D0001", restaurant_id: "R001", price: 343, rating: 4.1 });
  });

  it("can seed twice without duplicates and keeps users", async () => {
    const userId = await createUser("keep-me@example.com");
    await seedDatabase(pool);

    expect(await count("restaurants")).toBe(120);
    expect(await count("dishes")).toBe(3000);
    const user = await pool.query("SELECT id FROM users WHERE id = $1", [userId]);
    expect(user.rows).toHaveLength(1);
    expect(typeof userId).toBe("number"); // integer ids come back as real numbers
  });

  it("stores the closed restaurants", async () => {
    const result = await pool.query("SELECT id FROM restaurants WHERE is_open = false ORDER BY id");
    expect(result.rows.map((row) => row.id)).toEqual([
      "R013", "R026", "R039", "R052", "R065", "R078", "R091", "R104", "R117",
    ]);
  });

  it("allows spice_level 0 but not 6", async () => {
    const zero = await pool.query("SELECT id FROM dishes WHERE spice_level = 0 LIMIT 1");
    expect(zero.rows).toHaveLength(1); // the real data has spice_level 0
    await expect(
      pool.query("UPDATE dishes SET spice_level = 6 WHERE id = 'D0001'"),
    ).rejects.toMatchObject({ code: CHECK_VIOLATION });
  });

  it("rejects an unknown diet but accepts any user allergen", async () => {
    const userId = await createUser("diet@example.com");
    await expect(
      pool.query("UPDATE users SET diet = 'vegan' WHERE id = $1", [userId]),
    ).rejects.toMatchObject({ code: CHECK_VIOLATION });

    await pool.query("UPDATE users SET diet = 'jain', allergens = '{sesame}' WHERE id = $1", [userId]);
  });

  it("keeps each cart to one restaurant", async () => {
    const userId = await createUser("cart@example.com");
    const cart = await pool.query<{ id: number }>(
      "INSERT INTO carts (user_id, restaurant_id) VALUES ($1, 'R001') RETURNING id",
      [userId],
    );
    const cartId = cart.rows[0].id;

    // D0001 belongs to R001: allowed.
    await pool.query(
      "INSERT INTO cart_items (cart_id, dish_id, restaurant_id, quantity) VALUES ($1, 'D0001', 'R001', 1)",
      [cartId],
    );

    // Pick a dish from another restaurant.
    const other = await pool.query("SELECT id FROM dishes WHERE restaurant_id = 'R002' LIMIT 1");
    const otherDishId = other.rows[0].id;

    // Lying about its restaurant fails: the dish is not from R001.
    await expect(
      pool.query(
        "INSERT INTO cart_items (cart_id, dish_id, restaurant_id, quantity) VALUES ($1, $2, 'R001', 1)",
        [cartId, otherDishId],
      ),
    ).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });

    // Telling the truth also fails: the cart is for R001, not R002.
    await expect(
      pool.query(
        "INSERT INTO cart_items (cart_id, dish_id, restaurant_id, quantity) VALUES ($1, $2, 'R002', 1)",
        [cartId, otherDishId],
      ),
    ).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });
  });
});
