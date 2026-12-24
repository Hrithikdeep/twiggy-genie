import fs from "node:fs";
import type pg from "pg";
import { runMigrations } from "../src/db/migrate.js";
import { createPool, safeErrorMessage } from "../src/db/pool.js";
import { seedDatabase } from "../src/db/seed.js";

const TEST_DATABASE_NAME = "twiggy_test";

// Connects to the TEST database only, after three safety checks.
// Error messages never include the connection strings.
export async function connectToTestDatabase(): Promise<pg.Pool> {
  // Vitest does not read .env by itself, so load it here (if the file exists).
  if (fs.existsSync(".env")) process.loadEnvFile(".env");

  const testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl) {
    throw new Error("TEST_DATABASE_URL is not set. Tests stop here to protect the main database.");
  }
  if (testUrl === process.env.DATABASE_URL) {
    throw new Error("TEST_DATABASE_URL equals DATABASE_URL. Tests stop here to protect the main database.");
  }

  const pool = createPool(testUrl);

  // Two different URLs can still point to the same database, so ask the
  // server which database we are really connected to.
  let result;
  try {
    result = await pool.query<{ name: string }>("SELECT current_database() AS name");
  } catch (error) {
    await pool.end();
    throw new Error(safeErrorMessage(error));
  }
  if (result.rows[0].name !== TEST_DATABASE_NAME) {
    await pool.end();
    throw new Error(
      `Connected database is "${result.rows[0].name}", not "${TEST_DATABASE_NAME}". Tests stop here.`,
    );
  }
  return pool;
}

// Deletes every table in the test database so each test run starts clean.
// Only call this with a pool from connectToTestDatabase().
export async function resetTestDatabase(pool: pg.Pool): Promise<void> {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
}

// Connect, wipe, migrate and seed: a fresh test database for one test file.
// Test files run one at a time (npm test uses --no-file-parallelism), so they
// never wipe the database under each other.
export async function prepareTestDatabase(): Promise<pg.Pool> {
  const pool = await connectToTestDatabase();
  await resetTestDatabase(pool);
  await runMigrations(pool);
  await seedDatabase(pool);
  return pool;
}
