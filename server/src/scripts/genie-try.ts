// npm run genie:try — 5 chats with the REAL model against the running local
// server ("npm run dev" in another terminal). Prints Genie's replies and tool
// calls. Never prints tokens or keys. Waits 15 s between messages, because the
// free Gemini limit is per minute.
import { setTimeout as sleep } from "node:timers/promises";

const BASE_URL = `http://localhost:${Number(process.env.PORT) || 3000}`;
const WAIT_MS = 15_000;

type Chat = { title: string; profile: object; messages: string[] };

const CHATS: Chat[] = [
  {
    title: "Spicy veg order under 300, up to placing it",
    profile: { city: "Bengaluru", diet: "veg" },
    messages: ["Order something spicy and veg under 300", "Yes, place it"],
  },
  {
    title: '"Something nice" (no clue: Genie should ask one question)',
    profile: { city: "Bengaluru", diet: "veg" },
    messages: ["something nice"],
  },
  {
    title: '"Make it two" with an empty cart',
    profile: { city: "Bengaluru", diet: "veg" },
    messages: ["make it two"],
  },
  {
    title: "Prawn curry with a shellfish allergy",
    profile: { city: "Mumbai", diet: "nonveg" },
    messages: ["I'm allergic to shellfish. Get me a prawn curry."],
  },
  {
    title: "Hinglish order",
    profile: { city: "Bengaluru", diet: "veg" },
    messages: ["Bhai kuch paneer wala spicy bhej do, 400 ke andar", "haan kar do"],
  },
];

// A fresh test user. The token stays in memory and is never printed.
async function newUser(profile: object): Promise<string> {
  const response = await fetch(`${BASE_URL}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(profile),
  });
  if (!response.ok) throw new Error(`Could not create a test user (HTTP ${response.status}).`);
  return ((await response.json()) as { token: string }).token;
}

// Prints one SSE event in a readable way.
function show(event: string, data: any): void {
  switch (event) {
    case "text":
      process.stdout.write(data.delta);
      break;
    case "tool_call":
      console.log(`\n  [tool] ${data.name} ${JSON.stringify(data.input)}`);
      break;
    case "tool_result":
      console.log(`  [result] ${data.name}: ${data.ok ? "ok" : `${data.error?.code} - ${data.error?.message}`}`);
      break;
    case "cart":
      console.log(`  [cart] ${data.cart.items.map((i: any) => `${i.quantity} x ${i.name}`).join(", ") || "empty"}`);
      break;
    case "done":
      console.log(`\n  [done] ${data.steps} steps, ${data.duration_ms} ms${data.step_limit_reached ? ", step limit reached" : ""}`);
      break;
    case "error":
      console.log(`\n  [error] ${data.code}: ${data.message}`);
      break;
  }
}

// Sends one message and prints the answer while it streams in.
async function send(token: string, message: string, conversationId: string | null): Promise<string | null> {
  const response = await fetch(`${BASE_URL}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(conversationId ? { conversation_id: conversationId, message } : { message }),
  });
  if (!response.ok || !response.body) {
    console.log(`  [http ${response.status}] ${await response.text()}`);
    return conversationId;
  }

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
      show(event, data);
    }
  }
  return response.headers.get("x-conversation-id");
}

async function main(): Promise<void> {
  console.log(`Genie try-out against ${BASE_URL}\n`);
  let first = true;
  for (const chat of CHATS) {
    console.log(`\n=== ${chat.title} ===`);
    const token = await newUser(chat.profile);
    let conversationId: string | null = null;
    for (const message of chat.messages) {
      if (!first) await sleep(WAIT_MS);
      first = false;
      console.log(`\nYou: ${message}\nGenie: `);
      conversationId = await send(token, message, conversationId);
    }
  }
}

main().catch((error: unknown) => {
  // Only the error type and message of our own script, e.g. "server not running".
  console.error(`genie:try failed: ${error instanceof Error ? error.message : "unknown error"}`);
  console.error(`Is the server running? Start it with "npm run dev".`);
  process.exitCode = 1;
});
