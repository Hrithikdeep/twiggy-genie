import type { Request, RequestHandler, Response } from "express";
import type pg from "pg";
import { HttpError } from "../http/errors.js";
import { findUserIdByToken } from "./tokens.js";

export const SESSION_COOKIE = "tg_session";

// Reads one cookie from the "Cookie" header ("a=1; tg_session=xyz").
// Our tokens are base64url, so they need no decoding.
export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=") || null;
  }
  return null;
}

// Only the "Authorization: Bearer <token>" header. /mcp uses just this.
export function readBearerToken(req: Request): string | null {
  const header = req.get("authorization");
  if (!header?.startsWith("Bearer ")) return null;
  return header.slice("Bearer ".length).trim() || null;
}

// The token comes from "Authorization: Bearer <token>" (Claude Desktop, Cursor,
// eval tests) or from the login cookie (the web app).
export function readToken(req: Request): string | null {
  if (req.get("authorization")?.startsWith("Bearer ")) {
    return readBearerToken(req);
  }
  return readCookie(req.get("cookie"), SESSION_COOKIE);
}

// The only way a route learns who the user is: from the token, never from the
// request body or URL. /mcp does the same check in mcp/auth.ts, without cookies.
export function requireUser(pool: pg.Pool): RequestHandler {
  return async (req, res, next) => {
    const token = readToken(req);
    const userId = token ? await findUserIdByToken(pool, token) : null;
    if (userId === null) {
      throw new HttpError(401, "Not logged in, or the token has expired");
    }
    res.locals.userId = userId;
    next();
  };
}

// Use inside a route that runs after requireUser.
export function currentUserId(res: Response): number {
  return res.locals.userId as number;
}
