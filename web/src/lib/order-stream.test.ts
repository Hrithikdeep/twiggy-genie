// The page's live order stream with a fake EventSource and fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Order, OrderStatus } from "../api.js";
import { createOrderStream, type EventSourceLike, FALLBACK_POLL_MS } from "./order-stream.js";

// ---------- Fakes ----------

class FakeSource implements EventSourceLike {
  listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  closed = false;
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data?: unknown) {
    for (const listener of this.listeners.get(type) ?? []) listener({ data: JSON.stringify(data) } as MessageEvent);
  }
}

function order(id: string, statuses: OrderStatus[]): Order {
  return {
    id,
    status: statuses.at(-1)!,
    can_cancel: false,
    restaurant: { id: "R085", name: "Sweet Corner 85" },
    items: [],
    total: 272,
    delivery_address: "Demo address",
    eta_minutes: 17,
    created_at: "2026-12-26T13:00:00Z",
    estimated_delivery_at: "2026-12-26T13:17:00Z",
    history: statuses.map((status) => ({ status, changed_at: "2026-12-26T13:00:00Z" })),
  };
}

function setup(fetchOrder = vi.fn(async (id: string) => order(id, ["PLACED", "ACCEPTED"]))) {
  const sources: FakeSource[] = [];
  const stream = createOrderStream({
    openEventSource: (url) => {
      expect(url).toBe("/api/events");
      const source = new FakeSource();
      sources.push(source);
      return source;
    },
    fetchOrder,
  });
  return { stream, sources, fetchOrder, latest: () => sources.at(-1)! };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

// ---------- Tests ----------

describe("createOrderStream", () => {
  it("opens one stream for many listeners, and closes it with the last one", () => {
    const { stream, sources } = setup();
    const stopA = stream.subscribe(() => {});
    const stopB = stream.subscribe(() => {});
    expect(sources).toHaveLength(1);
    stopA();
    expect(sources[0].closed).toBe(false);
    stopB();
    expect(sources[0].closed).toBe(true);
  });

  it("passes on order events, and an old copy never wins over a newer one", () => {
    const { stream, latest } = setup();
    const seen: string[] = [];
    stream.subscribe((o) => seen.push(o.status));
    latest().emit("order", { order: order("o1", ["PLACED", "ACCEPTED", "PREPARING"]) });
    latest().emit("order", { order: order("o1", ["PLACED", "ACCEPTED"]) }); // a late repeat
    expect(seen).toEqual(["PREPARING", "PREPARING"]);
  });

  it("reconnects after 1, 2, 4, 8, 16, then 30 seconds, and starts again at 1 after it opens", () => {
    const { stream, sources, latest } = setup();
    stream.subscribe(() => {});
    const waits: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      const before = sources.length;
      latest().emit("error");
      let waited = 0;
      while (sources.length === before) {
        vi.advanceTimersByTime(1000);
        waited += 1000;
      }
      waits.push(waited / 1000);
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 30, 30]);

    latest().emit("open");
    const before = sources.length;
    latest().emit("error");
    vi.advanceTimersByTime(1000);
    expect(sources.length).toBe(before + 1);
  });

  it("while broken, asks every 15 s about unfinished orders, and stops once the stream is back", async () => {
    const { stream, latest, fetchOrder } = setup();
    const seen: string[] = [];
    stream.subscribe((o) => seen.push(`${o.id}:${o.status}`));
    stream.watch(order("active", ["PLACED"]));
    stream.watch(order("done", ["PLACED", "DELIVERED"]));

    latest().emit("error");
    vi.advanceTimersByTime(FALLBACK_POLL_MS - 1);
    expect(fetchOrder).not.toHaveBeenCalled(); // reconnecting is not asking
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchOrder.mock.calls).toEqual([["active"]]); // never the delivered one
    expect(seen).toEqual(["active:ACCEPTED"]);

    latest().emit("open"); // back: no more asking
    await vi.advanceTimersByTimeAsync(FALLBACK_POLL_MS * 3);
    expect(fetchOrder).toHaveBeenCalledTimes(1);
  });

  it("an idle page (no unfinished order) never asks the server, even while broken", async () => {
    const { stream, latest, fetchOrder } = setup();
    stream.subscribe(() => {});
    stream.watch(order("done", ["PLACED", "CANCELLED"]));
    latest().emit("error");
    await vi.advanceTimersByTimeAsync(FALLBACK_POLL_MS * 10);
    expect(fetchOrder).not.toHaveBeenCalled();
  });

  it("after the last listener leaves: no reconnect, no asking", async () => {
    const { stream, sources, latest, fetchOrder } = setup();
    const stop = stream.subscribe(() => {});
    stream.watch(order("active", ["PLACED"]));
    latest().emit("error");
    stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sources).toHaveLength(1);
    expect(fetchOrder).not.toHaveBeenCalled();
  });
});
