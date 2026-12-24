import { Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { currentUserId, requireUser } from "../auth/require-user.js";
import { cleanProfile, dietSchema, getProfile, saveProfile } from "./profile.js";

// PUT replaces the whole profile. strict(): unknown fields such as "user_id"
// are rejected, so nobody can even try to pick another user.
const profileSchema = z
  .object({
    address: z.string().trim().min(1).max(300).optional(),
    city: z.string().max(100),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    diet: dietSchema,
    allergens: z.array(z.string().max(50)).max(30).default([]),
    default_budget: z.number().int().positive().max(100_000).optional(),
  })
  .strict()
  .refine((body) => (body.lat === undefined) === (body.lng === undefined), {
    message: "Send both lat and lng, or neither",
    path: ["lat"],
  });

export function profileRoutes(pool: pg.Pool): Router {
  const router = Router();

  // The user id always comes from the token (requireUser), never from the request.
  router.get("/profile", requireUser(pool), async (_req, res) => {
    res.json(await getProfile(pool, currentUserId(res)));
  });

  router.put("/profile", requireUser(pool), async (req, res) => {
    const body = profileSchema.parse(req.body);
    const profile = await cleanProfile(pool, {
      address: body.address,
      city: body.city,
      lat: body.lat,
      lng: body.lng,
      diet: body.diet,
      allergens: body.allergens,
      defaultBudget: body.default_budget,
    });
    res.json(await saveProfile(pool, currentUserId(res), profile));
  });

  return router;
}
