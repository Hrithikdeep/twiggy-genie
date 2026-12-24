import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";

// Only this SHA-256 hash goes into the database, never the token itself.
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// Creates a new token for a user. The raw token is returned once and not stored.
export async function createToken(
  pool: pg.Pool,
  userId: number,
  days: number,
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url"); // 32 random bytes, URL-safe text
  const result = await pool.query<{ expires_at: Date }>(
    `INSERT INTO access_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + make_interval(days => $3))
     RETURNING expires_at`,
    [userId, hashToken(token), days],
  );
  return { token, expiresAt: result.rows[0].expires_at };
}

// Returns the user id for a valid, not expired token, or null.
export async function findUserIdByToken(pool: pg.Pool, token: string): Promise<number | null> {
  const result = await pool.query<{ user_id: number }>(
    "SELECT user_id FROM access_tokens WHERE token_hash = $1 AND expires_at > now()",
    [hashToken(token)],
  );
  return result.rows[0]?.user_id ?? null;
}

export async function deleteToken(pool: pg.Pool, token: string): Promise<void> {
  await pool.query("DELETE FROM access_tokens WHERE token_hash = $1", [hashToken(token)]);
}
