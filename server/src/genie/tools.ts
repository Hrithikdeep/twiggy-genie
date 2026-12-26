// Genie's only way to act: the real MCP tools at /mcp, called over HTTP with
// the logged-in user's token. Genie never calls the commerce services directly.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { dynamicTool, jsonSchema, type JSONSchema7, type ToolSet } from "ai";
import type pg from "pg";
import { placeOrderRefusal } from "./gate.js";
import { quantitiesInMessage } from "./numbers.js";
import {
  type Conversation,
  latestPreview,
  markExtraAsked,
  recordPreview,
  rememberChatRules,
} from "./store.js";

// Tools that take diet and avoid_allergens (they can only make rules stricter).
const CHAT_RULE_TOOLS = new Set([
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "update_cart_item",
  "suggest_dishes",
  "get_my_usual",
]);

// Tools whose result IS the new cart.
const CART_TOOLS = new Set(["add_to_cart", "update_cart_item"]);

export type ToolError = { code: string; message: string; details?: unknown };
export type ToolOutcome = { ok: true; data: Record<string, unknown> } | { ok: false; error: ToolError };

// Everything a tool call needs to know about the current chat message.
export type GenieTurn = {
  pool: pg.Pool;
  client: Client;
  conversation: Conversation;
  turn: number; // the current user message's turn number
  message: string; // the current user message
  // What the model sees in its data block. Read once per message, not before
  // every model step. undefined = not read yet, or must be read again.
  profile?: object;
  cart?: object;
};

export async function connectToMcp(url: string, token: string): Promise<Client> {
  const client = new Client({ name: "genie", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { authProvider: { token: async () => token } }));
  return client;
}

type McpResult = { isError?: boolean; content?: { type: string; text?: string }[]; structuredContent?: unknown };

// Calls one MCP tool. Our server sends errors as JSON text: { code, message, details }.
export async function callMcpTool(client: Client, name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
  const result = (await client.callTool({ name, arguments: args })) as McpResult;
  const text = result.content?.[0]?.text ?? "";
  if (!result.isError) {
    return { ok: true, data: result.structuredContent as Record<string, unknown> };
  }
  try {
    const body = JSON.parse(text);
    if (typeof body?.code === "string") return { ok: false, error: body };
  } catch {
    // not JSON: an input validation message from the MCP SDK
  }
  return { ok: false, error: { code: "INVALID_INPUT", message: text.slice(0, 500) } };
}

// Turns every MCP tool into an AI SDK tool. The JSON Schema from MCP is used as is.
export async function genieTools(turn: GenieTurn): Promise<ToolSet> {
  const { tools } = await turn.client.listTools();
  const set: ToolSet = {};
  for (const mcpTool of tools) {
    const { $schema: _unused, ...schema } = mcpTool.inputSchema; // "$schema" is not needed by the model
    set[mcpTool.name] = dynamicTool({
      description: mcpTool.description,
      inputSchema: jsonSchema(schema as JSONSchema7),
      execute: (input) => runGenieTool(turn, mcpTool.name, input as Record<string, unknown>),
    });
  }
  return set;
}

// One tool call from the model. The result (or { error }) goes back to the model.
export async function runGenieTool(turn: GenieTurn, name: string, input: Record<string, unknown>): Promise<object> {
  const { pool, conversation } = turn;
  let args = { ...input };

  // Diet and allergies said in chat: remember them on the conversation, and
  // add the remembered ones to every such call, so the model can't forget them.
  if (CHAT_RULE_TOOLS.has(name)) {
    await rememberChatRules(pool, conversation, args);
    if (conversation.diet !== null) args.diet = conversation.diet;
    if (conversation.avoid_allergens.length > 0) args.avoid_allergens = conversation.avoid_allergens;
  }

  // The confirmation gate: place_order reaches MCP only if the checks pass.
  if (name === "place_order") {
    const refusal = placeOrderRefusal({
      latest: await latestPreview(pool, conversation.id),
      turn: turn.turn,
      message: turn.message,
      confirmationId: args.confirmation_id,
      confirmAgain: args.confirm_again,
    });
    if (refusal) return { error: { code: "USER_NOT_CONFIRMED", message: refusal } };
  }

  // Our copy of the cart: forget it before any tool that may change the cart,
  // so a failed (or thrown) call makes the next model step read it again.
  if (CART_TOOLS.has(name) || name === "place_order") turn.cart = undefined;

  const outcome = await callMcpTool(turn.client, name, args);

  // add_to_cart and update_cart_item return the new cart: use it if it looks
  // right. After an order the cart is empty: read it once.
  if (CART_TOOLS.has(name) && outcome.ok && Array.isArray(outcome.data.items)) turn.cart = outcome.data;
  if (name === "place_order" && outcome.ok) turn.cart = await readCart(turn);

  // Remember previews and extra-confirmation questions for later gate checks.
  if (name === "preview_order" && outcome.ok) {
    await recordPreview(pool, conversation.id, String(outcome.data.confirmation_id), turn.turn);
  }
  if (name === "place_order" && !outcome.ok && outcome.error.code === "EXTRA_CONFIRMATION_REQUIRED") {
    await markExtraAsked(pool, conversation.id, String(args.confirmation_id), turn.turn);
  }

  return outcome.ok ? outcome.data : { error: outcome.error };
}

// The cart through MCP. undefined when it could not be read (read again next time).
export async function readCart(turn: GenieTurn): Promise<object | undefined> {
  const cart = await callMcpTool(turn.client, "view_cart", {});
  return cart.ok ? cart.data : undefined;
}

// The profile and cart for the data block before each model call (see prompt.ts).
// The profile is read once per message; the cart only when our copy is missing.
export async function currentData(turn: GenieTurn): Promise<object> {
  const [profile, cart] = await Promise.all([
    turn.profile ?? callMcpTool(turn.client, "get_profile", {}).then((p) => (p.ok ? p.data : { error: p.error })),
    turn.cart ?? readCart(turn),
  ]);
  turn.profile = profile;
  turn.cart = cart;
  return {
    profile,
    said_in_this_chat: { diet: turn.conversation.diet, avoid_allergens: turn.conversation.avoid_allergens },
    // Numbers in the latest message, each with its food words ("do chicken biryani" -> 2).
    said_in_latest_message: { quantities: quantitiesInMessage(turn.message) },
    // Named so the model never adds a dish it just added a second time.
    cart_right_now: cart ?? { error: { code: "CART_UNAVAILABLE", message: "The cart could not be read." } },
    cart_note:
      "cart_right_now is the cart after every tool call so far, so it ALREADY includes what you added in this message. Do not count those items again.",
  };
}
