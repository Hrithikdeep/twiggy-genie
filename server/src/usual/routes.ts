// GET /api/usual: the user's usual or last order (the empty chat screen shows it).
import { Router } from "express";
import type pg from "pg";
import { currentUserId, requireUser } from "../auth/require-user.js";
import { getMyUsual } from "./usual.js";

export function usualRoutes(pool: pg.Pool): Router {
  const router = Router();
  router.get("/usual", requireUser(pool), async (_req, res) => {
    res.json(await getMyUsual(pool, currentUserId(res)));
  });
  return router;
}
