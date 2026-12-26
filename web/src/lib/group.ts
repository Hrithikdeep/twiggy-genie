// Small pure helpers for the group order pages.
import { type Diet, DIETS, type GroupItem, type GroupMenuData, type GroupStatus, type OrderStatus } from "../api.js";
import { isFinal } from "./order-status.js";

// Clear words for each state a link or a friend can be in.
const PROBLEMS: Record<string, { title: string; text: string }> = {
  LINK_NOT_VALID: {
    title: "This link is not valid",
    text: "Check that you copied all of it. The host may also have made a new link: ask them for it.",
  },
  LINK_EXPIRED: { title: "This link has expired", text: "Group links last 3 hours. Ask the host for a new one." },
  GROUP_FULL: { title: "This group is full", text: "A group can have at most 10 people." },
  GROUP_FINISHED: { title: "This group order is finished", text: "It was already ordered or cancelled." },
  GUEST_REMOVED: { title: "You were removed from this group", text: "The host removed you. Your items were removed too." },
};

export function groupProblem(code: string | undefined): { title: string; text: string } | null {
  return code ? (PROBLEMS[code] ?? null) : null;
}

// Nobody can change the list any more.
export function isClosed(group: { status: GroupStatus; expired: boolean }): boolean {
  return group.status !== "OPEN" || group.expired;
}

// Live updates are needed while the list can change or the order is on its way.
export function needsLiveUpdates(group: { status: GroupStatus; expired: boolean; order: { status: OrderStatus } | null }): boolean {
  if (group.order) return !isFinal(group.order.status);
  return !isClosed(group);
}

// Everyone's items, person by person, with each person's subtotal.
// People with nothing yet are listed too.
export function byPerson<I extends GroupItem>(members: { id: number; name: string; is_host: boolean }[], items: I[]) {
  return members.map((member) => {
    const theirs = items.filter((item) => item.member_id === member.id);
    return { member, items: theirs, subtotal: theirs.reduce((sum, item) => sum + item.line_total, 0) };
  });
}

// "Veg · no peanut, tree nut" (only the host sees other people's rules).
// The same diet words as everywhere else: "Non-veg", never "nonveg".
export function rulesLabel(diet: Diet | null, allergens: string[]): string {
  const parts = [DIETS.find((option) => option.value === diet)?.label ?? "Diet not set"];
  if (allergens.length > 0) parts.push(`no ${allergens.map((a) => a.replace(/_/g, " ")).join(", ")}`);
  return parts.join(" · ");
}

// The dishes a person can order first, the blocked ones below. Each part keeps
// the server's order (by name).
export function allowedFirst(dishes: GroupMenuData["dishes"]): GroupMenuData["dishes"] {
  return [...dishes.filter((dish) => dish.allowed), ...dishes.filter((dish) => !dish.allowed)];
}
