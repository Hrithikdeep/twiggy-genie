import { randomUUID } from "node:crypto";
import { Router, type Response } from "express";
import type pg from "pg";
import { z } from "zod";
import { HttpError } from "../http/errors.js";
import { withTransaction } from "../db/transaction.js";
import { cleanProfile } from "../profile/profile.js";
import { addSampleOrders } from "../usual/demo-orders.js";
import { hashPassword, verifyDummyPassword, verifyPassword } from "./passwords.js";
import { rateLimit } from "./rate-limit.js";
import { currentUserId, readToken, requireUser, SESSION_COOKIE } from "./require-user.js";
import { createToken, deleteToken } from "./tokens.js";

const SESSION_DAYS = 7; // login cookie
const API_TOKEN_DAYS = 30; // tokens for Claude Desktop or Cursor
const FIFTEEN_MINUTES = 15 * 60 * 1000;
// Several judges may share one office network (one IP), so this is not tiny.
export const DEMO_RATE_LIMIT = 20;

// Not a scrypt hash, so verifyPassword() can never match it: demo users can't log in.
const DEMO_PASSWORD_HASH = "!demo-no-login";

// Every demo user starts with this profile.
const DEMO_PROFILE = {
  address: "Demo address, Indiranagar, Bengaluru",
  city: "Bengaluru",
  diet: "veg" as const,
  allergens: ["peanut"],
  defaultBudget: 500,
};

const signupSchema = z
  .object({
    email: z.email().max(254),
    password: z.string().min(8, "Password must be at least 8 characters").max(200),
  })
  .strict();

const loginSchema = z
  .object({
    email: z.email().max(254),
    password: z.string().min(1).max(200),
  })
  .strict();

// The cookie can't be read by page JavaScript (httpOnly), is not sent from
// other sites' forms (SameSite=Lax), and only goes over HTTPS in production.
const cookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
};

async function startSession(res: Response, pool: pg.Pool, userId: number): Promise<void> {
  const { token } = await createToken(pool, userId, SESSION_DAYS);
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000 });
}

// authRateLimit: max signups and max logins per IP per 15 minutes.
export function authRoutes(pool: pg.Pool, authRateLimit: number, demoRateLimit = DEMO_RATE_LIMIT): Router {
  const router = Router();
  const signupLimit = rateLimit({ max: authRateLimit, windowMs: FIFTEEN_MINUTES });
  const loginLimit = rateLimit({ max: authRateLimit, windowMs: FIFTEEN_MINUTES });
  const demoLimit = rateLimit({ max: demoRateLimit, windowMs: FIFTEEN_MINUTES });

  router.post("/auth/signup", signupLimit, async (req, res) => {
    const body = signupSchema.parse(req.body);
    const email = body.email.toLowerCase();
    const passwordHash = await hashPassword(body.password);

    // ON CONFLICT DO NOTHING: if the email exists, no row comes back.
    const inserted = await pool.query<{ id: number }>(
      `INSERT INTO users (email, password_hash) VALUES ($1, $2)
       ON CONFLICT (email) DO NOTHING RETURNING id`,
      [email, passwordHash],
    );
    const user = inserted.rows[0];
    if (!user) {
      throw new HttpError(409, "An account with this email already exists");
    }

    await startSession(res, pool, user.id);
    res.status(201).json({ user: { id: user.id, email } });
  });

  router.post("/auth/login", loginLimit, async (req, res) => {
    const body = loginSchema.parse(req.body);
    const email = body.email.toLowerCase();

    const result = await pool.query<{ id: number; password_hash: string }>(
      "SELECT id, password_hash FROM users WHERE email = $1",
      [email],
    );
    const user = result.rows[0];

    // Unknown email: still run scrypt once, so the response time does not
    // reveal which emails exist. Both cases give the same error.
    const passwordOk = user
      ? await verifyPassword(body.password, user.password_hash)
      : await verifyDummyPassword(body.password);
    if (!user || !passwordOk) {
      throw new HttpError(401, "Invalid email or password");
    }

    await startSession(res, pool, user.id);
    res.json({ user: { id: user.id, email } });
  });

  // "Try demo": a fresh user with a ready profile and three sample past
  // orders (so "my usual" works), logged in with the normal cookie.
  router.post("/auth/demo", demoLimit, async (_req, res) => {
    const profile = await cleanProfile(pool, DEMO_PROFILE);
    const email = `demo-${randomUUID()}@demo.twiggy.local`;
    // One transaction: the user and the sample orders exist together, or not at all.
    const userId = await withTransaction(pool, async (client) => {
      const inserted = await client.query<{ id: number }>(
        `INSERT INTO users (email, password_hash, address, city, lat, lng, diet, allergens, default_budget)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          email,
          DEMO_PASSWORD_HASH,
          profile.address,
          profile.city,
          profile.lat,
          profile.lng,
          profile.diet,
          profile.allergens,
          profile.defaultBudget,
        ],
      );
      const id = inserted.rows[0].id;
      await addSampleOrders(client, {
        id,
        city: profile.city,
        lat: profile.lat,
        lng: profile.lng,
        address: DEMO_PROFILE.address,
        rules: { diet: profile.diet, allergens: profile.allergens },
        budget: DEMO_PROFILE.defaultBudget,
      });
      return id;
    });
    await startSession(res, pool, userId);
    res.status(201).json({ user: { id: userId, email } });
  });

  // Deletes the current token (cookie or Bearer) and clears the cookie.
  router.post("/auth/logout", async (req, res) => {
    const token = readToken(req);
    if (token) await deleteToken(pool, token);
    res.clearCookie(SESSION_COOKIE, cookieOptions);
    res.json({ ok: true });
  });

  // A logged-in user creates a token for Claude Desktop or Cursor.
  // Only its hash is stored, so this response is the only time it is visible.
  router.post("/tokens", requireUser(pool), async (_req, res) => {
    const { token, expiresAt } = await createToken(pool, currentUserId(res), API_TOKEN_DAYS);
    res.status(201).json({
      token,
      expires_at: expiresAt,
      note: "Copy this token now. It will not be shown again.",
    });
  });

  return router;
}
