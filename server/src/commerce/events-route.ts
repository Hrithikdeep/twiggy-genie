// GET /api/events: one Server-Sent Events stream per open page, with live
// updates of the logged-in user's orders. Login by cookie (EventSource sends it).
//   event: order   data: { order }   a new state of one of the user's orders
//   event: ready   data: {}          the current state has been sent
//   ": ping"                         every 25 s, so proxies keep the line open
// An open stream does no database work: it only waits for published events.
import { Router } from "express";
import type pg from "pg";
import { currentUserId, requireUser } from "../auth/require-user.js";
import { HttpError } from "../http/errors.js";
import { trackStream } from "../http/live-streams.js";
import { type LiveOrder, listenerCount, subscribeToOrders } from "./order-events.js";
import { readOrder } from "./order-read.js";

const MAX_STREAMS_PER_USER = 5; // a few tabs is fine; more is a bug or abuse
const HEARTBEAT_MS = 25_000;

export type EventOptions = { heartbeatMs?: number; maxStreams?: number };

export function eventRoutes(pool: pg.Pool, options: EventOptions = {}): Router {
  const router = Router();
  const maxStreams = options.maxStreams ?? MAX_STREAMS_PER_USER;

  router.get("/events", requireUser(pool), async (_req, res) => {
    const userId = currentUserId(res);
    if (listenerCount(userId) >= maxStreams) {
      throw new HttpError(429, "Too many open pages. Close a tab and try again.", "TOO_MANY_STREAMS");
    }

    res.status(200).set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "X-Accel-Buffering": "no", // proxies: send each event right away
    });
    res.flushHeaders();
    trackStream(res); // a shutdown closes it first

    let open = true;
    const send = (order: LiveOrder) => {
      if (open) res.write(`event: order\ndata: ${JSON.stringify({ order })}\n\n`);
    };

    // Subscribe FIRST, then send the current state. A change that happens in
    // between still arrives (perhaps twice: the page ignores a repeat).
    const unsubscribe = subscribeToOrders(userId, send);
    const heartbeat = setInterval(() => res.write(": ping\n\n"), options.heartbeatMs ?? HEARTBEAT_MS);

    // The page closed or the network dropped: clean up everything.
    res.on("close", () => {
      open = false;
      clearInterval(heartbeat);
      unsubscribe();
    });

    try {
      // Active orders, and orders that finished in the last 30 minutes, so a
      // "Delivered" during a disconnect is not missed.
      const result = await pool.query<{ id: string }>(
        `SELECT o.id FROM orders o
         WHERE o.user_id = $1
           AND (o.status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY')
                OR EXISTS (SELECT 1 FROM order_status_history h
                           WHERE h.order_id = o.id AND h.status IN ('DELIVERED', 'CANCELLED')
                             AND h.changed_at > now() - interval '30 minutes'))
         ORDER BY o.created_at`,
        [userId],
      );
      for (const { id } of result.rows) {
        if (!open) return;
        send(await readOrder(pool, userId, id));
      }
      if (open) res.write("event: ready\ndata: {}\n\n");
    } catch {
      res.end(); // the page reconnects and gets the state again
    }
  });

  return router;
}
