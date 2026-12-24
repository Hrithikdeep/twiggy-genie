import type pg from "pg";

// Anything we can run a query on: the pool, or one client inside a transaction.
export type Db = Pick<pg.Pool, "query">;

// Runs fn inside BEGIN ... COMMIT on one client. If fn throws, everything it
// did is rolled back and the error is thrown again.
export async function withTransaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
