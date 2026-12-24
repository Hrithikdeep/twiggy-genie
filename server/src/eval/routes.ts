import { randomUUID } from "node:crypto";
import { Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { rateLimit } from "../auth/rate-limit.js";
import { createToken } from "../auth/tokens.js";
import { cleanProfile, dietSchema } from "../profile/profile.js";

const EVAL_TOKEN_DAYS = 7;

// Not a scrypt hash, so verifyPassword() can never match it: eval users can't log in.
const EVAL_PASSWORD_HASH = "!eval-no-login";

// Not strict: we don't control what the contest tests send, so unknown extra
// fields are silently dropped (zod's default). Diet may be in any letter case.
// null for allergens or budget is treated the same as missing.
const evalSchema = z.object({
  diet: z.string().trim().toLowerCase().pipe(dietSchema),
  allergens: z.array(z.string().max(50)).max(30).nullish(),
  city: z.string().max(100),
  budget: z.number().positive().max(100_000).nullish(),
});

export function evalRoutes(pool: pg.Pool): Router {
  const router = Router();

  // Generous limit: automated tests call this many times.
  const evalLimit = rateLimit({ max: 300, windowMs: 60 * 1000 });

  // Always creates a fresh user with this profile. No login needed.
  router.post("/eval/token", evalLimit, async (req, res) => {
    const body = evalSchema.parse(req.body);

    // Clean first, so a bad city fails before any user is created.
    const profile = await cleanProfile(pool, {
      city: body.city,
      diet: body.diet,
      allergens: body.allergens ?? [],
      defaultBudget: body.budget == null ? undefined : Math.round(body.budget), // whole rupees
    });

    const inserted = await pool.query<{ id: number }>(
      `INSERT INTO users (email, password_hash, city, lat, lng, diet, allergens, default_budget)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        `eval-${randomUUID()}@eval.twiggy.local`,
        EVAL_PASSWORD_HASH,
        profile.city,
        profile.lat,
        profile.lng,
        profile.diet,
        profile.allergens,
        profile.defaultBudget,
      ],
    );

    const { token } = await createToken(pool, inserted.rows[0].id, EVAL_TOKEN_DAYS);
    res.json({ token });
  });

  return router;
}
