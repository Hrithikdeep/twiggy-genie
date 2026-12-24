import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createPool } from "../src/db/pool.js";

describe("GET /health", () => {
  it("returns status ok", async () => {
    // A pool only connects on its first query. /health makes no query,
    // so this test needs no database.
    const unusedPool = createPool("postgres://localhost/unused");
    const response = await request(createApp(unusedPool)).get("/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
  });
});
