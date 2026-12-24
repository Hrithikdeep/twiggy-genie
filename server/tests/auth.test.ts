import { createHash } from "node:crypto";
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
let app: ReturnType<typeof createApp>;

const PASSWORD = "correct-horse-42";

beforeAll(async () => {
  pool = await prepareTestDatabase();
  // High limit: this file signs up and logs in many times from one IP.
  app = createApp(pool, { authRateLimit: 1000 });
}, 120_000);

afterAll(async () => {
  await pool?.end();
});

// request.agent keeps cookies between calls, like a browser.
async function signup(email: string) {
  const agent = request.agent(app);
  const response = await agent.post("/api/auth/signup").send({ email, password: PASSWORD });
  return { agent, response };
}

describe("signup", () => {
  it("creates a user and logs them in with a safe cookie", async () => {
    const { agent, response } = await signup("Asha@Example.com");

    expect(response.status).toBe(201);
    expect(response.body.user.email).toBe("asha@example.com");

    const cookie = response.headers["set-cookie"][0];
    expect(cookie).toMatch(/^tg_session=/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).not.toContain("Secure"); // only in production

    expect((await agent.get("/api/profile")).status).toBe(200);
  });

  it("rejects a duplicate email, in any letter case", async () => {
    await signup("dup@example.com");
    const { response } = await signup("DUP@example.com");

    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error: "An account with this email already exists" });
  });

  it("rejects a short password with a clean JSON error", async () => {
    const response = await request(app).post("/api/auth/signup").send({ email: "short@example.com", password: "123" });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("Invalid request body");
    expect(response.body.issues[0].path).toBe("password");
  });
});

describe("login", () => {
  it("logs in with the right password", async () => {
    await signup("login@example.com");
    const agent = request.agent(app);
    const response = await agent.post("/api/auth/login").send({ email: "LOGIN@example.com", password: PASSWORD });

    expect(response.status).toBe(200);
    expect(response.body.user.email).toBe("login@example.com");
    expect((await agent.get("/api/profile")).status).toBe(200);
  });

  it("gives the same error for a wrong password and an unknown email", async () => {
    await signup("same-error@example.com");
    const wrongPassword = await request(app)
      .post("/api/auth/login")
      .send({ email: "same-error@example.com", password: "wrong-password" });
    const unknownEmail = await request(app)
      .post("/api/auth/login")
      .send({ email: "nobody@example.com", password: "wrong-password" });

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body).toEqual({ error: "Invalid email or password" });
    expect(unknownEmail.body).toEqual(wrongPassword.body);
    expect(wrongPassword.headers["set-cookie"]).toBeUndefined();
  });

  it("stops after too many attempts from one IP", async () => {
    const strictApp = createApp(pool); // default limit: 10 per 15 minutes
    for (let i = 0; i < 10; i++) {
      const response = await request(strictApp)
        .post("/api/auth/login")
        .send({ email: "nobody@example.com", password: "wrong-password" });
      expect(response.status).toBe(401);
    }
    const blocked = await request(strictApp)
      .post("/api/auth/login")
      .send({ email: "nobody@example.com", password: "wrong-password" });

    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: "Too many requests. Please try again later." });
  });
});

describe("logout", () => {
  it("ends the session and deletes the token", async () => {
    const { agent } = await signup("logout@example.com");
    const before = await pool.query("SELECT count(*)::int AS n FROM access_tokens");

    const response = await agent.post("/api/auth/logout");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true });

    const after = await pool.query("SELECT count(*)::int AS n FROM access_tokens");
    expect(after.rows[0].n).toBe(before.rows[0].n - 1);
    expect((await agent.get("/api/profile")).status).toBe(401);
  });
});

describe("tokens", () => {
  it("needs a logged-in user", async () => {
    const response = await request(app).post("/api/tokens");
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: "Not logged in, or the token has expired" });
  });

  it("creates a Bearer token that works, until it expires", async () => {
    const { agent } = await signup("tokens@example.com");
    const created = await agent.post("/api/tokens");
    expect(created.status).toBe(201);
    const token: string = created.body.token;

    const ok = await request(app).get("/api/profile").set("Authorization", `Bearer ${token}`);
    expect(ok.status).toBe(200);
    expect(ok.body.email).toBe("tokens@example.com");

    // Make the token expire one minute ago.
    const tokenHash = createHash("sha256").update(token).digest("hex");
    await pool.query("UPDATE access_tokens SET expires_at = now() - interval '1 minute' WHERE token_hash = $1", [
      tokenHash,
    ]);

    const expired = await request(app).get("/api/profile").set("Authorization", `Bearer ${token}`);
    expect(expired.status).toBe(401);
  });

  it("rejects a made-up token", async () => {
    const response = await request(app).get("/api/profile").set("Authorization", "Bearer not-a-real-token");
    expect(response.status).toBe(401);
  });
});

describe("secrets in the database", () => {
  it("never stores the raw password or the raw token", async () => {
    const { agent } = await signup("secrets@example.com");
    const { token } = (await agent.post("/api/tokens")).body;

    const user = await pool.query("SELECT * FROM users WHERE email = 'secrets@example.com'");
    expect(JSON.stringify(user.rows)).not.toContain(PASSWORD);
    expect(user.rows[0].password_hash).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);

    const tokens = await pool.query("SELECT * FROM access_tokens");
    expect(JSON.stringify(tokens.rows)).not.toContain(token);
    const tokenHash = createHash("sha256").update(token).digest("hex");
    expect(tokens.rows.some((row) => row.token_hash === tokenHash)).toBe(true);
  });
});

describe("error responses", () => {
  it("returns a clean 400 for a broken JSON body", async () => {
    const response = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send('{"email": "a@b.com", "password": ');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "Request body is not valid JSON" });
    expect(response.text).not.toContain("at "); // no stack trace
  });

  it("returns JSON 404 for an unknown API path", async () => {
    const response = await request(app).get("/api/does-not-exist");
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "Not found" });
  });
});
