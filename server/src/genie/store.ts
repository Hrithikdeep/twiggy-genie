// All SQL for Genie: conversations, messages, chat rules and previews.
import type { ModelMessage } from "ai";
import type pg from "pg";
import { isUuid } from "../commerce/schemas.js";
import { type Diet, DIETS, stricterDiet } from "../guardrails/diet.js";
import { HttpError } from "../http/errors.js";
import { normaliseAllergens } from "../profile/normalise.js";
import type { LatestPreview } from "./gate.js";

// Only the last 6 user messages (with Genie's replies and tool calls) go to the model.
export const HISTORY_TURNS = 6;

export type Conversation = {
  id: string;
  diet: Diet | null;
  avoid_allergens: string[];
};

// ---------- Conversations ----------

export async function createConversation(pool: pg.Pool, userId: number): Promise<Conversation> {
  const result = await pool.query<Conversation>(
    "INSERT INTO genie_conversations (user_id) VALUES ($1) RETURNING id, diet, avoid_allergens",
    [userId],
  );
  return result.rows[0];
}

// Another user's conversation looks exactly like an unknown one.
export async function findConversation(pool: pg.Pool, userId: number, id: string): Promise<Conversation> {
  const result = isUuid(id)
    ? await pool.query<Conversation>(
        "SELECT id, diet, avoid_allergens FROM genie_conversations WHERE id = $1 AND user_id = $2",
        [id, userId],
      )
    : { rows: [] };
  const conversation = result.rows[0];
  if (!conversation) throw new HttpError(404, "No conversation with this id.", "CONVERSATION_NOT_FOUND");
  return conversation;
}

// Remembers a diet or allergies the model passed to a tool. Like the tools,
// it only gets stricter: the stricter diet wins, allergens are only added.
export async function rememberChatRules(
  pool: pg.Pool,
  conversation: Conversation,
  said: { diet?: unknown; avoid_allergens?: unknown },
): Promise<void> {
  const saidDiet = DIETS.find((diet) => diet === said.diet) ?? null;
  const saidAllergens = Array.isArray(said.avoid_allergens)
    ? normaliseAllergens(said.avoid_allergens.filter((item): item is string => typeof item === "string"))
    : [];

  const diet = stricterDiet(conversation.diet, saidDiet);
  const allergens = [...new Set([...conversation.avoid_allergens, ...saidAllergens])];
  if (diet === conversation.diet && allergens.length === conversation.avoid_allergens.length) return;

  await pool.query("UPDATE genie_conversations SET diet = $2, avoid_allergens = $3 WHERE id = $1", [
    conversation.id,
    diet,
    allergens,
  ]);
  conversation.diet = diet;
  conversation.avoid_allergens = allergens;
}

// ---------- Messages ----------

// Saves the user's message as the next turn and returns that turn number.
export async function saveUserMessage(pool: pg.Pool, conversationId: string, text: string): Promise<number> {
  const result = await pool.query<{ turn: number }>(
    `INSERT INTO genie_messages (conversation_id, turn, role, content)
     SELECT $1, coalesce(max(turn), 0) + 1, 'user', $2
     FROM genie_messages WHERE conversation_id = $1
     RETURNING turn`,
    [conversationId, JSON.stringify({ role: "user", content: text })],
  );
  await pool.query("UPDATE genie_conversations SET updated_at = now() WHERE id = $1", [conversationId]);
  return result.rows[0].turn;
}

// Saves Genie's replies, tool calls and tool results of one turn, in order.
// One INSERT for all of them (one database round trip, not one per message).
// The rows get their ids in the order they are listed, so the order is kept.
export async function saveResponseMessages(
  pool: pg.Pool,
  conversationId: string,
  turn: number,
  messages: ModelMessage[],
): Promise<void> {
  if (messages.length === 0) return;
  const values: unknown[] = [conversationId, turn];
  const rows = messages.map((message) => {
    values.push(message.role, JSON.stringify(message));
    return `($1, $2, $${values.length - 1}, $${values.length})`;
  });
  await pool.query(`INSERT INTO genie_messages (conversation_id, turn, role, content) VALUES ${rows.join(", ")}`, values);
}

// The history for the model: whole turns only, the last HISTORY_TURNS of them.
// Cutting only between turns means a tool call is never separated from its result.
export async function loadHistory(pool: pg.Pool, conversationId: string, currentTurn: number): Promise<ModelMessage[]> {
  const result = await pool.query<{ content: ModelMessage }>(
    "SELECT content FROM genie_messages WHERE conversation_id = $1 AND turn > $2 ORDER BY id",
    [conversationId, currentTurn - HISTORY_TURNS],
  );
  return result.rows.map((row) => row.content);
}

// Every message, for GET /api/chat/:id.
export async function listMessages(pool: pg.Pool, conversationId: string) {
  const result = await pool.query<{ turn: number; role: string; content: ModelMessage; created_at: Date }>(
    "SELECT turn, role, content, created_at FROM genie_messages WHERE conversation_id = $1 ORDER BY id",
    [conversationId],
  );
  return result.rows;
}

// Genie's text in the newest turn: what the app shows as the latest reply.
// "" when that turn has no reply text yet (still running, or only tool calls).
export async function latestReplyText(pool: pg.Pool, conversationId: string): Promise<string> {
  const result = await pool.query<{ content: ModelMessage }>(
    `SELECT content FROM genie_messages
     WHERE conversation_id = $1 AND role = 'assistant'
       AND turn = (SELECT max(turn) FROM genie_messages WHERE conversation_id = $1)
     ORDER BY id`,
    [conversationId],
  );
  const texts = result.rows.flatMap(({ content }) => {
    if (typeof content.content === "string") return [content.content];
    return content.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
  });
  return texts.join("\n").trim();
}

// ---------- Previews (for the confirmation gate) ----------

export async function recordPreview(pool: pg.Pool, conversationId: string, confirmationId: string, turn: number) {
  await pool.query(
    `INSERT INTO genie_previews (conversation_id, confirmation_id, preview_turn) VALUES ($1, $2, $3)
     ON CONFLICT (conversation_id, confirmation_id) DO NOTHING`,
    [conversationId, confirmationId, turn],
  );
}

export async function markExtraAsked(pool: pg.Pool, conversationId: string, confirmationId: string, turn: number) {
  await pool.query(
    `UPDATE genie_previews SET extra_asked_turn = coalesce(extra_asked_turn, $3)
     WHERE conversation_id = $1 AND confirmation_id = $2`,
    [conversationId, confirmationId, turn],
  );
}

export async function latestPreview(pool: pg.Pool, conversationId: string): Promise<LatestPreview | null> {
  const result = await pool.query<LatestPreview>(
    `SELECT confirmation_id, preview_turn, extra_asked_turn FROM genie_previews
     WHERE conversation_id = $1 ORDER BY id DESC LIMIT 1`,
    [conversationId],
  );
  return result.rows[0] ?? null;
}
