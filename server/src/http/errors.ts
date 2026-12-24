import type { ErrorRequestHandler } from "express";
import { z } from "zod";
import { safeErrorMessage } from "../db/pool.js";

// Throw this from any route or service to send a clean JSON error.
// code is an optional machine-readable name (like "PREVIEW_EXPIRED") that
// apps and AI agents can check instead of reading the message.
// details are extra fields added to the JSON (like the total or the reasons).
export class HttpError extends Error {
  status: number;
  code?: string;
  details?: Record<string, unknown>;

  constructor(status: number, message: string, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// The last middleware in the app. Every thrown error ends up here and becomes
// clean JSON. Stack traces are never sent to the client.
export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof HttpError) {
    res.status(error.status).json({
      ...error.details,
      error: error.message,
      ...(error.code ? { code: error.code } : {}),
    });
    return;
  }

  // A request body did not match its zod schema.
  if (error instanceof z.ZodError) {
    res.status(400).json({
      error: "Invalid request body",
      issues: error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
      })),
    });
    return;
  }

  // express.json() sets these "type" values for broken or too large bodies.
  if (error?.type === "entity.parse.failed") {
    res.status(400).json({ error: "Request body is not valid JSON" });
    return;
  }
  if (error?.type === "entity.too.large") {
    res.status(413).json({ error: "Request body is too large" });
    return;
  }

  // Anything else is a bug on our side. Log a safe message, send a generic one.
  console.error(safeErrorMessage(error));
  res.status(500).json({ error: "Internal server error" });
};
