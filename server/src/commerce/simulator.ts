// Moves orders forward by the time since they were placed.
// The status is worked out from the database clock, so a server restart or
// sleep never leaves an order stuck: the next run catches up.
import type pg from "pg";
import { safeErrorMessage } from "../db/pool.js";
import { withTransaction } from "../db/transaction.js";
import { type OrderChange, publishOrderChanges } from "./order-events.js";

// Seconds after placing when each status is reached (at speed 1).
export const STEPS = [
  { status: "ACCEPTED", afterSeconds: 30 },
  { status: "PREPARING", afterSeconds: 120 },
  { status: "OUT_FOR_DELIVERY", afterSeconds: 240 },
  { status: "DELIVERED", afterSeconds: 360 },
];

// SIMULATOR_SPEED=10 makes everything 10 times faster. Default 1.
export function simulatorSpeed(): number {
  const speed = Number(process.env.SIMULATOR_SPEED);
  return speed > 0 ? speed : 1;
}

// Brings active orders up to date. Must run inside a transaction (client).
// filter limits it to one order or one user's orders.
// Returns how many of the checked orders are still active afterwards, and
// which orders changed. The caller publishes those AFTER the commit.
export async function advanceOrders(
  client: pg.PoolClient,
  filter: { orderId?: string; userId?: number } = {},
): Promise<{ stillActive: number; changed: OrderChange[] }> {
  const speed = simulatorSpeed();

  // Only active orders: CANCELLED and DELIVERED are never selected, so never changed.
  // FOR UPDATE locks them (in id order, so two runs can't deadlock); a cancel
  // waiting on the same row then sees the newest status.
  const result = await client.query<{ id: string; user_id: number; status: string; elapsed_seconds: number }>(
    `SELECT id, user_id, status, extract(epoch FROM now() - created_at)::float8 AS elapsed_seconds
     FROM orders
     WHERE status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY')
       AND ($1::uuid IS NULL OR id = $1)
       AND ($2::int IS NULL OR user_id = $2)
     ORDER BY id
     FOR UPDATE`,
    [filter.orderId ?? null, filter.userId ?? null],
  );

  let stillActive = 0;
  const changed: OrderChange[] = [];
  for (const order of result.rows) {
    const simulatedSeconds = order.elapsed_seconds * speed;

    // Steps after the current status whose time has come. (PLACED is not in
    // STEPS, so findIndex gives -1 and we start from ACCEPTED.)
    const currentIndex = STEPS.findIndex((step) => step.status === order.status);
    const dueSteps = STEPS.slice(currentIndex + 1).filter((step) => simulatedSeconds >= step.afterSeconds);

    // Every step goes into history, even skipped ones, with the time it was
    // due (created_at + its seconds), not the time we noticed.
    for (const step of dueSteps) {
      await client.query(
        `INSERT INTO order_status_history (order_id, status, changed_at)
         SELECT id, $2, created_at + make_interval(secs => $3) FROM orders WHERE id = $1`,
        [order.id, step.status, step.afterSeconds / speed],
      );
    }

    const newStatus = dueSteps.length > 0 ? dueSteps[dueSteps.length - 1].status : order.status;
    if (newStatus !== order.status) {
      await client.query("UPDATE orders SET status = $2 WHERE id = $1", [order.id, newStatus]);
      changed.push({ orderId: order.id, userId: order.user_id });
    }
    if (newStatus !== "DELIVERED") stillActive += 1;
  }
  return { stillActive, changed };
}

// advanceOrders in its own transaction, then (after the commit) the live events.
export async function advanceAndPublish(pool: pg.Pool, filter: { orderId?: string; userId?: number } = {}) {
  const result = await withTransaction(pool, (client) => advanceOrders(client, filter));
  await publishOrderChanges(pool, result.changed);
  return result;
}

// ---------- Background timer ----------
// Runs every 5 seconds, but ONLY while there are active orders, so an idle
// server does not keep querying (and waking up) the database.

const TICK_MS = 5000;
let timer: NodeJS.Timeout | null = null;
let stopped = false;

function schedule(pool: pg.Pool): void {
  timer = setTimeout(() => void tick(pool), TICK_MS);
  timer.unref(); // the timer alone never keeps the process alive
}

async function tick(pool: pg.Pool): Promise<void> {
  timer = null;
  let active: number;
  try {
    active = (await advanceAndPublish(pool)).stillActive;
  } catch (error) {
    console.error(`Simulator: ${safeErrorMessage(error)}`);
    active = 1; // try again on the next tick
  }
  // Keep going while orders are active. If an order was placed during this
  // tick, ensureSimulatorRunning() has already scheduled the next one.
  if (active > 0 && timer === null && !stopped) schedule(pool);
}

// Called after an order is placed: starts the timer if it is not running.
export function ensureSimulatorRunning(pool: pg.Pool): void {
  stopped = false;
  if (timer === null) schedule(pool);
}

// Runs one tick right now (at server start, and in tests). The timer then
// continues only if active orders are left.
export async function runSimulatorNow(pool: pg.Pool): Promise<void> {
  stopped = false;
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  await tick(pool);
}

export function isSimulatorRunning(): boolean {
  return timer !== null;
}

// For tests and shutdown: no more ticks.
export function stopSimulator(): void {
  stopped = true;
  if (timer !== null) clearTimeout(timer);
  timer = null;
}
