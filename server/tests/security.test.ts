// Security headers on every kind of response, and closing live streams on shutdown.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { closeAllStreams, openStreamCount } from "../src/http/live-streams.js";
import { CONTENT_SECURITY_POLICY } from "../src/http/security-headers.js";
import { newUser } from "./commerce-helpers.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  pool = await prepareTestDatabase();
  app = createApp(pool);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);

afterAll(async () => {
  await new Promise((resolve) => server?.close(resolve));
  await pool?.end();
});

function expectHeaders(headers: Record<string, string>) {
  expect(headers["content-security-policy"]).toBe(CONTENT_SECURITY_POLICY);
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["referrer-policy"]).toBe("no-referrer");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["permissions-policy"]).toContain("microphone=(self)");
}

describe("security headers", () => {
  it("are on JSON, errors, /mcp and live streams, and leave each one working", async () => {
    expectHeaders((await request(app).get("/health")).headers);
    const missing = await request(app).get("/api/nothing-here");
    expect(missing.status).toBe(404);
    expectHeaders(missing.headers);

    const mcp = await request(app).post("/mcp").send({});
    expect(mcp.status).toBe(401); // still asks for the bearer token
    expectHeaders(mcp.headers);

    const token = await newUser(app, { diet: "veg", city: "Bengaluru" });
    const abort = new AbortController();
    const stream = await fetch(`${baseUrl}/api/events`, { headers: { authorization: `Bearer ${token}` }, signal: abort.signal });
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    expect(stream.headers.get("content-security-policy")).toBe(CONTENT_SECURITY_POLICY);
    abort.abort();
  });

  it("the policy allows what the app needs: same-origin calls and blob: audio, nothing from other sites", () => {
    expect(CONTENT_SECURITY_POLICY).toContain("connect-src 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("media-src 'self' blob:");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
    expect(CONTENT_SECURITY_POLICY).not.toContain("unsafe");
    expect(CONTENT_SECURITY_POLICY).not.toContain("http");
  });

  it("HSTS only in production (localhost has no HTTPS)", async () => {
    expect((await request(app).get("/health")).headers["strict-transport-security"]).toBeUndefined();
    const before = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const production = createApp(pool);
      expect((await request(production).get("/health")).headers["strict-transport-security"]).toContain("max-age=31536000");
    } finally {
      process.env.NODE_ENV = before;
    }
  });
});

describe("shutdown", () => {
  it("closeAllStreams ends every open live stream", async () => {
    const token = await newUser(app, { diet: "veg", city: "Bengaluru" });
    const responses = await Promise.all(
      [1, 2].map(() => fetch(`${baseUrl}/api/events`, { headers: { authorization: `Bearer ${token}` } })),
    );
    const until = Date.now() + 5000;
    while (openStreamCount() < 2 && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    expect(openStreamCount()).toBe(2);

    expect(closeAllStreams()).toBe(2);
    for (const response of responses) await response.text(); // resolves only when the stream has ended
    while (openStreamCount() > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    expect(openStreamCount()).toBe(0);
  });
});
