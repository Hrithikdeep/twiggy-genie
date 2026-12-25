// Order statuses in plain words, the progress line, and "newer wins".
import type { Order, OrderStatus } from "../api.js";

const STATUS_WORDS: Record<OrderStatus, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "On the way",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

// Never show a code like OUT_FOR_DELIVERY to people.
export function statusWord(status: string): string {
  return STATUS_WORDS[status as OrderStatus] ?? "Updating";
}

export function isFinal(status: OrderStatus): boolean {
  return status === "DELIVERED" || status === "CANCELLED";
}

// A card can get an old copy of the order: the one saved in the chat when it was
// placed, or a poll that started before a cancel. History only ever grows, so the
// copy with more history steps is the newer one. On a tie, take the fresh one.
export function newerOrder(current: Order, fresh: Order): Order {
  return fresh.history.length >= current.history.length ? fresh : current;
}

export type ProgressStep = {
  status: OrderStatus;
  label: string;
  time: string | null; // when it happened, null while still to come
  state: "done" | "current" | "pending" | "cancelled";
};

const STEPS: OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

// Placed > Accepted > Preparing > On the way > Delivered, with times.
// A cancelled order shows only the steps it really reached, then "Cancelled".
export function orderProgress(order: Order): ProgressStep[] {
  const reachedAt = new Map(order.history.map((step) => [step.status, step.changed_at]));

  if (order.status === "CANCELLED") {
    const reached = STEPS.filter((status) => reachedAt.has(status));
    return [
      ...reached.map((status): ProgressStep => ({ status, label: statusWord(status), time: reachedAt.get(status)!, state: "done" })),
      { status: "CANCELLED", label: "Cancelled", time: reachedAt.get("CANCELLED") ?? null, state: "cancelled" },
    ];
  }

  // A delivered order is finished: every step is done, none is "current".
  const currentIndex = order.status === "DELIVERED" ? STEPS.length : STEPS.indexOf(order.status);
  return STEPS.map((status, index) => ({
    status,
    label: statusWord(status),
    time: reachedAt.get(status) ?? null,
    state: index < currentIndex ? "done" : index === currentIndex ? "current" : "pending",
  }));
}

// The one time line under the total: when it came, when it was cancelled, or when it should come.
export function orderTimeFact(order: Order): { label: string; time: string } {
  const at = (status: OrderStatus) => order.history.find((step) => step.status === status)?.changed_at;
  if (order.status === "CANCELLED") return { label: "Cancelled at", time: at("CANCELLED") ?? order.created_at };
  if (order.status === "DELIVERED") return { label: "Delivered at", time: at("DELIVERED") ?? order.estimated_delivery_at };
  return { label: "Expected by", time: order.estimated_delivery_at };
}
