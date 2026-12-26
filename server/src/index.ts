// Starts the server: pending migrations first (stop if one fails), then HTTP.
// On SIGTERM (Render sends it before a deploy or restart): close live streams,
// then the HTTP server, then the database pool.
import { createApp } from "./app.js";
import { runSimulatorNow, stopSimulator } from "./commerce/simulator.js";
import { runMigrations } from "./db/migrate.js";
import { createPool, requireEnv, safeErrorMessage } from "./db/pool.js";
import { closeAllStreams } from "./http/live-streams.js";

// Render gives the port in the PORT variable. Locally we fall back to 3000.
const port = Number(process.env.PORT) || 3000;
const SHUTDOWN_LIMIT_MS = 10_000; // Render waits 30 s before it kills the process

const pool = createPool(requireEnv("DATABASE_URL"));

// A failed migration must never leave a half-ready server running.
try {
  const ran = await runMigrations(pool);
  console.log(ran.length === 0 ? "Database is up to date." : `Ran ${ran.length} migration(s): ${ran.join(", ")}`);
} catch (error) {
  console.error(`Migration failed, not starting: ${safeErrorMessage(error)}`);
  await pool.end();
  process.exit(1);
}

const server = createApp(pool).listen(port, () => {
  console.log(`Twiggy Genie server running on http://localhost:${port}`);
});

// Catch up orders that moved on while the server was down. The timer keeps
// running only while there are active orders.
void runSimulatorNow(pool);

let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down.`);
  // If something hangs, do not wait for ever.
  setTimeout(() => {
    console.error("Shutdown took too long, exiting.");
    process.exit(1);
  }, SHUTDOWN_LIMIT_MS).unref();

  stopSimulator();
  console.log(`Closed ${closeAllStreams()} live stream(s).`);
  // Stops new connections and waits for requests that are still running.
  await new Promise<void>((resolve) => server.close(() => resolve()));
  console.log("HTTP server closed.");
  await pool.end();
  console.log("Database pool closed. Bye.");
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
