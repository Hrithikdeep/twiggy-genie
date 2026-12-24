// "npm run db:seed": loads data/restaurants.json and data/dishes.json into the main database.
import { createPool, requireEnv, safeErrorMessage } from "../db/pool.js";
import { seedDatabase } from "../db/seed.js";

const pool = createPool(requireEnv("DATABASE_URL"));
try {
  const loaded = await seedDatabase(pool);
  console.log(`Seed done: ${loaded.restaurants} restaurants and ${loaded.dishes} dishes loaded.`);

  // Count what is really in the database now (::int so pg returns numbers, not strings).
  const counts = await pool.query<{ restaurants: number; dishes: number }>(
    "SELECT (SELECT count(*)::int FROM restaurants) AS restaurants, (SELECT count(*)::int FROM dishes) AS dishes",
  );
  console.log(`Rows in database: ${counts.rows[0].restaurants} restaurants, ${counts.rows[0].dishes} dishes.`);
} catch (error) {
  // Only the message is printed, never the connection string.
  console.error(safeErrorMessage(error));
  process.exitCode = 1;
} finally {
  await pool.end();
}
