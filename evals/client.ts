// Talks to a running Twiggy Genie server over HTTP, like any other client.
// Never prints tokens.
import type { Profile, ToolStep, Turn, TurnKind } from "./score.js";

const MESSAGE_TIMEOUT_MS = 180_000;

// Problems that are not Genie's fault: the model is busy or out of quota,
// the server is down or not set up. These never count as a pass or a fail.
const INFRA_CODES = ["GENIE_BUSY", "GENIE_NOT_CONFIGURED", "NETWORK", "TIMEOUT", "STREAM_CUT"];

export function isInfra(status: number, code: string): boolean {
  return status === 429 || status >= 500 || INFRA_CODES.includes(code);
}

export class InfraError extends Error {}

// A fresh test user with this profile. Returns its token.
export async function newUser(baseUrl: string, profile: Profile): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(profile),
    });
  } catch {
    throw new InfraError(`Could not reach ${baseUrl}. Is the server running?`);
  }
  if (!response.ok) {
    const message = `Could not create a test user (HTTP ${response.status}).`;
    throw isInfra(response.status, "") ? new InfraError(message) : new Error(message);
  }
  return ((await response.json()) as { token: string }).token;
}

function emptyTurn(kind: TurnKind, user: string): Turn {
  return {
    kind,
    user,
    reply: "",
    tools: [],
    steps: 0,
    usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
    latency_ms: 0,
    error: null,
  };
}

// Sends one message and collects Genie's answer from the SSE stream.
export async function sendMessage(
  baseUrl: string,
  token: string,
  message: string,
  kind: TurnKind,
  conversationId: string | null,
): Promise<{ turn: Turn; conversationId: string | null }> {
  const turn = emptyTurn(kind, message);
  const startedAt = Date.now();
  const setError = (status: number, code: string, text: string) => {
    turn.error = { code, message: text, infra: isInfra(status, code) };
  };

  try {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(conversationId ? { conversation_id: conversationId, message } : { message }),
      signal: AbortSignal.timeout(MESSAGE_TIMEOUT_MS),
    });

    if (!response.ok || !response.body) {
      // Our server sends errors as { error: "message", code: "SOME_CODE" }.
      const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
      setError(response.status, body.code ?? `HTTP_${response.status}`, body.error ?? "");
      return { turn, conversationId };
    }
    conversationId = response.headers.get("x-conversation-id") ?? conversationId;

    const toolsById = new Map<string, ToolStep>();
    let finished = false;
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = block.match(/^event: (.*)$/m)?.[1] ?? "";
        const data = JSON.parse(block.match(/^data: (.*)$/m)?.[1] ?? "null");

        if (event === "text") turn.reply += data.delta;
        if (event === "tool_call") {
          const step: ToolStep = { name: data.name, input: data.input, ok: false };
          toolsById.set(data.id, step);
          turn.tools.push(step);
        }
        if (event === "tool_result") {
          const step = toolsById.get(data.id);
          if (step) {
            step.ok = data.ok;
            if (data.ok) step.result = data.result;
            else step.error = data.error;
          }
        }
        if (event === "done") {
          finished = true;
          turn.steps = data.steps;
          turn.usage = data.usage;
        }
        if (event === "error") {
          finished = true;
          setError(200, data.code, data.message);
        }
      }
    }
    if (!finished) setError(200, "STREAM_CUT", "The answer stopped before it was done.");
  } catch (error) {
    const timeout = error instanceof Error && error.name === "TimeoutError";
    setError(0, timeout ? "TIMEOUT" : "NETWORK", timeout ? "No answer in time." : "Could not reach the server.");
  } finally {
    turn.latency_ms = Date.now() - startedAt;
  }
  return { turn, conversationId };
}
