// Who is calling /mcp? Only "Authorization: Bearer <token>" counts, never the
// login cookie, and never a user id sent in a tool call.
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { Request, Response } from "express";
import type pg from "pg";
import { readBearerToken } from "../auth/require-user.js";
import { findUserIdByToken } from "../auth/tokens.js";

// Checks the bearer token. Returns the auth info for the MCP handler, or
// sends a 401 (with the WWW-Authenticate header MCP clients look for) and returns null.
export async function checkMcpBearer(pool: pg.Pool, req: Request, res: Response): Promise<AuthInfo | null> {
  const token = readBearerToken(req);
  const userId = token ? await findUserIdByToken(pool, token) : null;

  if (token === null || userId === null) {
    // No token: just "Bearer". A token we don't accept: also say why (RFC 6750).
    const challenge = token === null ? 'Bearer realm="twiggy-genie"' : 'Bearer realm="twiggy-genie", error="invalid_token"';
    res
      .status(401)
      .set("WWW-Authenticate", challenge)
      .json({ error: "Missing, invalid or expired token. Send Authorization: Bearer <token>.", code: "UNAUTHORIZED" });
    return null;
  }

  return { token, clientId: `user-${userId}`, scopes: [], extra: { userId } };
}

// Reads the user id back inside the MCP server. The id was put there by
// checkMcpBearer above, so it always comes from the token.
export function userIdFrom(authInfo: AuthInfo | undefined): number {
  const userId = authInfo?.extra?.userId;
  if (typeof userId !== "number") {
    throw new Error("MCP request without a checked user"); // a bug, not a user mistake
  }
  return userId;
}
