import path from "node:path";
import express from "express";
import type pg from "pg";
import { authRoutes } from "./auth/routes.js";
import { type EventOptions, eventRoutes } from "./commerce/events-route.js";
import { commerceRoutes } from "./commerce/routes.js";
import { evalRoutes } from "./eval/routes.js";
import { chatRoutes, type GenieOptions } from "./genie/routes.js";
import { errorHandler, HttpError } from "./http/errors.js";
import { securityHeaders } from "./http/security-headers.js";
import { mcpRoute } from "./mcp/index.js";
import { profileRoutes } from "./profile/routes.js";
import type { SuggestOptions } from "./suggest/suggest.js";
import { suggestRoutes } from "./suggest/routes.js";
import { type GroupOptions, groupRoutes } from "./groups/routes.js";
import { usualRoutes } from "./usual/routes.js";
import { type VoiceOptions, voiceRoutes } from "./voice/routes.js";

// The React build lives here after "npm run build".
// "npm start" runs from the project root, so this path is relative to the root.
const webBuildDir = path.resolve("dist/web");

type AppOptions = {
  // Max signups and max logins per IP per 15 minutes. Tests raise it.
  authRateLimit?: number;
  // Max demo users per IP per 15 minutes (default 20).
  demoRateLimit?: number;
  // Model, /mcp address and rate limit for Genie. Tests pass a mock model.
  genie?: GenieOptions;
  // Text-to-speech provider, timeout and rate limit. Tests pass a fake provider.
  voice?: VoiceOptions;
  // Clock and weather for suggestions (REST and MCP). Tests pass fixed ones.
  suggest?: SuggestOptions;
  // Live order events: heartbeat and the open-stream limit. Tests make them small.
  events?: EventOptions;
  // Group orders: rate limits and live streams. Tests make them small.
  groups?: GroupOptions;
};

// createApp builds the Express app without starting it.
// index.ts starts it with the main database; tests pass the test database.
export function createApp(pool: pg.Pool, options: AppOptions = {}) {
  const app = express();

  // On Render, a proxy sits in front of the app. Trusting one proxy makes
  // req.ip the real user's IP, so each user gets their own rate limit.
  if (process.env.NODE_ENV === "production") {
    app.set("trust proxy", 1);
  }

  // First, so every response has them (pages, JSON, streams, errors).
  app.use(securityHeaders(process.env.NODE_ENV === "production"));

  // Reads JSON request bodies into req.body. Small limit: our bodies are tiny.
  app.use(express.json({ limit: "20kb" }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.use("/api", authRoutes(pool, options.authRateLimit ?? 10, options.demoRateLimit));
  app.use("/api", profileRoutes(pool));
  app.use("/api", evalRoutes(pool));
  app.use("/api", commerceRoutes(pool));
  app.use("/api", eventRoutes(pool, options.events));
  app.use("/api", chatRoutes(pool, options.genie));
  app.use("/api", voiceRoutes(pool, options.voice));
  app.use("/api", suggestRoutes(pool, options.suggest));
  app.use("/api", usualRoutes(pool));
  app.use("/api", groupRoutes(pool, options.groups));

  // MCP for AI assistants (Claude Desktop, Cursor...). Bearer token only.
  app.all("/mcp", mcpRoute(pool, options.suggest));

  // Any other /api path: JSON 404 instead of the React page.
  app.use("/api", () => {
    throw new HttpError(404, "Not found");
  });

  // Serves index.html and the JS/CSS files made by Vite.
  app.use(express.static(webBuildDir));

  // Must be last: turns every error into clean JSON.
  app.use(errorHandler);

  return app;
}
