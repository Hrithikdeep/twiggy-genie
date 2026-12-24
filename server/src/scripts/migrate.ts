// "npm run db:migrate": runs new migrations on the main database (DATABASE_URL).
import { runMigrations } from "../db/migrate.js";
import { createPool, requireEnv, safeErrorMessage } from "../db/pool.js";

const pool = createPool(requireEnv("DATABASE_URL"));
try {
  const ran = await runMigrations(pool);
  if (ran.length === 0) {
    console.log("No new migrations. Database is up to date.");
  } else {
    console.log(`Ran ${ran.length} migration(s): ${ran.join(", ")}`);
  }
} catch (error) {
  // Only the message is printed, never the connection string.
  console.error(safeErrorMessage(error));
  process.exitCode = 1;
} finally {
  await pool.end();
}
