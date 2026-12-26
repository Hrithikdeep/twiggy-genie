// Live order events: GET /api/events over a real HTTP server, and the
// in-process hub. Runs on the test database.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { findUserIdByToken } from "../src/auth/tokens.js";
import { listenerCount, type LiveOrder, subscribeToOrders } from "../src/commerce/order-events.js";
import { runSimulatorNow, stopSimulator } from "../src/commerce/simulator.js";
import { apiClient, newUser, shiftOrderBack } from "./commerce-helpers.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
let api: ReturnType<typeof apiClient>;
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  pool = await prepareTestDatabase();
  app = createApp(pool, { events: { heartbeatMs: 100, maxStreams: 2 } });
  api = apiClient(app);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);

afterAll(async () => {
  stopSimulator();
  await new Promise((resolve) => server?.close(resolve));
  await pool?.end();
});

// ---------- Helpers ----------

type SseEvent = { event: string; data: any };

// Opens GET /api/events and collects what arrives.
async function openStream(token: string) {
  const abort = new AbortController();
  const response = await fetch(`${baseUrl}/api/events`, { headers: { authorization: `Bearer ${token}` }, signal: abort.signal });
  const events: SseEvent[] = [];
  let raw = "";
  if (response.ok) {
    void (async () => {
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          raw += decoder.decode(value, { stream: true });
          const blocks = raw.split("\n\n");
          raw = blocks.pop() ?? "";
          for (const block of blocks) {
            if (block.startsWith(":")) events.push({ event: "ping", data: null });
            else {
              const event = block.match(/^event: (.*)$/m)?.[1] ?? "";
              const data = JSON.parse(block.match(/^data: (.*)$/m)?.[1] ?? "null");
              events.push({ event, data });
            }
          }
        }
      } catch {
        // aborted
      }
    })();
  }
  const waitFor = async (test: () => boolean, ms = 5000) => {
    const end = Date.now() + ms;
    while (!test()) {
      if (Date.now() > end) throw new Error(`timed out; got ${JSON.stringify(events.map((e) => e.event))}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  const orders = () => events.filter((e) => e.event === "order").map((e) => e.data.order as LiveOrder);
  return { response, events, orders, waitFor, close: () => abort.abort() };
}

async function user() {
  const token = await newUser(app, { diet: "nonveg", city: "Bengaluru" });
  return { token, userId: (await findUserIdByToken(pool, token))! };
}

// Places one order of 1 x D0001 (Bengaluru) and returns its id.
async function placeOrder(token: string): Promise<string> {
  await api.call("delete", "/api/cart", token);
  await api.call("post", "/api/cart/items", token, { dish_id: "D0001", quantity: 1 });
  const preview = await api.call("post", "/api/orders/preview", token);
  const placed = await api.call("post", "/api/orders", token, { preview_id: preview.body.preview_id });
  expect(placed.status).toBe(201);
  return placed.body.id;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- Tests ----------

describe("GET /api/events", () => {
  it("needs a login", async () => {
    const response = await fetch(`${baseUrl}/api/events`);
    expect(response.status).toBe(401);
  });

  it("first sends the current state of the user's active orders, then ready", async () => {
    const a = await user();
    const b = await user();
    const mine = await placeOrder(a.token);
    await placeOrder(b.token); // someone else's order: never sent to a

    const stream = await openStream(a.token);
    expect(stream.response.headers.get("content-type")).toContain("text/event-stream");
    await stream.waitFor(() => stream.events.some((e) => e.event === "ready"));
    expect(stream.orders().map((o) => o.id)).toEqual([mine]);
    expect(stream.orders()[0]).toMatchObject({ status: "PLACED", restaurant: { id: "R001" } });
    stream.close();
  });

  it("subscribes BEFORE it reads the current state, so no change in between is missed", async () => {
    const a = await user();
    let listenersWhenStateWasRead = -1;
    const realQuery = pool.query.bind(pool) as (...args: unknown[]) => unknown;
    // Notes how many listeners the user has when the state query runs.
    const spy = vi.spyOn(pool, "query").mockImplementation(((...args: unknown[]) => {
      if (typeof args[0] === "string" && args[0].includes("FROM orders o") && args[0].includes("EXISTS")) {
        listenersWhenStateWasRead = listenerCount(a.userId);
      }
      return realQuery(...args);
    }) as never);
    try {
      const stream = await openStream(a.token);
      await stream.waitFor(() => stream.events.some((e) => e.event === "ready"));
      expect(listenersWhenStateWasRead).toBe(1);
      stream.close();
    } finally {
      spy.mockRestore();
    }
  });

  it("sends a cancel only to that user, exactly once", async () => {
    const a = await user();
    const b = await user();
    const orderId = await placeOrder(a.token);
    const streamA = await openStream(a.token);
    const streamB = await openStream(b.token);
    await streamA.waitFor(() => streamA.events.some((e) => e.event === "ready"));
    await streamB.waitFor(() => streamB.events.some((e) => e.event === "ready"));

    expect((await api.call("post", `/api/orders/${orderId}/cancel`, a.token)).status).toBe(200);
    await streamA.waitFor(() => streamA.orders().some((o) => o.status === "CANCELLED"));
    await sleep(200);
    expect(streamA.orders().filter((o) => o.status === "CANCELLED")).toHaveLength(1);
    expect(streamB.orders()).toEqual([]);
    streamA.close();
    streamB.close();
  });

  it("the simulator's update arrives once, with the newest status", async () => {
    const a = await user();
    const orderId = await placeOrder(a.token);
    const stream = await openStream(a.token);
    await stream.waitFor(() => stream.events.some((e) => e.event === "ready"));

    await shiftOrderBack(pool, orderId, 250); // ACCEPTED, PREPARING and OUT_FOR_DELIVERY are now due
    await runSimulatorNow(pool);
    await stream.waitFor(() => stream.orders().some((o) => o.status === "OUT_FOR_DELIVERY"));
    await sleep(200);
    const updates = stream.orders().filter((o) => o.status !== "PLACED");
    expect(updates.map((o) => o.status)).toEqual(["OUT_FOR_DELIVERY"]);
    expect(updates[0].history.map((h) => h.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"]);
    stream.close();
  });

  it("sends a ping, and an idle stream never queries the database", async () => {
    const a = await user();
    const stream = await openStream(a.token);
    await stream.waitFor(() => stream.events.some((e) => e.event === "ready"));
    const spy = vi.spyOn(pool, "query");
    try {
      await stream.waitFor(() => stream.events.filter((e) => e.event === "ping").length >= 3);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      stream.close();
    }
  });

  it("cleans up when the page goes away, and limits open streams per user", async () => {
    const a = await user();
    const one = await openStream(a.token);
    const two = await openStream(a.token);
    await one.waitFor(() => one.events.some((e) => e.event === "ready"));
    await two.waitFor(() => two.events.some((e) => e.event === "ready"));
    expect(listenerCount(a.userId)).toBe(2);

    const three = await openStream(a.token); // the test app allows 2
    expect(three.response.status).toBe(429);
    expect((await three.response.json()).code).toBe("TOO_MANY_STREAMS");

    one.close();
    await two.waitFor(() => listenerCount(a.userId) === 1);
    const again = await openStream(a.token);
    expect(again.response.status).toBe(200);
    again.close();
    two.close();
    await two.waitFor(() => listenerCount(a.userId) === 0);
  });
});

describe("the order event hub", () => {
  it("publishes only after the commit: a listener already sees the new status in the database", async () => {
    const a = await user();
    const orderId = await placeOrder(a.token);
    const checks: Promise<{ sent: string; inDatabase: string }>[] = [];
    const stop = subscribeToOrders(a.userId, (order) => {
      // Another connection: it sees only committed data.
      checks.push(
        pool
          .query<{ status: string }>("SELECT status FROM orders WHERE id = $1", [order.id])
          .then((r) => ({ sent: order.status, inDatabase: r.rows[0].status })),
      );
    });
    try {
      await shiftOrderBack(pool, orderId, 40); // ACCEPTED is due
      await runSimulatorNow(pool);
      await api.call("post", `/api/orders/${orderId}/cancel`, a.token);
      const seen = await Promise.all(checks);
      expect(seen.map((s) => s.sent)).toEqual(["ACCEPTED", "CANCELLED"]);
      for (const s of seen) expect(s.inDatabase).toBe(s.sent);
    } finally {
      stop();
    }
  });

  it("nobody listening: no event and no read", async () => {
    const a = await user();
    expect(listenerCount(a.userId)).toBe(0);
    const stop = subscribeToOrders(a.userId, () => {});
    expect(listenerCount(a.userId)).toBe(1);
    stop();
    expect(listenerCount(a.userId)).toBe(0);
  });
});
