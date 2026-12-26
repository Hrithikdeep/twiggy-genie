// Basic security headers on every response, without a new package.
// Checked against what the app really does:
// - SSE (/api/events, chat, groups) and /mcp are same-origin fetches: connect-src 'self'.
// - Sarvam audio is played from a blob: URL made in the page: media-src 'self' blob:.
// - Sarvam and Open-Meteo are called by the SERVER, never by the browser.
// - The microphone is used by voice input on this site only.
import type { RequestHandler } from "express";

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export function securityHeaders(production: boolean): RequestHandler {
  return (_req, res, next) => {
    res.set({
      "Content-Security-Policy": CONTENT_SECURITY_POLICY,
      "X-Content-Type-Options": "nosniff", // never guess a file's type
      "Referrer-Policy": "no-referrer", // no URL of ours goes to other sites
      "X-Frame-Options": "DENY", // no one can put the app in a frame (older browsers)
      "Permissions-Policy": "microphone=(self), camera=(), geolocation=()",
      "Cross-Origin-Opener-Policy": "same-origin",
    });
    // HTTPS only, for a year. Only in production: localhost has no HTTPS.
    if (production) res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    next();
  };
}
