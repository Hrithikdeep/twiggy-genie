// npm run evals:timing -- [--mock] [--label before]
// npm run evals:timing -- --compare <before.json> <after.json>
//
// Where does the time of one chat message go? Starts the app in THIS process
// on the TEST database and measures, per message:
//   gemini       model calls (from the call until its stream ended)
//   mcp_connect  MCP connect handshake and tools/list
//   profile_cart get_profile and view_cart calls over MCP
//   tools        the other tool calls over MCP
//   db           every SQL query (this runs INSIDE the parts above, not on top)
// --mock uses a scripted model, so Gemini is never called and the numbers are stable.
// Never prints env values or tokens.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import type { LanguageModel } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { createApp } from "../server/src/app.js";
import { stopSimulator } from "../server/src/commerce/simulator.js";
import { genieModel } from "../server/src/genie/model.js";
import { connectToTestDatabase } from "../server/tests/test-db.js";
import { newUser, sendMessage } from "./client.js";

const PARTS = ["gemini", "mcp_connect", "profile_cart", "tools", "db"] as const;
type Part = (typeof PARTS)[number];
type Row = { message: string; total_ms: number; steps: number; db_queries: number; mcp_requests: number } & Record<Part, number>;
type TimingFile = { label: string; mode: string; measured_at: string; rows: Row[] };

// ---------- Counters, reset before each message ----------

let now: Record<Part, number> = { gemini: 0, mcp_connect: 0, profile_cart: 0, tools: 0, db: 0 };
let dbQueries = 0;
let mcpRequests = 0;
const queryCounts = new Map<string, number>(); // --queries: the first words of each SQL query

function resetCounters(): void {
  now = { gemini: 0, mcp_connect: 0, profile_cart: 0, tools: 0, db: 0 };
  dbQueries = 0;
  mcpRequests = 0;
}

// Calls done() when a stream has been read to its end (or failed).
function whenStreamEnds<T>(stream: ReadableStream<T>, done: () => void): ReadableStream<T> {
  return stream.pipeThrough(new TransformStream<T, T>({ flush: done }));
}

// Every SQL query goes through Client.prototype.query (pool.query uses it too).
function measureDatabase(): void {
  const original = pg.Client.prototype.query as (...args: unknown[]) => unknown;
  (pg.Client.prototype as any).query = function (this: unknown, ...args: unknown[]) {
    const startedAt = performance.now();
    const stop = () => {
      now.db += performance.now() - startedAt;
      dbQueries += 1;
      const sql = typeof args[0] === "string" ? args[0] : String((args[0] as { text?: string })?.text ?? "?");
      const short = sql.replace(/\s+/g, " ").trim().slice(0, 70);
      queryCounts.set(short, (queryCounts.get(short) ?? 0) + 1);
    };
    const callback = args.at(-1);
    if (typeof callback === "function") {
      args[args.length - 1] = (...result: unknown[]) => {
        stop();
        return callback(...result);
      };
      return original.apply(this, args);
    }
    const result = original.apply(this, args);
    if (result instanceof Promise) return result.finally(stop);
    return result;
  };
}

// Calls to /mcp: which kind of call, and how long until the answer was read.
function measureMcp(): void {
  const original = globalThis.fetch;
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.includes("/mcp")) return original(input, init);

    let part: Part = "mcp_connect";
    try {
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (body.method === "tools/call") {
        part = ["get_profile", "view_cart"].includes(body.params?.name) ? "profile_cart" : "tools";
      }
    } catch {
      // not JSON (a GET or DELETE): part of the connection
    }
    mcpRequests += 1;
    const startedAt = performance.now();
    const stop = () => {
      now[part] += performance.now() - startedAt;
    };
    const response = await original(input, init);
    if (!response.body) {
      stop();
      return response;
    }
    return new Response(whenStreamEnds(response.body, stop), response);
  };
}

// Gemini time: from each model call until its stream ended.
function measureModel(model: LanguageModel): LanguageModel {
  const inner = model as any;
  return new Proxy(inner, {
    get(target, key) {
      if (key !== "doStream") {
        const value = target[key];
        return typeof value === "function" ? value.bind(target) : value;
      }
      return async (options: unknown) => {
        const startedAt = performance.now();
        const result = await target.doStream(options);
        return { ...result, stream: whenStreamEnds(result.stream, () => (now.gemini += performance.now() - startedAt)) };
      };
    },
  });
}

// ---------- A scripted model for --mock ----------

// The same moves a real model makes: search, add, preview, answer; then place on "yes".
function mockModel(): LanguageModel {
  let call = 0;
  const steps: ((prompt: string) => object[])[] = [
    () => [toolCall("search_restaurants", { text: "masala dosa", max_price: 400 })],
    (prompt) => [toolCall("add_to_cart", { dish_id: prompt.match(/"id":"(D\d+)"/)?.[1] ?? "D0001" })],
    () => [toolCall("preview_order", { max_total: 400 })],
    () => text("Masala dosa for you. Shall I place it?"),
    (prompt) => [toolCall("place_order", { confirmation_id: [...prompt.matchAll(/"confirmation_id":"([^"]+)"/g)].at(-1)?.[1] })],
    () => text("Your order is placed."),
    () => [toolCall("search_restaurants", { text: "egg fried rice" })],
    () => text("Egg fried rice is not available in Hyderabad."),
  ];
  return new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const chunks = steps[call++ % steps.length](JSON.stringify(prompt));
      const toolCalls = chunks.some((c: any) => c.type === "tool-call");
      chunks.push({
        type: "finish",
        finishReason: { unified: toolCalls ? "tool-calls" : "stop", raw: undefined },
        usage: {
          inputTokens: { total: 0, noCache: 0, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 0, text: 0, reasoning: undefined },
        },
      });
      return { stream: new ReadableStream({ start: (c) => (chunks.forEach((chunk) => c.enqueue(chunk)), c.close()) }) as never };
    },
  }) as LanguageModel;
}

let callId = 0;
const toolCall = (toolName: string, input: object) => ({ type: "tool-call", toolCallId: `t${++callId}`, toolName, input: JSON.stringify(input) });
const text = (value: string) => [
  { type: "text-start", id: "x" },
  { type: "text-delta", id: "x", delta: value },
  { type: "text-end", id: "x" },
];

// ---------- Table ----------

// With --repeat: one row per message, each number the median of its runs.
function medianRows(rows: Row[]): Row[] {
  const messages = [...new Set(rows.map((r) => r.message))];
  return messages.map((message) => {
    const runs = rows.filter((r) => r.message === message);
    const median = (key: keyof Row) => {
      const sorted = runs.map((r) => Number(r[key])).sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)];
    };
    const row = { message } as Row;
    for (const key of ["total_ms", "steps", "db_queries", "mcp_requests", ...PARTS] as const) (row as any)[key] = median(key);
    return row;
  });
}

const round = (n: number) => Math.round(n);

function table(file: TimingFile): string[] {
  const head = `| Message | Total | Gemini | MCP connect | get_profile + view_cart | Other tools | DB (inside) | DB queries | MCP requests | Steps |`;
  const lines = [`**${file.label}** (${file.mode}, ${file.measured_at})`, "", head, "|---|---|---|---|---|---|---|---|---|---|"];
  for (const r of file.rows) {
    lines.push(
      `| ${r.message} | ${round(r.total_ms)} | ${round(r.gemini)} | ${round(r.mcp_connect)} | ${round(r.profile_cart)} | ${round(r.tools)} | ${round(r.db)} | ${r.db_queries} | ${r.mcp_requests} | ${r.steps} |`,
    );
  }
  const sum = (key: keyof Row) => file.rows.reduce((total, r) => total + Number(r[key]), 0);
  lines.push(
    `| **all** | ${round(sum("total_ms"))} | ${round(sum("gemini"))} | ${round(sum("mcp_connect"))} | ${round(sum("profile_cart"))} | ${round(sum("tools"))} | ${round(sum("db"))} | ${sum("db_queries")} | ${sum("mcp_requests")} | ${sum("steps")} |`,
  );
  return lines;
}

// ---------- Main ----------

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    options: { mock: { type: "boolean" }, label: { type: "string" }, compare: { type: "boolean" }, queries: { type: "boolean" }, repeat: { type: "string" } },
    allowPositionals: true,
  });

  if (values.compare) {
    for (const file of positionals) console.log([...table(JSON.parse(readFileSync(file, "utf8")) as TimingFile), ""].join("\n"));
    return;
  }

  const pool = await connectToTestDatabase(); // refuses anything but the test database
  measureDatabase();
  measureMcp();
  const model = values.mock ? mockModel() : measureModel(genieModel());
  const getModel = () => (values.mock ? measureModel(model) : model);

  const server = http.createServer();
  server.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.on("request", createApp(pool, { genie: { getModel, mcpUrl: `${baseUrl}/mcp` } }));

  const chats = [
    { profile: { diet: "veg", allergens: [], city: "Bengaluru" }, messages: ["order a masala dosa under 400", "yes"] },
    { profile: { diet: "nonveg", allergens: ["egg"], city: "Hyderabad" }, messages: ["egg fried rice please"] },
  ];
  const rows: Row[] = [];
  const repeat = values.mock ? Number(values.repeat ?? 1) : 1; // real Gemini: once, to save quota
  try {
    for (let run = 0; run < repeat; run++) for (const chat of chats) {
      const token = await newUser(baseUrl, chat.profile);
      let conversationId: string | null = null;
      for (const message of chat.messages) {
        resetCounters();
        const answer = await sendMessage(baseUrl, token, message, message === "yes" ? "yes" : "intent", conversationId);
        conversationId = answer.conversationId;
        const { turn } = answer;
        if (turn.error) throw new Error(`"${message}" failed: ${turn.error.code}`);
        rows.push({ message, total_ms: turn.latency_ms, steps: turn.steps, db_queries: dbQueries, mcp_requests: mcpRequests, ...now });
        console.log(`"${message}": ${turn.latency_ms} ms, tools: ${turn.tools.map((t) => t.name).join(", ") || "none"}`);
        // Free Gemini tier: stay under 8 calls per minute.
        if (!values.mock) await sleep(turn.steps * 7500);
      }
    }
  } finally {
    server.close();
    stopSimulator(); // placing an order started it
    await pool.end();
  }

  const file: TimingFile = {
    label: values.label ?? "timing",
    mode: values.mock ? `mock model, median of ${repeat} run(s)` : "real Gemini",
    measured_at: new Date().toISOString(),
    rows: medianRows(rows),
  };
  mkdirSync("evals/results", { recursive: true });
  const path = `evals/results/timing_${file.label}_${values.mock ? "mock" : "real"}_${file.measured_at.replace(/[:.]/g, "-")}.json`;
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, { flag: "wx" });
  console.log(["", ...table(file), "", `Saved: ${path}`].join("\n"));
  if (values.queries) {
    console.log("\nSQL queries in all messages (count, first words):");
    for (const [sql, count] of [...queryCounts].sort((a, b) => b[1] - a[1])) console.log(`${String(count).padStart(4)}  ${sql}`);
  }
}

main().catch((error: unknown) => {
  console.error(`timing failed: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 1;
});
