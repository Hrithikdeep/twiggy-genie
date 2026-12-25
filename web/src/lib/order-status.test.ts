import { describe, expect, it } from "vitest";
import { ApiError, friendlyMessage, type Order, type OrderStatus } from "../api.js";
import { isFinal, newerOrder, orderProgress, orderTimeFact, statusWord } from "./order-status.js";

const at = (minute: number) => `2026-12-25T13:${String(minute).padStart(2, "0")}:00Z`;

function order(status: OrderStatus, steps: [OrderStatus, number][]): Order {
  return {
    id: "order-1",
    status,
    can_cancel: status === "PLACED" || status === "ACCEPTED",
    restaurant: { id: "R085", name: "Sweet Corner 85" },
    items: [],
    total: 272,
    delivery_address: "Demo address",
    eta_minutes: 17,
    created_at: at(0),
    estimated_delivery_at: at(17),
    history: steps.map(([step, minute]) => ({ status: step, changed_at: at(minute) })),
  };
}

const placed = order("PLACED", [["PLACED", 0]]);
const cancelled = order("CANCELLED", [
  ["PLACED", 0],
  ["CANCELLED", 1],
]);

describe("newerOrder (bug 1: an old copy must never bring back Cancel)", () => {
  it("keeps CANCELLED when a poll that started before the cancel answers late with PLACED", () => {
    expect(newerOrder(cancelled, placed)).toBe(cancelled);
    expect(newerOrder(cancelled, placed).can_cancel).toBe(false);
  });

  it("after a refresh: the copy saved in the chat says PLACED, the fresh one says CANCELLED", () => {
    expect(newerOrder(placed, cancelled)).toBe(cancelled);
  });

  it("takes the fresh copy on a tie", () => {
    const fresh = { ...placed };
    expect(newerOrder(placed, fresh)).toBe(fresh);
  });
});

describe("statusWord (bug 3: no raw statuses)", () => {
  it("has plain words for every status, and never shows a code", () => {
    const statuses: OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"];
    expect(statuses.map(statusWord)).toEqual(["Placed", "Accepted", "Preparing", "On the way", "Delivered", "Cancelled"]);
    expect(statusWord("SOMETHING_NEW")).toBe("Updating");
  });

  it("CANNOT_CANCEL from the server becomes plain words", () => {
    const error = new ApiError(409, "This order is CANCELLED and can no longer be cancelled.", "CANNOT_CANCEL");
    expect(friendlyMessage(error)).toBe("This order can no longer be cancelled.");
  });

  it("only delivered and cancelled are final", () => {
    expect(isFinal("DELIVERED")).toBe(true);
    expect(isFinal("CANCELLED")).toBe(true);
    expect(isFinal("OUT_FOR_DELIVERY")).toBe(false);
  });
});

describe("orderProgress", () => {
  it("shows all five steps with times for the steps reached", () => {
    const preparing = order("PREPARING", [
      ["PLACED", 0],
      ["ACCEPTED", 1],
      ["PREPARING", 3],
    ]);
    expect(orderProgress(preparing).map((step) => [step.label, step.state, step.time])).toEqual([
      ["Placed", "done", at(0)],
      ["Accepted", "done", at(1)],
      ["Preparing", "current", at(3)],
      ["On the way", "pending", null],
      ["Delivered", "pending", null],
    ]);
  });

  it("a delivered order has every step done, none still current", () => {
    const delivered = order("DELIVERED", [
      ["PLACED", 0],
      ["ACCEPTED", 1],
      ["PREPARING", 2],
      ["OUT_FOR_DELIVERY", 9],
      ["DELIVERED", 15],
    ]);
    expect(orderProgress(delivered).map((step) => step.state)).toEqual(["done", "done", "done", "done", "done"]);
  });

  it("a cancelled order shows only the steps it reached, then Cancelled with its time", () => {
    const afterAccepted = order("CANCELLED", [
      ["PLACED", 0],
      ["ACCEPTED", 1],
      ["CANCELLED", 2],
    ]);
    expect(orderProgress(afterAccepted).map((step) => [step.label, step.state, step.time])).toEqual([
      ["Placed", "done", at(0)],
      ["Accepted", "done", at(1)],
      ["Cancelled", "cancelled", at(2)],
    ]);
    // Nothing still "to come": no Preparing, On the way or Delivered.
    expect(orderProgress(cancelled).map((step) => step.label)).toEqual(["Placed", "Cancelled"]);
  });
});

describe("orderTimeFact (bug 2)", () => {
  it("a cancelled order says when it was cancelled, never 'Expected by'", () => {
    expect(orderTimeFact(cancelled)).toEqual({ label: "Cancelled at", time: at(1) });
  });

  it("a delivered order shows the delivery time", () => {
    const delivered = order("DELIVERED", [
      ["PLACED", 0],
      ["ACCEPTED", 1],
      ["PREPARING", 2],
      ["OUT_FOR_DELIVERY", 9],
      ["DELIVERED", 15],
    ]);
    expect(orderTimeFact(delivered)).toEqual({ label: "Delivered at", time: at(15) });
  });

  it("an order on its way shows when it is expected", () => {
    expect(orderTimeFact(placed)).toEqual({ label: "Expected by", time: at(17) });
  });
});
