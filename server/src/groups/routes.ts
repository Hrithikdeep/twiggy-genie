// Group order routes. Thin: check who is asking, parse input with zod, call
// the service in groups.ts.
//   /api/groups/...  the host, logged in as usual (cookie or Bearer)
//   /api/join...     anyone with a link; the token is in the BODY, never in a
//                    path (paths can end up in server logs)
//   /api/guest/...   a friend who joined, by their own httpOnly cookie. It
//                    only ever leads to their member row in their one group.
import { type Request, type Response, Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { rateLimit } from "../auth/rate-limit.js";
import { currentUserId, readCookie, requireUser } from "../auth/require-user.js";
import { MAX_QUANTITY } from "../commerce/schemas.js";
import { DIETS } from "../guardrails/diet.js";
import { HttpError } from "../http/errors.js";
import { trackStream } from "../http/live-streams.js";
import { groupStreamCount, subscribeToGroup } from "./group-events.js";
import {
  type Actor,
  addGroupItem,
  assertHost,
  cancelGroup,
  currentGroup,
  guestMenu,
  guestView,
  hostMenu,
  hostView,
  joinGroup,
  LINK_HOURS,
  lookupLink,
  memberForCookie,
  newLink,
  placeGroupOrder,
  previewGroup,
  removeMember,
  restaurantChoices,
  setGroupItem,
  startGroup,
} from "./groups.js";

const GUEST_COOKIE = "tg_guest";
const FIFTEEN_MINUTES = 15 * 60 * 1000;

export type GroupOptions = {
  joinLimit?: number; // joins per IP per 15 minutes
  changeLimit?: number; // item changes per person per 15 minutes
  maxStreams?: number; // open live pages per person
  heartbeatMs?: number;
};

const guestCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/api/guest", // sent only to the friend routes
  maxAge: (LINK_HOURS + 9) * 60 * 60 * 1000, // the group's life, plus time to watch the delivery
};

const startSchema = z.object({ restaurant_id: z.string().max(10), name: z.string().max(100) }).strict();
const tokenSchema = z.object({ token: z.string().min(20).max(100) }).strict();
const joinSchema = z
  .object({
    token: z.string().min(20).max(100),
    name: z.string().max(100),
    diet: z.enum(DIETS),
    allergens: z.array(z.string().max(50)).max(20).default([]),
  })
  .strict();
const addSchema = z.object({ dish_id: z.string().max(10), quantity: z.number().int().min(1).max(MAX_QUANTITY).default(1) }).strict();
const quantitySchema = z.object({ quantity: z.number().int().min(0).max(MAX_QUANTITY) }).strict();
const placeSchema = z.object({ preview_id: z.string(), confirm_again: z.boolean().optional() }).strict();

// "12" -> 12. Anything else is simply not found.
function idParam(value: unknown, what: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, `No such ${what}.`, "NOT_FOUND");
  return id;
}

const memberOf = (res: Response) => res.locals.member as { id: number; group_id: string };

export function groupRoutes(pool: pg.Pool, options: GroupOptions = {}): Router {
  const router = Router();
  const auth = requireUser(pool);
  const maxStreams = options.maxStreams ?? 5;
  const heartbeatMs = options.heartbeatMs ?? 25_000;

  const joinLimit = rateLimit({ max: options.joinLimit ?? 20, windowMs: FIFTEEN_MINUTES });
  const lookupLimit = rateLimit({ max: 60, windowMs: FIFTEEN_MINUTES });
  const changeLimit = rateLimit({
    max: options.changeLimit ?? 60,
    windowMs: FIFTEEN_MINUTES,
    key: (_req, res) => (res.locals.member ? `guest-${memberOf(res).id}` : `host-${currentUserId(res)}`),
  });

  // A friend's cookie -> their member row. No row: never joined, or removed
  // by the host (the row is deleted, so the cookie stops working at once).
  async function requireGuest(req: Request, res: Response, next: () => void) {
    const secret = readCookie(req.get("cookie"), GUEST_COOKIE);
    if (!secret) throw new HttpError(401, "Join the group with its link first.", "NOT_JOINED");
    const member = await memberForCookie(pool, secret);
    if (!member) throw new HttpError(401, "You were removed from this group.", "GUEST_REMOVED");
    res.locals.member = member;
    next();
  }

  // One live stream: "changed" when the group changes (the page then fetches
  // its own view), "removed" when this person was removed. Limited per person,
  // cleaned up when the page closes.
  async function openStream(res: Response, groupId: string, memberId: number | null) {
    if (groupStreamCount(groupId, memberId) >= maxStreams) {
      throw new HttpError(429, "Too many open pages. Close a tab and try again.", "TOO_MANY_STREAMS");
    }
    res.status(200).set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    trackStream(res); // a shutdown closes it first

    let open = true;
    // Subscribe first, then send the current version: no change is missed.
    const unsubscribe = subscribeToGroup(groupId, {
      memberId,
      changed: (version) => {
        if (open) res.write(`event: changed\ndata: ${JSON.stringify({ version })}\n\n`);
      },
      removed: () => {
        if (!open) return;
        open = false;
        res.write("event: removed\ndata: {}\n\n");
        res.end(); // "close" then cleans up
      },
    });
    const heartbeat = setInterval(() => {
      if (open) res.write(": ping\n\n");
    }, heartbeatMs);
    res.on("close", () => {
      open = false;
      clearInterval(heartbeat);
      unsubscribe();
    });
    const now = await pool.query<{ version: number }>("SELECT version FROM group_orders WHERE id = $1", [groupId]);
    if (open) res.write(`event: changed\ndata: ${JSON.stringify({ version: now.rows[0].version })}\n\n`);
  }

  // ---------- Host ----------

  const host = (res: Response): Actor => ({ kind: "host", userId: currentUserId(res) });
  const groupId = (req: Request) => String(req.params.id);

  router.get("/groups/restaurants", auth, async (_req, res) => {
    res.json(await restaurantChoices(pool, currentUserId(res)));
  });

  router.post("/groups", auth, async (req, res) => {
    res.status(201).json(await startGroup(pool, currentUserId(res), startSchema.parse(req.body)));
  });

  router.get("/groups/current", auth, async (_req, res) => {
    res.json(await currentGroup(pool, currentUserId(res)));
  });

  router.get("/groups/:id", auth, async (req, res) => {
    await assertHost(pool, currentUserId(res), groupId(req));
    res.json(await hostView(pool, groupId(req)));
  });

  router.post("/groups/:id/link", auth, async (req, res) => {
    res.json(await newLink(pool, currentUserId(res), groupId(req)));
  });

  router.get("/groups/:id/menu", auth, async (req, res) => {
    res.json(await hostMenu(pool, currentUserId(res), groupId(req)));
  });

  router.post("/groups/:id/items", auth, changeLimit, async (req, res) => {
    await addGroupItem(pool, host(res), groupId(req), addSchema.parse(req.body));
    res.json(await hostView(pool, groupId(req)));
  });

  router.patch("/groups/:id/items/:itemId", auth, changeLimit, async (req, res) => {
    const { quantity } = quantitySchema.parse(req.body);
    await setGroupItem(pool, host(res), groupId(req), idParam(req.params.itemId, "item"), quantity);
    res.json(await hostView(pool, groupId(req)));
  });

  router.delete("/groups/:id/members/:memberId", auth, async (req, res) => {
    res.json(await removeMember(pool, currentUserId(res), groupId(req), idParam(req.params.memberId, "person")));
  });

  router.post("/groups/:id/preview", auth, async (req, res) => {
    res.status(201).json(await previewGroup(pool, currentUserId(res), groupId(req)));
  });

  router.post("/groups/:id/order", auth, async (req, res) => {
    res.status(201).json(await placeGroupOrder(pool, currentUserId(res), groupId(req), placeSchema.parse(req.body)));
  });

  router.post("/groups/:id/cancel", auth, async (req, res) => {
    res.json(await cancelGroup(pool, currentUserId(res), groupId(req)));
  });

  router.get("/groups/:id/events", auth, async (req, res) => {
    await assertHost(pool, currentUserId(res), groupId(req));
    await openStream(res, groupId(req), null);
  });

  // ---------- Joining (token in the body) ----------

  router.post("/join/lookup", lookupLimit, async (req, res) => {
    res.json(await lookupLink(pool, tokenSchema.parse(req.body).token));
  });

  router.post("/join", joinLimit, async (req, res) => {
    const joined = await joinGroup(pool, joinSchema.parse(req.body));
    res.cookie(GUEST_COOKIE, joined.secret, guestCookieOptions);
    res.status(201).json({ group_id: joined.group_id, member_id: joined.member_id });
  });

  // ---------- A friend who joined ----------

  router.get("/guest/state", requireGuest, async (_req, res) => {
    res.json(await guestView(pool, memberOf(res).id));
  });

  router.get("/guest/menu", requireGuest, async (_req, res) => {
    res.json(await guestMenu(pool, memberOf(res).id));
  });

  router.post("/guest/items", requireGuest, changeLimit, async (req, res) => {
    const member = memberOf(res);
    await addGroupItem(pool, { kind: "guest", memberId: member.id }, member.group_id, addSchema.parse(req.body));
    res.json(await guestView(pool, member.id));
  });

  router.patch("/guest/items/:itemId", requireGuest, changeLimit, async (req, res) => {
    const member = memberOf(res);
    const { quantity } = quantitySchema.parse(req.body);
    await setGroupItem(pool, { kind: "guest", memberId: member.id }, member.group_id, idParam(req.params.itemId, "item"), quantity);
    res.json(await guestView(pool, member.id));
  });

  router.get("/guest/events", requireGuest, async (_req, res) => {
    const member = memberOf(res);
    await openStream(res, member.group_id, member.id);
  });

  return router;
}
