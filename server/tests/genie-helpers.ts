// Helpers for the Genie tests: a scripted mock model (Gemini is never called),
// a real HTTP server with /mcp, and a small SSE reader.
import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import type { AddressInfo } from "node:net";
import { APICallError, type LanguageModel } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type pg from "pg";
import { createApp } from "../src/app.js";

// What the mock model does in one model call.
export type Step = {
  text?: string;
  calls?: { name: string; input: object }[];
  fail429?: boolean; // throw a 429 like a busy provider
  chunkDelayMs?: number; // slow stream, for the disconnect test
};
// A step can also be decided when it runs, from the prompt the model got.
export type StepSource = Step | ((prompt: PromptMessage[]) => Step | Promise<Step>);

// The parts of the provider prompt the tests look at.
export type PromptMessage = {
  role: string;
  content: string | { type: string; text?: string; toolCallId?: string; toolName?: string; output?: unknown }[];
};

let toolCallCounter = 0;

const USAGE = {
  inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

// A mock model that plays the queued steps, one per model call. When the
// queue is empty it answers "OK.". Every prompt it received is kept.
export function scriptedModel(steps: StepSource[] = []) {
  const queue = [...steps];
  const prompts: PromptMessage[][] = [];

  const model = new MockLanguageModelV4({
    doStream: async ({ prompt, abortSignal }) => {
      const messages = prompt as unknown as PromptMessage[];
      prompts.push(messages);
      const source = queue.shift() ?? { text: "OK." };
      const step = typeof source === "function" ? await source(messages) : source;

      if (step.fail429) {
        throw new APICallError({
          message: "Too Many Requests: quota exceeded for key AIza-test-secret",
          url: "https://provider.example.test/v1/models",
          requestBodyValues: {},
          statusCode: 429,
          isRetryable: true,
        });
      }

      const chunks: object[] = [];
      if (step.text !== undefined) {
        chunks.push({ type: "text-start", id: "t1" });
        // Two pieces, so the stream really streams.
        const half = Math.ceil(step.text.length / 2);
        chunks.push({ type: "text-delta", id: "t1", delta: step.text.slice(0, half) });
        chunks.push({ type: "text-delta", id: "t1", delta: step.text.slice(half) });
        chunks.push({ type: "text-end", id: "t1" });
      }
      for (const call of step.calls ?? []) {
        toolCallCounter += 1;
        chunks.push({
          type: "tool-call",
          toolCallId: `call-${toolCallCounter}`,
          toolName: call.name,
          input: JSON.stringify(call.input),
        });
      }
      chunks.push({
        type: "finish",
        finishReason: { unified: step.calls?.length ? "tool-calls" : "stop", raw: undefined },
        usage: USAGE,
      });

      // Like a real provider, the stream stops when the request is aborted.
      const delay = step.chunkDelayMs ?? 0;
      const stream = new ReadableStream({
        async start(controller) {
          try {
            for (const chunk of chunks) {
              if (delay > 0) await sleep(delay, undefined, { signal: abortSignal });
              controller.enqueue(chunk);
            }
            controller.close();
          } catch (error) {
            controller.error(error); // aborted
          }
        },
      });
      return { stream: stream as never };
    },
  });

  return {
    model: model as LanguageModel,
    prompts,
    // Adds more steps, for the next chat message.
    push: (...more: StepSource[]) => queue.push(...more),
  };
}

export type Scripted = ReturnType<typeof scriptedModel>;

// A real HTTP server: Genie talks to its own /mcp on it.
// getModel() is read on every chat, so a test can swap the model.
export async function startGenieServer(pool: pg.Pool, getModel: () => LanguageModel, chatRateLimit = 1000) {
  const server = http.createServer();
  server.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // Suggestions: no weather (as if Open-Meteo failed), so tests never call it.
  const app = createApp(pool, {
    genie: { getModel, mcpUrl: `${baseUrl}/mcp`, chatRateLimit },
    suggest: { weather: async () => null },
  });
  server.on("request", app);
  return { app, server, baseUrl };
}

export type SseEvent = { event: string; data: any };

// Parses "event: x\ndata: {...}\n\n" blocks.
export function parseSse(text: string): SseEvent[] {
  return text
    .split("\n\n")
    .filter((block) => block.trim() !== "")
    .map((block) => {
      const lines = block.split("\n");
      const event = lines.find((line) => line.startsWith("event: "))?.slice("event: ".length) ?? "";
      const data = JSON.parse(lines.find((line) => line.startsWith("data: "))?.slice("data: ".length) ?? "null");
      return { event, data };
    });
}

// Sends one chat message and reads the whole answer.
export async function postChat(baseUrl: string, token: string, body: object) {
  const response = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const raw = await response.text();
  const isStream = response.headers.get("content-type")?.includes("text/event-stream") ?? false;
  return {
    status: response.status,
    raw,
    events: isStream ? parseSse(raw) : [],
    json: isStream ? null : JSON.parse(raw),
    conversationId: response.headers.get("x-conversation-id"),
  };
}

// The user messages in a prompt, as plain text.
export function userTexts(prompt: PromptMessage[]): string[] {
  return prompt
    .filter((message) => message.role === "user")
    .map((message) =>
      typeof message.content === "string"
        ? message.content
        : message.content.map((part) => part.text ?? "").join(""),
    );
}

// The system message (our instructions plus the current data).
export function systemText(prompt: PromptMessage[]): string {
  const system = prompt.find((message) => message.role === "system");
  return typeof system?.content === "string" ? system.content : JSON.stringify(system?.content ?? "");
}

// Every tool call id in the prompt, and every tool result id.
export function toolIds(prompt: PromptMessage[]) {
  const calls: string[] = [];
  const results: string[] = [];
  for (const message of prompt) {
    if (typeof message.content === "string") continue;
    for (const part of message.content) {
      if (part.type === "tool-call" && part.toolCallId) calls.push(part.toolCallId);
      if (part.type === "tool-result" && part.toolCallId) results.push(part.toolCallId);
    }
  }
  return { calls, results };
}

// The output of the newest tool result with this tool name in a prompt.
export function lastToolOutput(prompt: PromptMessage[], toolName: string): any {
  let found: unknown;
  for (const message of prompt) {
    if (typeof message.content === "string") continue;
    for (const part of message.content) {
      if (part.type === "tool-result" && part.toolName === toolName) found = part.output;
    }
  }
  // The AI SDK wraps tool outputs as { type: "json", value }.
  const wrapped = found as { type?: string; value?: unknown } | undefined;
  return wrapped?.type === "json" ? wrapped.value : found;
}
