import { describe, expect, it } from "vitest";
import type { Cart, Order, Preview, StoredMessage } from "../api.js";
import {
  applyEvent,
  applyOrderUpdate,
  type ChatItem,
  CONTINUE_MESSAGE,
  groupItems,
  latestPreviewInfo,
  latestReply,
  messagesToItems,
  previewState,
  retryMessage,
  type ToolItem,
  toolLabel,
  withSeenStatusLines,
} from "./chat-items.js";
import { cartRuleHint, rulesInForce } from "./rules.js";

// ---------- Test data ----------

const dosaLine = { dish_id: "D0001", name: "Mysore Masala Dosa", quantity: 1, unit_price: 343, line_total: 343 };

const cart: Cart = {
  restaurant: { id: "R001", name: "Dosa Corner", city: "Bengaluru", is_open: true },
  items: [dosaLine],
  subtotal: 343,
  eta_minutes: 30,
  version: 3,
  warnings: [],
};

const NOW = Date.parse("2026-12-25T12:00:00Z");

const preview: Preview = {
  confirmation_id: "conf-1",
  expires_at: "2026-12-25T12:10:00Z", // 10 minutes after NOW
  restaurant: { id: "R001", name: "Dosa Corner" },
  items: [dosaLine],
  subtotal: 343,
  delivery_fee: 0,
  total: 343,
  delivery_address: "Demo address",
  eta_minutes: 30,
  needs_extra_confirmation: false,
  extra_confirmation_reasons: [],
  warnings: [],
};

const order = { id: "order-1", status: "PLACED", restaurant: { id: "R001", name: "Dosa Corner" } } as Order;

const message = (turn: number, role: string, content: unknown): StoredMessage => ({
  turn,
  role,
  content,
  created_at: "2026-12-25T12:00:00Z",
});
const json = (value: unknown) => ({ type: "json", value });

// ---------- Saved messages -> items ----------

describe("messagesToItems", () => {
  it("turns saved messages into the same items the live chat shows", () => {
    const saved = [
      message(1, "user", { role: "user", content: "one masala dosa" }),
      message(1, "assistant", {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "c1", toolName: "add_to_cart", input: { dish_id: "D0001" } }],
      }),
      message(1, "tool", {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: "c1", toolName: "add_to_cart", output: json(cart) }],
      }),
      message(1, "assistant", {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "c2", toolName: "preview_order", input: {} }],
      }),
      message(1, "tool", {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: "c2", toolName: "preview_order", output: json(preview) }],
      }),
      message(1, "assistant", { role: "assistant", content: [{ type: "text", text: "Shall I place it?" }] }),
    ];

    const items = messagesToItems(saved);
    expect(items.map((item) => item.kind)).toEqual(["user", "tool", "tool", "preview", "assistant"]);
    expect(items[0]).toMatchObject({ kind: "user", text: "one masala dosa" });
    expect(items[1]).toMatchObject({ kind: "tool", name: "add_to_cart", status: "done" });
    expect(items[3]).toMatchObject({ kind: "preview", preview: { confirmation_id: "conf-1" } });
    expect(items[4]).toMatchObject({ kind: "assistant", text: "Shall I place it?" });
  });

  it("shows a blocked tool with a notice, and an order card for a placed order", () => {
    const blocked = { error: { code: "ALLERGEN_BLOCKED", message: "x", details: { dish_name: "Lemon Rice", reasons: ["Lemon Rice may contain peanut."] } } };
    const saved = [
      message(1, "user", { role: "user", content: "lemon rice" }),
      message(1, "assistant", {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "c1", toolName: "add_to_cart", input: { dish_id: "D0010" } }],
      }),
      message(1, "tool", {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: "c1", toolName: "add_to_cart", output: json(blocked) }],
      }),
      message(2, "user", { role: "user", content: "yes" }),
      message(2, "assistant", {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "c2", toolName: "place_order", input: { confirmation_id: "conf-1" } }],
      }),
      message(2, "tool", {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: "c2", toolName: "place_order", output: json(order) }],
      }),
    ];

    const items = messagesToItems(saved);
    expect(items.map((item) => item.kind)).toEqual(["user", "tool", "notice", "user", "tool", "order"]);
    expect(items[1]).toMatchObject({ status: "blocked", error: { code: "ALLERGEN_BLOCKED" } });
    expect(items[2]).toMatchObject({
      kind: "notice",
      tone: "danger",
      title: "Blocked for your allergies",
      text: "Lemon Rice was not added.",
      reasons: ["Lemon Rice may contain peanut."],
    });
  });

  it("starts a new text bubble for each saved assistant message", () => {
    const items = messagesToItems([
      message(1, "user", { role: "user", content: "hi" }),
      message(1, "assistant", { role: "assistant", content: [{ type: "text", text: "First." }] }),
      message(2, "assistant", { role: "assistant", content: "Second." }),
    ]);
    expect(items.filter((item) => item.kind === "assistant").map((item) => (item as { text: string }).text)).toEqual([
      "First.",
      "Second.",
    ]);
  });

  it("treats a thrown tool error as a failed step", () => {
    const items = messagesToItems([
      message(1, "assistant", {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "c1", toolName: "view_cart", input: {} }],
      }),
      message(1, "tool", {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: "c1", toolName: "view_cart", output: { type: "error-text", value: "boom" } }],
      }),
    ]);
    expect(items[0]).toMatchObject({ status: "blocked", error: { code: "TOOL_FAILED" } });
  });
});

// ---------- Live events ----------

describe("applyEvent", () => {
  it("joins text pieces into one bubble until a tool step comes", () => {
    let items: ChatItem[] = [];
    items = applyEvent(items, { event: "text", data: { delta: "Hel" } });
    items = applyEvent(items, { event: "text", data: { delta: "lo" } });
    items = applyEvent(items, { event: "tool_call", data: { id: "c1", name: "view_cart", input: {} } });
    items = applyEvent(items, { event: "text", data: { delta: "Done" } });
    expect(items.map((item) => item.kind)).toEqual(["assistant", "tool", "assistant"]);
    expect(items[0]).toMatchObject({ text: "Hello" });
  });

  it("marks a tool done or blocked, and adds the extra-confirmation notice", () => {
    let items: ChatItem[] = [];
    items = applyEvent(items, { event: "tool_call", data: { id: "c1", name: "place_order", input: {} } });
    expect(items[0]).toMatchObject({ status: "running" });
    items = applyEvent(items, {
      event: "tool_result",
      data: {
        id: "c1",
        name: "place_order",
        ok: false,
        error: { code: "EXTRA_CONFIRMATION_REQUIRED", message: "x", details: { total: 2100, reasons: ["Above Rs 2000."] } },
      },
    });
    expect(items[0]).toMatchObject({ status: "blocked" });
    expect(items[1]).toMatchObject({ kind: "notice", tone: "warning", text: "The total is Rs 2100.", reasons: ["Above Rs 2000."] });
  });

  it("ignores events that are not chat items", () => {
    const items: ChatItem[] = [];
    expect(applyEvent(items, { event: "cart", data: { cart } })).toBe(items);
    expect(applyEvent(items, { event: "done", data: {} })).toBe(items);
  });
});

// ---------- "Try again" (point 1) ----------

describe("retryMessage", () => {
  const tool = (name: string, status: ToolItem["status"]): ToolItem => ({ kind: "tool", id: name, name, input: {}, status });

  it("repeats the message when the failed reply changed nothing", () => {
    const failed: ChatItem[] = [tool("search_restaurants", "done"), tool("add_to_cart", "running")];
    expect(retryMessage(failed, "one masala dosa")).toBe("one masala dosa");
    expect(retryMessage([], "one masala dosa")).toBe("one masala dosa");
  });

  it("a blocked add did not change the cart, so it repeats too", () => {
    expect(retryMessage([tool("add_to_cart", "blocked")], "lemon rice")).toBe("lemon rice");
  });

  it.each(["add_to_cart", "update_cart_item", "place_order", "cancel_order"])(
    "asks to continue when %s had already worked",
    (name) => {
      const failed: ChatItem[] = [tool("search_restaurants", "done"), tool(name, "done")];
      expect(retryMessage(failed, "one masala dosa")).toBe(CONTINUE_MESSAGE);
    },
  );
});

// ---------- Preview buttons (point 3) ----------

describe("previewState", () => {
  const base = { preview, isLatest: true, usedForOrder: false, cart, now: NOW };

  it("is active when it is the latest, not expired and matches the cart", () => {
    expect(previewState(base)).toBe("active");
  });

  it("is off for an older preview or one already used for an order", () => {
    expect(previewState({ ...base, isLatest: false })).toBe("old");
    expect(previewState({ ...base, usedForOrder: true })).toBe("used");
  });

  it("expires at expires_at", () => {
    expect(previewState({ ...base, now: Date.parse(preview.expires_at) - 1 })).toBe("active");
    expect(previewState({ ...base, now: Date.parse(preview.expires_at) })).toBe("expired");
  });

  it("is off when the cart's items, quantities, prices, total or restaurant changed", () => {
    const two = { ...dosaLine, quantity: 2, line_total: 686 };
    expect(previewState({ ...base, cart: { ...cart, items: [two], subtotal: 686 } })).toBe("changed");
    expect(previewState({ ...base, cart: { ...cart, items: [{ ...dosaLine, unit_price: 350 }] } })).toBe("changed");
    expect(previewState({ ...base, cart: { ...cart, subtotal: 400 } })).toBe("changed");
    expect(previewState({ ...base, cart: { ...cart, items: [], subtotal: 0, restaurant: null } })).toBe("changed");
    expect(previewState({ ...base, cart: null })).toBe("changed");
  });

  it("after a refresh: an old preview that still matches the cart stays active only until it expires", () => {
    const restored = messagesToItems([
      message(1, "assistant", {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "c1", toolName: "preview_order", input: {} }],
      }),
      message(1, "tool", {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: "c1", toolName: "preview_order", output: json(preview) }],
      }),
    ]);
    const latest = latestPreviewInfo(restored);
    const card = restored.find((item) => item.kind === "preview")!;
    expect(latest).toEqual({ id: card.id, usedForOrder: false });

    const state = (now: number) =>
      previewState({ preview, isLatest: card.id === latest.id, usedForOrder: latest.usedForOrder, cart, now });
    expect(state(NOW)).toBe("active");
    expect(state(NOW + 11 * 60 * 1000)).toBe("expired");
  });
});

describe("latestPreviewInfo", () => {
  it("knows the latest preview and whether an order came after it", () => {
    const items: ChatItem[] = [
      { kind: "preview", id: "p1", preview },
      { kind: "order", id: "o1", order },
      { kind: "preview", id: "p2", preview },
    ];
    expect(latestPreviewInfo(items)).toEqual({ id: "p2", usedForOrder: false });
    expect(latestPreviewInfo([...items, { kind: "order", id: "o2", order }])).toEqual({ id: "p2", usedForOrder: true });
    expect(latestPreviewInfo([])).toEqual({ id: null, usedForOrder: false });
  });
});

// ---------- Plain words ----------

describe("toolLabel", () => {
  const tool = (patch: Partial<ToolItem>): ToolItem => ({ kind: "tool", id: "c1", name: "search_restaurants", input: {}, status: "done", ...patch });

  it("says what happened in plain words", () => {
    expect(toolLabel(tool({ result: { total_restaurants: 5 } }))).toBe("Searched restaurants: 5 found");
    expect(toolLabel(tool({ status: "running" }))).toBe("Searching restaurants");
    expect(toolLabel(tool({ name: "add_to_cart", input: { dish_id: "D0001" }, result: cart }))).toBe("Added to cart: Mysore Masala Dosa");
    expect(toolLabel(tool({ name: "preview_order", result: preview }))).toBe("Prepared the order preview: Rs 343");
    expect(
      toolLabel(tool({ name: "add_to_cart", status: "blocked", error: { code: "ALLERGEN_BLOCKED", message: "x" } })),
    ).toBe("Could not add to cart: not safe for your allergies");
    expect(
      toolLabel(tool({ name: "place_order", status: "blocked", error: { code: "USER_NOT_CONFIRMED", message: "x" } })),
    ).toBe("Waiting for your yes before placing the order");
  });
});

describe("rulesInForce", () => {
  const profile = { email: "a@b.c", address: null, city: "Bengaluru", diet: "veg" as const, allergens: ["peanut"], default_budget: 500 };

  it("shows the profile rules", () => {
    expect(rulesInForce(profile, { diet: null, avoid_allergens: [] })).toEqual(["Veg", "No peanut", "Budget Rs 500", "Bengaluru"]);
  });

  it("adds chat rules, and a chat diet only counts when stricter", () => {
    expect(rulesInForce(profile, { diet: "jain", avoid_allergens: ["tree_nut"] })).toEqual([
      "Jain",
      "No peanut",
      "No tree nut",
      "Budget Rs 500",
      "Bengaluru",
    ]);
    expect(rulesInForce(profile, { diet: "nonveg", avoid_allergens: [] })[0]).toBe("Veg");
  });
});

// ---------- Step 7C ----------

describe("Genie cancels an order (bug 1)", () => {
  it("a cancel_order result updates the order card, so it stops offering Cancel", () => {
    const placed = { ...order, can_cancel: true, history: [{ status: "PLACED", changed_at: "2026-12-25T12:00:00Z" }] } as Order;
    const done = {
      ...placed,
      status: "CANCELLED",
      can_cancel: false,
      history: [...placed.history, { status: "CANCELLED", changed_at: "2026-12-25T12:01:00Z" }],
    } as Order;
    let items: ChatItem[] = [{ kind: "order", id: "o1", order: placed }];
    items = applyEvent(items, { event: "tool_call", data: { id: "c9", name: "cancel_order", input: { order_id: placed.id } } });
    items = applyEvent(items, { event: "tool_result", data: { id: "c9", name: "cancel_order", ok: true, result: done } });
    expect(items[0]).toMatchObject({ kind: "order", order: { status: "CANCELLED", can_cancel: false } });
  });
});

describe("search label with hidden dishes (bug 5)", () => {
  const search = (result: Record<string, unknown>): ToolItem => ({
    kind: "tool",
    id: "s",
    name: "search_restaurants",
    input: {},
    status: "done",
    result,
  });
  const rules = { diet: "veg", allergens: ["peanut"] };

  it("nothing shown: says how many were hidden and why", () => {
    expect(
      toolLabel(search({ total_restaurants: 0, total_dishes: 0, rules_applied: rules, hidden_unsafe_dishes: { total: 7, because_of_diet: 0, allergens: ["peanut"] } })),
    ).toBe("Searched restaurants: 0 shown, 7 hidden for peanut allergy");
    expect(
      toolLabel(search({ total_restaurants: 0, total_dishes: 0, rules_applied: rules, hidden_unsafe_dishes: { total: 45, because_of_diet: 45, allergens: [] } })),
    ).toBe("Searched restaurants: 0 shown, 45 hidden for veg diet");
    expect(
      toolLabel(search({ total_restaurants: 0, total_dishes: 0, rules_applied: rules, hidden_unsafe_dishes: { total: 9, because_of_diet: 2, allergens: ["peanut", "tree_nut"] } })),
    ).toBe("Searched restaurants: 0 shown, 9 hidden for peanut and tree nut allergy and veg diet");
  });

  it("dishes shown: keeps '12 found' and leaves the hidden count to Details", () => {
    expect(
      toolLabel(search({ total_restaurants: 12, total_dishes: 60, rules_applied: rules, hidden_unsafe_dishes: { total: 15, because_of_diet: 0, allergens: ["peanut"] } })),
    ).toBe("Searched restaurants: 12 found");
  });

  it("nothing matched and nothing hidden", () => {
    expect(toolLabel(search({ total_restaurants: 0, total_dishes: 0, hidden_unsafe_dishes: { total: 0 } }))).toBe(
      "Searched restaurants: nothing matched",
    );
  });
});

describe("groupItems", () => {
  const tool = (id: string): ToolItem => ({ kind: "tool", id, name: "view_cart", input: {}, status: "done" });

  it("puts tool steps that follow each other into one block", () => {
    const items: ChatItem[] = [
      { kind: "user", id: "u", text: "hi" },
      tool("a"),
      tool("b"),
      { kind: "preview", id: "p", preview },
      tool("c"),
      { kind: "assistant", id: "t", text: "ok" },
    ];
    const shown = groupItems(items);
    expect(shown.map((item) => item.kind)).toEqual(["user", "steps", "preview", "steps", "assistant"]);
    expect(shown[1]).toMatchObject({ kind: "steps", tools: [{ id: "a" }, { id: "b" }] });
    expect(shown[3]).toMatchObject({ kind: "steps", tools: [{ id: "c" }] });
  });
});

describe("cartRuleHint", () => {
  const profile = { email: "a@b.c", address: null, city: "Bengaluru", diet: "veg" as const, allergens: ["peanut"], default_budget: 500 };

  it("says what can be added", () => {
    expect(cartRuleHint(profile, { diet: null, avoid_allergens: [] })).toBe("Only veg dishes without peanut can be added.");
    expect(cartRuleHint({ ...profile, diet: "nonveg", allergens: [] }, { diet: null, avoid_allergens: ["tree_nut"] })).toBe(
      "Only dishes without tree nut can be added.",
    );
    expect(cartRuleHint({ ...profile, diet: "nonveg", allergens: [] }, { diet: null, avoid_allergens: [] })).toBeNull();
  });
});

describe("latestReply", () => {
  it("joins Genie's texts after the last user message and gives the last bubble's id", () => {
    const items: ChatItem[] = [
      { kind: "user", id: "u1", text: "hi" },
      { kind: "assistant", id: "a1", text: "Old reply." },
      { kind: "user", id: "u2", text: "order it" },
      { kind: "assistant", id: "a2", text: "Adding it." },
      { kind: "assistant", id: "a3", text: "Shall I place it?" },
    ];
    expect(latestReply(items)).toEqual({ id: "a3", text: "Adding it.\nShall I place it?" });
  });

  it("is null while the newest message has no reply yet", () => {
    expect(latestReply([{ kind: "assistant", id: "a1", text: "Hi." }, { kind: "user", id: "u1", text: "yes" }])).toBeNull();
    expect(latestReply([])).toBeNull();
  });
});

describe("live order status lines", () => {
  const card: ChatItem = { kind: "order", id: "o-card", order: { ...order, history: [{ status: "PLACED", changed_at: "x" }] } as Order };
  const withStatus = (status: string, steps: number) =>
    ({ ...order, status, history: Array.from({ length: steps }, () => ({ status, changed_at: "x" })) }) as Order;
  const genie: ChatItem = { kind: "assistant", id: "a1", text: "Your order is placed." };

  it("updates the card and adds one short line for a new status", () => {
    const result = applyOrderUpdate([card, genie], withStatus("OUT_FOR_DELIVERY", 4), new Set());
    expect(result.shownKey).toBe("order-1:OUT_FOR_DELIVERY");
    expect(result.items.at(-1)).toMatchObject({ kind: "status", text: "Your order from Dosa Corner is on the way." });
    expect(result.items[0]).toMatchObject({ kind: "order", order: { status: "OUT_FOR_DELIVERY" } });
  });

  it("never shows the same status twice (a repeat, a reconnect or after a refresh)", () => {
    const seen = new Set<string>();
    let items: ChatItem[] = [card];
    for (const update of [withStatus("ACCEPTED", 2), withStatus("ACCEPTED", 2), withStatus("PREPARING", 3), withStatus("PREPARING", 3)]) {
      const result = applyOrderUpdate(items, update, seen);
      if (result.shownKey) seen.add(result.shownKey);
      items = result.items;
    }
    expect(items.filter((item) => item.kind === "status").map((item) => (item as { text: string }).text)).toEqual([
      "Your order from Dosa Corner was accepted.",
      "Your order from Dosa Corner is being prepared.",
    ]);

    // After a refresh: the same lines come back once, after their card, and the
    // state the server sends on connect adds nothing new.
    const restored = withSeenStatusLines([card, genie], seen);
    expect(restored.map((item) => item.id)).toEqual(["o-card", "status-order-1:ACCEPTED", "status-order-1:PREPARING", "a1"]);
    expect(applyOrderUpdate(restored, withStatus("PREPARING", 3), seen).shownKey).toBeNull();
  });

  it("no line for PLACED, and nothing at all for an order that is not in this chat", () => {
    expect(applyOrderUpdate([card], withStatus("PLACED", 1), new Set()).shownKey).toBeNull();
    const other = { ...withStatus("DELIVERED", 5), id: "order-2" };
    const items = [card, genie];
    expect(applyOrderUpdate(items, other, new Set()).items).toBe(items);
  });

  it("a status line is never read aloud and never repeated to Genie", () => {
    const line = applyOrderUpdate([card, genie], withStatus("DELIVERED", 5), new Set()).items.at(-1)!;
    const user: ChatItem = { kind: "user", id: "u1", text: "track it" };
    // Play again and the spoken reply use latestReply: the line is not in it.
    expect(latestReply([user, genie, line])).toEqual({ id: "a1", text: "Your order is placed." });
    // Try again sends the user's own words, never the line's.
    expect(retryMessage([genie, line], "track it")).toBe("track it");
  });
});
