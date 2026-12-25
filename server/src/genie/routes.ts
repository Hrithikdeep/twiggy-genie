// POST /api/chat streams Genie's answer as Server-Sent Events.
// GET /api/chat/:id returns a conversation's messages.
import { Router } from "express";
import type { LanguageModel } from "ai";
import type pg from "pg";
import { z } from "zod";
import { rateLimit } from "../auth/rate-limit.js";
import { currentUserId, readToken, requireUser } from "../auth/require-user.js";
import { HttpError } from "../http/errors.js";
import { runGenie } from "./agent.js";
import { genieModel } from "./model.js";
import { createConversation, findConversation, listMessages, saveUserMessage } from "./store.js";

export const CHAT_RATE_LIMIT = 40; // messages per user per 10 minutes

export type GenieOptions = {
  getModel?: () => LanguageModel; // tests pass a mock model
  mcpUrl?: string; // our own /mcp
  chatRateLimit?: number;
};

const chatSchema = z
  .object({
    conversation_id: z.string().optional(), // leave out to start a new conversation
    message: z.string().trim().min(1).max(1000),
  })
  .strict();

export function chatRoutes(pool: pg.Pool, options: GenieOptions = {}): Router {
  const router = Router();
  const auth = requireUser(pool);
  const limit = rateLimit({
    max: options.chatRateLimit ?? CHAT_RATE_LIMIT,
    windowMs: 10 * 60 * 1000,
    key: (_req, res) => `user-${currentUserId(res)}`,
  });
  const getModel = options.getModel ?? genieModel;
  const mcpUrl = options.mcpUrl ?? `http://127.0.0.1:${Number(process.env.PORT) || 3000}/mcp`;

  // Users who have a chat running right now: one at a time per user, so the
  // turns of a conversation never get mixed up.
  const busyUsers = new Set<number>();

  router.post("/chat", auth, limit, async (req, res) => {
    const body = chatSchema.parse(req.body);
    const userId = currentUserId(res);
    if (busyUsers.has(userId)) {
      throw new HttpError(409, "Genie is still answering your last message.", "CHAT_BUSY");
    }

    busyUsers.add(userId);
    try {
      const model = getModel(); // 503 GENIE_NOT_CONFIGURED without a key
      const conversation = body.conversation_id
        ? await findConversation(pool, userId, body.conversation_id)
        : await createConversation(pool, userId);
      const turn = await saveUserMessage(pool, conversation.id, body.message);

      // From here on the answer is a stream of events.
      const abort = new AbortController();
      res.on("close", () => abort.abort()); // the browser disconnected (or we finished)
      res.status(200).set({
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "X-Conversation-Id": conversation.id,
      });
      res.flushHeaders();

      await runGenie({
        pool,
        model,
        mcpUrl,
        token: readToken(req) ?? "", // requireUser already checked it
        conversation,
        turn,
        message: body.message,
        abortSignal: abort.signal,
        emit: (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
      });
      res.end();
    } finally {
      // Always free the user, also after an error or a disconnect.
      busyUsers.delete(userId);
    }
  });

  router.get("/chat/:id", auth, async (req, res) => {
    const conversation = await findConversation(pool, currentUserId(res), String(req.params.id));
    res.json({
      id: conversation.id,
      diet: conversation.diet,
      avoid_allergens: conversation.avoid_allergens,
      messages: await listMessages(pool, conversation.id),
    });
  });

  return router;
}
