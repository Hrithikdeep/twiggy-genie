// The /mcp endpoint. Stateless: every HTTP request gets a fresh McpServer for
// the user of that request's token. Serves 2025 and 2026 MCP clients.
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { RequestHandler } from "express";
import type pg from "pg";
import { checkMcpBearer, userIdFrom } from "./auth.js";
import { createMcpServer } from "./tools.js";
import type { SuggestOptions } from "../suggest/suggest.js";

export function mcpRoute(pool: pg.Pool, suggestOptions: SuggestOptions = {}): RequestHandler {
  // Runs once per request, with the authInfo that toNodeHandler took from req.auth.
  const handler = createMcpHandler(({ authInfo }) => createMcpServer(pool, userIdFrom(authInfo), suggestOptions));
  const node = toNodeHandler(handler);

  return async (req, res) => {
    const auth = await checkMcpBearer(pool, req, res);
    if (!auth) return; // the 401 was already sent
    // req.body: express.json() already read the body, so pass it on.
    await node(Object.assign(req, { auth }), res, req.body);
  };
}
