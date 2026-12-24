import fs from "node:fs/promises";
import path from "node:path";
import type pg from "pg";

// SQL files live in server/migrations. Scripts run from the project root.
const migrationsDir = path.resolve("server/migrations");

// Runs every .sql file that has not run yet, in name order (001, 002, ...).
// Returns the names of the files it ran this time.
export async function runMigrations(pool: pg.Pool): Promise<string[]> {
  // This table remembers which files have already run.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename   text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const done = await pool.query<{ filename: string }>("SELECT filename FROM schema_migrations");
  const alreadyRun = new Set(done.rows.map((row) => row.filename));

  const files = (await fs.readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();

  const ranNow: string[] = [];
  for (const file of files) {
    if (alreadyRun.has(file)) continue;

    const sql = await fs.readFile(path.join(migrationsDir, file), "utf8");

    // The file and its record go in one transaction: all or nothing.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw new Error(`Migration ${file} failed: ${(error as Error).message}`);
    } finally {
      client.release();
    }
    ranNow.push(file);
  }
  return ranNow;
}
