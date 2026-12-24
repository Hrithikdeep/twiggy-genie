import type { RequestHandler } from "express";
import { HttpError } from "../http/errors.js";

// Allows at most `max` requests per IP address in each time window.
// Counts live in memory, so they reset when the server restarts. Good enough
// for one server; several servers would need a shared store.
export function rateLimit(options: { max: number; windowMs: number }): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();

  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip ?? "unknown";

    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + options.windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;

    // Forget old entries now and then, so the map does not grow forever.
    if (hits.size > 10_000) {
      for (const [ip, value] of hits) {
        if (value.resetAt <= now) hits.delete(ip);
      }
    }

    if (entry.count > options.max) {
      res.set("Retry-After", String(Math.ceil((entry.resetAt - now) / 1000)));
      throw new HttpError(429, "Too many requests. Please try again later.");
    }
    next();
  };
}
