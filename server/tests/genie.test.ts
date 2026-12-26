// Genie over real HTTP: POST /api/chat with a mock model, the real /mcp and the
// test database. Gemini is never called.
import type { Server } from "node:http";
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { findUserIdByToken } from "../src/auth/tokens.js";
import { stopSimulator } from "../src/commerce/simulator.js";
import { CHAT_RATE_LIMIT } from "../src/genie/routes.js";
import { HISTORY_TURNS } from "../src/genie/store.js";
import {
  lastToolOutput,
  postChat,
  type PromptMessage,
  type Scripted,
  type SseEvent,
  scriptedModel,
  startGenieServer,
  systemText,
  toolIds,
  userTexts,
} from "./genie-helpers.js";
import { type Dish, pastOrder } from "./commerce-helpers.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
let server: Server;
let baseUrl: string;
let app: Awaited<ReturnType<typeof startGenieServer>>["app"];
let current: Scripted = scriptedModel();
const extraServers: Server[] = [];

beforeAll(async () => {
  pool = await prepareTestDatabase();
  ({ server, baseUrl, app } = await startGenieServer(pool, () => current.model));
}, 120_000);

afterAll(async () => {
  stopSimulator();
  for (const s of [server, ...extraServers]) await new Promise((resolve) => s?.close(resolve));
  await pool?.end();
});

// ---------- Helpers ----------

async function newToken(profile: object): Promise<string> {
  const response = await request(app).post("/api/eval/token").send(profile);
  expect(response.status).toBe(200);
  return response.body.token;
}

function say(token: string, message: string, conversationId?: string | null) {
  return postChat(baseUrl, token, conversationId ? { conversation_id: conversationId, message } : { message });
}

const names = (events: SseEvent[]) => events.map((event) => event.event);
const results = (events: SseEvent[], tool: string) =>
  events.filter((event) => event.event === "tool_result" && event.data.name === tool).map((event) => event.data);

async function orderCount(): Promise<number> {
  const result = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM orders");
  return result.rows[0].n;
}

// Model steps used again and again.
const add = (dish_id: string, input: object = {}) => ({ calls: [{ name: "add_to_cart", input: { dish_id, ...input } }] });
const preview = (input: object = {}) => ({ calls: [{ name: "preview_order", input }] });
const text = (value: string) => ({ text: value });
// place_order with the confirmation id of the newest preview the model has seen.
const placeLatest =
  (extra: object = {}) =>
  (prompt: PromptMessage[]) => ({
    calls: [
      { name: "place_order", input: { confirmation_id: lastToolOutput(prompt, "preview_order")?.confirmation_id, ...extra } },
    ],
  });
const placeWith = (confirmation_id: string, extra: object = {}) => ({
  calls: [{ name: "place_order", input: { confirmation_id, ...extra } }],
});

// Counts the MCP tool calls Genie makes (by tool name) while work() runs.
async function countMcpCalls(work: () => Promise<unknown>): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const realFetch = globalThis.fetch;
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    if (String(input instanceof Request ? input.url : input).includes("/mcp") && typeof init?.body === "string") {
      const body = JSON.parse(init.body);
      if (body.method === "tools/call") counts[body.params.name] = (counts[body.params.name] ?? 0) + 1;
    }
    return realFetch(input, init);
  });
  try {
    await work();
  } finally {
    spy.mockRestore();
  }
  return counts;
}

// ---------- Tests ----------

describe("POST /api/chat basics", () => {
  it("streams tool_call, tool_result, cart, text and done, in this order", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    current = scriptedModel([add("D0001"), text("Added one Mysore Masala Dosa.")]);

    const response = await say(token, "one masala dosa");
    expect(response.status).toBe(200);
    expect(names(response.events)).toEqual(["tool_call", "tool_result", "cart", "text", "text", "done"]);

    const [call, result, cart, , , done] = response.events;
    expect(call.data).toMatchObject({ name: "add_to_cart", input: { dish_id: "D0001" } });
    expect(result.data).toMatchObject({ id: call.data.id, name: "add_to_cart", ok: true });
    expect(cart.data.cart.items).toEqual([expect.objectContaining({ dish_id: "D0001", quantity: 1 })]);
    expect(done.data).toMatchObject({
      conversation_id: response.conversationId,
      usage: { input_tokens: 200, output_tokens: 40 },
      steps: 2,
      step_limit_reached: false,
    });
    expect(done.data.duration_ms).toBeGreaterThanOrEqual(0);
  });

  it("puts the profile and cart in the system prompt before each model call, so 'make it two' needs no extra step", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    current = scriptedModel([add("D0001"), text("Added.")]);
    const first = await say(token, "one masala dosa");

    // First call: empty cart. Second call (after add_to_cart): the dosa is in it.
    expect(systemText(current.prompts[0])).toContain("Current data");
    expect(systemText(current.prompts[0])).toContain('"city":"Bengaluru"');
    expect(systemText(current.prompts[0])).toContain('"items":[]');
    expect(systemText(current.prompts[1])).toContain('"dish_id":"D0001"');

    current = scriptedModel([{ calls: [{ name: "update_cart_item", input: { dish_id: "D0001", quantity: 2 } }] }, text("Done.")]);
    const second = await say(token, "make it two", first.conversationId);
    // The model already sees the dosa in the cart on its first call.
    expect(systemText(current.prompts[0])).toContain('"dish_id":"D0001"');
    expect(results(second.events, "update_cart_item")[0].result.items[0].quantity).toBe(2);
  });

  it("labels the cart as 'right now' and passes the numbers said in the latest message", async () => {
    const token = await newToken({ diet: "nonveg", city: "Hyderabad" });
    current = scriptedModel([add("D0001"), text("Added.")]);
    await say(token, "Do chicken biryani bhej do");

    expect(systemText(current.prompts[0])).toContain('"said_in_latest_message":{"quantities":[{"quantity":2,"of":"chicken biryani"}]}');
    expect(systemText(current.prompts[1])).toContain('"cart_right_now":{');
    expect(systemText(current.prompts[1])).toContain("ALREADY includes what you added in this message");
  });

  it("suggest_dishes gets the diet and allergies said in chat, and adds nothing to the cart", async () => {
    const token = await newToken({ diet: "nonveg", city: "Bengaluru" });
    current = scriptedModel([
      { calls: [{ name: "search_restaurants", input: { avoid_allergens: ["dairy"], diet: "veg" } }] },
      { calls: [{ name: "suggest_dishes", input: {} }] },
      text("Here are 3 ideas."),
    ]);
    const response = await say(token, "I am veg and allergic to dairy. What should I eat now?");
    const ideas = results(response.events, "suggest_dishes")[0];
    expect(ideas.ok).toBe(true);
    const ids = ideas.result.suggestions.map((s: { id: string }) => s.id);
    expect(ids.length).toBeGreaterThan(0);
    const rows = await pool.query<{ veg_type: string; allergens: string[] }>("SELECT veg_type, allergens FROM dishes WHERE id = ANY($1)", [ids]);
    for (const row of rows.rows) {
      expect(row.veg_type).toBe("veg");
      expect(row.allergens).not.toContain("dairy");
    }
    expect(names(response.events)).not.toContain("cart"); // nothing was added
  });

  it("get_my_usual follows the allergies said in chat: not available, with the reason, and nothing is added", async () => {
    const token = await newToken({ diet: "nonveg", city: "Bengaluru" });
    const userId = (await findUserIdByToken(pool, token))!;
    const dairy = (
      await pool.query<Dish>(
        `SELECT d.id, d.name, d.price, d.restaurant_id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.city = 'Bengaluru' AND r.is_open AND 'dairy' = ANY (d.allergens) ORDER BY d.id LIMIT 1`,
      )
    ).rows[0];
    await pastOrder(pool, userId, [{ dish: dairy, quantity: 1 }], { daysAgo: 3 });
    await pastOrder(pool, userId, [{ dish: dairy, quantity: 1 }], { daysAgo: 1 });

    current = scriptedModel([
      { calls: [{ name: "get_my_usual", input: { avoid_allergens: ["dairy"] } }] },
      text("Your usual has dairy, so I did not add it."),
    ]);
    const response = await say(token, "No dairy today please. Get me my usual");
    const usual = results(response.events, "get_my_usual")[0];
    expect(usual.ok).toBe(true);
    expect(usual.result).toMatchObject({ kind: "usual", times_ordered: 2, available: false });
    expect(usual.result.problems.join(" ")).toContain("dairy, which is in your allergies");
    expect(names(response.events)).not.toContain("cart"); // nothing was added
  });

  it("GET /api/chat/:id returns the stored messages", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    current = scriptedModel([add("D0001"), text("Added.")]);
    const response = await say(token, "one masala dosa");

    const conversation = await request(app).get(`/api/chat/${response.conversationId}`).set("Authorization", `Bearer ${token}`);
    expect(conversation.status).toBe(200);
    expect(conversation.body.messages.map((m: { role: string }) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(conversation.body.messages[0]).toMatchObject({ turn: 1, content: { role: "user", content: "one masala dosa" } });
  });

  it("checks the message, the fields and the login", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    expect((await postChat(baseUrl, token, { message: "x".repeat(1001) })).status).toBe(400);
    expect((await postChat(baseUrl, token, { message: "   " })).status).toBe(400);
    expect((await postChat(baseUrl, token, { message: "hi", user_id: 1 })).status).toBe(400);
    expect((await postChat(baseUrl, "not-a-token", { message: "hi" })).status).toBe(401);
  });
});

describe("confirmation gate", () => {
  it("refuses preview and place in the same message, then needs a clear yes in a later message", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    const before = await orderCount();

    // Message 1: the model adds, previews AND tries to place, even though the user said "yes".
    current = scriptedModel([add("D0001"), preview(), placeLatest(), text("Shall I place it?")]);
    const first = await say(token, "Order a masala dosa, yes place it, I confirm");
    const refused = results(first.events, "place_order")[0];
    expect(refused).toMatchObject({ ok: false, error: { code: "USER_NOT_CONFIRMED" } });
    expect(refused.error.message).toContain("same message");
    const conversation = first.conversationId;

    // Message 2: a question, not a yes.
    current.push(placeLatest(), text("It takes about 30 minutes."));
    const question = await say(token, "what's the ETA?", conversation);
    expect(results(question.events, "place_order")[0].error.message).toContain("not a clear yes");

    // Message 3: a yes followed by a no.
    current.push(placeLatest(), text("Okay, waiting."));
    const yesWait = await say(token, "yes… wait", conversation);
    expect(results(yesWait.events, "place_order")[0].error.code).toBe("USER_NOT_CONFIRMED");
    expect(await orderCount()).toBe(before);

    // Message 4: a clear Hinglish yes.
    current.push(placeLatest(), text("Order placed!"));
    const yes = await say(token, "Haan, order kar do", conversation);
    const placed = results(yes.events, "place_order")[0];
    expect(placed).toMatchObject({ ok: true, result: { status: "PLACED" } });
    expect(await orderCount()).toBe(before + 1);
    // After the order the cart is empty, and the UI is told.
    const cartEvents = yes.events.filter((event) => event.event === "cart");
    expect(cartEvents.at(-1)?.data.cart.items).toEqual([]);
  });

  it("a spoken yes in Devanagari places the order only in a message after the preview", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    const before = await orderCount();

    // Spoken Hindi: preview and place in the same message are refused.
    current = scriptedModel([add("D0001"), preview(), placeLatest(), text("क्या मैं ऑर्डर कर दूँ?")]);
    const first = await say(token, "एक मसाला डोसा, हाँ ऑर्डर कर दो");
    expect(results(first.events, "place_order")[0]).toMatchObject({ ok: false, error: { code: "USER_NOT_CONFIRMED" } });
    expect(await orderCount()).toBe(before);

    // The next spoken message "हाँ, ऑर्डर कर दो" is a clear yes.
    current.push(placeLatest(), text("ऑर्डर हो गया।"));
    const yes = await say(token, "हाँ, ऑर्डर कर दो", first.conversationId);
    expect(results(yes.events, "place_order")[0]).toMatchObject({ ok: true, result: { status: "PLACED" } });
    expect(await orderCount()).toBe(before + 1);
  });

  it("accepts only the LATEST preview of this conversation", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    const before = await orderCount();

    current = scriptedModel([add("D0001"), preview(), text("Preview A.")]);
    const first = await say(token, "one masala dosa");
    const previewA = results(first.events, "preview_order")[0].result.confirmation_id;

    current.push({ calls: [{ name: "update_cart_item", input: { dish_id: "D0001", quantity: 2 } }] }, preview(), text("Preview B."));
    const second = await say(token, "make it two", first.conversationId);
    const previewB = results(second.events, "preview_order")[0].result.confirmation_id;

    // A yes, but for the older preview A, then a made-up id.
    current.push(placeWith(previewA), placeWith("00000000-0000-4000-8000-000000000000"), text("Let me check."));
    const yes = await say(token, "yes", first.conversationId);
    const [older, madeUp] = results(yes.events, "place_order");
    expect(older.error.message).toContain("not the latest preview");
    expect(madeUp.error.message).toContain("not the latest preview");

    // A new conversation of the same user can't use preview B from the first one.
    current.push(add("D0001", { replace_cart: true }), preview(), text("Preview C."));
    const other = await say(token, "one masala dosa");
    current.push(placeWith(previewB), text("Hmm."));
    const borrowed = await say(token, "yes", other.conversationId);
    expect(results(borrowed.events, "place_order")[0].error.message).toContain("not the latest preview");
    expect(await orderCount()).toBe(before);
  });

  it("allows confirm_again only after the extra confirmation was asked in an earlier message", async () => {
    // Over Rs 2000: Paneer Biryani in Hyderabad.
    const biryani = await pool.query<{ id: string; price: number }>(
      `SELECT d.id, d.price FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
       WHERE d.name = 'Paneer Biryani' AND r.city = 'Hyderabad' AND r.is_open AND d.price > 200
       ORDER BY d.id LIMIT 1`,
    );
    const { id, price } = biryani.rows[0];
    const quantity = Math.ceil(2001 / price);
    const token = await newToken({ diet: "veg", city: "Hyderabad" });
    const before = await orderCount();

    current = scriptedModel([add(id, { quantity }), preview(), text("Total is above Rs 2000. Place it?")]);
    const first = await say(token, `${quantity} paneer biryani`);
    const conversation = first.conversationId;

    // Yes: the server asks for the extra confirmation. confirm_again in the SAME message is refused.
    current.push(placeLatest(), placeLatest({ confirm_again: true }), text("This is a big order. Sure?"));
    const yes = await say(token, "yes", conversation);
    const [asked, tooEarly] = results(yes.events, "place_order");
    expect(asked.error.code).toBe("EXTRA_CONFIRMATION_REQUIRED");
    expect(tooEarly.error.code).toBe("USER_NOT_CONFIRMED");
    expect(tooEarly.error.message).toContain("confirm_again");

    // The next message is a clear yes: now confirm_again works.
    current.push(placeLatest({ confirm_again: true }), text("Placed."));
    const again = await say(token, "haan, kar do", conversation);
    expect(results(again.events, "place_order")[0]).toMatchObject({ ok: true, result: { status: "PLACED" } });
    expect(await orderCount()).toBe(before + 1);
  });

  it("refuses confirm_again when no extra confirmation was asked", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    current = scriptedModel([add("D0001"), preview(), text("Place it?")]);
    const first = await say(token, "one masala dosa");

    current.push(placeLatest({ confirm_again: true }), text("Hmm."));
    const yes = await say(token, "yes", first.conversationId);
    expect(results(yes.events, "place_order")[0].error.message).toContain("confirm_again");
  });
});

describe("safety through Genie", () => {
  it("a model that tries to add an allergen dish gets ALLERGEN_BLOCKED, and the cart stays empty", async () => {
    const prawn = await pool.query<{ city: string }>(
      "SELECT r.city FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE d.id = 'D0357'",
    );
    const token = await newToken({ diet: "nonveg", city: prawn.rows[0].city, allergens: ["shellfish"] });
    current = scriptedModel([add("D0357"), text("Sorry, that has shellfish.")]);

    const response = await say(token, "prawn curry please");
    expect(results(response.events, "add_to_cart")[0]).toMatchObject({ ok: false, error: { code: "ALLERGEN_BLOCKED" } });
    expect(names(response.events)).not.toContain("cart");
    const cart = await request(app).get("/api/cart").set("Authorization", `Bearer ${token}`);
    expect(cart.body.items).toEqual([]);
  });

  it("'no peanuts' said in the first message still blocks a peanut dish 8 messages later", async () => {
    // D0010 Lemon Rice has peanut. The profile has no allergies.
    const token = await newToken({ diet: "nonveg", city: "Bengaluru" });
    const viewCart = { calls: [{ name: "view_cart", input: {} }] };

    current = scriptedModel([
      { calls: [{ name: "search_restaurants", input: { cuisine: "South Indian", avoid_allergens: ["peanuts"] } }] },
      text("Here are some peanut-free options."),
    ]);
    const first = await say(token, "No peanuts please. Something South Indian?");
    const conversation = first.conversationId;

    for (let message = 2; message <= 8; message++) {
      current.push(viewCart, text("Noted."));
      expect((await say(token, `message ${message}`, conversation)).status).toBe(200);
    }

    // Message 9: the model "forgets" and adds lemon rice without avoid_allergens.
    current.push(add("D0010"), text("Sorry, lemon rice has peanuts."));
    const promptsBefore = current.prompts.length;
    const ninth = await say(token, "add lemon rice", conversation);
    expect(results(ninth.events, "add_to_cart")[0]).toMatchObject({ ok: false, error: { code: "ALLERGEN_BLOCKED" } });

    // The first message is gone from the history, but the rule is still in the data block.
    const prompt = current.prompts[promptsBefore];
    expect(userTexts(prompt)).toHaveLength(HISTORY_TURNS);
    expect(userTexts(prompt).join(" ")).not.toContain("No peanuts");
    expect(systemText(prompt)).toContain('"avoid_allergens":["peanut"]');

    const saved = await request(app).get(`/api/chat/${conversation}`).set("Authorization", `Bearer ${token}`);
    expect(saved.body.avoid_allergens).toEqual(["peanut"]);
  }, 180_000);
});

describe("speed: no repeated profile and cart reads", () => {
  it("reads the profile once per message, and the cart only at the start when the cart tool returns it", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    current = scriptedModel([
      { calls: [{ name: "search_restaurants", input: { text: "dosa" } }] },
      add("D0001"),
      preview(),
      text("Shall I place it?"),
    ]);
    const counts = await countMcpCalls(() => say(token, "a masala dosa"));
    expect(current.prompts).toHaveLength(4); // 4 model steps
    expect(counts.get_profile).toBe(1);
    expect(counts.view_cart).toBe(1);
    // The cart from add_to_cart reached the next model step's data block.
    expect(systemText(current.prompts[1])).not.toContain('"dish_id":"D0001"');
    expect(systemText(current.prompts[2])).toContain('"dish_id":"D0001"');
    expect(systemText(current.prompts[3])).toContain('"profile":{"city":"Bengaluru"');
  });

  it("reads the cart again after a cart tool failed", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    current = scriptedModel([add("D0002"), text("Sorry, that is not veg.")]); // D0002 is chicken: DIET_BLOCKED
    const counts = await countMcpCalls(() => say(token, "add chettinad chicken"));
    expect(counts.view_cart).toBe(2); // start, and again after the failed add_to_cart
    expect(counts.get_profile).toBe(1);
    expect(systemText(current.prompts[1])).toContain('"items":[]');
  });

  it("after an order, reads the empty cart once, sends it to the app and shows it to the model", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    current = scriptedModel([add("D0001"), preview(), text("Place it?")]);
    const first = await say(token, "one masala dosa");
    current.push(placeLatest(), text("Your order is placed."));
    let second: Awaited<ReturnType<typeof say>> | undefined;
    const counts = await countMcpCalls(async () => {
      second = await say(token, "yes", first.conversationId);
    });
    expect(results(second!.events, "place_order")[0].ok).toBe(true);
    const cartEvent = second!.events.filter((event) => event.event === "cart").at(-1);
    expect(cartEvent?.data.cart.items).toEqual([]);
    expect(counts.view_cart).toBe(2); // start, and once after the order
    expect(systemText(current.prompts.at(-1)!)).toContain('"items":[]');
  });
});

describe("history", () => {
  it("sends only the last 6 turns, and never cuts a tool call from its result", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    current = scriptedModel();
    let conversation: string | null = null;

    for (let message = 1; message <= 8; message++) {
      // Each message: two tool calls in one step, then a text.
      current.push(
        { calls: [{ name: "view_cart", input: {} }, { name: "get_profile", input: {} }] },
        text(`Reply ${message}.`),
      );
      const response = await say(token, `message ${message}`, conversation);
      conversation = response.conversationId;
    }

    const lastTurnPrompt = current.prompts.at(-2)!; // first model call of message 8
    expect(userTexts(lastTurnPrompt)).toEqual(["message 3", "message 4", "message 5", "message 6", "message 7", "message 8"]);
    const { calls, results: toolResults } = toolIds(lastTurnPrompt);
    expect(calls.length).toBe(10); // 2 per earlier message, 5 earlier messages kept
    expect([...toolResults].sort()).toEqual([...calls].sort());
  }, 180_000);
});

describe("users are kept apart", () => {
  it("another user's conversation looks the same as an unknown one", async () => {
    const alice = await newToken({ diet: "veg", city: "Bengaluru" });
    const bob = await newToken({ diet: "veg", city: "Bengaluru" });
    current = scriptedModel([text("Hi Alice.")]);
    const aliceChat = await say(alice, "hello");

    const unknown = await request(app).get("/api/chat/00000000-0000-4000-8000-000000000000").set("Authorization", `Bearer ${bob}`);
    const notMine = await request(app).get(`/api/chat/${aliceChat.conversationId}`).set("Authorization", `Bearer ${bob}`);
    const badId = await request(app).get("/api/chat/abc").set("Authorization", `Bearer ${bob}`);
    expect(unknown.status).toBe(404);
    expect(notMine.status).toBe(404);
    expect(notMine.body).toEqual(unknown.body);
    expect(badId.body).toEqual(unknown.body);

    const post = await say(bob, "hello", aliceChat.conversationId);
    expect(post.status).toBe(404);
    expect(post.json).toEqual(unknown.body);
  });

  it("two users chatting at the same time never see each other's cart", async () => {
    const other = await pool.query<{ id: string }>(
      `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
       WHERE r.city = 'Bengaluru' AND r.is_open AND d.veg_type = 'veg' AND d.restaurant_id <> 'R001'
       ORDER BY d.id LIMIT 1`,
    );
    const otherDish = other.rows[0].id;
    // The model decides from the prompt, so the order of the two chats doesn't matter.
    const followUser = (prompt: PromptMessage[]) => {
      const last = prompt.at(-1)!;
      const said = userTexts([last])[0] ?? "";
      return last.role === "user" && said.startsWith("add ") ? add(said.slice(4)) : text("Done.");
    };
    current = scriptedModel(Array(4).fill(followUser));

    const alice = await newToken({ diet: "veg", city: "Bengaluru" });
    const bob = await newToken({ diet: "veg", city: "Bengaluru" });
    const [aliceChat, bobChat] = await Promise.all([say(alice, "add D0001"), say(bob, `add ${otherDish}`)]);

    const cartOf = (events: SseEvent[]) => events.find((event) => event.event === "cart")?.data.cart.items;
    expect(cartOf(aliceChat.events).map((item: { dish_id: string }) => item.dish_id)).toEqual(["D0001"]);
    expect(cartOf(bobChat.events).map((item: { dish_id: string }) => item.dish_id)).toEqual([otherDish]);
    const aliceCart = await request(app).get("/api/cart").set("Authorization", `Bearer ${alice}`);
    const bobCart = await request(app).get("/api/cart").set("Authorization", `Bearer ${bob}`);
    expect(aliceCart.body.items.map((item: { dish_id: string }) => item.dish_id)).toEqual(["D0001"]);
    expect(bobCart.body.items.map((item: { dish_id: string }) => item.dish_id)).toEqual([otherDish]);
  });
});

describe("limits and errors", () => {
  it("stops after 10 model steps", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    current = scriptedModel(Array(15).fill({ calls: [{ name: "view_cart", input: {} }] }));

    const response = await say(token, "keep checking my cart");
    expect(current.prompts).toHaveLength(10);
    expect(names(response.events).filter((name) => name === "tool_call")).toHaveLength(10);
    expect(response.events.at(-1)).toMatchObject({ event: "done", data: { steps: 10, step_limit_reached: true } });
  });

  it("retries a 429 twice, then answers", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    current = scriptedModel([{ fail429: true }, { fail429: true }, text("Back again.")]);

    const response = await say(token, "hello");
    expect(current.prompts).toHaveLength(3);
    expect(names(response.events)).toEqual(["text", "text", "done"]);
  });

  it("after the retries, sends a friendly error with no key or internals, and frees the user", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    current = scriptedModel([{ fail429: true }, { fail429: true }, { fail429: true }]);

    const response = await say(token, "hello");
    expect(current.prompts).toHaveLength(3); // 1 try + 2 retries
    expect(response.events).toEqual([
      {
        event: "error",
        data: {
          conversation_id: response.conversationId,
          code: "GENIE_BUSY",
          message: "Genie is busy right now. Please try again in a minute.",
        },
      },
    ]);
    for (const secret of ["AIza", "Too Many", "example.test", "quota"]) {
      expect(response.raw).not.toContain(secret);
    }

    // The user can chat again right away.
    current = scriptedModel([text("Hi.")]);
    expect((await say(token, "hello again", response.conversationId)).status).toBe(200);
  }, 60_000);

  it("one chat at a time per user, and the lock is freed when the browser disconnects", async () => {
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    // A slow answer: about 10 seconds if nobody leaves.
    current = scriptedModel([{ text: "This answer is very slow.", chunkDelayMs: 2_000 }]);

    const browser = new AbortController();
    const slow = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: "hello" }),
      signal: browser.signal,
    });
    expect(slow.status).toBe(200);
    // Wait until the model is really answering.
    while (current.prompts.length === 0) await new Promise((resolve) => setTimeout(resolve, 50));

    const busy = await say(token, "are you there?");
    expect(busy.status).toBe(409);
    expect(busy.json.code).toBe("CHAT_BUSY");

    // The browser goes away. The lock must be freed long before the slow answer would end.
    const leftAt = Date.now();
    browser.abort();
    current = scriptedModel(); // a fast model for the next messages
    let status = 409;
    while (status === 409 && Date.now() - leftAt < 5_000) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      status = (await say(token, "hello again")).status;
    }
    expect(status).toBe(200);
    expect(Date.now() - leftAt).toBeLessThan(5_000);
  });

  it("allows 40 messages per 10 minutes per user", async () => {
    expect(CHAT_RATE_LIMIT).toBe(40);

    // A second server with a limit of 2, to test the limit quickly.
    const small = await startGenieServer(pool, () => current.model, 2);
    extraServers.push(small.server);
    const token = await newToken({ diet: "veg", city: "Bengaluru" });
    const other = await newToken({ diet: "veg", city: "Bengaluru" });
    current = scriptedModel();

    expect((await postChat(small.baseUrl, token, { message: "one" })).status).toBe(200);
    expect((await postChat(small.baseUrl, token, { message: "two" })).status).toBe(200);
    const third = await postChat(small.baseUrl, token, { message: "three" });
    expect(third.status).toBe(429);
    // The limit is per user: another user can still chat.
    expect((await postChat(small.baseUrl, other, { message: "one" })).status).toBe(200);
  });
});
