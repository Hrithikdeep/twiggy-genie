// Runs Genie for one user message: model + MCP tools, streamed as events.
import type { Client } from "@modelcontextprotocol/client";
import {
  APICallError,
  isStepCount,
  type LanguageModel,
  type LanguageModelUsage,
  RetryError,
  StreamProviderError,
  streamText,
} from "ai";
import type pg from "pg";
import { SYSTEM_PROMPT, withCurrentData } from "./prompt.js";
import { type Conversation, loadHistory, saveResponseMessages } from "./store.js";
import { connectToMcp, currentData, type GenieTurn, genieTools } from "./tools.js";

export const MAX_STEPS = 10; // model calls per user message
const MAX_RETRIES = 2; // on 429 or a temporary failure (the SDK waits 2s, then 4s)

export type GenieEventName = "text" | "tool_call" | "tool_result" | "cart" | "done" | "error";
export type Emit = (event: GenieEventName, data: object) => void;

export type GenieRun = {
  pool: pg.Pool;
  model: LanguageModel;
  mcpUrl: string;
  token: string; // the logged-in user's token, sent to /mcp
  conversation: Conversation;
  turn: number;
  message: string;
  emit: Emit;
  abortSignal: AbortSignal; // fires when the browser disconnects
};

// Never throws: every problem becomes an "error" event.
export async function runGenie(run: GenieRun): Promise<void> {
  const { pool, conversation, emit } = run;
  const startedAt = Date.now();
  let client: Client | undefined;

  try {
    client = await connectToMcp(run.mcpUrl, run.token);
    const turn: GenieTurn = { pool, client, conversation, turn: run.turn, message: run.message };
    // These two don't depend on each other: load them at the same time.
    const [tools, history] = await Promise.all([genieTools(turn), loadHistory(pool, conversation.id, run.turn)]);

    const result = streamText({
      model: run.model,
      instructions: SYSTEM_PROMPT,
      messages: history,
      tools,
      // Before each model call: the current profile and cart, as data.
      prepareStep: async () => ({ instructions: withCurrentData(await currentData(turn)) }),
      stopWhen: isStepCount(MAX_STEPS),
      maxRetries: MAX_RETRIES,
      abortSignal: run.abortSignal,
    });

    let steps = 0;
    let lastFinishReason = "";
    let usage: LanguageModelUsage | undefined;

    for await (const part of result.stream) {
      switch (part.type) {
        case "text-delta":
          emit("text", { delta: part.text });
          break;
        case "tool-call":
          emit("tool_call", { id: part.toolCallId, name: part.toolName, input: part.input });
          break;
        case "tool-result": {
          const output = part.output as Record<string, unknown>;
          const ok = !("error" in output);
          emit("tool_result", { id: part.toolCallId, name: part.toolName, ok, ...(ok ? { result: output } : { error: output.error }) });
          // The cart changed: send the new cart for the UI.
          if (ok && (part.toolName === "add_to_cart" || part.toolName === "update_cart_item")) {
            emit("cart", { cart: output });
          }
          // After an order the tool already read the (now empty) cart.
          if (ok && part.toolName === "place_order" && turn.cart) {
            emit("cart", { cart: turn.cart });
          }
          break;
        }
        case "tool-error": // a tool threw (for example /mcp was unreachable)
          emit("tool_result", {
            id: part.toolCallId,
            name: part.toolName,
            ok: false,
            error: { code: "TOOL_FAILED", message: "The tool failed. Please try again." },
          });
          break;
        case "finish-step":
          steps += 1;
          lastFinishReason = part.finishReason;
          break;
        case "finish":
          usage = part.totalUsage;
          break;
        case "error":
          throw part.error;
        case "abort":
          return; // the browser left: nothing more to send or save
      }
    }

    await saveResponseMessages(pool, conversation.id, run.turn, await result.responseMessages);
    emit("done", {
      conversation_id: conversation.id,
      usage: {
        input_tokens: usage?.inputTokens ?? 0,
        output_tokens: usage?.outputTokens ?? 0,
        total_tokens: usage?.totalTokens ?? 0,
      },
      duration_ms: Date.now() - startedAt,
      steps,
      // Still wanted to call tools after the last allowed step.
      step_limit_reached: steps >= MAX_STEPS && lastFinishReason === "tool-calls",
    });
  } catch (error) {
    if (run.abortSignal.aborted) return;
    console.error(`Genie failed: ${describeError(error)}`);
    emit("error", { conversation_id: conversation.id, ...friendlyError(error) });
  } finally {
    await client?.close().catch(() => {});
  }
}

// 429 or a temporary provider failure, after the retries were used up.
function isBusy(error: unknown): boolean {
  if (RetryError.isInstance(error)) return isBusy(error.lastError);
  if (APICallError.isInstance(error)) return error.statusCode === 429 || error.isRetryable;
  if (StreamProviderError.isInstance(error)) return error.isRetryable;
  return false;
}

// What the user sees. Never the provider's message, a key or a stack trace.
function friendlyError(error: unknown) {
  return isBusy(error)
    ? { code: "GENIE_BUSY", message: "Genie is busy right now. Please try again in a minute." }
    : { code: "GENIE_ERROR", message: "Something went wrong. Please try again." };
}

// For our log: only the error type and HTTP status, never its message (it could hold request data).
function describeError(error: unknown): string {
  const inner = RetryError.isInstance(error) ? error.lastError : error;
  const name = inner instanceof Error ? inner.name : typeof inner;
  const status = APICallError.isInstance(inner) ? ` (status ${inner.statusCode})` : "";
  return `${name}${status}`;
}
