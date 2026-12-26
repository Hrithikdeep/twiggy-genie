// GET /api/suggestions: dish ideas for right now (the empty chat screen shows them).
import { Router } from "express";
import type pg from "pg";
import { currentUserId, requireUser } from "../auth/require-user.js";
import { type SuggestOptions, suggestDishes } from "./suggest.js";

export function suggestRoutes(pool: pg.Pool, options: SuggestOptions = {}): Router {
  const router = Router();
  router.get("/suggestions", requireUser(pool), async (_req, res) => {
    res.json(await suggestDishes(pool, currentUserId(res), {}, options));
  });
  return router;
}
